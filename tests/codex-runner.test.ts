import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { codexArguments, readRunnerSettings, startCodex, type RunnerSettings } from '../apps/api/src/codex.ts';
const binary=path.resolve('tests/fixtures/codex-worker.mjs'),ids:string[]=[],root=fs.mkdtempSync(path.join(os.tmpdir(),'mappt-runner-test-'));
const settings:RunnerSettings={binary,authDirectory:root,model:'fixture-model',options:[['model','fixture-model']]};
const taskToken='fixture_scoped_credential';
function run(mode:string,timeout=2000){const id='test_'+randomUUID().replaceAll('-','');ids.push(id);return {id,run:startCodex(id,mode,taskToken,settings,timeout)}}
const log=(id:string,file:string)=>path.resolve('.local/codex-tasks',id,file);
async function until(check:()=>boolean){const end=Date.now()+5000;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,25))}throw new Error('Process fixture did not reach the expected state')}
function alive(pid:number){try{return !['Z','X'].includes(fs.readFileSync(`/proc/${pid}/stat`,'utf8').split(' ')[2])}catch{return false}}
after(()=>{for(const id of ids)fs.rmSync(path.dirname(log(id,'stdout.jsonl')),{recursive:true,force:true});fs.rmSync(root,{recursive:true,force:true})});
test('恢复性传输错误后仍可完成；模型摘要遮蔽任务凭证，进程不继承数据库/维护凭证',async()=>{
  const {id,run:r}=run('recover'),result=await r.done;assert.equal(result.completed,true);assert.equal(result.exitCode,0);assert.equal(result.terminalCalls,0);assert.ok(!result.summary.includes(taskToken));const summary=JSON.parse(result.summary);assert.equal(summary.database,false);assert.equal(summary.editor,false);assert.equal(summary.taskCredential,'[hidden]');
  assert.equal(fs.statSync(log(id,'stdout.jsonl')).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(log(id,'stdout.jsonl'))).mode&0o777,0o700);assert.equal(fs.existsSync(r.workDirectory),false);assert.ok(!codexArguments(settings,'/tmp/work',1000).join(' ').includes(taskToken));
});
test('停止整个任务进程组并清理空工作目录，子进程不能在取消后继续运行',async()=>{
  const {id,run:r}=run('hang',10000);let childPid=0;await until(()=>{try{const line=fs.readFileSync(log(id,'stdout.jsonl'),'utf8').split('\n').find(s=>s.includes('fixture.child'));if(line)childPid=JSON.parse(line).pid;return childPid>0}catch{return false}});assert.equal(alive(childPid),true);r.stop();const result=await r.done;assert.equal(result.completed,false);await until(()=>!alive(childPid));assert.equal(fs.existsSync(r.workDirectory),false);
});
test('外部超时约束终止任务；鉴权与网络失败分类不会公开原始错误内容',async()=>{
  const timed=await run('hang',300).run.done;assert.equal(timed.reason,'CODEX_TIMEOUT');assert.equal(timed.completed,false);
  assert.equal((await run('auth').run.done).reason,'CODEX_AUTH');assert.equal((await run('network').run.done).reason,'CODEX_NETWORK');assert.equal((await run('networkcatalog').run.done).reason,'CODEX_NETWORK');
});
test('意外命令工具和过大 JSONL 输出会停止进程并以失败结束',async()=>{
  const bad=await run('unexpected').run.done;assert.equal(bad.reason,'UNEXPECTED_TOOL');assert.equal(bad.terminalCalls,1);const huge=await run('flood').run.done;assert.equal(huge.reason,'OUTPUT_LIMIT');assert.equal(huge.completed,false);
});
test('保持已有模型/服务设置并拒绝把静态鉴权值放入 CLI 参数',()=>{
  const oldBin=process.env.SUSLIDE_CODEX_BIN,oldDir=process.env.SUSLIDE_CODEX_PROFILE_DIR;process.env.SUSLIDE_CODEX_BIN=binary;process.env.SUSLIDE_CODEX_PROFILE_DIR=root;
  try{fs.writeFileSync(path.join(root,'auth.json'),'{}');fs.writeFileSync(path.join(root,'config.toml'),'model="existing-model"\nmodel_provider="custom"\n[model_providers.custom]\nname="existing"\nbase_url="https://example.test/v1"\nwire_api="responses"\nrequires_openai_auth=true\n');const config=readRunnerSettings();assert.equal(config.model,'existing-model');assert.ok(config.options.some(([k,v])=>k==='model_providers.custom.base_url'&&v==='https://example.test/v1'));
    fs.appendFileSync(path.join(root,'config.toml'),'http_headers={Authorization="must-remain-private"}\n');assert.throws(()=>readRunnerSettings(),/CODEX_CONFIG/);
  }finally{if(oldBin===undefined)delete process.env.SUSLIDE_CODEX_BIN;else process.env.SUSLIDE_CODEX_BIN=oldBin;if(oldDir===undefined)delete process.env.SUSLIDE_CODEX_PROFILE_DIR;else process.env.SUSLIDE_CODEX_PROFILE_DIR=oldDir}
});
