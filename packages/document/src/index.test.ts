import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, DocumentError, layoutText, layoutWarnings, makeElement, newDeck, resolveRunStyle, type Deck, type Operation } from './index.ts';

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
test('旧文稿新增文字样式后，撤销正确恢复未声明的默认样式', () => {
  const base = sample();
  delete base.slides[0].elements[0].style.italic;
  delete base.slides[0].elements[0].style.underline;
  delete base.slides[0].elements[0].style.lineHeight;
  const changed = apply(base, [{ type: 'setStyle', slideId: 'slide_a', objectId: 'title', style: { italic: true, underline: true, lineHeight: 1.5 } }]);
  const colorChanged = apply(changed.deck, [{ type: 'setStyle', slideId: 'slide_a', objectId: 'title', style: { color: '#FF0000' } }]).deck;
  assert.equal(colorChanged.slides[0].elements[0].style.italic, true);
  assert.equal(colorChanged.slides[0].elements[0].style.lineHeight, 1.5);
  const restored = applyBatch(changed.deck, { idempotencyKey: 'undo_format', readSet: changed.undoReadSet, ops: changed.inverse }).deck;
  assert.deepEqual(restored.slides[0].elements[0].style, base.slides[0].elements[0].style);
  assert.equal(resolveRunStyle(restored.slides[0].elements[0]).italic, false);
  assert.equal(resolveRunStyle(restored.slides[0].elements[0]).underline, false);
  assert.deepEqual(layoutText(restored.slides[0].elements[0]), layoutText(base.slides[0].elements[0]));
});
test('调整层级后撤销，保留之后发生的文字修改', () => {
  const base = apply(sample(), [{ type: 'addElement', slideId: 'slide_a', element: makeElement({ id: 'box', type: 'rect' }) }]).deck;
  const ordered = apply(base, [{ type: 'reorderElements', slideId: 'slide_a', objectIds: ['box', 'title'] }]);
  assert.deepEqual(ordered.deck.slides[0].elements.map(e => e.id), ['box', 'title']);
  const edited = apply(ordered.deck, [{ type: 'setText', slideId: 'slide_a', objectId: 'title', text: '层级调整后的新内容' }]).deck;
  const restored = applyBatch(edited, { idempotencyKey: 'undo_order', readSet: ordered.undoReadSet, ops: ordered.inverse }).deck;
  assert.deepEqual(restored.slides[0].elements.map(e => e.id), ['title', 'box']);
  assert.equal(restored.slides[0].elements[0].text, '层级调整后的新内容');
  assert.throws(() => apply(base, [{ type: 'reorderElements', slideId: 'slide_a', objectIds: ['title'] }]));
});
test('旋转对象按可见边界检查越界，不因未旋转框为负坐标误报', () => {
  const inside = apply(sample(), [{ type: 'setGeometry', slideId: 'slide_a', objectId: 'title', geometry: { x: -125, y: 285, width: 400, height: 150, rotation: 90 } }]).deck;
  assert.equal(layoutWarnings(inside).length, 0);
  const outside = apply(inside, [{ type: 'setGeometry', slideId: 'slide_a', objectId: 'title', geometry: { x: -130 } }]).deck;
  assert.equal(layoutWarnings(outside).length, 1);
});
