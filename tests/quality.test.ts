import { stopTestServer } from './stop-test-server.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, defaultStyle, createChart, makeElement, qualityContent, type Deck, type Operation } from '@suslide/document';
import type { QualityReport } from '../apps/api/src/quality.ts';

const uid=()=>randomUUID().replaceAll('-',''),database='suslide_quality_'+uid(),root=fs.mkdtempSync(path.join(tmpdir(), 'mappt-quality-')),admin=new pg.Client({connectionString:process.env.DATABASE_URL});
let db:pg.Client,server:ChildProcess,base:string;
type User={id:string;cookie:string;workspaceId:string};let owner:User,outsider:User,viewer:User;
const clients:Client[]=[],taskIds:string[]=[];
async function until(check:()=>Promise<boolean>,message:string){const end=Date.now()+20000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,50))}throw Error(message)}
async function request(user:User|null,route:string,body?:unknown,status=200){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(user?{Cookie:user.cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return {data,r}}
async function account():Promise<User>{const {data,r}=await request(null,'/api/auth/register',{username:'quality_'+uid().slice(0,12),name:'Quality test',password:'Test-'+uid()});return {id:data.user.id,cookie:r.headers.get('set-cookie')!.split(';')[0],workspaceId:data.user.defaultWorkspaceId}}
before(async()=>{
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);const url=new URL(process.env.DATABASE_URL!);url.pathname='/'+database;db=new pg.Client({connectionString:url.toString()});
  await db.connect();
  const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=(socket.address() as net.AddressInfo).port;await new Promise<void>(r=>socket.close(()=>r()));base='http://127.0.0.1:'+port;
  fs.writeFileSync(path.join(root,'auth.json'),'{}',{mode:0o600});fs.writeFileSync(path.join(root,'config.toml'),'model="fixture-model"\n');const log=fs.openSync(path.join(root,'server.log'),'a',0o600);
  server=spawn(process.execPath,['--import','tsx','apps/api/src/index.ts'],{env:{...process.env,DATABASE_URL:url.toString(),API_PORT:String(port),SUSLIDE_CODEX_BIN:path.resolve('tests/fixtures/codex-quality.mjs'),SUSLIDE_CODEX_PROFILE_DIR:root},stdio:['ignore',log,log]});fs.closeSync(log);
  await until(async()=>{if(server.exitCode!==null)throw Error('Isolated quality API exited: '+root);try{return(await fetch(base+'/health')).ok}catch{return false}},'API not ready');
  owner=await account();outsider=await account();viewer=await account();const invite=(await request(owner,`/api/workspaces/${owner.workspaceId}/invites`,{role:'viewer'})).data;await request(viewer,'/api/invites/accept',{token:invite.token});
});
after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await stopTestServer(server);
  await db?.end();
  try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); }
  for (const id of taskIds) fs.rmSync(path.resolve('.local/codex-tasks', id), { recursive: true, force: true });
});
async function edit(d:Deck,ops:Operation[]){return(await request(owner,`/api/decks/${d.id}/operations`,{idempotencyKey:'edit_'+uid(),ops,readSet:dependenciesFor(d,ops)})).data}
async function fixture(){const d:Deck=(await request(owner,'/api/decks',{title:'Quality fixture'})).data;return(await edit(d,[{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'title_'+uid(),name:'标题',type:'text',text:'完整标题',geometry:{x:100,y:80,width:900,height:100,rotation:0},style:{...defaultStyle,fontSizePt:16}})},{type:'addElement',slideId:d.slides[0].id,element:makeElement({id:'body_'+uid(),name:'正文',type:'text',text:'保留内容\n保留数值120\n完整资料',geometry:{x:100,y:300,width:900,height:20,rotation:0}})}])).deck as Deck}
async function diagnose(d:Deck,user=owner):Promise<QualityReport>{return(await request(user,`/api/decks/${d.id}/quality/diagnose`,{profile:'business'})).data}
async function agent(d:Deck,slideIds:string[]|null=null){const a=(await request(owner,`/api/decks/${d.id}/agents`,{name:'Quality agent',slideIds})).data,c=new Client({name:'quality-test',version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+a.token}}}));clients.push(c);return {c,a}}
async function tool(c:Client,name:string,args:Record<string,unknown>,error=false){const r=await c.callTool({name,arguments:args});assert.equal(Boolean(r.isError),error,JSON.stringify(r));return JSON.parse((r.content as any[]).find(v=>v.type==='text').text)}
async function terminal(d:Deck,id:string){let value:any;await until(async()=>{value=(await request(owner,`/api/decks/${d.id}/tasks/${id}`)).data;return !['queued','running'].includes(value.status)},'Worker did not finish');return value}
test('正式稿诊断只读、结果可定位，读者可诊断但外部账号不能读取报告或固定预览',async()=>{
  const d=await fixture(),report=await diagnose(d,viewer);assert.ok(report.analysis.issues.some(i=>i.kind==='text-overflow'));assert.deepEqual((await request(owner,`/api/decks/${d.id}`)).data,d);
  await request(outsider,`/api/decks/${d.id}/quality/${report.id}`,undefined,403);
  const denied=await fetch(`${base}/api/decks/${d.id}/quality/${report.id}/preview/${d.slides[0].id}`,{headers:{Cookie:outsider.cookie}});assert.equal(denied.status,403);
  await request(viewer,`/api/decks/${d.id}/quality/repair`,{reportId:report.id,issueIds:report.analysis.issues.filter(i=>i.repairable).map(i=>i.id),idempotencyKey:'viewer'},403);
  await db.query("UPDATE quality_reports SET record=jsonb_set(jsonb_set(record,'{analysis,engine}','\"previous\"'),'{analysis,counts,errors}','999') WHERE id=$1",[report.id]);
  const comparison=(await request(owner,`/api/decks/${d.id}/quality/${report.id}/compare`)).data;assert.equal(comparison.baselineReevaluated,true);assert.notEqual(comparison.before.errors,999);assert.equal(comparison.resolved.length,0);
  await request(owner,`/api/decks/${d.id}/quality/repair`,{reportId:report.id,issueIds:[report.analysis.issues.find(i=>i.repairable)!.id],idempotencyKey:'old_engine'},409);
});
test('网页修复任务按选中对象执行，逐组预览、固定前后图、一次应用和一次撤销',async()=>{
  const d=await fixture(),report=await diagnose(d),issueIds=report.analysis.issues.filter(i=>['small-text','text-overflow'].includes(i.kind)).map(i=>i.id),body={reportId:report.id,issueIds,idempotencyKey:'quality_'+uid()};
  const t=(await request(owner,`/api/decks/${d.id}/quality/repair`,body)).data;taskIds.push(t.id);assert.equal((await request(owner,`/api/decks/${d.id}/quality/repair`,body)).data.id,t.id);assert.ok(t.scope.objectIds.length===2);
  const done=await terminal(d,t.id);assert.equal(done.status,'completed',JSON.stringify(done));const p=(await request(owner,`/api/proposals/${done.proposalIds[0]}`)).data;
  assert.equal(p.status,'pending');assert.ok(p.stream.groups>=2);assert.equal(qualityContent(p.draft),qualityContent(d));
  const compared=(await request(owner,`/api/decks/${d.id}/quality/${report.id}/compare?proposalId=${p.id}`)).data;assert.equal(compared.contentPreserved,true);assert.ok(compared.resolved.length>=2);assert.equal(compared.introduced.length,0);
  const preview=async(id:string)=>{const r=await fetch(`${base}/api/decks/${d.id}/quality/${id}/preview/${d.slides[0].id}`,{headers:{Cookie:owner.cookie}});assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer())};
  const before=await preview(report.id),after=await preview(compared.afterReportId);assert.notDeepEqual(before,after);
  const applied=(await request(owner,`/api/proposals/${p.id}/apply`,{idempotencyKey:'apply_'+uid(),expectedVersion:p.version})).data;
  assert.equal(applied.deck.revision,d.revision+1);assert.deepEqual(await preview(report.id),before);assert.deepEqual(await preview(compared.afterReportId),after);
  const undo=(await request(owner,`/api/decks/${d.id}/undo/${applied.proposal.operationId}`,{idempotencyKey:'undo_'+uid()})).data.deck;assert.equal(undo.slides[0].elements[0].style.fontSizePt,16);assert.equal(undo.slides[0].elements[1].geometry.height,20);
});
test('过期报告拒绝新修复请求；正在排队的修复在正式稿变化后明确失败',async()=>{
  let d=await fixture();const report=await diagnose(d);d=(await edit(d,[{type:'setText',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,text:'人工更新'}])).deck;
  await request(owner,`/api/decks/${d.id}/quality/repair`,{reportId:report.id,issueIds:[report.analysis.issues.find(i=>i.repairable)!.id],idempotencyKey:'stale_'+uid()},409);
  const blocker=(await request(owner,`/api/decks/${d.id}/tasks`,{prompt:'FIXTURE_MODE=hang',scope:{kind:'deck'},idempotencyKey:'block_'+uid()})).data;taskIds.push(blocker.id);
  await until(async()=>(await request(owner,`/api/decks/${d.id}/tasks/${blocker.id}`)).data.status==='running','Blocker not running');
  const fresh=await diagnose(d),t=(await request(owner,`/api/decks/${d.id}/quality/repair`,{reportId:fresh.id,issueIds:[fresh.analysis.issues.find(i=>i.repairable)!.id],idempotencyKey:'queued_'+uid()})).data;taskIds.push(t.id);
  d=(await edit(d,[{type:'setText',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,text:'再次人工更新'}])).deck;await request(owner,`/api/decks/${d.id}/tasks/${blocker.id}/stop`,{});
  assert.equal((await terminal(d,t.id)).errorCode,'QUALITY_STALE');
});
test('受限 Agent 不读取其他页的诊断；质量任务无法用改文字或新增对象消除问题',async()=>{
  let d=await fixture();const chart=createChart('guard_chart_'+uid(),'bar',()=> 'series_'+uid());d=(await edit(d,[{type:'addElement',slideId:d.slides[0].id,element:chart},{type:'addSlide',slideId:'private_'+uid(),name:'Private',elements:[]}])).deck;const full=await diagnose(d),{c,a}=await agent(d,[d.slides[0].id]);
  await tool(c,'quality_report_get',{deckId:d.id,reportId:full.id},true);const scoped=await tool(c,'presentation_diagnose',{deckId:d.id});assert.equal(scoped.scope.slideIds.length,1);
  await db.query('UPDATE agent_credentials SET object_ids=$2,task_id=$3 WHERE id=$1',[a.id,JSON.stringify([d.slides[0].elements[0].id,chart.id]),'test_quality_'+a.id]);
  const record={id:'test_quality_'+a.id,deckId:d.id,agentId:a.id,actor:{id:owner.id,name:'test',role:'editor'},status:'completed',quality:{reportId:scoped.id,issueIds:[scoped.analysis.issues[0].id]}};
  await db.query('INSERT INTO agent_tasks(id,deck_id,agent_id,created_by,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6,$7)',[record.id,d.id,a.id,owner.id,'guard','guard',record]);
  const state=await tool(c,'draft_begin',{deckId:d.id,title:'Guarded',idempotencyKey:'begin'}),ops:Operation[]=[{type:'setText',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,text:'伪造事实'}];
  const denied=await tool(c,'draft_update',{deckId:d.id,draftId:state.draftId,expectedVersion:state.version,idempotencyKey:'bad',label:'bad',ops,readSet:dependenciesFor(d,ops)},true);assert.equal(denied.code,'QUALITY_CONTENT_CHANGED');
  assert.equal((await tool(c,'draft_get',{deckId:d.id,draftId:state.draftId})).operationCount,0);
  await tool(c,'proposal_create',{deckId:d.id,title:'Legacy bypass',idempotencyKey:'legacy',ops,readSet:dependenciesFor(d,ops)},true);
  const changedChart:Operation[]=[{type:'setChartOptions',slideId:d.slides[0].id,objectId:chart.id,options:{title:'虚构的图表结论'}}];
  assert.equal((await tool(c,'draft_update',{deckId:d.id,draftId:state.draftId,expectedVersion:state.version,idempotencyKey:'chart_text',label:'bad chart',ops:changedChart,readSet:dependenciesFor(d,changedChart)},true)).code,'QUALITY_CONTENT_CHANGED');
});
