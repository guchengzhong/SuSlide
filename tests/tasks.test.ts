import { apiBase as base } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createChart, createTable, dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import { pool } from '../apps/api/src/store.ts';
type User={cookie:string;id:string;workspaceId:string};
const users:User[]=[],ids:string[]=[],clients:Client[]=[];let owner:User,editor:User,peer:User,viewer:User,outsider:User;
const uid=()=>randomUUID().replaceAll('-','');
async function request(user:User|null,path:string,data?:unknown,status=200){const r=await fetch(base+path,{method:data===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(user?{Cookie:user.cookie}:{})},body:data===undefined?undefined:JSON.stringify(data)}),body=await r.json();assert.equal(r.status,status,body.message??'Unexpected response');return {body,r}}
async function account(name:string){const {body,r}=await request(null,'/api/auth/register',{username:'task_'+uid().slice(0,16),name,password:'Test-'+uid()}),u={cookie:r.headers.get('set-cookie')!.split(';')[0],id:body.user.id,workspaceId:body.user.defaultWorkspaceId};users.push(u);return u}
before(async()=>{owner=await account('任务所有者');editor=await account('任务编辑者');peer=await account('另一编辑者');viewer=await account('任务查看者');outsider=await account('外部成员');for(const [u,role] of [[editor,'editor'],[peer,'editor'],[viewer,'viewer']] as const){const i=(await request(owner,`/api/workspaces/${owner.workspaceId}/invites`,{role})).body;await request(u,'/api/invites/accept',{token:i.token})}});
after(async()=>{for(const c of clients)await c.close().catch(()=>{});for(const t of ['events','proposals','operations'])await pool.query(`DELETE FROM ${t} WHERE deck_id=ANY($1::text[])`,[ids]);await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])',[ids]);await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])',[users.map(u=>u.workspaceId)]);await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[users.map(u=>u.id)]);await pool.end()});
async function apply(d:Deck,ops:Operation[]){return (await request(owner,`/api/decks/${d.id}/operations`,{idempotencyKey:'op_'+uid(),readSet:dependenciesFor(d,ops),ops})).body.deck as Deck}
async function fixture(){let d=(await request(owner,'/api/decks',{title:'网页任务边界验收'})).body as Deck;ids.push(d.id);let n=0;return apply(d,[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'target_'+d.id,type:'text',name:'所选标题',text:'标题原稿'})},{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'other_'+d.id,type:'text',name:'保留对象',text:'其他对象保留'})},{type:'addElement',slideId:d.slides[0].id,element:createTable('table_'+d.id,2,2,()=>`cell_${uid()}_${++n}`)},{type:'addElement',slideId:d.slides[0].id,element:createChart('chart_'+d.id,'bar',()=>`series_${uid()}`)},{type:'addSlide',slideId:'second_'+d.id,name:'未授权页',elements:[]}])}
async function credential(d:Deck,u=owner,objectIds:string[]|null=null,taskId='fixture_'+uid()){const a=(await request(u,`/api/decks/${d.id}/agents`,{name:'任务权限测试',slideIds:[d.slides[0].id]})).body;await pool.query('UPDATE agent_credentials SET object_ids=$2,task_id=$3 WHERE id=$1',[a.id,objectIds?JSON.stringify(objectIds):null,taskId]);return a}
async function client(token:string){const c=new Client({name:'task-access-test',version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));clients.push(c);return c}
async function tool(c:Client,name:string,args:Record<string,unknown>,denied=false){const r=await c.callTool({name,arguments:args});assert.equal(Boolean(r.isError),denied);return JSON.parse((r.content as {type:string;text?:string}[]).find(x=>x.type==='text')!.text!)}
async function seedTask(d:Deck,u=editor,status='queued',key='fixture_'+uid(),scope={kind:'pages',slideIds:[d.slides[0].id]},prompt='可控任务记录'){
  const id='task_'+uid(),a=await credential(d,u,null,id),now=new Date().toISOString(),hash=createHash('sha256').update(JSON.stringify({prompt,scope})).digest('hex'),record={id,deckId:d.id,agentId:a.id,actor:{id:u.id,name:'任务记录作者',role:'editor'},requestKey:key,prompt,scope,targets:[d.slides[0].name],status,version:1,model:'process fixture',createdAt:now,updatedAt:now};
  await pool.query('INSERT INTO agent_tasks(id,deck_id,agent_id,created_by,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,d.id,a.id,u.id,key,hash,record]);return {id,credential:a,record,key,scope,prompt};
}
test('所选对象范围允许读取页上下文，但正文/样式/数据写入不能越界或扩大到整页操作',async()=>{
  const d=await fixture(),s=d.slides[0],selected=[s.elements[0].id,s.elements[2].id,s.elements[3].id],a=await credential(d,owner,selected),c=await client(a.token),inspect=await tool(c,'presentation_inspect',{deckId:d.id});assert.ok(inspect.objects.some((e:any)=>e.objectId===s.elements[1].id));assert.equal(inspect.slides.length,1);
  const allowed:Operation[]=[{type:'setText',slideId:s.id,objectId:selected[0],text:'所选标题候选'},{type:'setTableCell',slideId:s.id,objectId:selected[1],cellId:s.elements[2].table!.rows[0].cells[0].id,text:'选定格'},{type:'setChartSeries',slideId:s.id,objectId:selected[2],seriesId:s.elements[3].chart!.series[0].id,name:'选定系列'}];await tool(c,'proposal_validate',{deckId:d.id,readSet:dependenciesFor(d,allowed),ops:allowed});
  const attempts:Operation[][]=[[{type:'setText',slideId:s.id,objectId:s.elements[1].id,text:'越界'}],[{type:'deleteElement',slideId:s.id,objectId:selected[0]}],[{type:'addElement',slideId:s.id,element:makeElement({id:'new_target',type:'text'})}],[{type:'setNotes',slideId:s.id,notes:'越界备注'}],[{type:'setObjectState',slideId:s.id,objectId:selected[0],state:{locked:false}}],[{type:'renameDeck',title:'越界整稿'}],[...allowed,{type:'setText',slideId:s.id,objectId:s.elements[1].id,text:'混入越界'}]];
  for(const ops of attempts){assert.equal((await tool(c,'proposal_validate',{deckId:d.id,readSet:dependenciesFor(d,ops),ops},true)).code,'AGENT_OBJECT_SCOPE');await tool(c,'proposal_create',{deckId:d.id,title:'不得提交',idempotencyKey:'scope_'+uid(),readSet:dependenciesFor(d,ops),ops},true)}
  const forged=[{type:'setText',slideId:d.slides[1].id,objectId:selected[0],text:'伪造页号'}];assert.equal((await tool(c,'proposal_validate',{deckId:d.id,readSet:[{targetId:selected[0],field:'text',version:s.elements[0].fieldVersions.text}],ops:forged},true)).code,'AGENT_SCOPE');assert.deepEqual((await request(owner,`/api/decks/${d.id}`)).body,d);assert.equal((await request(owner,`/api/decks/${d.id}/proposals`)).body.proposals.length,0);
});
test('多用户交错批准表格批量修改后，独立文字不阻塞位置撤销，实际行高变化仍受保护', async () => {
  for (const scope of ['page', 'object']) {
    let deck = await fixture();
    const slide = deck.slides[0], table = slide.elements.find(e => e.type === 'table')!;
    const cells = table.table!.rows.flatMap(row => row.cells), loc = { slideId: slide.id, objectId: table.id };
    const a = await credential(deck, editor, scope === 'object' ? [table.id] : null), c = await client(a.token);
    const edit = async (user: User, ops: Operation[]) => {
      const batch = { idempotencyKey: uid(), ops, readSet: dependenciesFor(deck, ops) };
      const first = (await request(user, `/api/decks/${deck.id}/operations`, batch)).body;
      const duplicate = (await request(user, `/api/decks/${deck.id}/operations`, batch)).body;
      assert.equal(duplicate.operation.id, first.operation.id); assert.equal(duplicate.deck.revision, first.deck.revision);
      deck = first.deck; return first.operation.id as string;
    };
    const undo = async (id: string) => {
      const key = { idempotencyKey: uid() }, route = `/api/decks/${deck.id}/undo/${id}`;
      const first = (await request(owner, route, key)).body, duplicate = (await request(owner, route, key)).body;
      assert.equal(duplicate.operation.id, first.operation.id); assert.equal(duplicate.deck.revision, first.deck.revision);
      deck = first.deck; return first.operation.id as string;
    };
    const move = (x: number): Operation[] => [{ type: 'setGeometry', ...loc, geometry: { x } }];
    const read = () => deck.slides[0].elements.find(e => e.id === table.id)!;
    const short: Operation = { type: 'setTableCells', ...loc, cells: cells.map((cell, i) => ({ cellId: cell.id, text: String(i) })) };
    const proposal = await tool(c, 'proposal_create', { deckId: deck.id, title: '填入四个格子', idempotencyKey: uid(), readSet: dependenciesFor(deck, [short]), ops: [short] });
    const first = await edit(owner, move(80)), second = await edit(owner, move(100));
    await undo(second);
    const oldGeometry = read().fieldVersions.geometry, decision = { idempotencyKey: uid() };
    const approved = (await request(peer, `/api/proposals/${proposal.proposalId}/apply`, decision)).body;
    deck = approved.deck;
    assert.equal((await request(peer, `/api/proposals/${proposal.proposalId}/apply`, decision)).body.deck.revision, deck.revision);
    assert.equal(read().fieldVersions.geometry, oldGeometry, '短文本没有改变表格显示尺寸');
    const restored = await undo(first);
    assert.equal(read().geometry.x, table.geometry.x);
    assert.deepEqual(read().table!.rows.flatMap(r => r.cells.map(v => v.text)), ['0','1','2','3']);
    await undo(restored); assert.equal(read().geometry.x, 80);
    const beforeGrowth = read().fieldVersions.geometry;
    await edit(peer, [{ type: 'setTableCell', ...loc, cellId: cells[0].id, text: 'A\n'.repeat(15) }]);
    assert.ok(read().fieldVersions.geometry > beforeGrowth);
    await edit(peer, [{ type: 'setTableCell', ...loc, cellId: cells[0].id, text: '0' }]);
    const response = await request(owner, `/api/decks/${deck.id}/undo/${first}`, { idempotencyKey: uid() }, 409);
    assert.equal(response.body.code, 'UNDO_CONFLICT');
  }
});
test('选择命令规划遵守对象任务范围，组合扩展和联动删除不能扩大写入授权',async()=>{
  let d=await fixture();const s=d.slides[0],target=s.elements[0].id,other=s.elements[1].id,a=await credential(d,owner,[target]),c=await client(a.token);
  const plan=await tool(c,'selection_plan',{deckId:d.id,slideId:s.id,objectIds:[target],command:{type:'move',dx:20,dy:10}});
  assert.ok(plan.ops.every((op:Operation)=>'objectId' in op&&op.objectId===target));
  assert.deepEqual((await request(owner,`/api/decks/${d.id}`)).body,d);
  for(const [objectIds,command] of [[[other],{type:'move',dx:20,dy:10}],[[target],{type:'delete'}],[[target],{type:'layer',direction:'front'}]] as const){
    assert.equal((await tool(c,'selection_plan',{deckId:d.id,slideId:s.id,objectIds,command},true)).code,'AGENT_OBJECT_SCOPE');
  }
  d=await apply(d,[{type:'groupElements',slideId:s.id,groupId:'scope_group',name:'跨对象授权的组合',objectIds:[target,other]}]);
  assert.equal((await tool(c,'selection_plan',{deckId:d.id,slideId:s.id,objectIds:[target],command:{type:'move',dx:20,dy:10}},true)).code,'AGENT_OBJECT_SCOPE');
  assert.equal((await tool(c,'selection_plan',{deckId:d.id,slideId:d.slides[1].id,objectIds:[target],command:{type:'move',dx:20,dy:10}},true)).code,'AGENT_SCOPE');
  assert.deepEqual((await request(owner,`/api/decks/${d.id}`)).body,d);
});
test('任务最多三份提案，重试不耗名额；执行凭证结束后不能调用，人工仍可审阅且遵守撤销/权限',async()=>{
  let d=await fixture();const s=d.slides[0],a=await credential(d,owner,[s.elements[0].id]),c=await client(a.token),ops:Operation[]=[{type:'setText',slideId:s.id,objectId:s.elements[0].id,text:'网页任务候选'}],readSet=dependenciesFor(d,ops),key='proposal_'+uid(),args={deckId:d.id,title:'任务候选',idempotencyKey:key,readSet,ops};
  const p=await tool(c,'proposal_create',args);assert.equal((await tool(c,'proposal_create',args)).proposalId,p.proposalId);for(let i=0;i<2;i++)await tool(c,'proposal_create',{...args,idempotencyKey:'more_'+uid()});assert.equal((await tool(c,'proposal_create',{...args,idempotencyKey:'over_'+uid()},true)).code,'TASK_PROPOSAL_LIMIT');assert.equal((await tool(c,'proposal_create',args)).proposalId,p.proposalId);
  await pool.query('UPDATE agent_credentials SET execution_active=false WHERE id=$1',[a.id]);await assert.rejects(()=>c.callTool({name:'presentation_inspect',arguments:{deckId:d.id}}));
  d=await apply(d,[{type:'setText',slideId:s.id,objectId:s.elements[1].id,text:'人工保留的并发内容'}]);const committed=(await request(owner,`/api/proposals/${p.proposalId}/apply`,{idempotencyKey:'human_'+uid()})).body;assert.equal(committed.deck.slides[0].elements[0].text,'网页任务候选');assert.equal(committed.deck.slides[0].elements[1].text,'人工保留的并发内容');
  const pending=(await request(owner,`/api/decks/${d.id}/proposals`)).body.proposals.find((q:any)=>q.status==='pending');await request(owner,`/api/decks/${d.id}/agents/${a.id}/revoke`,{});assert.equal((await request(owner,`/api/proposals/${pending.id}/apply`,{idempotencyKey:'revoked_'+uid()},403)).body.code,'AGENT_REVOKED');
  const b=await credential(committed.deck,editor,[s.elements[0].id]),other=await client(b.token),newOps:Operation[]=[{type:'setText',slideId:s.id,objectId:s.elements[0].id,text:'降权候选'}],q=await tool(other,'proposal_create',{deckId:d.id,title:'降权候选',idempotencyKey:'demotion_'+uid(),readSet:dependenciesFor(committed.deck,newOps),ops:newOps});await pool.query('UPDATE agent_credentials SET execution_active=false WHERE id=$1',[b.id]);await request(owner,`/api/decks/${d.id}/members/${editor.id}`,{role:'viewer'});await request(owner,`/api/proposals/${q.proposalId}/apply`,{idempotencyKey:'deny_'+uid()},403);await request(owner,`/api/decks/${d.id}/members/${editor.id}`,{role:null});
});
test('任务读写和停止按文稿/作者授权，停止幂等且不改正文，不返回执行凭证或本地日志',async()=>{
  const d=await fixture(),t=await seedTask(d);await request(null,`/api/decks/${d.id}/tasks`,undefined,401);await request(outsider,`/api/decks/${d.id}/tasks`,undefined,403);const list=(await request(viewer,`/api/decks/${d.id}/tasks`)).body.tasks;assert.equal(list[0].canStop,false);assert.ok(!JSON.stringify(list).includes(t.credential.token));assert.ok(!Object.hasOwn(list[0],'runner_pid'));assert.ok(!Object.hasOwn(list[0],'token_hash'));assert.equal((await request(editor,`/api/decks/${d.id}/tasks/${t.id}`)).body.canStop,true);
  for(const u of [viewer,peer])await request(u,`/api/decks/${d.id}/tasks/${t.id}/stop`,{},403);await request(viewer,`/api/decks/${d.id}/tasks`,{idempotencyKey:'denied_'+uid(),prompt:'不能执行',scope:t.scope},403);
  const stopped=(await request(owner,`/api/decks/${d.id}/tasks/${t.id}/stop`,{})).body;assert.equal(stopped.status,'cancelled');assert.equal(stopped.canStop,false);assert.equal((await request(owner,`/api/decks/${d.id}/tasks/${t.id}/stop`,{})).body.version,stopped.version);assert.equal((await pool.query('SELECT execution_active FROM agent_credentials WHERE id=$1',[t.credential.id])).rows[0].execution_active,false);assert.deepEqual((await request(owner,`/api/decks/${d.id}`)).body,d);
});
test('未确认任务提交可幂等找回；描述/范围变更拒绝复用编号，失效范围及队列上限不会启动模型',async()=>{
  let d=await fixture();const scope={kind:'pages',slideIds:[d.slides[1].id]},t=await seedTask(d,editor,'completed','retry_'+uid(),scope);d=await apply(d,[{type:'deleteSlide',slideId:d.slides[1].id}]);const body={idempotencyKey:t.key,prompt:t.prompt,scope:t.scope};const [a,b]=await Promise.all([request(editor,`/api/decks/${d.id}/tasks`,body),request(editor,`/api/decks/${d.id}/tasks`,body)]);assert.equal(a.body.id,t.id);assert.equal(b.body.id,t.id);await request(editor,`/api/decks/${d.id}/tasks`,{...body,prompt:'另一个要求'},409);
  await request(editor,`/api/decks/${d.id}/tasks`,{...body,idempotencyKey:'deleted_'+uid()},410);await request(editor,`/api/decks/${d.id}/tasks`,{idempotencyKey:'missing_'+uid(),prompt:'无目标',scope:{kind:'objects',slideId:d.slides[0].id,objectIds:['missing_object']}},410);
  for(let i=0;i<3;i++)await seedTask(d,editor);await request(editor,`/api/decks/${d.id}/tasks`,{idempotencyKey:'full_'+uid(),prompt:'应排队拒绝',scope:{kind:'deck'}},429);assert.equal((await request(owner,`/api/decks/${d.id}/tasks`)).body.tasks.length,4);
});

test('最近 30 项任务的提案分组、顺序和停止权限与单项详情一致', async () => {
  const deck = await fixture();
  const route = `/api/decks/${deck.id}/tasks`;
  assert.deepEqual((await request(viewer, route)).body.tasks, []);
  const tasks = [];
  for (let i = 0; i < 31; i++) tasks.push(await seedTask(deck, editor, i === 30 ? 'running' : 'completed'));

  const latest = tasks[30];
  const proposalIds = ['a', 'b', 'c'].map(suffix => `${latest.id}_${suffix}`);
  for (const id of [...proposalIds].reverse()) {
    await pool.query(`INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record,created_at)
      VALUES($1,$2,$3,$1,'fixture',$4,'2026-01-01T00:00:00Z')`, [id,deck.id,latest.credential.id,{id}]);
  }

  for (const user of [editor, owner, peer, viewer]) {
    const { tasks: list } = (await request(user, route)).body;
    assert.deepEqual(list.map((t: {id:string}) => t.id), tasks.slice(1).reverse().map(t => t.id));
    assert.deepEqual(list[0].proposalIds, proposalIds);
    assert.equal(list[0].canStop, user === owner || user === editor);
    assert.deepEqual(list[1].proposalIds, []);
    assert.equal(list[1].canStop, false);
    assert.deepEqual((await request(user, route + '/' + latest.id)).body, list[0]);
  }
  await request(outsider, route, undefined, 403);
});
