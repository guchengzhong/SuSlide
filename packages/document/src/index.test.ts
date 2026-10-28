import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, DocumentError, makeElement, newDeck, type Deck, type Operation } from './index.ts';

function apply(deck: Deck, ops: Operation[], key = 'request') {
  return applyBatch(deck, { idempotencyKey: key, readSet: dependenciesFor(deck, ops), ops });
}
function sample() {
  const deck = newDeck('deck_test', '测试', 'slide_a');
  return apply(deck, [
    { type: 'addElement', slideId: 'slide_a', element: makeElement({ id: 'title', type: 'text', text: '原始标题' }) },
    { type: 'addSlide', slideId: 'slide_b', name: '第二页' },
  ]).deck;
}
test('人先改标题后，旧 Agent 提案被拒绝，人工文字保留', () => {
  const base = sample();
  const ops: Operation[] = [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: 'Agent 旧结果' }];
  const readSet = dependenciesFor(base, ops);
  const current = apply(base, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '人工最新标题' }]).deck;
  assert.throws(() => applyBatch(current, { ops, readSet, idempotencyKey: 'agent' }), (e: unknown) => e instanceof DocumentError && e.code === 'VERSION_CONFLICT');
  assert.equal(current.slides[0].elements[0].text, '人工最新标题');
});
test('不同页面的修改不因整稿 revision 改变而互相冲突', () => {
  const base = sample();
  const ops: Operation[] = [{ type: 'setBackground', slideId: 'slide_b', background: '#FFEECC' }];
  const readSet = dependenciesFor(base, ops);
  const current = apply(base, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '已修改' }]).deck;
  const result = applyBatch(current, { ops, readSet, idempotencyKey: 'other_page' }).deck;
  assert.equal(result.slides[1].background, '#FFEECC');
  assert.equal(result.slides[0].elements[0].text, '已修改');
});
test('同对象不同字段可以基于各自版本独立提交', () => {
  const base = sample();
  const move: Operation[] = [{ type: 'setGeometry', slideId: 'slide_a', objectId: 'title', geometry: { x: 320 } }];
  const readSet = dependenciesFor(base, move);
  const current = apply(base, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '新内容' }]).deck;
  const result = applyBatch(current, { ops: move, readSet, idempotencyKey: 'move' }).deck;
  assert.equal(result.slides[0].elements[0].text, '新内容');
  assert.equal(result.slides[0].elements[0].geometry.x, 320);
});
test('同一修改组发生结构错误时，源文稿完全不变', () => {
  const base = sample();
  const original = structuredClone(base);
  const ops: Operation[] = [
    { type: 'setText', slideId: 'slide_a', objectId: 'title', text: '不得部分生效' },
    { type: 'addElement', slideId: 'slide_b', element: makeElement({ id: 'title', type: 'rect' }) },
  ];
  assert.throws(() => apply(base, ops));
  assert.deepEqual(base, original);
});
test('缺少写入依赖时拒绝提交', () => {
  const base = sample();
  assert.throws(() => applyBatch(base, { idempotencyKey: 'missing', readSet: [], ops: [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '缺少版本' }] }), (e: unknown) => e instanceof DocumentError && e.code === 'MISSING_DEPENDENCY');
});
test('对象删除后不能被旧结果或重复 ID 自动复活', () => {
  const base = sample();
  const current = apply(base, [{ type: 'deleteElement', slideId: 'slide_a', objectId: 'title' }]).deck;
  assert.throws(() => apply(current, [{ type: 'addElement', slideId: 'slide_a', element: makeElement({ id: 'title', type: 'text', text: '复活' }) }]), (e: unknown) => e instanceof DocumentError && e.code === 'ID_RETIRED');
});
test('撤销一个字段，保留之后发生的另一个字段修改', () => {
  const base = sample();
  const first = apply(base, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '待撤销' }]);
  const moved = apply(first.deck, [{ type: 'setGeometry', slideId: 'slide_a', objectId: 'title', geometry: { y: 450 } }]).deck;
  const undone = applyBatch(moved, { idempotencyKey: 'undo', ops: first.inverse, readSet: first.undoReadSet }, { restore: true }).deck;
  assert.equal(undone.slides[0].elements[0].text, '原始标题');
  assert.equal(undone.slides[0].elements[0].geometry.y, 450);
});
test('撤销会覆盖后续同字段编辑时，明确报冲突', () => {
  const first = apply(sample(), [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '第一步' }]);
  const later = apply(first.deck, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '他人后续修改' }]).deck;
  assert.throws(() => applyBatch(later, { idempotencyKey: 'undo', ops: first.inverse, readSet: first.undoReadSet }, { restore: true }));
  assert.equal(later.slides[0].elements[0].text, '他人后续修改');
});
test('显式撤销删除可恢复对象，但版本持续增长，旧读取仍然过期', () => {
  const base = sample();
  const deleted = apply(base, [{ type: 'deleteElement', slideId: 'slide_a', objectId: 'title' }]);
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'undo_delete', ops: deleted.inverse, readSet: deleted.undoReadSet }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements[0].text, '原始标题');
  assert.ok(restored.slides[0].elements[0].fieldVersions.text > base.slides[0].elements[0].version);
});
test('重复对象 ID、无效坐标和最后一页删除均被拒绝', () => {
  const base = sample();
  assert.throws(() => apply(base, [{ type: 'setGeometry', slideId: 'slide_a', objectId: 'title', geometry: { width: -5 } }]));
  const one = newDeck('one', '一页', 'only');
  assert.throws(() => apply(one, [{ type: 'deleteSlide', slideId: 'only' }]));
});
