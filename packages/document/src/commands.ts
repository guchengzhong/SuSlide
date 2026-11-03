import { z } from 'zod';
import { applyBatch, dependenciesFor, DocumentError, type Deck, type Geometry, type Operation, type Slide } from './index.ts';
import { alignSelection, distributeSelection, selectionBounds } from './geometry.ts';
import { expandSelection, selectionUnits, translateUnits } from './groups.ts';
import { detachForDeletion, geometryOperation, resolvedSlide } from './connectors.ts';
import { detachPlaceholders } from './layouts.ts';
import { tableGeometry } from './table.ts';

export const selectionCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), dx: z.number().finite(), dy: z.number().finite() }),
  z.object({ type: z.literal('rotate'), angle: z.number().finite().min(-360).max(360) }),
  z.object({ type: z.literal('scale'), factor: z.number().finite().min(.01).max(100) }),
  z.object({ type: z.literal('align'), alignment: z.enum(['left', 'center', 'right', 'top', 'middle', 'bottom']), target: z.enum(['selection', 'page']) }),
  z.object({ type: z.literal('distribute'), axis: z.enum(['x', 'y']) }),
  z.object({ type: z.literal('layer'), direction: z.enum(['front', 'back', 'forward', 'backward']) }),
  z.object({ type: z.literal('delete') }),
]);
export type SelectionCommand = z.infer<typeof selectionCommandSchema>;

/** Apply a 2D affine matrix to an oriented frame. The document cannot represent skew or reflection. */
export function transformGeometry(g: Geometry, matrix: readonly number[]): Geometry {
  if (matrix.length !== 6 || matrix.some(v => !Number.isFinite(v))) throw new DocumentError(422, 'INVALID_TRANSFORM', '变换矩阵需要 6 个有限数值');
  const [a, b, c, d, e, f] = matrix, angle = g.rotation * Math.PI / 180;
  const ux = a * Math.cos(angle) + c * Math.sin(angle), uy = b * Math.cos(angle) + d * Math.sin(angle);
  const vx = -a * Math.sin(angle) + c * Math.cos(angle), vy = -b * Math.sin(angle) + d * Math.cos(angle);
  const sx = Math.hypot(ux, uy), sy = Math.hypot(vx, vy);
  if (a * d - b * c <= 0 || Math.abs(ux * vx + uy * vy) > sx * sy * 1e-7) throw new DocumentError(422, 'UNSUPPORTED_TRANSFORM', '当前对象不支持倾斜或翻转；旋转对象请等比例缩放');
  const width = g.width * sx, height = g.height * sy, x = g.x + g.width / 2, y = g.y + g.height / 2;
  return { x: a * x + c * y + e - width / 2, y: b * x + d * y + f - height / 2, width, height, rotation: Math.atan2(uy, ux) * 180 / Math.PI };
}

function layerOperations(slide: Slide, chosenIds: string[], direction: Extract<SelectionCommand, { type: 'layer' }>['direction']): Operation[] {
  const units = selectionUnits(slide, slide.elements.map(e => e.id)), ids = units.map(unit => unit.id);
  const chosen = new Set(units.filter(unit => unit.objectIds.some(id => chosenIds.includes(id))).map(unit => unit.id));
  if (direction === 'front') ids.splice(0, ids.length, ...ids.filter(id => !chosen.has(id)), ...ids.filter(id => chosen.has(id)));
  if (direction === 'back') ids.splice(0, ids.length, ...ids.filter(id => chosen.has(id)), ...ids.filter(id => !chosen.has(id)));
  if (direction === 'forward') for (let i = ids.length - 2; i >= 0; i--) { if (chosen.has(ids[i]) && !chosen.has(ids[i + 1])) [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]]; }
  if (direction === 'backward') for (let i = 1; i < ids.length; i++) { if (chosen.has(ids[i]) && !chosen.has(ids[i - 1])) [ids[i], ids[i - 1]] = [ids[i - 1], ids[i]]; }
  const objectIds = ids.flatMap(id => units.find(unit => unit.id === id)!.objectIds);
  return objectIds.every((id, i) => id === slide.elements[i].id) ? [] : [{ type: 'reorderElements', slideId: slide.id, objectIds }];
}

/** Shared human/Agent command planning. Returns ordinary, reviewable operations; never commits. */
export function planSelection(deck: Deck, slideId: string, selectedIds: string[], input: SelectionCommand) {
  const command = selectionCommandSchema.parse(input), slide = deck.slides.find(s => s.id === slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在');
  if (!selectedIds.length || selectedIds.some(id => !slide.elements.some(e => e.id === id) && !slide.groups?.some(g => g.id === id))) throw new DocumentError(410, 'INVALID_SELECTION', '请选择当前页中仍存在的对象或组合');
  const objectIds = expandSelection(slide, selectedIds), visible = resolvedSlide(slide), elements = visible.elements.filter(e => objectIds.includes(e.id));
  const locked = elements.find(e => e.locked);
  if (locked) throw new DocumentError(409, 'OBJECT_LOCKED', `“${locked.name}”已锁定，请先解锁`, { objectId: locked.id });
  if (command.type === 'move' && command.dx === 0 && command.dy === 0 || command.type === 'rotate' && command.angle % 360 === 0 || command.type === 'scale' && command.factor === 1) return { objectIds, ops: [] as Operation[], readSet: [] };
  let ops: Operation[], expectedTables: { id: string; height: number }[] = [];
  if (command.type === 'delete') {
    ops = [...detachPlaceholders(slide, objectIds), ...detachForDeletion(slide, objectIds),
      ...(slide.groups ?? []).filter(g => g.objectIds.some(id => objectIds.includes(id))).map(g => ({ type: 'ungroupElements' as const, slideId, groupId: g.id })),
      ...objectIds.map(objectId => ({ type: 'deleteElement' as const, slideId, objectId }))];
  } else if (command.type === 'layer') ops = layerOperations(slide, objectIds, command.direction);
  else {
    const units = selectionUnits(slide, objectIds);
    let changes: { id: string; geometry: Geometry }[];
    if (command.type === 'align') {
      const target = command.target === 'selection' && units.length > 1 ? selectionBounds(units)! : { x: 0, y: 0, ...deck.pageSize };
      changes = translateUnits(slide, alignSelection(units, command.alignment, target));
    } else if (command.type === 'distribute') changes = translateUnits(slide, distributeSelection(units, command.axis));
    else {
      if (command.type === 'rotate' && command.angle % 360 && elements.some(e => e.table || e.chart)) throw new DocumentError(422, 'UNSUPPORTED_TRANSFORM', '原生表格和图表暂不支持旋转');
      const bounds = selectionBounds(elements)!, cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
      const angle = command.type === 'rotate' ? command.angle * Math.PI / 180 : 0, factor = command.type === 'scale' ? command.factor : 1;
      const a = factor * Math.cos(angle), b = factor * Math.sin(angle), c = -b, d = a;
      const matrix = command.type === 'move' ? [1, 0, 0, 1, command.dx, command.dy] : [a, b, c, d, cx - a * cx - c * cy, cy - b * cx - d * cy];
      changes = elements.map(e => ({ id: e.id, geometry: transformGeometry(e.geometry, matrix) }));
      if (command.type === 'scale') expectedTables = changes.filter(change => elements.find(e => e.id === change.id)?.table).map(change => ({ id: change.id, height: change.geometry.height }));
    }
    // Keep unchanged anchors in a real alignment transaction so their versions protect the computed result.
    const changed = changes.some(change => {
      const previous = elements.find(e => e.id === change.id)!.geometry;
      return (Object.keys(previous) as (keyof Geometry)[]).some(key => Math.abs(previous[key] - change.geometry[key]) > 1e-7);
    });
    ops = changed ? changes.map(change => geometryOperation(slide, slide.elements.find(e => e.id === change.id)!, change.geometry)) : [];
  }
  if (ops.length && ops.every(op => op.type === 'setConnector' && JSON.stringify(op.connector) === JSON.stringify(slide.elements.find(e => e.id === op.objectId)!.connector))) ops = [];
  const readSet = dependenciesFor(deck, ops);
  if (ops.length) {
    const result = applyBatch(deck, { idempotencyKey: 'selection_plan', readSet, ops });
    for (const expected of expectedTables) {
      const element = result.deck.slides.find(s => s.id === slideId)!.elements.find(e => e.id === expected.id)!;
      if (Math.abs(tableGeometry(element).height - expected.height) > .001) throw new DocumentError(422, 'TABLE_CONTENT_SIZE', '缩放后的表格容不下现有文字，请增大比例或先缩小字号');
    }
  }
  return { objectIds, ops, readSet };
}
