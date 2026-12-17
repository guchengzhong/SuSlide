#!/usr/bin/env node
// Paired real-model runs on self-authored documents. No user presentation is used.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dependenciesFor, layoutWarnings } from '@suslide/document';
import { learningScenarios, scenarioOperations, preferenceCorrections, preservedContent } from '../tests/fixtures/learning-scenarios.ts';

if (!process.argv.includes('--live')) {
  console.log('运行真实模型对照：node --import tsx scripts/check-learning-benchmark.mjs --live');
  console.log(JSON.stringify(learningScenarios.map(({id,title})=>({id,title})),null,2));
  process.exit(0);
}
const output=path.resolve('.local/learning-v2');fs.mkdirSync(output,{recursive:true});
const cases=process.argv.includes('--case')?learningScenarios.filter(c=>c.id===process.argv[process.argv.indexOf('--case')+1]):learningScenarios;
if(!cases.length)throw Error('Unknown benchmark case');
const report={suite:'ppt-personal-learning-v2',startedAt:new Date().toISOString(),cases:[]};
const uid=()=>randomUUID().replaceAll('-','');
for(const scenario of cases){
  let cookie='';
  async function api(route,body){const r=await fetch('http://127.0.0.1:3001'+route,{method:body===undefined?'GET':'POST',headers:{Origin:'http://localhost:5173','Content-Type':'application/json',Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];const data=await r.json();if(!r.ok)throw Error(data.message??String(r.status));return data}
  const account=await api('/api/auth/register',{username:'learn_bench_'+uid().slice(0,12),name:'经验对照验收',password:'Test-'+uid()});
  const entry={id:scenario.id,title:scenario.title,userId:account.user.id,runs:[]};report.cases.push(entry);
  async function run(phase){
    let source=await api('/api/decks',{title:scenario.title+' · 自建验收材料'});
    const ops=scenarioOperations(source,scenario);source=(await api(`/api/decks/${source.id}/operations`,{idempotencyKey:'seed_'+uid(),ops,readSet:dependenciesFor(source,ops)})).deck;
    const task=await api(`/api/decks/${source.id}/tasks`,{idempotencyKey:'task_'+uid(),prompt:scenario.prompt,scope:{kind:'deck'}});
    const deadline=Date.now()+330000;let result=task;
    while(['queued','running'].includes(result.status)&&Date.now()<deadline){await new Promise(r=>setTimeout(r,1000));result=await api(`/api/decks/${source.id}/tasks/${task.id}`)}
    if(result.status!=='completed'||!result.proposalIds.length)throw Error(`Task ${task.id}: ${result.status} ${result.error??''}`);
    const proposal=await api(`/api/proposals/${result.proposalIds.at(-1)}`);
    if(proposal.status!=='pending')throw Error(`Proposal ${proposal.id}: ${proposal.status}`);
    const context=await api(`/api/learning/contexts/${proposal.learningContextId}`),candidate=proposal.draft;
    const retained=preservedContent(source,candidate),beforeWarnings=layoutWarnings(source).length,afterWarnings=layoutWarnings(candidate).length;
    const needed=preferenceCorrections(candidate,scenario);
    let applied=(await api(`/api/proposals/${proposal.id}/apply`,{idempotencyKey:'apply_'+uid(),expectedVersion:proposal.version})).deck;
    if(needed.length)applied=(await api(`/api/decks/${applied.id}/operations`,{idempotencyKey:'human_'+uid(),ops:needed,readSet:dependenciesFor(applied,needed)})).deck;
    const used=context.experiences.find(e=>e.scope==='personal');
    await api(`/api/decks/${source.id}/learning/feedback`,{idempotencyKey:'feedback_'+uid(),proposalId:proposal.id,verdict:needed.length||!retained||afterWarnings>beforeWarnings?'needs_work':'helpful',comment:scenario.feedback,scope:'user',...(used?{personalExperienceId:used.id}:{})});
    const effect=(await api(`/api/decks/${source.id}/learning`)).effects.find(e=>e.proposalId===proposal.id);
    const summary={phase,deckId:source.id,taskId:task.id,proposalId:proposal.id,model:result.model,contextId:context.id,retrievalVersion:context.retrieval?.version,personalExperienceIds:context.experiences.filter(e=>e.scope==='personal').map(e=>e.id),publicVersions:context.experiences.filter(e=>e.scope==='public').map(e=>`${e.id}@${e.version}`),generationMs:new Date(result.finishedAt)-new Date(result.startedAt),beforeWarnings,afterWarnings,contentPreserved:retained,preferenceCorrectionOps:needed.length,actualCorrectionGroups:needed.length?1:0,trackedRelatedGroups:effect?.corrections,qualified:retained&&afterWarnings<=beforeWarnings&&needed.length===0};
    entry.runs.push(summary);
    fs.writeFileSync(path.join(output,`${scenario.id}-${phase}.json`),JSON.stringify({source,candidate,context,result:summary},null,2));
    fs.writeFileSync(path.join(output,'benchmark-result.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify({case:scenario.id,...summary}));return summary;
  }
  try{
    const baseline=await run('baseline'),learned=await run('learned');
    entry.comparable=baseline.model===learned.model&&JSON.stringify(baseline.publicVersions)===JSON.stringify(learned.publicVersions);
    entry.correctionOpsReduced=baseline.preferenceCorrectionOps-learned.preferenceCorrectionOps;
    entry.result=entry.comparable&&learned.qualified&&entry.correctionOpsReduced>0?'improved':learned.qualified?'preference_met':'needs_work';
  }catch(e){entry.error=e.message;entry.result='failed';console.error(`${scenario.id}: ${e.message}`)}
  fs.writeFileSync(path.join(output,'benchmark-result.json'),JSON.stringify(report,null,2));
}
report.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(output,'benchmark-result.json'),JSON.stringify(report,null,2));
if(report.cases.some(c=>['failed','needs_work'].includes(c.result)))process.exitCode=1;
