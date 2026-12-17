import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRule, publicRuleIds, ruleOperations } from '../apps/api/src/learning-rules.ts';
import { selectSkills, skillCatalog, taskScenario } from '../apps/api/src/skills.ts';
import { taskTools } from '../apps/api/src/codex.ts';

test('五个版本化技能可按任务选取，其声明工具实际对网页执行器开放', () => {
  assert.equal(skillCatalog().length, 5);
  for (const skill of skillCatalog()) for (const tool of skill.tools) assert.ok(taskTools.includes(tool), `${skill.id}: ${tool}`);
  assert.equal(taskScenario('整理版式并保留原有文字'), 'design');
  assert.deepEqual(selectSkills('只改一个标题').map(s => s.id), ['local-edit', 'quality-check']);
  assert.deepEqual(selectSkills('检查页面出界').map(s => s.id), ['quality-check']);
  assert.deepEqual(selectSkills('规划面向高管的大纲').map(s => s.id), ['quality-check','content-planning']);
  assert.deepEqual(selectSkills('优化图表表达').map(s => s.id), ['quality-check','chart-storytelling']);
  assert.ok(selectSkills('美化页面').every(s => s.digest.length === 64 && s.instructions.includes('完成标准')));
});
test('公共配方在独立样例改善布局，并保留内容、锁定对象及避免新增遮挡', () => {
  for (const rule of publicRuleIds) {
    const result = evaluateRule(rule);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.improved, 4);
    assert.equal(result.regressions, 0);
    assert.equal(result.contentPreserved, true);
  }
});
test('空操作、改坏内容和引入出界的候选无法凭自评获得发布资格', () => {
  assert.equal(evaluateRule('text-fit', () => []).passed, false);
  assert.equal(evaluateRule('text-fit', (rule, deck) => [...ruleOperations(rule, deck), { type: 'setText', slideId: deck.slides[0].id, objectId: deck.slides[0].elements[0].id, text: 'invented facts' }]).passed, false);
  assert.equal(evaluateRule('page-bounds', (_rule, deck) => [{ type: 'setGeometry', slideId: deck.slides[0].id, objectId: deck.slides[0].elements[0].id, geometry: { x: -1000 } }]).passed, false);
});
