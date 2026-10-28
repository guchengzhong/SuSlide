import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, DocumentError, makeElement, newDeck, type Deck, type Operation } from './index.ts';

function apply(deck: Deck, ops: Operation[], actorRole: 'editor' | 'agent' = 'editor') {
  return applyBatch(deck, { idempotencyKey: 'state_test', readSet: dependenciesFor(deck, ops), ops }, { actorRole });
}
function fixture() {
  const deck = newDeck('state_deck', '状态', 'slide');
  return apply(deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', text: '受保护的事实' }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'shape', type: 'rect' }) }, { type: 'addSlide', slideId: 'other', name: '第二页' }]).deck;
}
test('锁定由服务端阻止内容、样式、几何、删除及整页删除，混合批次不部分写入', () => {
  const base = apply(fixture(), [{ type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { locked: true } }]).deck;
  const forbidden: Operation[] = [
    { type: 'setText', slideId: 'slide', objectId: 'text', text: '不得覆盖' },
    { type: 'setRichText', slideId: 'slide', objectId: 'text', paragraphs: [{ runs: [{ text: '不得用富文本绕过锁定' }] }] },
    { type: 'setGeometry', slideId: 'slide', objectId: 'text', geometry: { x: 400 } },
    { type: 'setStyle', slideId: 'slide', objectId: 'text', style: { bold: true } },
    { type: 'deleteElement', slideId: 'slide', objectId: 'text' }, { type: 'deleteSlide', slideId: 'slide' },
    { type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { hidden: true } },
  ];
  for (const op of forbidden) assert.throws(() => apply(base, [{ type: 'setGeometry', slideId: 'slide', objectId: 'shape', geometry: { x: 666 } }, op]),
    (error: unknown) => error instanceof DocumentError && error.code === 'OBJECT_LOCKED');
  assert.equal(base.slides[0].elements[1].geometry.x, 120);
});
test('锁定后旧 Agent 修改被拒绝；Agent 不能先解锁绕过保护，人工可显式解锁', () => {
  const base = fixture();
  const ops: Operation[] = [{ type: 'setText', slideId: 'slide', objectId: 'text', text: '旧提案' }];
  const batch = { idempotencyKey: 'stale', readSet: dependenciesFor(base, ops), ops };
  const locked = apply(base, [{ type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { locked: true } }]).deck;
  assert.throws(() => applyBatch(locked, batch, { actorRole: 'agent' }), (error: unknown) => error instanceof DocumentError && error.code === 'OBJECT_LOCKED');
  const unlock: Operation = { type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { locked: false } };
  assert.throws(() => apply(locked, [unlock, ...ops], 'agent'), (error: unknown) => error instanceof DocumentError && error.code === 'AGENT_CANNOT_UNLOCK');
  assert.equal(apply(locked, [unlock, ...ops]).deck.slides[0].elements[0].text, '旧提案');
});
test('锁定/隐藏支持独立版本和撤销，撤销隐藏保留之后的正文修改', () => {
  const base = fixture();
  const hidden = apply(base, [{ type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { hidden: true } }]);
  const edited = apply(hidden.deck, [{ type: 'setText', slideId: 'slide', objectId: 'text', text: '更新正文' }]).deck;
  const restored = applyBatch(edited, { idempotencyKey: 'undo_hidden', readSet: hidden.undoReadSet, ops: hidden.inverse }).deck;
  assert.equal(restored.slides[0].elements[0].text, '更新正文');
  assert.equal(restored.slides[0].elements[0].hidden, false);
  const later = apply(hidden.deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { locked: true } }]).deck;
  assert.throws(() => applyBatch(later, { idempotencyKey: 'undo_old', readSet: hidden.undoReadSet, ops: hidden.inverse }));
});
test('锁定组内任一成员时不能解组；整组几何提交在锁定成员处原子失败', () => {
  const grouped = apply(fixture(), [{ type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['text', 'shape'] }]).deck;
  const locked = apply(grouped, [{ type: 'setObjectState', slideId: 'slide', objectId: 'shape', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, [{ type: 'ungroupElements', slideId: 'slide', groupId: 'group' }]));
  assert.throws(() => apply(locked, ['text', 'shape'].map(objectId => ({ type: 'setGeometry', slideId: 'slide', objectId, geometry: { x: 700 } }))));
  assert.equal(locked.slides[0].elements[0].geometry.x, 120);
});

test('可撤销未改动的新建锁定对象或页面，但后续保护变化会使创建撤销过期', () => {
  const base = fixture();
  const created = apply(base, [{ type: 'addSlide', slideId: 'locked_copy', name: '受保护副本', elements: [makeElement({ id: 'locked_new', type: 'rect', locked: true })] }]);
  const removed = applyBatch(created.deck, { idempotencyKey: 'undo_create', readSet: created.undoReadSet, ops: created.inverse }, { restore: true }).deck;
  assert.equal(removed.slides.length, base.slides.length);
  const edited = apply(created.deck, [{ type: 'setObjectState', slideId: 'locked_copy', objectId: 'locked_new', state: { locked: false } }]).deck;
  assert.throws(() => applyBatch(edited, { idempotencyKey: 'undo_stale', readSet: created.undoReadSet, ops: created.inverse }, { restore: true }));
  const added = apply(base, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'new_locked', type: 'rect', locked: true }) }]);
  const restored = applyBatch(added.deck, { idempotencyKey: 'undo_new', readSet: added.undoReadSet, ops: added.inverse }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements.length, 2);
});
