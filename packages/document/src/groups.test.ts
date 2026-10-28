import test from 'node:test';
import assert from 'node:assert/strict';
import { alignSelection, applyBatch, dependenciesFor, expandSelection, makeElement, newDeck, selectionBounds, selectionUnits, translateUnits, type Deck, type Operation } from './index.ts';

function apply(deck: Deck, ops: Operation[], restore = false) {
  return applyBatch(deck, { idempotencyKey: 'groups_test', readSet: dependenciesFor(deck, ops), ops }, { restore });
}
function fixture() {
  const deck = newDeck('deck', '组合', 'slide');
  return apply(deck, ['a', 'gap', 'b', 'c'].map((id, index) => ({ type: 'addElement', slideId: 'slide',
    element: makeElement({ id, type: index === 2 ? 'text' : 'rect', text: id, geometry: { x: 100 + index * 200, y: 150 + index * 30, width: 100, height: 80, rotation: index === 2 ? 30 : 0 } }) }))).deck;
}
const group: Operation = { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合 1', objectIds: ['a', 'b'] };

test('组合保持对象 ID/内容/位置，连续排列成员，撤销恢复原层级', () => {
  const base = fixture(), changed = apply(base, [group]);
  assert.deepEqual(changed.deck.slides[0].elements.map(e => e.id), ['gap', 'a', 'b', 'c']);
  assert.deepEqual(changed.deck.slides[0].groups?.[0].objectIds, ['a', 'b']);
  for (const e of changed.deck.slides[0].elements) assert.deepEqual(e, base.slides[0].elements.find(old => old.id === e.id));
  const restored = applyBatch(changed.deck, { idempotencyKey: 'undo', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.deepEqual(restored.slides[0].elements, base.slides[0].elements);
  assert.equal(restored.slides[0].groups?.length, 0);
});

test('解组及其撤销保留后续文字和几何修改，组合 ID 不可被普通请求复用', () => {
  const grouped = apply(fixture(), [group]).deck;
  const ungrouped = apply(grouped, [{ type: 'ungroupElements', slideId: 'slide', groupId: 'group' }]);
  const edited = apply(ungrouped.deck, [{ type: 'setText', slideId: 'slide', objectId: 'b', text: '保留的新内容' }, { type: 'setGeometry', slideId: 'slide', objectId: 'a', geometry: { x: 250 } }]).deck;
  const restored = applyBatch(edited, { idempotencyKey: 'undo_ungroup', readSet: ungrouped.undoReadSet, ops: ungrouped.inverse }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements.find(e => e.id === 'b')?.text, '保留的新内容');
  assert.equal(restored.slides[0].elements.find(e => e.id === 'a')?.geometry.x, 250);
  assert.throws(() => apply(ungrouped.deck, [group]));
});

test('旧组移动在解组后冲突；非法成员、重叠和拆散组合的层级请求原子拒绝', () => {
  const grouped = apply(fixture(), [group]).deck;
  const ops: Operation[] = ['a', 'b'].map(objectId => ({ type: 'setGeometry', slideId: 'slide', objectId, geometry: { x: 300 } }));
  const batch = { idempotencyKey: 'old_move', readSet: dependenciesFor(grouped, ops), ops };
  assert.ok(batch.readSet.some(d => d.field === 'groups'));
  const ungrouped = apply(grouped, [{ type: 'ungroupElements', slideId: 'slide', groupId: 'group' }]).deck;
  assert.throws(() => applyBatch(ungrouped, batch));
  assert.throws(() => apply(fixture(), [{ ...group, objectIds: ['a', 'missing'] }]));
  assert.throws(() => apply(grouped, [{ ...group, groupId: 'overlap', objectIds: ['b', 'c'] }]));
  assert.throws(() => apply(grouped, [{ type: 'reorderElements', slideId: 'slide', objectIds: ['a', 'gap', 'b', 'c'] }]));
  assert.throws(() => apply(grouped, [{ type: 'deleteElement', slideId: 'slide', objectId: 'a' }]));
});

test('组合整体参与对齐，保持旋转成员的内部位置关系', () => {
  const grouped = apply(fixture(), [group]).deck, slide = grouped.slides[0];
  assert.deepEqual(expandSelection(slide, ['group']), ['a', 'b']);
  assert.deepEqual(expandSelection(slide, ['b']), ['a', 'b']);
  const units = selectionUnits(slide, ['a', 'b', 'c']);
  assert.equal(units.length, 2);
  const changes = translateUnits(slide, alignSelection(units, 'left', { x: 0, y: 0, width: 1280, height: 720 }));
  const a = changes.find(e => e.id === 'a')!, b = changes.find(e => e.id === 'b')!;
  assert.ok(Math.abs((b.geometry.x - a.geometry.x) - 400) < .001);
  assert.equal(b.geometry.rotation, 30);
  assert.ok(Math.abs(selectionBounds([a, b])!.x) < .001);
});

test('删除整组及页面可撤销，恢复组合与全部原生对象', () => {
  const grouped = apply(fixture(), [group]).deck;
  const deleted = apply(grouped, [{ type: 'ungroupElements', slideId: 'slide', groupId: 'group' }, ...['a', 'b'].map(objectId => ({ type: 'deleteElement' as const, slideId: 'slide', objectId }))]);
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'undo_delete', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.deepEqual(restored.slides[0].groups?.[0].objectIds, ['a', 'b']);
  const two = apply(grouped, [{ type: 'addSlide', slideId: 'other', name: '第二页' }]).deck;
  const removed = apply(two, [{ type: 'deleteSlide', slideId: 'slide' }]);
  const back = applyBatch(removed.deck, { idempotencyKey: 'undo_slide', readSet: removed.undoReadSet, ops: removed.inverse }, { restore: true }).deck;
  assert.equal(back.slides[0].groups?.[0].id, 'group');
  assert.deepEqual(back.slides[0].elements.map(e => e.id), ['gap', 'a', 'b', 'c']);
});
