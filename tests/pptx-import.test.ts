import { apiBase as base } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from '@suslide/pptx';
import { pool } from '../apps/api/src/store.ts';

const origin='http://localhost:5173',users:{id:string;workspaceId:string;cookie:string}[]=[],sources:string[]=[];
type User=typeof users[number];let owner:User,viewer:User,outsider:User,bytes:Buffer;
const uid=()=>randomUUID().replaceAll('-','');
async function request(user:User|null,path:string,body?:unknown,status=200){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,...(user?{Cookie:user.cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();assert.equal(response.status,status,`${path}: ${result.message??response.status}`);return {result,response}}
async function account(){const {result,response}=await request(null,'/api/auth/register',{username:'pptx_'+uid().slice(0,16),name:'PPTX 导入验收',password:'Test-'+uid()});const u={id:result.user.id,workspaceId:result.user.defaultWorkspaceId,cookie:response.headers.get('set-cookie')!.split(';')[0]};users.push(u);return u}
const input=(key=uid())=>({name:'Roundtrip fixture.pptx',workspaceId:owner.workspaceId,idempotencyKey:key,data:bytes.toString('base64')});
async function imported(){const r=(await request(owner,'/api/imports/pptx',input())).result;sources.push(r.deck.pptxSource.id);return r as {deck:Deck;warnings:string[];placeholderObjects:number}}
async function edit(deck:Deck,ops:Operation[]){return (await request(owner,`/api/decks/${deck.id}/operations`,{idempotencyKey:uid(),ops,readSet:dependenciesFor(deck,ops)})).result}
async function download(user:User,deckId:string,query=''){const response=await fetch(`${base}/api/decks/${deckId}/export.pptx${query}`,{headers:{Cookie:user.cookie}});assert.equal(response.status,200);return Buffer.from(await response.arrayBuffer())}
before(async()=>{
  owner=await account();viewer=await account();outsider=await account();const invite=(await request(owner,`/api/workspaces/${owner.workspaceId}/invites`,{role:'viewer'})).result;await request(viewer,'/api/invites/accept',{token:invite.token});
  const empty=newDeck('fixture','Source fixture','slide'),chart=createChart('chart','bar',()=> 'series');
  const ops:Operation[]=[{type:'addElement',slideId:'slide',element:makeElement({id:'title',type:'text',text:'Original title'})},{type:'addElement',slideId:'slide',element:chart}];
  const deck=applyBatch(empty,{idempotencyKey:'seed',ops,readSet:dependenciesFor(empty,ops)}).deck;
  const zip=await JSZip.loadAsync(await exportPptx(deck,new Map()));
  for(const name of Object.keys(zip.files).filter(n=>/^ppt\/charts\/chart\d+\.xml$/.test(n)))zip.file(name,(await zip.file(name)!.async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/,'$1stacked"'));
  bytes=await zip.generateAsync({type:'nodebuffer'});
});
after(async()=>{
  const workspaces=users.map(u=>u.workspaceId),ids=(await pool.query('SELECT id FROM decks WHERE workspace_id=ANY($1::text[])',[workspaces])).rows.map(r=>r.id);
  for(const table of ['events','proposals','operations'])await pool.query(`DELETE FROM ${table} WHERE deck_id=ANY($1::text[])`,[ids]);
  await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])',[ids]);await pool.query('DELETE FROM assets WHERE workspace_id=ANY($1::text[])',[workspaces]);
  await pool.query('DELETE FROM pptx_sources WHERE id=ANY($1::text[])',[sources]);await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])',[workspaces]);await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[users.map(u=>u.id)]);await pool.end();
});

test('文件、资产、源结构和初始版本一次持久化；普通账号无需本机 WPS 也可导入与原样导出',async()=>{
  const {deck,warnings,placeholderObjects}=await imported();assert.equal(deck.revision,1);assert.equal(deck.slides.length,1);assert.equal(placeholderObjects,1);assert.equal(warnings.length,2);
  assert.equal((await download(owner,deck.id)).equals(bytes),true);
  const versions=(await request(owner,`/api/decks/${deck.id}/versions`)).result.versions;assert.equal(versions.length,1);assert.equal(versions[0].revision,1);
  const preview=deck.slides[0].elements.find(e=>e.officeFallback)!;assert.ok(preview.assetId);
  assert.equal((await fetch(base+'/api/assets/'+preview.assetId,{headers:{Cookie:owner.cookie}})).status,200);
  const source=await pool.query('SELECT data FROM pptx_sources WHERE id=$1',[deck.pptxSource!.id]);assert.equal(source.rows[0].data.equals(bytes),true);
});

test('等待导入事务时取消，释放锁后同一请求编号可正常重试', async () => {
  const key = uid(), payload = input(key), lock = await pool.connect();
  const ownerKey = owner.id + ':' + key;
  try {
    await lock.query('BEGIN');
    const { rows: [holder] } = await lock.query('SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock(hashtextextended($1,0))', [ownerKey]);
    const controller = new AbortController();
    const pending = fetch(base + '/api/imports/pptx', { method: 'POST', signal: controller.signal,
      headers: { Cookie: owner.cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const deadline = Date.now() + 5000;
    let blocked = false;
    while (!blocked && Date.now() < deadline) {
      blocked = Boolean((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [holder.pid])).rowCount);
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
    }
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.ok(blocked, '导入请求应已在等待自己的幂等锁');
    await new Promise(resolve => setTimeout(resolve, 100));
    await lock.query('COMMIT');
    // Join the same lock queue so the cancelled transaction finishes before the assertion.
    await pool.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [ownerKey]);
    assert.equal((await pool.query('SELECT 1 FROM pptx_imports WHERE actor_id=$1 AND idempotency_key=$2', [owner.id,key])).rowCount, 0);
    const result = (await request(owner,'/api/imports/pptx',payload)).result;
    sources.push(result.deck.pptxSource.id);
    assert.ok(!result.duplicate);
  } finally { await lock.query('ROLLBACK'); lock.release(); }
});

test('重复导入请求返回同一文稿，编号不能用于其他文件或工作空间',async()=>{
  const payload=input(),first=(await request(owner,'/api/imports/pptx',payload)).result;sources.push(first.deck.pptxSource.id);
  const second=(await request(owner,'/api/imports/pptx',payload)).result;assert.equal(second.deck.id,first.deck.id);assert.equal(second.duplicate,true);
  await request(owner,'/api/imports/pptx',{...payload,name:'Different.pptx'},409);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM pptx_imports WHERE actor_id=$1 AND idempotency_key=$2',[owner.id,payload.idempotencyKey])).rows[0].n,1);
});

test('同时重试同一份导入只创建一个正式版本', async () => {
  const payload = input();
  const results = await Promise.all(Array.from({ length: 3 }, () => request(owner, '/api/imports/pptx', payload)));
  const [first] = results;
  const deck = first.result.deck;
  sources.push(deck.pptxSource.id);
  assert.deepEqual(results.map(r => r.result.deck.id), [deck.id, deck.id, deck.id]);
  assert.equal(results.filter(r => !r.result.duplicate).length, 1);
  const history = (await request(owner, `/api/decks/${deck.id}/versions`)).result.versions;
  assert.equal(history.length, 1);
  assert.equal(history[0].revision, 1);
});

test('二进制上传保留中文文件名，并与原 JSON 请求共用幂等记录', async () => {
  const name = '实验结果 50% #1.pptx', key = uid();
  const binaryHeaders = {
    Origin: origin, Cookie: owner.cookie,
    'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'X-Mappt-Filename': encodeURIComponent(name), 'X-Mappt-Workspace': owner.workspaceId, 'Idempotency-Key': key,
  };
  const response = await fetch(base + '/api/imports/pptx', { method: 'POST', headers: binaryHeaders, body: new Uint8Array(bytes) });
  const first = await response.json();
  assert.equal(response.status, 200);
  sources.push(first.deck.pptxSource.id);
  assert.equal(first.deck.title, '实验结果 50% #1');
  assert.equal(first.deck.pptxSource.name, name);
  const again = (await request(owner, '/api/imports/pptx', { ...input(key), name })).result;
  assert.equal(again.duplicate, true);
  assert.equal(again.deck.id, first.deck.id);
  assert.deepEqual(again.warnings, first.warnings);
  const malformed = await fetch(base + '/api/imports/pptx', { method: 'POST', headers: { ...binaryHeaders, 'X-Mappt-Filename': '%zz' }, body: new Uint8Array(bytes) });
  assert.equal(malformed.status, 422);
});

test('导入和源结构随文稿权限隔离，查看者不能创建，外部用户不能导出或读说明',async()=>{
  const payload=input();await request(null,'/api/imports/pptx',payload,401);await request(viewer,'/api/imports/pptx',payload,403);await request(outsider,'/api/imports/pptx',payload,403);
  const {deck}=await imported();await request(outsider,`/api/decks/${deck.id}/export-check`,undefined,403);
  assert.equal((await fetch(base+`/api/decks/${deck.id}/export.pptx`,{headers:{Cookie:outsider.cookie}})).status,403);
  assert.equal((await download(viewer,deck.id)).equals(bytes),true);
});

test('文字编辑及历史恢复副本继续保留复杂图表和内嵌工作簿',async()=>{
  let {deck}=await imported();const initial=(await request(owner,`/api/decks/${deck.id}/versions`)).result.versions[0],slide=deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  deck=(await edit(deck,[{type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Changed title'}]}]}])).deck;
  const output=await JSZip.loadAsync(await download(owner,deck.id)),source=await JSZip.loadAsync(bytes);
  for(const name of Object.keys(source.files).filter(n=>!source.files[n].dir&&/^ppt\/(charts|embeddings)\//.test(n)))assert.equal((await source.file(name)!.async('nodebuffer')).equals(await output.file(name)!.async('nodebuffer')),true,name);
  assert.match(await output.file('ppt/slides/slide1.xml')!.async('string'),/Changed title/);
  assert.equal((await download(owner,deck.id,'?versionId='+initial.id)).equals(bytes),true);
  const restored=(await request(owner,`/api/decks/${deck.id}/versions/${initial.id}/fork`,{title:'Restored copy',idempotencyKey:uid()})).result.deck;
  assert.equal(restored.pptxSource.id,deck.pptxSource!.id);const copy=await JSZip.loadAsync(await download(owner,restored.id));assert.match(await copy.file('ppt/slides/slide1.xml')!.async('string'),/Original title/);assert.ok(copy.file('ppt/charts/chart1.xml'));
});

test('不支持的原生对象修改需要显式标准导出，撤销后恢复保真能力',async()=>{
  const {deck}=await imported(),slide=deck.slides[0],object=slide.elements.find(e=>e.officeFallback)!;
  const edited=await edit(deck,[{type:'setImage',slideId:slide.id,objectId:object.id,image:{crop:{x:.1,y:0,width:.9,height:1}}}]);
  const check=(await request(owner,`/api/decks/${deck.id}/export-check`)).result;assert.ok(check.issues.length);
  const error=(await request(owner,`/api/decks/${deck.id}/export.pptx`,undefined,422)).result;assert.equal(error.code,'PPTX_PRESERVATION_UNSUPPORTED');
  const blocked=(await request(owner,`/api/decks/${deck.id}/export.pptx?mode=standard`,undefined,422)).result;
  assert.equal(blocked.code,'EXPORT_MISSING_PREVIEW');assert.match(blocked.message,/第 1 页/);assert.match(blocked.message,/chart/);
  assert.equal(blocked.details[0].slideId,slide.id);assert.equal(blocked.details[0].objectId,object.id);
  const standard=await JSZip.loadAsync(await download(owner,deck.id,'?mode=standard&confirmMissingPreview=true'));assert.equal(Object.keys(standard.files).filter(n=>/^ppt\/charts\/chart\d+\.xml$/.test(n)).length,0);
  await request(owner,`/api/decks/${deck.id}/undo/${edited.operation.id}`,{idempotencyKey:uid()});assert.equal((await download(owner,deck.id)).equals(bytes),true);
});

test('损坏 XML、宏和不支持的尺寸在创建文稿前拒绝，不留下部分导入记录',async()=>{
  const before=(await pool.query('SELECT count(*)::int AS n FROM decks WHERE workspace_id=$1',[owner.workspaceId])).rows[0].n;
  await request(owner,'/api/imports/pptx',{...input(),data:'AAAA'},422);
  const macro=await JSZip.loadAsync(bytes);macro.file('ppt/vbaProject.bin','macro');await request(owner,'/api/imports/pptx',{...input(),data:await macro.generateAsync({type:'base64'})},422);
  const invalid=await JSZip.loadAsync(bytes);invalid.file('ppt/slides/slide1.xml','<!DOCTYPE x [<!ENTITY e SYSTEM "file:///private">]><p:sld/>');await request(owner,'/api/imports/pptx',{...input(),data:await invalid.generateAsync({type:'base64'})},422);
  for(const cx of ['6858000','5143500']){const ratio=await JSZip.loadAsync(bytes);ratio.file('ppt/presentation.xml',(await ratio.file('ppt/presentation.xml')!.async('string')).replace(/(<p:sldSz\b[^>]*cx=")[^"]+"/,'$1'+cx+'"'));await request(owner,'/api/imports/pptx',{...input(),data:await ratio.generateAsync({type:'base64'})},422);}
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM decks WHERE workspace_id=$1',[owner.workspaceId])).rows[0].n,before);
});

test('历史 PPTX 下载分别保留两种导出的内容，并在复用前检查访问权限', async () => {
  const { deck } = await imported();
  const root = '/api/decks/' + deck.id;
  const version = (await request(owner, root + '/versions')).result.versions[0];
  const query = '?versionId=' + version.id;
  const original = await download(owner, deck.id, query);
  const rejected = (await request(viewer, root + '/export.pptx' + query + '&mode=standard', undefined, 422)).result;
  assert.equal(rejected.code, 'EXPORT_MISSING_PREVIEW');
  assert.match(rejected.message, /第 1 页/);
  const standard = await download(viewer, deck.id, query + '&mode=standard&confirmMissingPreview=true');
  assert.deepEqual(original, bytes);
  assert.ok(!standard.equals(bytes));
  assert.deepEqual(await download(viewer, deck.id, query), original);

  const member = await account();
  const invite = (await request(owner, '/api/workspaces/' + owner.workspaceId + '/invites', { role: 'viewer' })).result;
  await request(member, '/api/invites/accept', { token: invite.token });
  await request(member, root + '/export.pptx' + query + '&mode=standard', undefined, 422);
  assert.deepEqual(await download(member, deck.id, query + '&mode=standard&confirmMissingPreview=true'), standard);
  await request(owner, '/api/workspaces/' + owner.workspaceId + '/members/' + member.id, { role: null });
  await request(member, root + '/export.pptx' + query, undefined, 403);
  await request(member, root + '/export.pptx' + query + '&mode=standard', undefined, 403);
  await request(member, root + '/export.pptx' + query + '&mode=standard&confirmMissingPreview=true', undefined, 403);
});
