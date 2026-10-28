import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, defaultFooter, dependenciesFor, dependencyValue, footerElements, footerSchema, makeElement, newDeck, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[]) { return applyBatch(deck, { idempotencyKey: 'footer_test', readSet: dependenciesFor(deck, ops), ops }); }
const footer = { ...defaultFooter, text: '项目计划 · 内部讨论', showSlideNumber: true };
test('整稿页脚不改正文对象，旧文稿默认关闭，首页隐藏，排序后重新计算页码', () => {
  const deck = newDeck('footer_deck', '页码', 'first');
  assert.equal(footerElements(deck, deck.slides[0]).length, 0);
  const configured = apply(deck, [{ type: 'setFooter', footer }, { type: 'addSlide', slideId: 'second', name: '正文' }]).deck;
  assert.equal(configured.slides[0].elements.length, 0); assert.equal(footerElements(configured, configured.slides[0]).length, 0);
  assert.equal(footerElements(configured, configured.slides[1])[1].element.text, '2');
  const reordered = apply(configured, [{ type: 'reorderSlides', slideIds: ['second', 'first'] }]).deck;
  assert.equal(footerElements(reordered, reordered.slides[0]).length, 0); assert.equal(footerElements(reordered, reordered.slides[1])[1].element.text, '2');
  const all = apply(reordered, [{ type: 'setFooter', footer: { ...footer, showOnFirstSlide: true } }]).deck;
  assert.equal(footerElements(all, all.slides[0])[1].element.text, '1');
});
test('页脚独立版本可撤销且保留后来正文修改；旧页脚请求不覆盖新配置', () => {
  const deck = newDeck('undo_footer', '页脚', 'slide');
  const updated = apply(deck, [{ type: 'setFooter', footer }]);
  const content = apply(updated.deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'body', type: 'text', text: '后续内容' }) }]).deck;
  const restored = applyBatch(content, { idempotencyKey: 'undo_footer', readSet: updated.undoReadSet, ops: updated.inverse }).deck;
  assert.equal(restored.footer!.text, ''); assert.equal(restored.slides[0].elements[0].text, '后续内容');
  const old = { idempotencyKey: 'stale_footer', readSet: dependenciesFor(deck, [{ type: 'setFooter', footer }]), ops: [{ type: 'setFooter' as const, footer }] };
  assert.throws(() => applyBatch(content, old), /内容已被修改/);
  assert.deepEqual(dependencyValue(deck, { targetId: deck.id, field: 'footer' }), defaultFooter);
  assert.ok(!('footer' in (dependencyValue(deck, { targetId: deck.id, field: 'all' }) as object)));
});
test('页脚拒绝溢出/多行/非法字号；派生对象 ID 避开用户内容', () => {
  assert.equal(footerSchema.safeParse({ ...footer, text: '测'.repeat(200), fontSizePt: 24 }).success, false);
  assert.equal(footerSchema.safeParse({ ...footer, text: '两行\n文字' }).success, false);
  assert.equal(footerSchema.safeParse({ ...footer, fontSizePt: 4 }).success, false);
  const deck = newDeck('collision', 'ID', 'slide');
  const result = apply(deck, [{ type: 'setFooter', footer: { ...footer, showOnFirstSlide: true } }, { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'mappt_footer_slide', type: 'text' }) }]).deck;
  assert.equal(footerElements(result, result.slides[0])[0].element.id, 'mappt_footer_slide_1');
});
