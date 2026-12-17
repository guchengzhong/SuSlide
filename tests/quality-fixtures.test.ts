import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, newDeck, diagnoseDeck, planQualityRepair, qualityContent } from '@suslide/document';
import { qualityScenarios, qualityScenarioOperations } from './fixtures/quality-scenarios.ts';
test('商务、学术、数据材料可通过正式文档校验，并能按问题分组改善而不改内容',()=>{
  for(const s of qualityScenarios){const source=newDeck('fixture_'+s.id,s.name,'first'),ops=qualityScenarioOperations(source,s.id);let deck=applyBatch(source,{idempotencyKey:'seed',ops,readSet:dependenciesFor(source,ops)}).deck;const original=qualityContent(deck),before=diagnoseDeck(deck,{profile:s.profile});assert.ok(before.issues.some(i=>i.repairable));
    for(const issue of before.issues.filter(i=>i.repairable)){const plan=planQualityRepair(deck,issue.id,{profile:s.profile});if(plan.ops.length)deck=applyBatch(deck,{idempotencyKey:'repair',ops:plan.ops,readSet:plan.readSet}).deck}
    assert.equal(qualityContent(deck),original);assert.ok(diagnoseDeck(deck,{profile:s.profile}).totalIssues<before.totalIssues,s.id);
  }
});
