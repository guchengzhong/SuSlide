import test from 'node:test';
import assert from 'node:assert/strict';
import { alignSelection, distributeSelection, geometryBounds, selectionBounds, snapTranslation } from './geometry.ts';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from './index.ts';

const item = (id: string, x: number, y: number, width = 100, height = 60, rotation = 0) =>
  ({ id, geometry: { x, y, width, height, rotation } });
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < .002, `${a} != ${b}`);

test('对齐采用旋转后的可见边界，保持对象尺寸和角度', () => {
  const objects = [item('a', 80, 100, 200, 80, 90), item('b', 400, 200)];
  const target = selectionBounds(objects)!;
  const aligned = alignSelection(objects, 'left', target);
  for (const result of aligned) close(geometryBounds(result.geometry).x, target.x);
  assert.equal(aligned[0].geometry.rotation, 90);
  assert.equal(aligned[0].geometry.width, 200);
  const pageAligned = alignSelection(objects, 'bottom', { x: 0, y: 0, width: 1280, height: 720 });
  for (const result of pageAligned) { const b = geometryBounds(result.geometry); close(b.y + b.height, 720); }
});

test('不等宽旋转对象按可见边缘等距分布，固定两端', () => {
  const objects = [item('last', 900, 100, 150), item('middle', 260, 150, 200, 80, 90), item('first', 100, 100, 100)];
  const result = distributeSelection(objects, 'x');
  const bounds = result.map(value => geometryBounds(value.geometry));
  close(bounds[1].x - bounds[0].x - bounds[0].width, bounds[2].x - bounds[1].x - bounds[1].width);
  assert.deepEqual(result[0].geometry, objects[2].geometry);
  assert.deepEqual(result[2].geometry, objects[0].geometry);
  assert.deepEqual(distributeSelection(objects.slice(0, 2), 'x'), []);
  const vertical = distributeSelection([item('a', 0, 0), item('b', 0, 70, 100, 100), item('c', 0, 400)], 'y');
  close(vertical[1].geometry.y - 60, 400 - vertical[1].geometry.y - 100);
});

test('拖动吸附选择最近目标并保持多选对象相对距离，阈值外不吸附', () => {
  const objects = [item('a', 80, 100), item('b', 230, 100)];
  const snap = snapTranslation(objects, [item('target', 400, 310)], { x: 67, y: 31 }, 5);
  assert.equal(snap.x, 70);
  assert.equal(snap.y, 31);
  assert.deepEqual(snap.guides, [{ axis: 'x', position: 400 }]);
  const free = snapTranslation(objects, [], { x: 31, y: 29 }, 5);
  assert.deepEqual(free, { x: 31, y: 29, guides: [] });
  const centered = snapTranslation([item('rotated', 500, 200, 200, 80, 90)], [], { x: 38, y: 0 }, 5);
  assert.equal(centered.x, 40);
  assert.ok(centered.guides.some(guide => guide.position === 640));
});

test('批量排版一次撤销，并在任一目标过期时整组拒绝', () => {
  const empty = newDeck('batch_deck', '批量排版', 'slide');
  const objects = [item('a', 80, 100), item('b', 300, 170), item('c', 600, 230)];
  const seed: Operation[] = objects.map(value => ({ type: 'addElement', slideId: 'slide', element: makeElement({ ...value, type: 'rect' }) }));
  const base = applyBatch(empty, { idempotencyKey: 'seed', readSet: dependenciesFor(empty, seed), ops: seed }).deck;
  const ops: Operation[] = alignSelection(base.slides[0].elements, 'top', selectionBounds(objects)!).map(value =>
    ({ type: 'setGeometry', slideId: 'slide', objectId: value.id, geometry: value.geometry }));
  const batch = { idempotencyKey: 'align', readSet: dependenciesFor(base, ops), ops };
  const changed = applyBatch(base, batch);
  assert.deepEqual(changed.deck.slides[0].elements.map(e => e.geometry.y), [100, 100, 100]);
  const undone = applyBatch(changed.deck, { idempotencyKey: 'undo_align', readSet: changed.undoReadSet, ops: changed.inverse }).deck;
  assert.deepEqual(undone.slides[0].elements.map(e => e.geometry), objects.map(e => e.geometry));
  const other: Operation[] = [{ type: 'setGeometry', slideId: 'slide', objectId: 'b', geometry: { y: 333 } }];
  const current = applyBatch(base, { idempotencyKey: 'other', readSet: dependenciesFor(base, other), ops: other }).deck;
  assert.throws(() => applyBatch(current, batch));
  assert.deepEqual(current.slides[0].elements.map(e => e.geometry.y), [100, 333, 230]);
});
