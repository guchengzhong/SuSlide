import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, detachPlaceholders, elementInputSchema, layoutSlots, makeElement, newDeck, resolveEndpoint, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) { return applyBatch(deck, { idempotencyKey: 'picture_slot', readSet: dependenciesFor(deck, ops), ops }, { restore }); }
function fixture() {
  const deck = newDeck('picture_slot_deck', '图文', 'slide');
  return apply(deck, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'picture', slots: { title: 'title', body: 'body', picture: 'picture' } } },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'picture', anchor: 'right' }, end: { x: 1200, y: 600 }, endArrow: true } }) }]).deck;
}
test('八种内容版式与空白共用正式角色，图文版式新建空图框而非伪造图片', () => {
  assert.deepEqual(Object.keys(layoutSlots), ['blank', 'title', 'content', 'columns', 'agenda', 'section', 'picture', 'closing', 'data']);
  for (const [type, slots] of Object.entries(layoutSlots)) { assert.ok(slots.every(s => s.kind === (s.role === 'data' ? 'data' : s.role === 'picture' ? 'image' : 'text'))); assert.ok(slots.every(s => s.geometry.x >= 0 && s.geometry.x + s.geometry.width <= 1280)); }
  const e = fixture().slides[0].elements[2]; assert.equal(e.emptyImage, true); assert.equal(e.assetId, undefined); assert.equal(e.image!.fit, 'cover');
  assert.equal(elementInputSchema.safeParse(makeElement({ id: 'invalid', type: 'image' })).success, false);
  assert.equal(elementInputSchema.safeParse(makeElement({ id: 'invalid', type: 'image', emptyImage: true, assetId: 'asset' })).success, false);
});
test('填图/替换/清空保持图框 ID、几何、角色与连接；首次填图可独立撤销', () => {
  const deck = fixture(), before = deck.slides[0].elements[2], line = deck.slides[0].elements[3];
  const filled = apply(deck, [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'asset', fit: 'contain', crop: { x: 1 / 3, y: 0, width: 1 / 3, height: 1 } } }]);
  const e = filled.deck.slides[0].elements[2]; assert.equal(e.emptyImage, undefined); assert.equal(e.assetId, 'asset'); assert.deepEqual(e.geometry, before.geometry); assert.equal(filled.deck.slides[0].layout!.slots.picture, e.id);
  assert.deepEqual(resolveEndpoint(filled.deck.slides[0], line.connector!.start), resolveEndpoint(deck.slides[0], line.connector!.start));
  const moved = apply(filled.deck, [{ type: 'setGeometry', slideId: 'slide', objectId: e.id, geometry: { x: 500 } }, { type: 'setStyle', slideId: 'slide', objectId: e.id, style: { opacity: .5 } }]).deck;
  const undone = applyBatch(moved, { idempotencyKey: 'undo_fill', readSet: filled.undoReadSet, ops: filled.inverse }, { restore: true }).deck.slides[0].elements[2];
  assert.equal(undone.emptyImage, true); assert.equal(undone.assetId, undefined); assert.equal(undone.geometry.x, 500); assert.equal(undone.style.opacity, .5);
  const clear = apply(filled.deck, [{ type: 'setImage', slideId: 'slide', objectId: e.id, image: { assetId: null } }]);
  assert.equal(clear.deck.slides[0].elements[2].emptyImage, true);
  const restored = applyBatch(clear.deck, { idempotencyKey: 'undo_clear', readSet: clear.undoReadSet, ops: clear.inverse }, { restore: true }).deck.slides[0].elements[2];
  assert.equal(restored.assetId, 'asset'); assert.deepEqual(restored.image, e.image);
});
test('重置图片位置保留图片原图/裁剪/适应，角色只能绑定正确类型', () => {
  const filled = apply(fixture(), [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'asset', crop: { x: .2, y: .1, width: .5, height: .8 }, fit: 'contain' } }, { type: 'setGeometry', slideId: 'slide', objectId: 'picture', geometry: { x: 300 } }]).deck;
  const result = apply(filled, [{ type: 'applyLayout', slideId: 'slide', layout: filled.slides[0].layout! }]).deck;
  assert.equal(result.slides[0].elements[2].geometry.x, 620); assert.deepEqual(result.slides[0].elements[2].image, filled.slides[0].elements[2].image);
  assert.throws(() => apply(filled, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'picture', slots: { title: 'title', body: 'body', picture: 'body' } } }]));
});
test('空图框转换/复制后仍可使用，锁定和过期版本拒绝新填图', () => {
  const deck = fixture();
  const ops: Operation[] = [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'old_result' } }], old = { idempotencyKey: 'old_fill', readSet: dependenciesFor(deck, ops), ops };
  const filled = apply(deck, [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'human' } }]).deck;
  assert.throws(() => applyBatch(filled, old), /内容已被修改/);
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'picture', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, ops), /已锁定/);
  const detached = apply(deck, detachPlaceholders(deck.slides[0], ['picture'])).deck;
  assert.equal(detached.slides[0].elements[2].emptyImage, true); assert.equal(detached.slides[0].layout!.slots.picture, undefined);
  const copy = makeElement({ ...detached.slides[0].elements[2], id: 'copy' }); assert.equal(copy.emptyImage, true);
  assert.equal(apply(detached, [{ type: 'addElement', slideId: 'slide', element: copy }]).deck.slides[0].elements.at(-1)!.emptyImage, true);
});

test('解除图片角色只检查实际变化的对象，不受未改动的锁定标题影响', () => {
  const deck = apply(fixture(), [{ type: 'setObjectState', slideId: 'slide', objectId: 'title', state: { locked: true } }]).deck;
  const ops = detachPlaceholders(deck.slides[0], ['picture']);
  assert.ok(!dependenciesFor(deck, ops).some(d => d.targetId === 'title'));
  const changed = apply(deck, ops), result = changed.deck;
  const undone = applyBatch(result, { idempotencyKey: 'undo_detach_picture', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.equal(undone.slides[0].layout!.slots.picture, 'picture'); assert.equal(undone.slides[0].elements[0].locked, true);
  assert.equal(result.slides[0].layout!.slots.picture, undefined); assert.deepEqual(result.slides[0].elements[0], deck.slides[0].elements[0]);
  assert.equal(result.slides[0].elements[2].emptyImage, true);
});
