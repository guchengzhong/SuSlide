import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, copySlideLayout, dependenciesFor, detachPlaceholders, makeElement, newDeck, placeholderRole, slideLayoutSchema, themes, type Deck, type Operation, type SlideLayout } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) { return applyBatch(deck, { idempotencyKey: 'layout_test', readSet: dependenciesFor(deck, ops), ops }, { restore }); }
const content: SlideLayout = { type: 'content', slots: { title: 'title', body: 'body' } };
function fixture() {
  const deck = newDeck('layouts', '版式', 'slide');
  return apply(deck, [{ type: 'applyLayout', slideId: 'slide', layout: content }, { type: 'setText', slideId: 'slide', objectId: 'title', text: '保留标题' },
    { type: 'setRichText', slideId: 'slide', objectId: 'body', paragraphs: [{ runs: [{ text: '保留' }, { text: '局部红字', style: { color: '#FF0000' } }] }] },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'custom', type: 'rect' }) }]).deck;
}
test('同批建立占位符并填入正文，保存正式角色与几何，空提示不成为文稿文字', () => {
  const deck = fixture(), [title, body] = deck.slides[0].elements;
  assert.deepEqual(deck.slides[0].layout, content); assert.equal(placeholderRole(deck.slides[0], title.id), 'title');
  assert.equal(title.text, '保留标题'); assert.equal(body.text, '保留局部红字'); assert.equal(body.geometry.width, 1090);
  const empty = apply(newDeck('empty_layout', '空页', 'slide'), [{ type: 'applyLayout', slideId: 'slide', layout: content }]).deck;
  assert.ok(empty.slides[0].elements.every(e => e.text === '' && !e.paragraphs));
});
test('切换双栏保留 ID/文字/局部格式/自定义对象，减少栏数后多余内容保留为普通文本框', () => {
  const original = fixture(), custom = original.slides[0].elements[2];
  const columns: SlideLayout = { type: 'columns', slots: { title: 'title', body: 'body', body2: 'right' } };
  const result = apply(original, [{ type: 'applyLayout', slideId: 'slide', layout: columns }, { type: 'setText', slideId: 'slide', objectId: 'right', text: '右栏也要保留' }]).deck;
  assert.equal(result.slides[0].elements.find(e => e.id === 'body')!.geometry.width, 510);
  assert.deepEqual(result.slides[0].elements.find(e => e.id === 'body')!.paragraphs, original.slides[0].elements[1].paragraphs);
  assert.deepEqual(result.slides[0].elements.find(e => e.id === 'custom'), custom);
  const single = apply(result, [{ type: 'applyLayout', slideId: 'slide', layout: content }]).deck;
  assert.equal(single.slides[0].elements.find(e => e.id === 'right')!.text, '右栏也要保留'); assert.equal(placeholderRole(single.slides[0], 'right'), undefined);
  const blank = apply(single, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'blank', slots: {} } }]).deck;
  assert.equal(blank.slides[0].elements.length, 4); assert.deepEqual(blank.slides[0].layout, { type: 'blank', slots: {} });
});
test('一次撤销版式保留后来正文和自定义对象；新占位符有后续内容时不允许撤销删除', () => {
  const original = fixture(), columns: SlideLayout = { type: 'columns', slots: { title: 'title', body: 'body', body2: 'right' } };
  const changed = apply(original, [{ type: 'applyLayout', slideId: 'slide', layout: columns }]);
  const typed = apply(changed.deck, [{ type: 'setText', slideId: 'slide', objectId: 'title', text: '后来的标题' }, { type: 'setGeometry', slideId: 'slide', objectId: 'custom', geometry: { x: 600 } }]).deck;
  const restored = applyBatch(typed, { idempotencyKey: 'undo_layout', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.deepEqual(restored.slides[0].layout, content); assert.equal(restored.slides[0].elements[0].text, '后来的标题'); assert.equal(restored.slides[0].elements[1].geometry.width, 1090); assert.equal(restored.slides[0].elements[2].geometry.x, 600);
  const rightTyped = apply(changed.deck, [{ type: 'setText', slideId: 'slide', objectId: 'right', text: '不能删的新增内容' }]).deck;
  assert.throws(() => applyBatch(rightTyped, { idempotencyKey: 'stale_undo', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }), /内容已被修改/);
});
test('手工颜色字体和局部格式保留；字号/位置可通过版式重置，新增占位符继承主题', () => {
  let deck = apply(fixture(), [{ type: 'setTheme', theme: themes[3] }]).deck;
  deck = apply(deck, [{ type: 'setStyle', slideId: 'slide', objectId: 'title', style: { color: '#FF0000', fontFamily: 'Arial', fontSizePt: 60 } }, { type: 'setGeometry', slideId: 'slide', objectId: 'title', geometry: { x: 400, rotation: 35 } }]).deck;
  const reset = apply(deck, [{ type: 'applyLayout', slideId: 'slide', layout: content }]).deck;
  const title = reset.slides[0].elements[0]; assert.equal(title.geometry.x, 90); assert.equal(title.geometry.rotation, 0); assert.equal(title.style.fontSizePt, 34); assert.equal(title.style.color, '#FF0000'); assert.equal(title.style.fontFamily, 'Arial');
  const added = apply(reset, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'columns', slots: { title: 'title', body: 'body', body2: 'right' } } }]).deck;
  assert.equal(added.slides[0].elements.find(e => e.id === 'right')!.style.color, themes[3].colors.text);
});
test('拒绝跨页/组合/非文本/重复角色；锁定占位符不能被改布局或移除绑定', () => {
  const deck = fixture();
  assert.equal(slideLayoutSchema.safeParse({ type: 'content', slots: { title: 'same', body: 'same' } }).success, false);
  assert.equal(slideLayoutSchema.safeParse({ type: 'blank', slots: { title: 'title' } }).success, false);
  assert.throws(() => apply(deck, [{ type: 'setLayout', slideId: 'slide', layout: { type: 'title', slots: { title: 'custom' } } }]));
  assert.throws(() => apply(deck, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'content', slots: { title: 'title' } } }]));
  const cross = apply(deck, [{ type: 'addSlide', slideId: 'other', name: '另一页', elements: [makeElement({ id: 'foreign', type: 'text' })] }]).deck;
  assert.throws(() => apply(cross, [{ type: 'setLayout', slideId: 'slide', layout: { type: 'title', slots: { title: 'foreign' } } }]));
  const detached = apply(deck, detachPlaceholders(deck.slides[0], ['title'])).deck;
  const grouped = apply(detached, [{ type: 'groupElements', slideId: 'slide', groupId: 'grouped_text', name: '组合', objectIds: ['title', 'custom'] }]).deck;
  assert.throws(() => apply(grouped, [{ type: 'applyLayout', slideId: 'slide', layout: content }]), /未锁定、未组合/);
  assert.throws(() => apply(deck, [{ type: 'groupElements', slideId: 'slide', groupId: 'group', name: '非法组合', objectIds: ['title', 'custom'] }]), /占位符不能组合/);
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'title', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, [{ type: 'applyLayout', slideId: 'slide', layout: content }]));
  assert.throws(() => apply(locked, detachPlaceholders(locked.slides[0], ['title'])), /已锁定/);
});
test('删除先解除占位符绑定；一次撤销恢复角色，页面复制和页面恢复保留角色/版本', () => {
  const deck = fixture();
  assert.throws(() => apply(deck, [{ type: 'deleteElement', slideId: 'slide', objectId: 'title' }]), /占位符绑定/);
  const deleted = apply(deck, [...detachPlaceholders(deck.slides[0], ['title']), { type: 'deleteElement', slideId: 'slide', objectId: 'title' }]);
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'restore_slot', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.equal(placeholderRole(restored.slides[0], 'title'), 'title');
  assert.deepEqual(copySlideLayout(deck.slides[0], new Map([['title', 'copy_title'], ['body', 'copy_body']])), { type: 'content', slots: { title: 'copy_title', body: 'copy_body' } });
  const two = apply(newDeck('restore_empty', '恢复', 'first'), [{ type: 'addSlide', slideId: 'second', name: '第二页' }]).deck;
  const staleOps: Operation[] = [{ type: 'setLayout', slideId: 'first', layout: null }], stale = { idempotencyKey: 'stale_layout', readSet: dependenciesFor(two, staleOps), ops: staleOps };
  const removed = apply(two, [{ type: 'deleteSlide', slideId: 'first' }]);
  const again = applyBatch(removed.deck, { idempotencyKey: 'restore_empty_page', readSet: removed.undoReadSet, ops: removed.inverse }, { restore: true }).deck;
  assert.throws(() => applyBatch(again, stale), /内容已被修改/);
});
