import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, defaultFooter, normalizeParagraphs, parseDeck, dependenciesFor, dependencyValue, footerElements, footerSchema, makeElement, newDeck, type Deck, type Operation } from './index.ts';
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

test('原生页码随真实顺序更新并可撤销，单页历史投影与普通数字文本使用原值', () => {
  const base = newDeck('fields','页码','cover');
  base.firstSlideNumber = 7;
  const label = makeElement({id:'label',type:'text',paragraphs:[{runs:[{text:'第 '},{text:'8',field:'slideNumber'},{text:' 页 · 2026'}]}]});
  const { deck } = apply(base,[{type:'addSlide',slideId:'body',name:'正文',elements:[label,makeElement({id:'old_number',type:'text',text:'8'})]}]);
  assert.equal(deck.slides[1].elements[0].text,'第 8 页 · 2026');
  assert.equal(parseDeck({...deck,slides:[deck.slides[1]]}).slides[0].elements[0].text,'第 8 页 · 2026');
  const moved = apply(deck,[{type:'reorderSlides',slideIds:['body','cover']}]);
  const updated = moved.deck.slides[0].elements[0];
  assert.equal(updated.text,'第 7 页 · 2026');
  assert.equal(updated.fieldVersions.text,deck.slides[1].elements[0].fieldVersions.text+1);
  assert.equal(normalizeParagraphs(updated.paragraphs!,updated)[0].runs[1].field,'slideNumber');
  assert.equal(moved.deck.slides[0].elements[1].text,'8');
  const restored = applyBatch(moved.deck,{idempotencyKey:'undo',readSet:moved.undoReadSet,ops:moved.inverse},{restore:true}).deck;
  assert.equal(restored.slides[1].elements[0].text,'第 8 页 · 2026');
  assert.equal(restored.slides[1].elements[0].paragraphs![0].runs[1].field,'slideNumber');
});
