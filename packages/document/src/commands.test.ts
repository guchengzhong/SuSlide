import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, compareDecks, createTable, dependenciesFor, makeElement, newDeck, planSelection, resolveEndpoint, resolvedSlide, selectionBounds, tableGeometry, transformGeometry, type Deck, type Operation } from './index.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'command', ops, readSet: dependenciesFor(deck, ops) });
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b}`);
function fixture() {
  return apply(newDeck('deck', '共享命令', 'slide'), [
    ...['a', 'b', 'c'].map((id, i): Operation => ({ type: 'addElement', slideId: 'slide', element: makeElement({ id, type: id === 'b' ? 'text' : 'rect', text: id === 'b' ? '保留文字' : '', geometry: { x: 100 + i * 300, y: 100 + i * 100, width: 200, height: 80, rotation: 0 } }) })),
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'a', anchor: 'right' }, end: { x: 650, y: 500 }, endArrow: true } }) },
    { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['a', 'b'] },
  ]).deck;
}

test('选择组内成员移动时整组保持距离，外部连接跟随，规划不修改来源', () => {
  const deck = fixture(), before = structuredClone(deck), plan = planSelection(deck, 'slide', ['b'], { type: 'move', dx: 40, dy: 30 });
  assert.deepEqual(deck, before); assert.deepEqual(plan.objectIds, ['a', 'b']);
  const result = applyBatch(deck, { idempotencyKey: 'planned', ...plan });
  for (const id of ['a', 'b']) {
    const old = deck.slides[0].elements.find(e => e.id === id)!, next = result.deck.slides[0].elements.find(e => e.id === id)!;
    close(next.geometry.x - old.geometry.x, 40); close(next.geometry.y - old.geometry.y, 30);
  }
  const slide = result.deck.slides[0], line = slide.elements.find(e => e.id === 'line')!;
  assert.deepEqual(resolveEndpoint(slide, line.connector!.start), { x: 340, y: 170 });
  const undone = applyBatch(result.deck, { idempotencyKey: 'undo', readSet: result.undoReadSet, ops: result.inverse }, { restore: true }).deck;
  assert.equal(compareDecks(deck, undone).changedSlides, 0);
});

test('旋转与等比缩放使用统一几何变换，组合内相对关系和自由线端点保持', () => {
  const deck = fixture(), ids = ['group', 'line'], plan = planSelection(deck, 'slide', ids, { type: 'rotate', angle: 90 });
  const result = applyBatch(deck, { idempotencyKey: 'rotate', ...plan });
  const selected = resolvedSlide(deck.slides[0]).elements.filter(e => plan.objectIds.includes(e.id)), bounds = selectionBounds(selected)!;
  const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
  for (const old of selected.filter(e => !e.connector)) {
    const next = result.deck.slides[0].elements.find(e => e.id === old.id)!;
    close(next.geometry.x + next.geometry.width / 2, cx - (old.geometry.y + old.geometry.height / 2 - cy));
    close(next.geometry.y + next.geometry.height / 2, cy + (old.geometry.x + old.geometry.width / 2 - cx));
    close(next.geometry.rotation, 90);
  }
  const line = result.deck.slides[0].elements.find(e => e.id === 'line')!;
  const free = resolveEndpoint(result.deck.slides[0], line.connector!.end);
  close(free.x, cx - (500 - cy)); close(free.y, cy + (650 - cx));
  const scaled = planSelection(result.deck, 'slide', ['group'], { type: 'scale', factor: 1.2 });
  const after = applyBatch(result.deck, { idempotencyKey: 'scale', ...scaled }).deck;
  close(after.slides[0].elements.find(e => e.id === 'a')!.geometry.width, 240);
  assert.equal(after.slides[0].elements.find(e => e.id === 'b')!.text, '保留文字');
  assert.throws(() => transformGeometry({ x: 0, y: 0, width: 100, height: 80, rotation: 30 }, [2, 0, 0, 1, 0, 0]), /等比例/);
  assert.throws(() => transformGeometry(selected[0].geometry, [-1, 0, 0, 1, 0, 0]), /翻转/);
});

test('删除组合与占位符自动处理引用，一次撤销恢复，受影响的锁定连接线使整批拒绝', () => {
  const deck = fixture(), deleted = applyBatch(deck, { idempotencyKey: 'delete', ...planSelection(deck, 'slide', ['group'], { type: 'delete' }) });
  assert.equal(deleted.deck.slides[0].groups?.length, 0);
  const line = deleted.deck.slides[0].elements.find(e => e.id === 'line')!;
  assert.deepEqual(line.connector!.start, { x: 300, y: 140 });
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'restore', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.equal(compareDecks(deck, restored).changedSlides, 0);
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'line', state: { locked: true } }]).deck;
  assert.throws(() => planSelection(locked, 'slide', ['group'], { type: 'delete' }), /已锁定/);
  const layout = apply(newDeck('layout_deck', '版式', 'slide'), [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'title', slots: { title: 'title', subtitle: 'subtitle' } } }]).deck;
  const remove = planSelection(layout, 'slide', ['title'], { type: 'delete' });
  assert.equal(remove.ops[0].type, 'setLayout');
  assert.equal(applyBatch(layout, { idempotencyKey: 'placeholder', ...remove }).deck.slides[0].layout?.slots.title, undefined);
});

test('层级、对齐和分布以组合为单位，过期锚点使整个规划拒绝，不重复创建无变化操作', () => {
  const deck = fixture();
  const layer = applyBatch(deck, { idempotencyKey: 'layer', ...planSelection(deck, 'slide', ['group'], { type: 'layer', direction: 'front' }) }).deck;
  assert.deepEqual(layer.slides[0].elements.slice(-2).map(e => e.id), ['a', 'b']);
  assert.deepEqual(planSelection(layer, 'slide', ['group'], { type: 'layer', direction: 'front' }).ops, []);
  assert.deepEqual(planSelection(deck, 'slide', ['group'], { type: 'move', dx: 0, dy: 0 }).ops, []);
  const plan = planSelection(deck, 'slide', ['group', 'c'], { type: 'align', alignment: 'top', target: 'selection' });
  const updated = apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'a', geometry: { y: 110 } }]).deck;
  assert.throws(() => applyBatch(updated, { idempotencyKey: 'stale', ...plan }), /内容已被修改/);
  const aligned = applyBatch(deck, { idempotencyKey: 'align', ...plan }).deck;
  close(aligned.slides[0].elements.find(e => e.id === 'c')!.geometry.y, 100);
  assert.deepEqual(planSelection(deck, 'slide', ['group', 'c'], { type: 'distribute', axis: 'x' }).ops, []);
});

test('表格移动保留最小高度；旋转、过小缩放、锁定和缺失选择在规划时拒绝', () => {
  let id = 0;
  const table = createTable('table', 2, 2, () => `cell_${++id}`, [['项目', '说明'], ['内容', '一\n二\n三\n四']]);
  const deck = apply(newDeck('deck', '表格命令', 'slide'), [{ type: 'addElement', slideId: 'slide', element: table }]).deck;
  const height = tableGeometry(deck.slides[0].elements[0]).height;
  const moved = applyBatch(deck, { idempotencyKey: 'table_move', ...planSelection(deck, 'slide', ['table'], { type: 'move', dx: 10, dy: 20 }) }).deck;
  assert.equal(moved.slides[0].elements[0].geometry.height, table.geometry.height);
  assert.equal(tableGeometry(moved.slides[0].elements[0]).height, height);
  assert.throws(() => planSelection(deck, 'slide', ['table'], { type: 'rotate', angle: 10 }), /不支持旋转/);
  assert.throws(() => planSelection(deck, 'slide', ['table'], { type: 'scale', factor: .01 }));
  assert.throws(() => planSelection(deck, 'slide', ['table'], { type: 'scale', factor: .5 }), /容不下现有文字/);
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'table', state: { locked: true } }]).deck;
  assert.throws(() => planSelection(locked, 'slide', ['table'], { type: 'move', dx: 20, dy: 0 }), /已锁定/);
  assert.throws(() => planSelection(deck, 'slide', ['missing'], { type: 'delete' }), /仍存在/);
});

test('零变换不规范化原有角度，两端附着的线单独移动不产生虚假修改', () => {
  const deck = fixture();
  const changed = apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'a', geometry: { rotation: 350 } },
    { type: 'setConnector', slideId: 'slide', objectId: 'line', connector: { start: { objectId: 'a', anchor: 'right' }, end: { objectId: 'b', anchor: 'left' }, endArrow: true } }]).deck;
  for (const command of [{ type: 'move' as const, dx: 0, dy: 0 }, { type: 'rotate' as const, angle: 360 }, { type: 'scale' as const, factor: 1 }]) assert.deepEqual(planSelection(changed, 'slide', ['group'], command).ops, []);
  assert.deepEqual(planSelection(changed, 'slide', ['line'], { type: 'move', dx: 20, dy: 20 }).ops, []);
});
