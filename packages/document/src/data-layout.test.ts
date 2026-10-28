import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, createTable, dependenciesFor, layoutAdditions, layoutSlots, makeElement, newDeck, type Deck, type Operation, type SlideLayout } from './index.ts';
const layout: SlideLayout = { type: 'data', slots: { title: 'title', body: 'body', data: 'data' } };
function apply(d: Deck, ops: Operation[]) { return applyBatch(d, { idempotencyKey: 'data_layout', readSet: dependenciesFor(d, ops), ops }); }
test('数据页使用调用方生成的真实原生图表和稳定系列 ID，新建与填写可一次撤销', () => {
  const deck = newDeck('data_layout_deck', '数据汇报', 'slide'), added = apply(deck, [...layoutAdditions(deck.slides[0], layout, () => 'series'), { type: 'applyLayout', slideId: 'slide', layout }, { type: 'setText', slideId: 'slide', objectId: 'title', text: '业务汇报' }]);
  const s = added.deck.slides[0], c = s.elements.find(e => e.id === 'data')!;
  assert.equal(c.type, 'chart'); assert.equal(c.chart!.series[0].id, 'series'); assert.deepEqual(c.geometry, layoutSlots.data[2].geometry); assert.equal(s.layout!.slots.data, c.id);
  const undone = applyBatch(added.deck, { idempotencyKey: 'undo_data_layout', readSet: added.undoReadSet, ops: added.inverse }, { restore: true }).deck; assert.equal(undone.slides[0].elements.length, 0);
  assert.throws(() => apply(deck, [{ type: 'applyLayout', slideId: 'slide', layout }]), /真实表格\/图表/);
});
test('数据角色可绑定真实表格，重置保留单元格与样式，换版式保留数据对象，撤销版式保留后填内容', () => {
  let n = 0; const base = newDeck('table_data_deck', '表格汇报', 'slide'), t = createTable('data', 3, 2, () => `part_${++n}`), seeded = apply(base, [{ type: 'addElement', slideId: 'slide', element: t }]).deck;
  const arranged = apply(seeded, [{ type: 'applyLayout', slideId: 'slide', layout }]), c = arranged.deck.slides[0].elements.find(e => e.id === 'data')!.table!.rows[1].cells[0];
  const edited = apply(arranged.deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'data', cellId: c.id, text: '后填数据', style: { color: '#C5532F' } }]).deck;
  const reset = apply(edited, [{ type: 'applyLayout', slideId: 'slide', layout }]).deck; assert.equal(reset.slides[0].elements.find(e => e.id === 'data')!.table!.rows[1].cells[0].text, '后填数据');
  const undone = applyBatch(edited, { idempotencyKey: 'undo_table_layout', readSet: arranged.undoReadSet, ops: arranged.inverse }, { restore: true }).deck;
  assert.equal(undone.slides[0].layout, undefined); assert.equal(undone.slides[0].elements[0].table!.rows[1].cells[0].text, '后填数据');
  const switched = apply(edited, [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'content', slots: { title: 'title', body: 'body' } } }]).deck; assert.ok(switched.slides[0].elements.find(e => e.id === 'data')!.table);
});
test('数据角色拒绝普通图形与锁定，结构冲突不留下候选图表', () => {
  const deck = newDeck('protected_data_deck', '数据页保护', 'slide'), wrong = apply(deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'data', type: 'rect' }) }]).deck;
  assert.throws(() => apply(wrong, [{ type: 'applyLayout', slideId: 'slide', layout }]), /类型匹配/);
  const prepared: Operation[] = [...layoutAdditions(deck.slides[0], layout, () => 'series'), { type: 'applyLayout', slideId: 'slide', layout }], old = { idempotencyKey: 'stale_data_layout', readSet: dependenciesFor(deck, prepared), ops: prepared };
  const changed = apply(deck, [{ type: 'renameSlide', slideId: 'slide', name: '新页面名' }]).deck; assert.throws(() => applyBatch(changed, old), /内容已被修改/); assert.equal(changed.slides[0].elements.length, 0);
  const seeded = apply(deck, layoutAdditions(deck.slides[0], layout, () => 'series')).deck, locked = apply(seeded, [{ type: 'setObjectState', slideId: 'slide', objectId: 'data', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, [{ type: 'applyLayout', slideId: 'slide', layout }]), /类型匹配/);
});
test('切换数据绑定时新目标显示在原数据对象上方，保留原数据并能恢复原层级', () => {
  const base = newDeck('data_layer_deck', '数据图层', 'slide'), arranged = apply(base, [...layoutAdditions(base.slides[0], layout, () => 'series'), { type: 'applyLayout', slideId: 'slide', layout }]).deck;
  let n = 0; const seeded = apply(arranged, [{ type: 'addElement', slideId: 'slide', element: createTable('table', 2, 2, () => `part_${++n}`) }, { type: 'setLayout', slideId: 'slide', layout: { ...layout, slots: { ...layout.slots, data: 'table' } } }]).deck;
  const previous = seeded.slides[0].elements.map(e => e.id), changed = apply(seeded, [{ type: 'applyLayout', slideId: 'slide', layout }]);
  assert.equal(changed.deck.slides[0].elements.at(-1)!.id, 'data'); assert.ok(changed.deck.slides[0].elements.find(e => e.id === 'table')!.table);
  const undone = applyBatch(changed.deck, { idempotencyKey: 'undo_data_layer', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.deepEqual(undone.slides[0].elements.map(e => e.id), previous); assert.equal(undone.slides[0].layout!.slots.data, 'table');
});
