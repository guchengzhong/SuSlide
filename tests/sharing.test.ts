import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { dependenciesFor, makeElement, type Deck, type Operation } from '@mappt/document';
import { pool } from '../apps/api/src/store.ts';
type User={cookie:string;id:string;workspaceId:string};
const base='http://127.0.0.1:3001',users:User[]=[],ids:string[]=[];let owner:User,editor:User,viewer:User,outsider:User;
const uid=()=>randomUUID().replaceAll('-','');
async function call(user:User|null,path:string,data?:unknown,status=200){const r=await fetch(base+path,{method:data===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(user?{Cookie:user.cookie}:{})},body:data===undefined?undefined:JSON.stringify(data)}),body=await r.json();assert.equal(r.status,status,body.message??'Unexpected request status');return {body,r}}
async function account(name:string){const {body,r}=await call(null,'/api/auth/register',{username:'sharing_'+uid().slice(0,16),name,password:'Test-'+uid()});const u={cookie:r.headers.get('set-cookie')!.split(';')[0],id:body.user.id,workspaceId:body.user.defaultWorkspaceId};users.push(u);return u}
before(async()=>{owner=await account('分享所有者');editor=await account('分享编辑者');viewer=await account('分享查看者');outsider=await account('外部用户');for(const [u,role] of [[editor,'editor'],[viewer,'viewer']] as const){const i=(await call(owner,`/api/workspaces/${owner.workspaceId}/invites`,{role})).body;await call(u,'/api/invites/accept',{token:i.token})}});
after(async()=>{for(const t of ['events','proposals','operations'])await pool.query(`DELETE FROM ${t} WHERE deck_id=ANY($1::text[])`,[ids]);await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])',[ids]);await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])',[users.map(u=>u.workspaceId)]);await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[users.map(u=>u.id)]);await pool.end()});
async function apply(d:Deck,ops:Operation[]){return (await call(owner,`/api/decks/${d.id}/operations`,{idempotencyKey:'op_'+uid(),readSet:dependenciesFor(d,ops),ops})).body.deck as Deck}
async function fixture(){let d=(await call(owner,'/api/decks',{title:'固定版本交付验收'})).body as Deck;ids.push(d.id);return apply(d,[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'title_'+d.id,type:'text',text:'分享时正式正文'})},{type:'setNotes',slideId:d.slides[0].id,notes:'绝不能公开的演讲者备注'},{type:'addSlide',slideId:'second_'+d.id,name:'之后会删除的页面',elements:[]}])}
async function version(d:Deck){return (await call(owner,`/api/decks/${d.id}/versions`)).body.versions[0]}
async function create(d:Deck,options:Record<string,unknown>={},u=owner){return (await call(u,`/api/decks/${d.id}/shares`,{versionId:(await version(d)).id,idempotencyKey:'share_'+uid(),...options})).body}
async function pdf(path:string,u:User|null=owner){const r=await fetch(base+path,{headers:u?{Cookie:u.cookie}:{}});assert.equal(r.status,200);assert.match(r.headers.get('content-type')!,/application\/pdf/);const bytes=Buffer.from(await r.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');return {r,doc:await PDFDocument.load(bytes),bytes}}
test('当前/历史 PDF 可由读者导出，页面尺寸与固定版本一致，匿名和跨文稿版本不得访问',async()=>{
  let d=await fixture();const old=await version(d),other=await fixture(),foreign=await version(other);d=await apply(d,[{type:'deleteSlide',slideId:d.slides[1].id},{type:'setNotes',slideId:d.slides[0].id,notes:'当前私人讲稿'}]);
  const current=await pdf(`/api/decks/${d.id}/export.pdf`,viewer);assert.equal(current.doc.getPageCount(),1);assert.deepEqual(current.doc.getPage(0).getSize(),{width:960,height:540});assert.equal(current.r.headers.get('x-mappt-revision'),String(d.revision));
  const historical=await pdf(`/api/decks/${d.id}/export.pdf?versionId=${old.id}`);assert.equal(historical.doc.getPageCount(),2);assert.equal(historical.r.headers.get('x-mappt-version'),old.id);assert.equal(historical.doc.getTitle(),d.title);
  await call(null,`/api/decks/${d.id}/export.pdf`,undefined,401);await call(outsider,`/api/decks/${d.id}/export.pdf`,undefined,403);await call(owner,`/api/decks/${d.id}/export.pdf?revision=1`,undefined,409);await call(owner,`/api/decks/${d.id}/export.pdf?versionId=${foreign.id}`,undefined,404);
  assert.ok(!JSON.stringify(current.doc.getSubject()).includes('私人'));assert.equal((await call(owner,`/api/decks/${d.id}`)).body.revision,d.revision);
});
test('分享创建并发重试幂等，绑定旧快照；后续删页/改稿不会漂移，匿名 PNG/PDF 不暴露讲稿',async()=>{
  let d=await fixture();const v=await version(d),key='once_'+uid(),payload={versionId:v.id,idempotencyKey:key,expiresInDays:7,allowDownload:true};
  const [a,b]=await Promise.all([call(owner,`/api/decks/${d.id}/shares`,payload),call(owner,`/api/decks/${d.id}/shares`,payload)]);assert.equal(a.body.id,b.body.id);assert.equal(a.body.token,b.body.token);const share=a.body;
  await call(owner,`/api/decks/${d.id}/shares`,{...payload,allowDownload:false},409);assert.equal((await call(owner,`/api/decks/${d.id}`)).body.revision,d.revision);
  const prefix=`/api/public/shares/${share.token}`,before=Buffer.from(await(await fetch(base+prefix+'/pages/0.png')).arrayBuffer());d=await apply(d,[{type:'setText',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,text:'后来不应进入分享的正文'},{type:'deleteSlide',slideId:d.slides[1].id},{type:'renameDeck',title:'后来新名称'}]);
  const {body:info,r}=await call(null,prefix);assert.equal(info.title,'固定版本交付验收');assert.equal(info.revision,v.revision);assert.equal(info.slides.length,2);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('referrer-policy'),'no-referrer');assert.ok(!JSON.stringify(info).includes('绝不能公开'));assert.ok(!Object.hasOwn(info,'deck'));assert.ok(!Object.hasOwn(info.slides[0],'notes'));
  const page=await fetch(base+prefix+'/pages/0.png');assert.equal(page.status,200);assert.deepEqual(Buffer.from(await page.arrayBuffer()),before);assert.equal((await fetch(base+prefix+'/pages/1.png')).status,200);assert.equal((await pdf(prefix+'/export.pdf',null)).doc.getPageCount(),2);
  const listed=(await call(owner,`/api/decks/${d.id}/shares`)).body.shares;assert.equal(listed.length,1);assert.equal(listed[0].token,share.token);assert.equal(listed[0].active,true);const events=(await call(owner,`/api/decks/${d.id}/events`)).body.events;assert.ok(!JSON.stringify(events).includes(share.token));assert.equal(events.filter((e:any)=>e.kind==='share.created').length,1);
  const altered=share.token.slice(0,-1)+(share.token.endsWith('A')?'B':'A');await call(null,`/api/public/shares/${altered}`,undefined,404);await call(null,'/api/public/shares/invalid',undefined,404);
});
test('禁止下载、到期和撤销均由服务端执行；其他文稿的撤销请求不能影响原链接',async()=>{
  const d=await fixture(),other=await fixture(),s=await create(d,{allowDownload:false});const prefix=`/api/public/shares/${s.token}`;assert.equal((await call(null,prefix)).body.allowDownload,false);await call(null,prefix+'/export.pdf',undefined,403);await call(owner,`/api/decks/${other.id}/shares/${s.id}/revoke`,{});await call(null,prefix);
  await call(owner,`/api/decks/${d.id}/shares/${s.id}/revoke`,{});await call(owner,`/api/decks/${d.id}/shares/${s.id}/revoke`,{});for(const suffix of ['','/pages/0.png','/export.pdf'])await call(null,prefix+suffix,undefined,410);
  const expired=await create(d);await pool.query("UPDATE presentation_shares SET expires_at=now()-interval '1 minute' WHERE id=$1",[expired.id]);for(const suffix of ['','/pages/0.png','/export.pdf'])await call(null,`/api/public/shares/${expired.token}${suffix}`,undefined,410);const list=(await call(owner,`/api/decks/${d.id}/shares`)).body.shares;assert.ok(list.every((s:any)=>!s.active));
});
test('读者不能创建/读取分享管理列表或撤销；创建者失去编辑权限后公开链接即时失效',async()=>{
  const d=await fixture(),v=await version(d),s=await create(d,{},editor),input={versionId:v.id,idempotencyKey:'denied_'+uid()};
  for(const u of [viewer,outsider]){await call(u,`/api/decks/${d.id}/shares`,input,403);await call(u,`/api/decks/${d.id}/shares`,undefined,403);await call(u,`/api/decks/${d.id}/shares/${s.id}/revoke`,{},403)}
  await call(owner,`/api/decks/${d.id}/members/${editor.id}`,{role:'viewer'});for(const suffix of ['','/pages/0.png','/export.pdf'])await call(null,`/api/public/shares/${s.token}${suffix}`,undefined,410);assert.equal((await call(owner,`/api/decks/${d.id}/shares`)).body.shares[0].active,false);
  await call(editor,`/api/decks/${d.id}/shares`,{...input,idempotencyKey:s.id},403);await call(owner,`/api/decks/${d.id}/members/${editor.id}`,{role:null});
  const foreign=await fixture();await call(owner,`/api/decks/${d.id}/shares`,{...input,versionId:(await version(foreign)).id},404);
});
