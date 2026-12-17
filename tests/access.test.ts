import { apiBase as base, eventsSocketUrl } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { defaultFooter, dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import { pool } from '../apps/api/src/store.ts';
type UserClient = { cookie: string; user: { id: string; username: string; name: string; defaultWorkspaceId: string }; password: string };
const origin='http://localhost:5173', workspaceIds:string[]=[], users:UserClient[]=[], sockets:WebSocket[]=[], mcpClients:Client[]=[], agentIds:string[]=[];
const unique=()=>randomUUID().replaceAll('-','').slice(0,12);
async function request(user:UserClient|null,path:string,data?:unknown,status=200,extra:Record<string,string>={}) {
  const r=await fetch(base+path,{method:data===undefined?'GET':'POST',headers:{...(user?{Cookie:user.cookie}:{}),Origin:origin,...(data===undefined?{}:{'Content-Type':'application/json'}),...extra},body:data===undefined?undefined:JSON.stringify(data)}),body=await r.json();
  assert.equal(r.status,status,`${path}: ${body.code??''} ${body.message??''}`);return {body,response:r};
}
async function account(name:string){const password='Test-'+randomUUID(),username='test_'+unique(),r=await request(null,'/api/auth/register',{username,name,password});const user={cookie:r.response.headers.get('set-cookie')!.split(';')[0],user:r.body.user,password};users.push(user);workspaceIds.push(user.user.defaultWorkspaceId);return user;}
async function login(user:UserClient,cookie?:string){const r=await request(cookie?{...user,cookie}:null,'/api/auth/login',{username:user.user.username,password:user.password});return {...user,cookie:r.response.headers.get('set-cookie')!.split(';')[0]};}
async function post(user:UserClient,deck:Deck,ops:Operation[]){return (await request(user,`/api/decks/${deck.id}/operations`,{idempotencyKey:'access_'+unique(),readSet:dependenciesFor(deck,ops),ops})).body;}
async function add(user:UserClient,workspaceId:string,title:string){const d=(await request(user,'/api/decks',{workspaceId,title})).body as Deck;return (await post(user,d,[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'title_'+d.id,type:'text',text:title})}])).deck as Deck;}
async function join(owner:UserClient,user:UserClient,workspaceId:string,role:string){const invite=(await request(owner,`/api/workspaces/${workspaceId}/invites`,{role})).body;await request(user,'/api/invites/accept',{token:invite.token});return invite;}
async function client(token:string){const c=new Client({name:'scoped-access-test',version:'0.1.0'});await c.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));mcpClients.push(c);return c;}
async function tool(c:Client,name:string,args:Record<string,unknown>,denied=false){const r=await c.callTool({name,arguments:args});assert.equal(Boolean(r.isError),denied);return JSON.parse((r.content as {type:string;text?:string}[]).find(x=>x.type==='text')!.text!);}
async function socket(user: UserClient, activeDeckOnly = false, perMessageDeflate = true) {
  const ws = new WebSocket(eventsSocketUrl, { headers: { Cookie: user.cookie, Origin: origin }, perMessageDeflate });
  const messages: any[] = [];
  let negotiated = '';
  sockets.push(ws);
  ws.once('upgrade', response => { negotiated = String(response.headers['sec-websocket-extensions'] ?? ''); });
  ws.on('message', data => messages.push(JSON.parse(data.toString())));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Session socket did not connect')), 10000);
    ws.on('open', () => ws.send(JSON.stringify({ kind: 'authenticate', ...(activeDeckOnly ? { eventScope: 'active-deck' } : {}) })));
    ws.on('message', data => { if (JSON.parse(data.toString()).kind === 'connected') { clearTimeout(timer); resolve(); } });
    ws.on('error', reject);
  });
  return { ws, messages, negotiated };
}
async function until(fn:()=>boolean){const end=Date.now()+15000;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,50))}throw new Error('Expected authorized event did not arrive');}
let owner:UserClient,editor:UserClient,viewer:UserClient,commenter:UserClient,outsider:UserClient,team:string,doc:Deck,privateDoc:Deck,viewerPrivate:Deck,privatePageAsset:string;
before(async()=>{owner=await account('团队所有者');editor=await account('协作编辑者');viewer=await account('协作查看者');commenter=await account('协作评论者');outsider=await account('独立团队');const w=(await request(owner,'/api/workspaces',{name:'权限隔离测试团队'})).body;team=w.id;workspaceIds.push(team);await join(owner,editor,team,'editor');await join(owner,viewer,team,'viewer');await join(owner,commenter,team,'commenter');doc=await add(owner,team,'共享文稿');doc=(await post(owner,doc,[{type:'addSlide',slideId:'private_page_'+doc.id,name:'未授权页面',elements:[makeElement({id:'secret_'+doc.id,name:'仅第二页可见的敏感对象',type:'text',text:'不应提供给第一页Agent的内容'})]}])).deck;privateDoc=await add(owner,owner.user.defaultWorkspaceId,'所有者私人文稿');viewerPrivate=await add(viewer,viewer.user.defaultWorkspaceId,'查看者自己的文稿');privatePageAsset=(await request(owner,'/api/assets',{deckId:doc.id,name:'第二页原图',mime:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='})).body.id;doc=(await post(owner,doc,[{type:'addElement',slideId:doc.slides[1].id,element:makeElement({id:'private_picture_'+doc.id,type:'image',assetId:privatePageAsset})},{type:'setFooter',footer:{...defaultFooter,showSlideNumber:true,showOnFirstSlide:false}}])).deck;});
after(async()=>{for(const ws of sockets)ws.close();for(const c of mcpClients)await c.close().catch(()=>{});const ids=(await pool.query('SELECT id FROM decks WHERE workspace_id=ANY($1::text[])',[workspaceIds])).rows.map(r=>r.id);for(const table of ['events','proposals','operations'])await pool.query(`DELETE FROM ${table} WHERE deck_id=ANY($1::text[])`,[ids]);await pool.query('DELETE FROM decks WHERE workspace_id=ANY($1::text[])',[workspaceIds]);await pool.query('DELETE FROM assets WHERE workspace_id=ANY($1::text[])',[workspaceIds]);await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])',[workspaceIds]);await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[users.map(u=>u.user.id)]);await pool.query("DELETE FROM events WHERE actor->>'id'=ANY($1::text[])",[agentIds]);await pool.end();});
test('账号使用独立 HttpOnly 会话与散列密码，匿名/错误密码/不受信任来源不能写入',async()=>{
  await request(null,`/api/decks/${doc.id}`,undefined,401);await request(null,'/api/auth/login',{username:owner.user.username,password:'incorrect-password'},401);
  const signed=await login(owner);const session=(await request(signed,'/api/auth/session')).body;assert.equal(session.user.id,owner.user.id);assert.equal(session.workspaces.some((w:any)=>w.id===team),true);
  const {rows}=await pool.query('SELECT password_hash FROM users WHERE id=$1',[owner.user.id]);assert.ok(rows[0].password_hash.length>100);assert.equal(rows[0].password_hash.includes(owner.password),false);
  const payload={idempotencyKey:'csrf_'+unique(),readSet:dependenciesFor(doc,[{type:'renameDeck',title:'不应生效'}]),ops:[{type:'renameDeck',title:'不应生效'}]};const denied=(await request(owner,`/api/decks/${doc.id}/operations`,payload,403,{Origin:'http://untrusted.invalid'})).body;assert.equal(denied.code,'ORIGIN_DENIED');
  const changed=(await request(editor,`/api/decks/${doc.id}/operations`,payload,401,{'X-Mappt-User':owner.user.id})).body;assert.equal(changed.code,'SESSION_CHANGED');
});
test('团队成员可读取旧版本中引用的跨工作空间图片', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
  const asset = (await request(owner, '/api/assets', { deckId: privateDoc.id, name: '原始图片', mime: 'image/png', data: png })).body;
  let shared = (await request(owner, '/api/decks', { title: '含有历史图片的共享稿', workspaceId: team })).body as Deck;
  const slideId = shared.slides[0].id, objectId = 'historic_picture';
  shared = (await post(owner, shared, [{ type: 'addElement', slideId, element: makeElement({ id: objectId, type: 'image', assetId: asset.id }) }])).deck;
  await post(owner, shared, [{ type: 'deleteElement', slideId, objectId }]);
  const response = await fetch(base + '/api/assets/' + asset.id, { headers: { Cookie: viewer.cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png, 'base64'));
  const tag = response.headers.get('etag');
  assert.ok(tag);
  const resource = base + '/api/assets/' + asset.id;
  const head = await fetch(resource, { method: 'HEAD', headers: { Cookie: viewer.cookie } });
  assert.equal(head.headers.get('content-length'), String(Buffer.from(png, 'base64').length));
  assert.equal(head.headers.get('etag'), tag);
  const unchanged = await fetch(resource, { headers: { Cookie: viewer.cookie, 'If-None-Match': 'W/' + tag } });
  assert.equal(unchanged.status, 304);
  assert.equal((await unchanged.arrayBuffer()).byteLength, 0);
  await request(outsider, '/api/assets/' + asset.id, undefined, 403, { 'If-None-Match': tag });
});

test('宿主剪贴板桥接不向普通团队所有者、编辑者、只读者或匿名开放',async()=>{
  for (const user of [owner,editor,viewer,outsider]) await request(user,`/api/decks/${doc.id}/clipboard`,{empty:true},403);
  for (const user of [owner,editor,viewer,outsider]) await request(user,`/api/decks/${doc.id}/clipboard`,{image:false,render:{snapshot:'0'.repeat(64),count:1,objects:[{path:[0],hideText:false}]}},403);
  await request(null,`/api/decks/${doc.id}/clipboard`,{empty:true},401);
  const changed = await request(editor,`/api/decks/${doc.id}/clipboard`,{empty:true},401,{'X-Mappt-User':'local-editor'});
  assert.equal(changed.body.code,'SESSION_CHANGED');
});
test('不同团队的文稿、素材、历史、提案和导出均隔离，读者不能绕过界面写入或管理权限',async()=>{
  const list=(await request(editor,'/api/decks')).body.decks;assert.ok(list.some((d:any)=>d.id===doc.id));assert.ok(!list.some((d:any)=>d.id===privateDoc.id));
  for(const path of ['', '/versions','/history','/proposals','/events','/export.pptx','/presence'])await request(outsider,`/api/decks/${doc.id}${path}`,undefined,403);
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';const asset=(await request(owner,'/api/assets',{deckId:privateDoc.id,name:'私人原图',mime:'image/png',data:png})).body;
  await request(editor,`/api/assets/${asset.id}`,undefined,403);
  assert.equal((await request(viewer,`/api/decks/${doc.id}/access`)).body.role,'viewer');assert.equal((await request(commenter,`/api/decks/${doc.id}/access`)).body.canComment,true);assert.equal((await request(commenter,`/api/decks/${doc.id}/access`)).body.canEdit,false);
  for(const u of [viewer,commenter]){const ops:Operation[]=[{type:'renameDeck',title:'越权修改'}];const r=(await request(u,`/api/decks/${doc.id}/operations`,{idempotencyKey:'denied_'+unique(),readSet:dependenciesFor(doc,ops),ops},403)).body;assert.equal(r.code,'FORBIDDEN');await request(u,'/api/decks',{workspaceId:team,title:'越权新稿'},403);await request(u,`/api/decks/${doc.id}/agents`,{name:'越权Agent',slideIds:null},403)}
  await request(editor,`/api/workspaces/${team}/members/${editor.user.id}`,{role:'owner'},422);
  await request(editor,`/api/workspaces/${team}/members/${viewer.user.id}`,{role:'editor'},403);
  await request(editor,`/api/decks/${doc.id}/members/${editor.user.id}`,{role:'editor'},403);
  const exported=await fetch(`${base}/api/decks/${doc.id}/export.pptx`,{headers:{Cookie:viewer.cookie}});assert.equal(exported.status,200);
});
test('文稿单独降权即时生效，工作空间降权也限制成员创建的文稿，所有者不能被移除',async()=>{
  const before=(await request(owner,`/api/decks/${doc.id}`)).body;
  await request(owner,`/api/decks/${doc.id}/members/${editor.user.id}`,{role:'viewer'});assert.equal((await request(editor,`/api/decks/${doc.id}/access`)).body.canEdit,false);
  const ops:Operation[]=[{type:'setText',slideId:doc.slides[0].id,objectId:doc.slides[0].elements[0].id,text:'不应保存'}];await request(editor,`/api/decks/${doc.id}/operations`,{idempotencyKey:'document_denied_'+unique(),readSet:dependenciesFor(doc,ops),ops},403);assert.deepEqual((await request(owner,`/api/decks/${doc.id}`)).body,before);
  await request(owner,`/api/decks/${doc.id}/members/${editor.user.id}`,{role:null});const own=await add(editor,team,'成员创建的团队稿');await request(owner,`/api/workspaces/${team}/members/${editor.user.id}`,{role:'viewer'});assert.equal((await request(editor,`/api/decks/${own.id}/access`)).body.canEdit,false);
  await request(owner,`/api/workspaces/${team}/members/${owner.user.id}`,{role:null},422);await request(owner,`/api/decks/${doc.id}/members/${owner.user.id}`,{role:'viewer'},422);await request(owner,`/api/workspaces/${team}/members/${editor.user.id}`,{role:'editor'});
});
test('邀请一次绑定账号，撤销/过期不能加入，重复接受不会覆盖已有角色',async()=>{
  const i=(await request(owner,`/api/workspaces/${team}/invites`,{role:'viewer'})).body;await request(owner,`/api/workspaces/${team}/invites/${i.id}/revoke`,{});await request(outsider,'/api/invites/accept',{token:i.token},410);
  const expired=(await request(owner,`/api/workspaces/${team}/invites`,{role:'viewer'})).body;await pool.query("UPDATE workspace_invites SET expires_at=now()-interval '1 minute' WHERE id=$1",[expired.id]);await request(outsider,'/api/invites/accept',{token:expired.token},410);
  const once=(await request(owner,`/api/workspaces/${team}/invites`,{role:'viewer'})).body;await request(viewer,'/api/invites/accept',{token:once.token});await request(outsider,'/api/invites/accept',{token:once.token},410);await request(viewer,'/api/invites/accept',{token:once.token});
  const low=(await request(owner,`/api/workspaces/${team}/invites`,{role:'viewer'})).body;await request(editor,'/api/invites/accept',{token:low.token});assert.equal((await request(editor,`/api/decks/${doc.id}/access`)).body.canEdit,true);
});
test('MCP 凭证严格限制文稿/页面，历史与图片读取、校验和提案不能跨出范围',async()=>{
  const p1=doc.slides[0],p2=doc.slides[1],credential=(await request(editor,`/api/decks/${doc.id}/agents`,{name:'第一页 Codex',slideIds:[p1.id]})).body;agentIds.push(credential.id);const c=await client(credential.token);
  const inspect=await tool(c,'presentation_inspect',{deckId:doc.id});assert.deepEqual(inspect.slides.map((s:any)=>s.id),[p1.id]);assert.ok(!JSON.stringify(inspect).includes(p2.elements[0].text));
  const listing=await tool(c,'presentation_list',{});assert.deepEqual(listing.presentations.map((d:any)=>d.id),[doc.id]);
  doc=(await post(owner,doc,[{type:'setText',slideId:p2.id,objectId:p2.elements[0].id,text:p2.elements[0].text+'更新'}])).deck;
  const history=await tool(c,'presentation_versions',{deckId:doc.id,limit:1});assert.ok(!JSON.stringify(history).includes('仅第二页可见的敏感对象'));
  const version=(await request(owner,`/api/decks/${doc.id}/versions`)).body.versions[0],old=await tool(c,'version_inspect',{deckId:doc.id,versionId:version.id});assert.deepEqual(old.slides.map((s:any)=>s.id),[p1.id]);
  const selectedHistory = await tool(c, 'version_inspect', { deckId: doc.id, versionId: version.id, slideId: p1.id });
  assert.deepEqual(selectedHistory, old);
  assert.equal((await tool(c, 'version_inspect', { deckId: doc.id, versionId: version.id, slideId: p2.id }, true)).code, 'AGENT_SCOPE');
  assert.equal((await tool(c,'presentation_create',{title:'越出授权的新文稿'},true)).code,'AGENT_SCOPE');
  for(const name of ['object_get','slide_preview','slide_notes_get']){const denied=await tool(c,name,{deckId:doc.id,slideId:p2.id,objectId:p2.elements[0].id},true);assert.equal(denied.code,'AGENT_SCOPE')}
  assert.equal((await tool(c,'presentation_inspect',{deckId:privateDoc.id},true)).code,'AGENT_SCOPE');
  assert.equal((await tool(c,'proposal_validate',{deckId:doc.id,readSet:[],ops:[{type:'setGeometry',slideId:p1.id,objectId:p2.elements[0].id,geometry:{x:100}}]},true)).code,'AGENT_SCOPE');
  const object=await tool(c,'object_get',{deckId:doc.id,slideId:p1.id,objectId:p1.elements[0].id}),ops:Operation[]=[{type:'setText',slideId:p2.id,objectId:p2.elements[0].id,text:'越权页'}];
  assert.equal((await tool(c,'proposal_validate',{deckId:doc.id,readSet:dependenciesFor(doc,ops),ops},true)).code,'AGENT_SCOPE');assert.equal((await tool(c,'proposal_create',{deckId:doc.id,title:'越权页',idempotencyKey:'scope_'+unique(),readSet:dependenciesFor(doc,ops),ops},true)).code,'AGENT_SCOPE');
  const copiedImage:Operation[]=[{type:'addElement',slideId:p1.id,element:makeElement({id:'forbidden_picture',type:'image',assetId:privatePageAsset})}];
  assert.equal((await tool(c,'proposal_validate',{deckId:doc.id,readSet:dependenciesFor(doc,copiedImage),ops:copiedImage},true)).code,'FORBIDDEN');
  assert.equal((await tool(c,'proposal_create',{deckId:doc.id,title:'引用未授权页面图片',idempotencyKey:'scope_image_'+unique(),readSet:dependenciesFor(doc,copiedImage),ops:copiedImage},true)).code,'FORBIDDEN');
  const page2Credential=(await request(owner,`/api/decks/${doc.id}/agents`,{name:'第二页预览',slideIds:[p2.id]})).body;agentIds.push(page2Credential.id);await request(editor,`/api/decks/${doc.id}/agents/${page2Credential.id}/revoke`,{},403);const page2Client=await client(page2Credential.token);
  const preview=await page2Client.callTool({name:'slide_preview',arguments:{deckId:doc.id,slideId:p2.id}}),image=(preview.content as {type:string;data?:string}[]).find(x=>x.type==='image')!;
  const actual=await fetch(`${base}/api/decks/${doc.id}/slides/${p2.id}/preview`,{headers:{Cookie:owner.cookie}});assert.deepEqual(Buffer.from(image.data!,'base64'),Buffer.from(await actual.arrayBuffer()));
  const allowed=[{type:'setText',slideId:p1.id,objectId:p1.elements[0].id,text:'授权页面修改'}];const proposal=await tool(c,'proposal_create',{deckId:doc.id,title:'范围内修改',idempotencyKey:'scope_ok_'+unique(),readSet:[object.textDependency],ops:allowed});
  await request(owner,`/api/proposals/${proposal.proposalId}/apply`,{idempotencyKey:'approve_scoped_'+unique()});doc=(await request(owner,`/api/decks/${doc.id}`)).body;
  const record=(await request(owner,`/api/decks/${doc.id}/versions`)).body.versions[0];assert.equal(record.sourceActor.id,credential.id);assert.equal(record.actor.id,owner.user.id);
  await request(owner,`/api/decks/${doc.id}/agents/${credential.id}/revoke`,{});await assert.rejects(()=>c.callTool({name:'presentation_inspect',arguments:{deckId:doc.id}}));
});
test('Agent 撤销与创建者降权后，旧提案的人工批准也会重新检查权限',async()=>{
  const a=(await request(editor,`/api/decks/${doc.id}/agents`,{name:'待撤销Agent',slideIds:null})).body;agentIds.push(a.id);const c=await client(a.token),p=doc.slides[0],obj=await tool(c,'object_get',{deckId:doc.id,slideId:p.id,objectId:p.elements[0].id});
  const proposal=await tool(c,'proposal_create',{deckId:doc.id,title:'撤销前候选',idempotencyKey:'revoke_'+unique(),readSet:[obj.textDependency],ops:[{type:'setText',slideId:p.id,objectId:p.elements[0].id,text:'不能应用的撤销候选'}]});
  await request(owner,`/api/decks/${doc.id}/agents/${a.id}/revoke`,{});assert.equal((await request(owner,`/api/proposals/${proposal.proposalId}/apply`,{idempotencyKey:'denied_revoke_'+unique()},403)).body.code,'AGENT_REVOKED');
  const b=(await request(editor,`/api/decks/${doc.id}/agents`,{name:'创建者即将降权',slideIds:null})).body;agentIds.push(b.id);const d=await client(b.token),current=await tool(d,'object_get',{deckId:doc.id,slideId:p.id,objectId:p.elements[0].id});const second=await tool(d,'proposal_create',{deckId:doc.id,title:'降权前候选',idempotencyKey:'demote_'+unique(),readSet:[current.textDependency],ops:[{type:'setText',slideId:p.id,objectId:p.elements[0].id,text:'不能应用的降权候选'}]});
  await request(owner,`/api/decks/${doc.id}/members/${editor.user.id}`,{role:'viewer'});assert.equal((await request(owner,`/api/proposals/${second.proposalId}/apply`,{idempotencyKey:'denied_demote_'+unique()},403)).body.code,'FORBIDDEN');assert.equal((await request(owner,`/api/decks/${doc.id}`)).body.slides[0].elements[0].text,'授权页面修改');await request(owner,`/api/decks/${doc.id}/members/${editor.user.id}`,{role:null});
});
test('当前文稿订阅隔离正式稿和实时草稿，切换或重连补齐最新稿，目录与权限通知全局可见', async () => {
  const watcher = await account('订阅测试');
  await join(owner, watcher, team, 'viewer');
  let a = await add(owner, team, '文稿 A');
  const b = await add(owner, team, '文稿 B');
  const visible = await socket(watcher, true), legacy = await socket(watcher, false, false);
  assert.equal(visible.ws.extensions, 'permessage-deflate');
  assert.match(visible.negotiated, /\bserver_no_context_takeover\b/);
  assert.match(visible.negotiated, /\bclient_no_context_takeover\b/);
  assert.equal(legacy.negotiated, '');
  assert.equal(visible.messages[0].eventScope, 'active-deck');
  assert.equal(legacy.messages[0].eventScope, undefined);
  visible.ws.send(JSON.stringify({kind:'presence', deckId:b.id, revision:b.revision}));
  await until(() => visible.messages.some(m => m.kind === 'subscription.ready' && m.deckId === b.id));
  assert.equal(visible.messages.find(m => m.kind === 'subscription.ready').data.deck, undefined);
  const staleRevision = a.revision;
  a = (await post(owner, a, [{type:'renameDeck', title:'新标题 A'}])).deck;
  const credentials = (await request(owner, `/api/decks/${a.id}/agents`, {name:'订阅测试', slideIds:null})).body;
  agentIds.push(credentials.id);
  const c = await client(credentials.token);
  const draft = await tool(c, 'draft_begin', {deckId:a.id, title:'只发给 A', idempotencyKey:unique()});
  const update = async (text:string) => {
    const p = (await request(owner, `/api/proposals/${draft.draftId}`)).body;
    const slide = a.slides[0], ops:Operation[] = [{type:'setText', slideId:slide.id, objectId:slide.elements[0].id, text}];
    return tool(c, 'draft_update', {deckId:a.id, draftId:p.id, expectedVersion:p.version, idempotencyKey:unique(), label:text, ops, readSet:dependenciesFor(p.draft, ops)});
  };
  await update('第一组');
  await until(() => legacy.messages.some(m => m.kind === 'proposal.progress' && m.deckId === a.id));
  assert.ok(!visible.messages.some(m => m.deckId === a.id && (m.kind === 'operation.committed' || m.kind.startsWith('proposal.'))));
  const created = await add(owner, team, '新文稿');
  await until(() => visible.messages.some(m => m.kind === 'deck.created' && m.deckId === created.id));
  visible.ws.send(JSON.stringify({kind:'presence', deckId:a.id, revision:staleRevision}));
  await until(() => visible.messages.some(m => m.kind === 'subscription.ready' && m.deckId === a.id));
  assert.deepEqual(visible.messages.find(m => m.kind === 'subscription.ready' && m.deckId === a.id).data.deck, a);
  await update('第二组');
  await until(() => visible.messages.some(m => m.kind === 'proposal.progress' && m.data.proposal.draft.slides[0].elements[0].text === '第二组'));
  visible.ws.close();
  const again = await socket(watcher, true);
  again.ws.send(JSON.stringify({kind:'presence', deckId:a.id, revision:staleRevision}));
  await until(() => again.messages.some(m => m.kind === 'subscription.ready' && m.data.deck?.revision === a.revision));
  await request(owner, `/api/workspaces/${team}/members/${watcher.user.id}`, {role:null});
  await until(() => [a.id,b.id].every(id => again.messages.some(m => m.kind === 'access.revoked' && m.deckId === id)));
});
test('实时事件和在线成员按权限隔离，移除成员后只发送失权通知，后续正文不再推送',async()=>{
  const v=await socket(viewer),e=await socket(editor);v.ws.send(JSON.stringify({kind:'presence',deckId:doc.id}));e.ws.send(JSON.stringify({kind:'presence',deckId:doc.id}));await until(()=>v.messages.some(m=>m.kind==='presence.changed'&&m.data.members.some((u:any)=>u.id===editor.user.id)));
  privateDoc=(await post(owner,privateDoc,[{type:'renameDeck',title:'私人文稿新名称'}])).deck;const marker=await post(owner,doc,[{type:'renameDeck',title:'可见事件标记'}]);doc=marker.deck;await until(()=>v.messages.some(m=>m.kind==='operation.committed'&&m.data.operationId===marker.operation.id));assert.ok(!v.messages.some(m=>m.deckId===privateDoc.id));
  await request(owner,`/api/workspaces/${team}/members/${viewer.user.id}`,{role:null});await until(()=>v.messages.some(m=>m.kind==='access.revoked'&&m.deckId===doc.id));assert.ok(!v.messages.find(m=>m.kind==='access.revoked').data.deck);await request(viewer,`/api/decks/${doc.id}`,undefined,403);
  const hidden=await post(owner,doc,[{type:'renameDeck',title:'失权后不可见内容'}]);doc=hidden.deck;const own=await post(viewer,viewerPrivate,[{type:'renameDeck',title:'自己的可见标记'}]);viewerPrivate=own.deck;await until(()=>v.messages.some(m=>m.kind==='operation.committed'&&m.data.operationId===own.operation.id));assert.ok(!v.messages.some(m=>m.data?.operationId===hidden.operation.id));
});
test('注销撤销实际会话，其他独立会话仍有效；会话 Cookie 不作为普通前端凭证返回',async()=>{
  const own=await login(owner),other=await login(owner),s=await socket(own);await request(own,'/api/auth/logout',{});await request(own,'/api/decks',undefined,401);assert.equal((await request(other,'/api/auth/session')).body.user.id,owner.user.id);
  s.ws.send(JSON.stringify({kind:'presence',deckId:doc.id}));await new Promise<void>((resolve,reject)=>{if(s.ws.readyState>=2){resolve();return}const timer=setTimeout(()=>reject(new Error('Revoked session socket stayed open')),10000);s.ws.once('close',()=>{clearTimeout(timer);resolve()})});
  const signed=await request(null,'/api/auth/login',{username:owner.user.username,password:owner.password});const cookie=signed.response.headers.get('set-cookie')!;assert.ok(cookie.includes('HttpOnly'));assert.ok(cookie.includes('SameSite=Strict'));assert.ok(!('token' in signed.body));
});
