import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, batchSchema, maxOperationsPerBatch, defaultStyle, dependenciesFor, makeElement, newDeck, themes, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) { return applyBatch(deck, { idempotencyKey: 'theme_test', readSet: dependenciesFor(deck, ops), ops }, { restore }); }
function fixture() {
  const deck = newDeck('theme_deck', '主题', 'slide');
  const elements = [makeElement({ id: 'heading', type: 'text', style: { ...defaultStyle, bold: true } }),
    makeElement({ id: 'body', type: 'text', paragraphs: [{ runs: [{ text: '继承' }, { text: '红色强调', style: { color: '#FF0000', fontFamily: 'Arial' } }] }] }),
    makeElement({ id: 'shape', type: 'rect' }), makeElement({ id: 'custom', type: 'text', style: { ...defaultStyle, color: '#A80012', fontFamily: 'Arial' } }),
    makeElement({ id: 'locked', type: 'rect', locked: true })];
  return apply(deck, elements.map(element => ({ type: 'addElement', slideId: 'slide', element }))).deck;
}
test('整稿主题更新继承样式和背景，保留手工颜色/字体、局部文字与锁定对象', () => {
  const deck = fixture(), theme = { ...themes[3], fonts: { heading: 'Arial', body: 'Noto Sans CJK SC' } };
  const result = apply(deck, [{ type: 'setTheme', theme }]);
  const slide = result.deck.slides[0], [heading, body, shape, custom, locked] = slide.elements;
  assert.equal(slide.background, theme.colors.background); assert.equal(slide.themeBackground, true);
  assert.equal(heading.style.color, theme.colors.heading); assert.equal(heading.style.fontFamily, 'Arial');
  assert.equal(body.style.color, theme.colors.text); assert.equal(shape.style.fill, theme.colors.softAccent);
  assert.deepEqual(body.paragraphs, deck.slides[0].elements[1].paragraphs); assert.equal(custom.style.color, '#A80012'); assert.equal(custom.style.fontFamily, 'Arial');
  assert.deepEqual(locked, deck.slides[0].elements[4]);
  const second = apply(result.deck, [{ type: 'setTheme', theme: themes[2] }]).deck;
  assert.equal(second.slides[0].background, themes[2].colors.background);
  assert.equal(second.slides[0].elements[0].style.fontFamily, themes[2].fonts.heading);
});
test('手工覆盖解除对应字段继承，其他字段继续跟随；主题撤销保留后续正文', () => {
  const first = apply(fixture(), [{ type: 'setTheme', theme: themes[3] }]);
  const manual = apply(first.deck, [{ type: 'setStyle', slideId: 'slide', objectId: 'heading', style: { color: '#F5F7FC', fontFamily: 'Arial' } }, { type: 'setBackground', slideId: 'slide', background: '#19243B' }]).deck;
  const next = apply(manual, [{ type: 'setTheme', theme: themes[2] }]).deck;
  assert.equal(next.slides[0].background, '#19243B'); assert.equal(next.slides[0].elements[0].style.color, '#F5F7FC'); assert.equal(next.slides[0].elements[0].style.fontFamily, 'Arial');
  assert.equal(next.slides[0].elements[2].style.fill, themes[2].colors.softAccent);
  const text = apply(first.deck, [{ type: 'setText', slideId: 'slide', objectId: 'heading', text: '后来修改的标题' }]).deck;
  const undone = applyBatch(text, { idempotencyKey: 'undo_theme', readSet: first.undoReadSet, ops: first.inverse }, { restore: true }).deck;
  assert.equal(undone.theme, undefined); assert.equal(undone.slides[0].elements[0].text, '后来修改的标题'); assert.equal(undone.slides[0].elements[0].style.color, defaultStyle.color);
  assert.equal(undone.slides[0].themeBackground, undefined); assert.equal(undone.slides[0].elements[0].style.theme, undefined);
});
test('新页继承背景，声明主题角色的 Agent 对象采用当前主题；恢复副本保留原样', () => {
  const deck = apply(fixture(), [{ type: 'setTheme', theme: themes[3] }]).deck;
  const element = makeElement({ id: 'new', type: 'text', style: { ...defaultStyle, theme: { color: 'heading', fontFamily: 'heading' } } });
  const next = apply(deck, [{ type: 'addSlide', slideId: 'new_slide', name: '新页', elements: [element] }]).deck;
  assert.equal(next.slides[1].background, themes[3].colors.background); assert.equal(next.slides[1].themeBackground, true);
  assert.equal(next.slides[1].elements[0].style.color, themes[3].colors.heading);
  const following = apply(deck, [{ type: 'addSlide', slideId: 'follow_latest', name: '继承最新主题', background: '#FFFFFF', themeBackground: true }]).deck;
  assert.equal(following.slides[1].background, themes[3].colors.background);
  const restored = apply(deck, [{ type: 'addSlide', slideId: 'restored_slide', name: '恢复页', background: '#FFFFFF', elements: [element] }], true).deck;
  assert.equal(restored.slides[1].background, '#FFFFFF'); assert.equal(restored.slides[1].elements[0].style.color, defaultStyle.color);
});
test('整稿提案基于实际整稿版本，等待期间任何修改都会阻止过期主题', () => {
  const deck = fixture(), ops: Operation[] = [{ type: 'setTheme', theme: themes[3] }], readSet = dependenciesFor(deck, ops);
  assert.deepEqual(readSet, [{ targetId: deck.id, field: 'all', version: deck.revision }]);
  const moved = apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'shape', geometry: { x: 300 } }]).deck;
  assert.throws(() => applyBatch(moved, { idempotencyKey: 'old_theme', readSet, ops }), /内容已被修改/);
});
test('主题超过公共操作批次上限时一次撤销仍完整，公共请求限制保持生效', () => {
  let deck = newDeck('large_theme', '大文稿', 'slide0');
  deck = apply(deck, Array.from({ length: Math.ceil(maxOperationsPerBatch/80)+1 }, (_, page) => ({ type: 'addSlide' as const, slideId: `slide${page + 1}`, name: '正文', elements: Array.from({ length: 80 }, (_, i) => makeElement({ id: `element_${page}_${i}`, type: 'rect' })) }))).deck;
  const result = apply(deck, [{ type: 'setTheme', theme: themes[3] }]);
  assert.ok(result.inverse.length > maxOperationsPerBatch); assert.equal(batchSchema.safeParse({ idempotencyKey: 'public', readSet: result.undoReadSet, ops: result.inverse }).success, false);
  const restored = applyBatch(result.deck, { idempotencyKey: 'restore_large_theme', readSet: result.undoReadSet, ops: result.inverse }, { restore: true }).deck;
  assert.equal(restored.theme, undefined); assert.ok(restored.slides.every(s => s.background === '#FFFFFF' && s.elements.every(e => e.style.fill === defaultStyle.fill && e.style.theme === undefined)));
});

test('显式恢复主题角色立即采用当前值，外部请求不能仅改主题元数据绕过内容更新', () => {
  const deck = apply(fixture(), [{ type: 'setTheme', theme: themes[3] }]).deck;
  const changed = apply(deck, [{ type: 'setStyle', slideId: 'slide', objectId: 'custom', style: { theme: { color: 'accent', fontFamily: 'heading' } } }]).deck;
  assert.equal(changed.slides[0].elements[3].style.color, themes[3].colors.accent);
  assert.throws(() => apply(deck, [{ type: 'setTheme', theme: themes[2], applyToContent: false }]), /仅供服务端撤销恢复/);
});
