import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck } from '@suslide/document';
import { knowledgeGroups, memoryMetadata, preferenceClaim, retrieveExperiences, taskProfile, type TaskProfile } from '../apps/api/src/learning-memory.ts';
import { learningContextForAgent, type Experience, type LearningContext } from '../apps/api/src/learning.ts';
import { learningScenarios, scenarioOperations, preferenceCorrections, preservedContent } from './fixtures/learning-scenarios.ts';

const now = Date.parse('2026-11-04T00:00:00Z');
const profile: TaskProfile = { scenario: 'design', pages: ['cover'], roles: ['title'], objects: ['text'], styles: ['business'], goals: ['typography', 'layout'] };
function memory(id: string, summary: string, overrides: Partial<Experience> = {}): Experience {
  return { id, summary, version: 1, status: 'active', confidence: 'explicit', scope: 'user', deckId: 'deck_test', scenario: 'design', source: { kind: 'feedback', proposalId: 'proposal_' + id, revision: 1, slideIds: [], objectIds: [] }, memory: memoryMetadata(summary), createdAt: new Date(now-86400000).toISOString(), updatedAt: new Date(now-86400000).toISOString(), ...overrides };
}
test('跨任务同义字号建议汇总为一条，多提案属于同一任务时只计一份证据', () => {
  const a = memory('a','以后标题字号用28pt'), b = memory('b','标题字号保持28pt'), c = memory('c','标题字号设为28pt');
  b.scenario='edit';c.scenario='quality';
  a.source.taskId = b.source.taskId = 'task_shared'; c.source.taskId = 'task_another';
  const groups = knowledgeGroups([a,b,c], [], now);
  assert.equal(groups.length, 1); assert.equal(groups[0].supportingTasks, 2); assert.equal(groups[0].members.length, 3);
  const result = retrieveExperiences([a,b,c],profile,'美化封面标题',[],now);
  assert.equal(result.uses.length,1); assert.equal(result.uses[0].sources.length,3); assert.ok(result.uses[0].reasons.some(r=>r.includes('重复证据')));
});
test('附加要求不同的同字号建议保留各自证据，不做破坏语义的合并', () => {
  assert.equal(knowledgeGroups([memory('a','标题字号用28pt，保留原图'),memory('b','标题字号用28pt，替换原图')],[],now).length,2);
});
test('当前明确要求覆盖历史偏好；相反历史建议采用更新的明确反馈并留下解释', () => {
  const old = memory('a','标题字号用28pt'), next = memory('b','标题字号用32pt',{updatedAt:new Date(now).toISOString()});
  const result = retrieveExperiences([old,next],profile,'美化标题',[],now);
  assert.equal(result.uses[0].id,next.id); assert.equal(result.uses.length,1); assert.match(result.trace.excluded[0].reason,/更新/); assert.ok(result.groups.every(g=>g.conflicts.length===1));
  assert.equal(retrieveExperiences([old,next],profile,'本次标题字号用30pt',[],now).uses.length,0);
  for(const text of ['标题字号不要用28pt','标题字号至少28pt','标题字号用28-32pt']) assert.equal(preferenceClaim(text),undefined,text);
});
test('页面、对象、风格与角色过滤优先于新近排序；全稿中不冲突的页面偏好同时保留', () => {
  const useful=memory('old','商务封面标题字号用28pt',{updatedAt:'2025-01-01T00:00:00Z'});
  const noisy=Array.from({length:70},(_,i)=>memory('noise'+i,'图表分类标签字号用17pt',{updatedAt:new Date(now).toISOString()}));
  assert.equal(retrieveExperiences([...noisy,useful],profile,'商务封面美化',[],now).uses[0].id,useful.id);
  const other=memory('other','内容页标题字号用32pt');
  const all=retrieveExperiences([useful,other],{...profile,pages:['cover','content']},'统一全稿标题',[],now);
  assert.equal(all.uses.length,2); assert.ok(all.groups.every(g=>!g.conflicts.length));
});
test('过期观察不再参与，明确偏好可长期使用；两次具体负面评价需要复核，重新确认后恢复', () => {
  const observed=memory('o','标题字号用28pt',{confidence:'observed',updatedAt:'2026-09-01T00:00:00Z'}), explicit=memory('e','标题字号用32pt');
  assert.equal(retrieveExperiences([observed,explicit],profile,'美化标题',[],now).uses.length,1);
  const signals=['p1','p2'].map(proposalId=>({proposalId,verdict:'needs_work' as const,refs:[{id:explicit.id,version:1}],at:'2026-11-03T01:00:00Z'}));
  const sameTask=signals.map(s=>({...s,taskId:'one_task'}));
  assert.equal(retrieveExperiences([explicit],profile,'美化标题',sameTask,now).uses.length,1);
  assert.equal(retrieveExperiences([explicit],profile,'美化标题',signals,now).uses.length,0);
  explicit.memory!.confirmedAt='2026-11-04T00:00:00Z';
  assert.equal(retrieveExperiences([explicit],profile,'美化标题',signals,now).uses.length,1);
  explicit.memory!.expiresAt='2026-11-03T00:00:00Z'; assert.equal(knowledgeGroups([explicit],[],now)[0].status,'expired');
});
test('用户指定任务类型保持严格，普通偏好可跨相同对象角色的任务复用', () => {
  const e=memory('a','标题字号用28pt',{scenario:'edit'});
  assert.equal(retrieveExperiences([e],profile,'美化标题',[],now).uses.length,1);
  e.memory!.strictScenario=true; assert.equal(retrieveExperiences([e],profile,'美化标题',[],now).uses.length,0);
});
test('任务画像仅统计授权目标；后面的内容页不会因为范围过滤而误当封面', () => {
  let d=newDeck('profile','Project','cover');
  const ops=[{type:'addElement' as const,slideId:'cover',element:makeElement({id:'title',type:'text',name:'标题',text:'封面'})},{type:'addSlide' as const,slideId:'content',name:'Content',elements:[makeElement({id:'body',type:'text',text:'正文'})]},{type:'addSlide' as const,slideId:'chart',name:'Data',elements:[createChart('chart_object','bar',()=> 'series_'+Math.random().toString(36).slice(2))]}];
  d=applyBatch(d,{idempotencyKey:'seed',ops,readSet:dependenciesFor(d,ops)}).deck;
  assert.deepEqual(taskProfile(d,'整理版式','design',{slideIds:['content']}).pages,['content']);
  assert.ok(!taskProfile(d,'整理版式','design',{slideIds:['content']}).objects.includes('chart'));
  assert.deepEqual(taskProfile(d,'整理图表标签','design',{slideIds:['chart']}).roles,['chart-label']);
});
test('封面、多页统一、原生图表评测材料保留事实和数据，偏好差异可计算为真实修正操作', () => {
  for (const scenario of learningScenarios) {
    const seed=newDeck('evaluation_'+scenario.id,'Evaluation','first'),ops=scenarioOperations(seed,scenario),d=applyBatch(seed,{idempotencyKey:'seed',ops,readSet:dependenciesFor(seed,ops)}).deck;
    const corrections=preferenceCorrections(d,scenario);assert.ok(corrections.length>0);
    const next=applyBatch(d,{idempotencyKey:'correct',ops:corrections,readSet:dependenciesFor(d,corrections)}).deck;
    assert.equal(preservedContent(d,next),true);assert.equal(preferenceCorrections(next,scenario).length,0);
    const broken=structuredClone(next);broken.slides[0].elements[0].text='Changed fact';assert.equal(preservedContent(d,broken),false);
  }
});
test('大量相反经验保持有界的关系摘要，个人库列表不会生成平方级响应', () => {
  const values=Array.from({length:1000},(_,i)=>memory('large_'+i,`标题字号用${12+i%80}pt，补充条件${i}`));
  const groups=knowledgeGroups(values,[],now);
  assert.equal(groups.length,1000);
  assert.ok(Buffer.byteLength(JSON.stringify(groups))<2_000_000,'千条经验的管理响应应保持有界');
  assert.ok(groups.every(g=>g.conflicts.length<=5&&g.conflictCount>900));
});
test('大量重复证据只向 Agent 返回有界明细，完整版本证据保留供追溯', () => {
  const memories=Array.from({length:1000},(_,i)=>memory('duplicate_'+i,'标题字号用28pt'));
  const result=retrieveExperiences(memories,profile,'美化标题',[],now);
  result.trace.excluded=Array.from({length:1000},(_,i)=>({id:'excluded_'+i,reason:'其他场景'}));
  const context:LearningContext={id:'context_test',scenario:'design',skills:[],experiences:result.uses,createdAt:new Date(now).toISOString(),revision:1,retrieval:result.trace};
  const projected=learningContextForAgent(context);
  assert.equal(context.experiences[0].sources?.length,1000);
  assert.equal(projected.experiences[0].sourceCount,1000);assert.equal(projected.experiences[0].sources?.length,8);
  assert.equal(projected.retrieval?.excludedCount,1000);assert.equal(projected.retrieval?.excluded.length,8);
  assert.ok(Buffer.byteLength(JSON.stringify(projected))<10000);
});
