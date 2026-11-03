import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, connectorForGeometry, copyConnector, dependenciesFor, dependencyValue, detachForDeletion, geometryOperation, makeElement, newDeck, operationAffectsDependency, resolvedSlide, resolveEndpoint, resolveGeometry, selectionUnits, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) {
  return applyBatch(deck, { idempotencyKey: 'connector_test', readSet: dependenciesFor(deck, ops), ops }, { restore });
}
function fixture() {
  const empty = newDeck('connector_deck', '图形与连接', 'slide');
  const a = makeElement({ id: 'a', type: 'roundRect', geometry: { x: 100, y: 100, width: 200, height: 100, rotation: 0 } });
  const b = makeElement({ id: 'b', type: 'triangle', geometry: { x: 600, y: 300, width: 200, height: 100, rotation: 0 } });
  const line = makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'a', anchor: 'right' }, end: { objectId: 'b', anchor: 'left' }, endArrow: true } });
  // Forward references in an atomic batch are valid.
  return apply(empty, [line, a, b].map(element => ({ type: 'addElement', slideId: 'slide', element }))).deck;
}
test('圆角、三角与旋转图形连接点随几何移动，连线不改写目标或连接字段', () => {
  const deck = fixture(), slide = deck.slides[0], line = slide.elements[0];
  assert.deepEqual(resolveEndpoint(slide, line.connector!.start), { x: 300, y: 150 });
  assert.deepEqual(resolveEndpoint(slide, line.connector!.end), { x: 650, y: 350 });
  const moved = apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'a', geometry: { x: 200, rotation: 90 } }]);
  const result = resolvedSlide(moved.deck.slides[0]);
  assert.deepEqual(resolveEndpoint(result, line.connector!.start), { x: 300, y: 250 });
  assert.notDeepEqual(result.elements[0].geometry, resolveGeometry(slide, line));
  assert.deepEqual(moved.deck.slides[0].elements[0].connector, line.connector);
  assert.equal(moved.deck.slides[0].elements[0].fieldVersions.connector, line.fieldVersions.connector);
  assert.equal(moved.deck.slides[0].elements[0].fieldVersions.geometry, line.fieldVersions.geometry + 1);
  const restored = applyBatch(moved.deck, { idempotencyKey: 'undo_move', readSet: moved.undoReadSet, ops: moved.inverse }).deck;
  assert.deepEqual(resolveGeometry(restored.slides[0], line), resolveGeometry(slide, line));
});
test('连线转换几何只移动自由端点，附着端点保持对象关系', () => {
  const deck = fixture(), slide = deck.slides[0], e = slide.elements[0];
  const line = { ...e, connector: { ...e.connector!, end: { x: 500, y: 150 } } };
  const before = resolveGeometry(slide, line), next = { ...before, x: before.x + 40, y: before.y + 20 };
  const c = connectorForGeometry(slide, line, next);
  assert.deepEqual(c.start, line.connector.start); assert.deepEqual(c.end, { x: 540, y: 170 });
  assert.equal(geometryOperation(slide, line, next).type, 'setConnector');
  assert.throws(() => apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'line', geometry: { x: 500 } }]), /setConnector/);
  const free = makeElement({ id: 'free', type: 'line', geometry: { x: 100, y: 100, width: 200, height: 4, rotation: 0 } });
  const g = resolveGeometry(slide, free);
  const rotated = connectorForGeometry(slide, free, { ...g, rotation: 90 });
  assert.equal(Math.round((rotated.start as { y: number }).y), 2); assert.equal(Math.round((rotated.end as { y: number }).y), 202);
});
test('拒绝跨页、线到线、自连接与悬空引用；原子批次不留下部分内容', () => {
  const deck = fixture(), line = deck.slides[0].elements[0];
  for (const objectId of ['missing', 'line']) assert.throws(() => apply(deck, [{ type: 'setConnector', slideId: 'slide', objectId: 'line', connector: { ...line.connector!, end: { objectId, anchor: 'top' } } }]));
  assert.throws(() => apply(deck, [{ type: 'deleteElement', slideId: 'slide', objectId: 'a' }]), /断开连接/);
  assert.equal(deck.slides[0].elements.length, 3);
  assert.throws(() => apply(deck, [{ type: 'addSlide', slideId: 'other', name: '另一页', elements: [makeElement({ id: 'cross', type: 'line', connector: line.connector })] }]));
});
test('删除目标先断开保留线，撤销一次恢复关系；同时删线与目标也可撤销', () => {
  const deck = fixture(), slide = deck.slides[0];
  const deleted = apply(deck, [...detachForDeletion(slide, ['a']), { type: 'deleteElement', slideId: 'slide', objectId: 'a' }]);
  assert.deepEqual(deleted.deck.slides[0].elements[0].connector!.start, { x: 300, y: 150 });
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'undo_delete', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.deepEqual(restored.slides[0].elements[0].connector, slide.elements[0].connector);
  const all = apply(deck, ['a', 'b', 'line'].map(objectId => ({ type: 'deleteElement', slideId: 'slide', objectId })));
  const again = applyBatch(all.deck, { idempotencyKey: 'restore_all', readSet: all.undoReadSet, ops: all.inverse }, { restore: true }).deck;
  assert.deepEqual(resolveGeometry(again.slides[0], again.slides[0].elements[0]), resolveGeometry(slide, slide.elements[0]));
});
test('复制保留所选对象间的关系，外部目标转自由端点，组合边界使用当前连线', () => {
  const deck = fixture(), slide = deck.slides[0], line = slide.elements[0];
  const c = copyConnector(slide, line, new Map([['a', 'copy_a'], ['line', 'copy_line']]), 24)!;
  assert.deepEqual(c.start, { objectId: 'copy_a', anchor: 'right' }); assert.deepEqual(c.end, { x: 674, y: 374 });
  const grouped = apply(deck, [{ type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['a', 'line'] }]).deck;
  const moved = apply(grouped, [{ type: 'setGeometry', slideId: 'slide', objectId: 'b', geometry: { x: 900 } }]).deck;
  assert.ok(selectionUnits(moved.slides[0], ['a', 'line'])[0].geometry.width > selectionUnits(grouped.slides[0], ['a', 'line'])[0].geometry.width);
});
test('端点版本与目标几何均保护旧提案，锁定线不能改端点；恢复 ID 使旧提案过期', () => {
  const deck = fixture(), e = deck.slides[0].elements[0];
  const ops: Operation[] = [{ type: 'setConnector', slideId: 'slide', objectId: 'line', connector: { ...e.connector!, endArrow: false } }];
  const old = { idempotencyKey: 'stale', ops, readSet: dependenciesFor(deck, ops) };
  const moved = apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'a', geometry: { x: 200 } }]).deck;
  assert.throws(() => applyBatch(moved, old), /内容已被修改/);
  const updated = apply(deck, ops);
  assert.throws(() => applyBatch(updated.deck, old));
  const style = apply(updated.deck, [{ type: 'setStyle', slideId: 'slide', objectId: 'line', style: { stroke: '#FF0000' } }]).deck;
  const restored = applyBatch(style, { idempotencyKey: 'undo_connector', readSet: updated.undoReadSet, ops: updated.inverse }).deck;
  assert.equal(restored.slides[0].elements[0].style.stroke, '#FF0000'); assert.equal(restored.slides[0].elements[0].connector!.endArrow, true);
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'line', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, ops), /已锁定/);
  assert.throws(() => apply(locked, [...detachForDeletion(locked.slides[0], ['a']), { type: 'deleteElement', slideId: 'slide', objectId: 'a' }]), /已锁定/);
  const deleted = apply(deck, [{ type: 'deleteElement', slideId: 'slide', objectId: 'line' }]);
  const again = applyBatch(deleted.deck, { idempotencyKey: 'restore_line', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.throws(() => applyBatch(again, old));
  assert.deepEqual(dependencyValue(deck, { targetId: 'line', field: 'connector' }), e.connector);
  assert.equal(operationAffectsDependency(deck, ops[0], { targetId: 'line', field: 'connector', version: 1 }), true);
});
