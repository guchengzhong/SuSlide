#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { dependenciesFor, qualityContent, qualityEngineVersion } from '@suslide/document';
import { qualityScenarios, qualityScenarioOperations } from '../tests/fixtures/quality-scenarios.ts';

if(!process.argv.includes('--live')){console.log('node --env-file=.env --import tsx scripts/check-quality-live.mjs --live [--source <deckId>]');process.exit(0)}
const uid=()=>randomUUID().replaceAll('-',''),output=path.resolve('.local/quality');fs.mkdirSync(output,{recursive:true,mode:0o700});
const sourceOnly=process.argv.includes('--source-only'),resultFile=path.join(output,sourceOnly?'wuhan-current.json':'live-result.json'),sourceId=process.argv.includes('--source')?process.argv[process.argv.indexOf('--source')+1]:null;
if(sourceOnly&&!sourceId)throw Error('--source-only requires --source <deckId>');
const results={startedAt:new Date().toISOString(),cases:[],skills:[]};
function connection(token){let cookie='';return async(route,body)=>{const r=await fetch('http://127.0.0.1:3001'+route,{method:body===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{Cookie:cookie})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];const value=await r.json();if(!r.ok)throw Error(value.message??String(r.status));return value}}
const api=connection();if(!sourceOnly)await api('/api/auth/register',{username:'quality_live_'+uid().slice(0,12),name:'整稿质量模型验收',password:'Test-'+uid()});
async function wait(api,deck,id){let task;const end=Date.now()+330000;do{await new Promise(r=>setTimeout(r,1000));task=await api(`/api/decks/${deck.id}/tasks/${id}`)}while(['queued','running'].includes(task.status)&&Date.now()<end);if(task.status!=='completed')throw Error(`${task.status}: ${task.error??''}`);return task}
async function run(api,deck,key,profile){
  const report=await api(`/api/decks/${deck.id}/quality/diagnose`,{profile}),issueIds=report.analysis.issues.filter(i=>i.repairable).slice(0,12).map(i=>i.id);
  if(!issueIds.length){const record={case:key,deckId:deck.id,reportId:report.id,before:report.analysis.counts,repairable:0};results.cases.push(record);return}
  const task=await api(`/api/decks/${deck.id}/quality/repair`,{reportId:report.id,issueIds,idempotencyKey:'repair_'+uid()}),done=await wait(api,deck,task.id),proposal=await api('/api/proposals/'+done.proposalIds.at(-1));
  if(proposal.status!=='pending')throw Error(`Repair candidate is ${proposal.status}`);
  const comparison=await api(`/api/decks/${deck.id}/quality/${report.id}/compare?proposalId=${proposal.id}`);
  if(!comparison.contentPreserved||qualityContent(proposal.draft)!==qualityContent(deck))throw Error('Content preservation failed');
  const record={case:key,deckId:deck.id,reportId:report.id,taskId:task.id,proposalId:proposal.id,model:done.model,groups:proposal.stream?.groups,before:comparison.before,after:comparison.after,resolved:comparison.resolved.length,introduced:comparison.introduced.length,contentPreserved:comparison.contentPreserved,durationMs:new Date(done.finishedAt)-new Date(done.startedAt)};
  results.cases.push(record);fs.writeFileSync(path.join(output,key+'-result.json'),JSON.stringify({record,report,comparison,source:deck,candidate:proposal.draft},null,2),{mode:0o600});
  console.log(JSON.stringify(record));
  if(!record.resolved||record.introduced)throw Error('No improvement or new diagnostic issues');
}
let lastDeck;
for(const scenario of sourceOnly?[]:qualityScenarios){try{let deck=await api('/api/decks',{title:scenario.name+' · 独立验收'});const ops=qualityScenarioOperations(deck,scenario.id);deck=(await api(`/api/decks/${deck.id}/operations`,{idempotencyKey:'seed_'+uid(),ops,readSet:dependenciesFor(deck,ops)})).deck;lastDeck=deck;await run(api,deck,scenario.id,scenario.profile)}catch(e){results.cases.push({case:scenario.id,error:e.message});console.error(JSON.stringify({case:scenario.id,error:e.message}));process.exitCode=1}fs.writeFileSync(resultFile,JSON.stringify(results,null,2),{mode:0o600})}
if(lastDeck)for(const [name,prompt] of [['content-planning','受众是管理层，目标是解释现有进展。请只读这些已有材料，给出三分钟演讲大纲，并标明哪些信息需要补充。不要创建修改提案。'],['chart-storytelling','请只读分析这页图表的类别比较、坐标标签和表达方式，给出基于实际数据的建议。不要创建修改提案。']]){
  try{const task=await api(`/api/decks/${lastDeck.id}/tasks`,{idempotencyKey:'skill_'+uid(),prompt,scope:{kind:'deck'}}),done=await wait(api,lastDeck,task.id),context=await api('/api/learning/contexts/'+done.learningContextId);if(!context.skills.some(s=>s.id===name))throw Error('Skill was not selected');if(!done.summary||qualityContent(await api('/api/decks/'+lastDeck.id))!==qualityContent(lastDeck))throw Error('Read-only skill result invalid');for(const id of done.proposalIds)if((await api('/api/proposals/'+id)).ops.length)throw Error('Read-only task produced edits');const record={skill:name,taskId:task.id,contextId:context.id,status:done.status,summary:done.summary};results.skills.push(record);console.log(JSON.stringify({skill:name,status:done.status}))}catch(e){results.skills.push({skill:name,error:e.message});process.exitCode=1}
}
if(sourceId){try{const ownerApi=connection(process.env.SUSLIDE_EDITOR_TOKEN),original=await ownerApi('/api/decks/'+sourceId),versions=await ownerApi(`/api/decks/${sourceId}/versions`),version=versions.versions.find(v=>v.revision===original.revision);if(!version)throw Error('Source version missing');const copy=await ownerApi(`/api/decks/${sourceId}/versions/${version.id}/fork`,{title:`整稿质量体验副本 v${qualityEngineVersion} · `+original.title,idempotencyKey:'quality_copy_'+uid()});const target=copy.deck??copy;await run(ownerApi,target,'wuhan-copy','general');const current=await ownerApi('/api/decks/'+sourceId);results.source={deckId:sourceId,copyId:target.id,revisionBefore:original.revision,revisionAfter:current.revision,unchanged:createHash('sha256').update(JSON.stringify(original)).digest('hex')===createHash('sha256').update(JSON.stringify(current)).digest('hex')}}catch(e){results.source={error:e.message};process.exitCode=1}}
results.finishedAt=new Date().toISOString();fs.writeFileSync(resultFile,JSON.stringify(results,null,2),{mode:0o600});
