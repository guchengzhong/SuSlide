import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement } from '@mappt/document';
import type { AgentTask } from '../apps/api/src/tasks.ts';

// A second API and temporary database exercise faults without interrupting the user's server.
const nonce=randomUUID().replaceAll('-',''),database='mappt_worker_'+nonce,admin=new pg.Pool({connectionString:process.env.DATABASE_URL}),home=fs.mkdtempSync(path.join(os.tmpdir(),'mappt-worker-auth-')),artifact=path.resolve('.local','worker-test-'+nonce+'.log'),taskIds:string[]=[],clients:Client[]=[];
let db:pg.Pool,server:ChildProcess|undefined,base:string,port:number,serverEnv:NodeJS.ProcessEnv;
async function until(check:()=>boolean|Promise<boolean>,message:string){const end=Date.now()+15000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,50))}throw new Error(message)}
async function call(route:string,body?:unknown,cookie?:string){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{Authorization:`Bearer ${process.env.MAPPT_EDITOR_TOKEN}`})},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();assert.equal(r.status,200,data.message??'Unexpected worker response');return {data,r}}
async function start(){const log=fs.openSync(artifact,'a',0o600);server=spawn(process.execPath,['--import','tsx','apps/api/src/index.ts'],{cwd:process.cwd(),env:serverEnv,stdio:['ignore',log,log]});fs.closeSync(log);await until(async()=>{if(server?.exitCode!==null)throw new Error('Isolated task server exited; see private test log');try{return (await call('/api/agent-runner')).data.available}catch{return false}},'Isolated task server did not become ready')}
before(async()=>{
  await admin.query(`CREATE DATABASE ${database}`);const url=new URL(process.env.DATABASE_URL!);url.pathname='/'+database;db=new pg.Pool({connectionString:url.toString()});
  const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');port=(listener.address() as net.AddressInfo).port;await new Promise<void>(resolve=>listener.close(()=>resolve()));base='http://127.0.0.1:'+port;
  fs.writeFileSync(path.join(home,'auth.json'),'{}',{mode:0o600});fs.writeFileSync(path.join(home,'config.toml'),'model="fixture-model"\n',{mode:0o600});
  serverEnv={...process.env,DATABASE_URL:url.toString(),API_PORT:String(port),MAPPT_CODEX_BIN:path.resolve('tests/fixtures/codex-worker.mjs'),MAPPT_CODEX_PROFILE_DIR:home};await start();
});
after(async()=>{
  for(const c of clients)await c.close().catch(()=>{});if(server?.exitCode===null&&server.signalCode===null){server.kill('SIGTERM');await Promise.race([once(server,'close'),new Promise(resolve=>setTimeout(resolve,8000))]);if(server.exitCode===null&&server.signalCode===null)server.kill('SIGKILL')}
  await db?.end();await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);await admin.end();fs.rmSync(home,{recursive:true,force:true});for(const id of taskIds)fs.rmSync(path.resolve('.local/codex-tasks',id),{recursive:true,force:true});
});
async function fixture(){let d=(await call('/api/decks',{title:'隔离 worker 生命周期验收'})).data;const ops=[{type:'addElement' as const,slideId:d.slides[0].id,element:makeElement({id:'title_'+d.id,type:'text',text:'original'})}];d=(await call(`/api/decks/${d.id}/operations`,{idempotencyKey:'fixture_'+randomUUID(),readSet:dependenciesFor(d,ops),ops})).data.deck;assert.equal((await db.query('SELECT id FROM decks WHERE id=$1',[d.id])).rowCount,1);return d}
async function task(d:any,mode:string,cookie?:string){const t=(await call(`/api/decks/${d.id}/tasks`,{idempotencyKey:'worker_'+randomUUID(),prompt:'FIXTURE_MODE='+mode,scope:{kind:'pages',slideIds:[d.slides[0].id]}},cookie)).data as AgentTask;taskIds.push(t.id);return t}
async function terminal(d:any,t:AgentTask){let value:AgentTask;await until(async()=>{value=(await call(`/api/decks/${d.id}/tasks/${t.id}`)).data;return !['queued','running'].includes(value.status)},'Task did not become terminal');return value!}
async function running(d:any,t:AgentTask){await until(async()=>{const v=(await call(`/api/decks/${d.id}/tasks/${t.id}`)).data;return v.status==='running'&&(await db.query('SELECT runner_pid FROM agent_tasks WHERE id=$1',[t.id])).rows[0]?.runner_pid},'Task did not start')}
function trace(id:string,type:string){try{return fs.readFileSync(path.resolve('.local/codex-tasks',id,'stdout.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line)}catch{return {}}}).find(e=>e.type===type)}catch{return undefined}}
function alive(pid:number){try{return !['Z','X'].includes(fs.readFileSync(`/proc/${pid}/stat`,'utf8').split(' ')[2])}catch{return false}}
test('真实 worker 进程协议将完成/鉴权/网络/超时/意外工具/输出限制持久化为相应状态',async()=>{
  for(const [mode,status,code] of [['recover','completed',undefined],['auth','failed','CODEX_AUTH'],['network','failed','CODEX_NETWORK'],['timeout','timed_out','CODEX_TIMEOUT'],['unexpected','failed','UNEXPECTED_TOOL'],['flood','failed','OUTPUT_LIMIT']] as const){const d=await fixture(),t=await task(d,mode),end=await terminal(d,t);assert.equal(end.status,status);assert.equal(end.errorCode,code);assert.equal(end.canStop,false);assert.equal((await db.query('SELECT execution_active FROM agent_credentials WHERE id=$1',[t.agentId])).rows[0].execution_active,false);assert.equal((await call(`/api/decks/${d.id}`)).data.revision,d.revision);assert.ok(!end.summary?.includes('fixture_scoped_credential'))}
});
test('队列停止保留候选；硬重启回收自身孤儿进程，排队和执行中的任务均中断且凭证不复活',async()=>{
  const d=await fixture(),a=await task(d,'hang');await running(d,a);await until(()=>Boolean(trace(a.id,'fixture.credential')),'Fixture credential not ready');const token=trace(a.id,'fixture.credential').token,c=new Client({name:'partial-task-recovery',version:'1.0'});await c.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));clients.push(c);
  async function tool(name:string,args:any){const r=await c.callTool({name,arguments:args});assert.equal(Boolean(r.isError),false);return JSON.parse((r.content as any[]).find(x=>x.type==='text').text)}
  const o=await tool('object_get',{deckId:d.id,slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id}),proposal=await tool('proposal_create',{deckId:d.id,title:'停止前已收到的候选',idempotencyKey:'partial_'+randomUUID(),readSet:[o.textDependency],ops:[{type:'setText',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,text:'partial reviewed'}]});
  const b=await task(d,'hang');assert.equal((await call(`/api/decks/${d.id}/tasks/${b.id}`)).data.status,'queued');await call(`/api/decks/${d.id}/tasks/${b.id}/stop`,{});assert.equal((await terminal(d,b)).status,'cancelled');
  await call(`/api/decks/${d.id}/tasks/${a.id}/stop`,{});assert.equal((await terminal(d,a)).status,'cancelled');await assert.rejects(()=>c.callTool({name:'presentation_inspect',arguments:{deckId:d.id}}));const applied=(await call(`/api/proposals/${proposal.proposalId}/apply`,{idempotencyKey:'review_after_stop'})).data;assert.equal(applied.deck.slides[0].elements[0].text,'partial reviewed');
  const current=(await call(`/api/decks/${d.id}`)).data,live=await task(current,'hang');await running(current,live);await until(()=>Boolean(trace(live.id,'fixture.child')),'Orphan child did not start');const queued=await task(current,'hang'),pid=(await db.query('SELECT runner_pid FROM agent_tasks WHERE id=$1',[live.id])).rows[0].runner_pid,childPid=trace(live.id,'fixture.child').pid,work=JSON.parse(fs.readFileSync(path.resolve('.local/codex-tasks',live.id,'process.json'),'utf8')).workDirectory;
  assert.equal(alive(pid),true);server!.kill('SIGKILL');await once(server!,'close');assert.equal(alive(pid),true,'Hard kill must leave a real owned runner for recovery to observe');await start();
  for(const t of [live,queued]){const end=await terminal(current,t);assert.equal(end.status,'interrupted');assert.equal(end.errorCode,'SERVICE_RESTART');assert.equal((await db.query('SELECT execution_active FROM agent_credentials WHERE id=$1',[t.agentId])).rows[0].execution_active,false)}
  await until(()=>!alive(pid)&&!alive(childPid)&&!fs.existsSync(work),'Restart did not reclaim its owned process group and working directory');assert.equal((await call(`/api/decks/${d.id}`)).data.slides[0].elements[0].text,'partial reviewed');assert.equal((await call(`/api/decks/${d.id}/tasks/${a.id}`)).data.proposalIds[0],proposal.proposalId);
});
test('执行期间成员降权会自动停止进程，后续正式内容不变',async()=>{
  const d=await fixture(),registered=await fetch(base+'/api/auth/register',{method:'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json'},body:JSON.stringify({username:'worker_'+randomUUID().replaceAll('-','').slice(0,12),name:'将被降权的任务作者',password:'Test-'+randomUUID()})});assert.equal(registered.status,200);const user=(await registered.json()).user,cookie=registered.headers.get('set-cookie')!.split(';')[0],invite=(await call('/api/workspaces/workspace_local/invites',{role:'editor'})).data;await call('/api/invites/accept',{token:invite.token},cookie);
  const t=await task(d,'hang',cookie);await running(d,t);await until(()=>Boolean(trace(t.id,'fixture.child')),'Permission fixture did not start');const pid=(await db.query('SELECT runner_pid FROM agent_tasks WHERE id=$1',[t.id])).rows[0].runner_pid;await call(`/api/decks/${d.id}/members/${user.id}`,{role:'viewer'});const end=await terminal(d,t);assert.equal(end.status,'cancelled');assert.equal(end.errorCode,'PERMISSION_CHANGED');await until(()=>!alive(pid),'Permission loss did not stop the runner');assert.equal((await call(`/api/decks/${d.id}`)).data.revision,d.revision);
});
