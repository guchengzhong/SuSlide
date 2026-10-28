import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, defaultLogoBox, dependenciesFor, dependencyValue, logoElements, logoSchema, makeElement, newDeck, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[]) { return applyBatch(deck, { idempotencyKey: 'logo_test', readSet: dependenciesFor(deck, ops), ops }); }
const logo = { assetId: 'brand', box: { ...defaultLogoBox }, opacity: .8, showOnFirstSlide: true };
test('整稿 Logo 作为共享设置派生显示，新页继承、首页隐藏随页序变化，正文不混入 Logo', () => {
  const empty = newDeck('logo_deck', '品牌', 'first'); assert.deepEqual(logoElements(empty, empty.slides[0]), []);
  const deck = apply(empty, [{ type: 'setLogo', logo }, { type: 'addSlide', slideId: 'second', name: '正文' }]).deck;
  assert.ok(deck.slides.every(s => s.elements.length === 0 && logoElements(deck, s)[0].assetId === 'brand'));
  assert.equal(logoElements(deck, deck.slides[0])[0].image!.fit, 'contain');
  const hidden = apply(deck, [{ type: 'setLogo', logo: { ...logo, showOnFirstSlide: false } }]).deck;
  assert.equal(logoElements(hidden, hidden.slides[0]).length, 0); assert.equal(logoElements(hidden, hidden.slides[1]).length, 1);
  const reordered = apply(hidden, [{ type: 'reorderSlides', slideIds: ['second', 'first'] }]).deck;
  assert.equal(logoElements(reordered, reordered.slides[0]).length, 0); assert.equal(logoElements(reordered, reordered.slides[1]).length, 1);
});
test('Logo 仅依赖独立版本，撤销/移除保留后续正文；旧 Logo 不覆盖新设置', () => {
  const deck = newDeck('logo_undo', '品牌', 'slide'), updated = apply(deck, [{ type: 'setLogo', logo }]);
  const typed = apply(updated.deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'body', type: 'text', text: '后续正文' }) }]).deck;
  const undone = applyBatch(typed, { idempotencyKey: 'undo_logo', readSet: updated.undoReadSet, ops: updated.inverse }, { restore: true }).deck;
  assert.equal(undone.logo, undefined); assert.equal(undone.slides[0].elements[0].text, '后续正文');
  const oldOps: Operation[] = [{ type: 'setLogo', logo }], old = { idempotencyKey: 'old_logo', readSet: dependenciesFor(deck, oldOps), ops: oldOps };
  assert.throws(() => applyBatch(updated.deck, old), /内容已被修改/);
  assert.equal(dependencyValue(deck, { targetId: deck.id, field: 'logo' }), null); assert.ok(!('logo' in (dependencyValue(deck, { targetId: deck.id, field: 'all' }) as object)));
  assert.equal(apply(updated.deck, [{ type: 'setLogo', logo: null }]).deck.logo, undefined);
});
test('Logo 拒绝越界图框/非法资源，派生 ID 避开用户对象', () => {
  assert.equal(logoSchema.safeParse({ ...logo, box: { x: 1200, y: 0, width: 200, height: 48 } }).success, false);
  assert.equal(logoSchema.safeParse({ ...logo, opacity: 2 }).success, false); assert.equal(logoSchema.safeParse({ ...logo, assetId: '' }).success, false);
  const empty = newDeck('logo_ids', '品牌', 'slide'); const deck = apply(empty, [{ type: 'setLogo', logo }, { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'mappt_logo_slide', type: 'rect' }) }]).deck;
  assert.equal(logoElements(deck, deck.slides[0])[0].id, 'mappt_logo_slide_1');
});
