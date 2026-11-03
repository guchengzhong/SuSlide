import { z } from 'zod';
import { tableGeometry, resolvedTable, tableMinimumHeightForDisplay } from './table.ts';
import type { ElementInput, Geometry, Operation, Slide } from './index.ts';

export const anchorSchema = z.enum(['top', 'left', 'bottom', 'right']);
export type Anchor = z.infer<typeof anchorSchema>;
export const anchorLabels: Record<Anchor, string> = { top: '上', left: '左', bottom: '下', right: '右' };
const pointSchema = z.object({ x: z.number().finite().min(-7680).max(7680), y: z.number().finite().min(-4320).max(4320) });
export const endpointSchema = z.union([z.object({ objectId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), anchor: anchorSchema }), pointSchema]);
export const connectorSchema = z.object({ start: endpointSchema, end: endpointSchema, endArrow: z.boolean(), startArrow: z.boolean().optional(), startArrowStyle: z.enum(['triangle', 'open']).optional(), endArrowStyle: z.enum(['triangle', 'open']).optional() });
export type Endpoint = z.infer<typeof endpointSchema>;
export type Connector = z.infer<typeof connectorSchema>;
export type Point = { x: number; y: number };
const rotate = (p: Point, angle: number): Point => ({ x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) });
export function anchorPoint(element: ElementInput, anchor: Anchor): Point {
  const g = element.geometry;
  const halfWidth = g.width / 2, halfHeight = g.height / 2;
  // Triangle side sites are halfway down the sloping edges, matching native Office geometry.
  const side = element.type === 'triangle' ? halfWidth / 2 : halfWidth;
  const local = anchor === 'top' ? { x: 0, y: -halfHeight } : anchor === 'bottom' ? { x: 0, y: halfHeight }
    : { x: anchor === 'left' ? -side : side, y: 0 };
  const p = rotate(local, g.rotation * Math.PI / 180);
  return { x: g.x + halfWidth + p.x, y: g.y + halfHeight + p.y };
}
export function resolveEndpoint(slide: Pick<Slide, 'elements'>, endpoint: Endpoint): Point {
  if (!('objectId' in endpoint)) return endpoint;
  const target = slide.elements.find(e => e.id === endpoint.objectId && e.type !== 'line');
  if (!target) throw new Error(`连接目标不存在: ${endpoint.objectId}`);
  return anchorPoint(target.table ? { ...target, geometry: tableGeometry(target) } : target, endpoint.anchor);
}
export function lineGeometry(start: Point, end: Point): Geometry {
  const width = Math.max(4, Math.hypot(end.x - start.x, end.y - start.y));
  return { x: (start.x + end.x - width) / 2, y: (start.y + end.y) / 2 - 2, width, height: 4,
    rotation: Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI };
}
export function resolveGeometry(slide: Pick<Slide, 'elements'>, element: ElementInput): Geometry {
  if (element.table) return tableGeometry(element);
  return element.type === 'line' && element.connector ? lineGeometry(resolveEndpoint(slide, element.connector.start), resolveEndpoint(slide, element.connector.end)) : element.geometry;
}
export function resolvedSlide(slide: Slide): Slide {
  return { ...slide, elements: slide.elements.map(e => e.table ? resolvedTable(e) : e.type === 'line' ? { ...e, geometry: resolveGeometry(slide, e) } : e) };
}
export function connectorForGeometry(slide: Slide, element: ElementInput, next: Geometry): Connector {
  const previous = resolveGeometry(slide, element);
  const map = (endpoint: Endpoint): Endpoint => {
    if ('objectId' in endpoint) return endpoint;
    const p = rotate({ x: endpoint.x - previous.x - previous.width / 2, y: endpoint.y - previous.y - previous.height / 2 }, -previous.rotation * Math.PI / 180);
    const scaled = rotate({ x: p.x * next.width / previous.width, y: p.y * next.height / previous.height }, next.rotation * Math.PI / 180);
    return { x: next.x + next.width / 2 + scaled.x, y: next.y + next.height / 2 + scaled.y };
  };
  return { ...element.connector!, start: map(element.connector!.start), end: map(element.connector!.end) };
}
export function geometryOperation(slide: Slide, element: ElementInput, geometry: Partial<Geometry>): Operation {
  const stored = slide.elements.find(e => e.id === element.id) ?? element;
  if (stored.table) {
    const patch = { ...geometry }, visible = tableGeometry(stored);
    if (patch.height !== undefined) { if (Math.abs(patch.height - visible.height) < .001) delete patch.height; else patch.height = tableMinimumHeightForDisplay(stored, patch.height, patch.width ?? stored.geometry.width); }
    return { type: 'setGeometry', slideId: slide.id, objectId: stored.id, geometry: patch };
  }
  return element.type === 'line' ? { type: 'setConnector', slideId: slide.id, objectId: element.id,
    connector: connectorForGeometry(slide, element, { ...resolveGeometry(slide, element), ...geometry }) }
    : { type: 'setGeometry', slideId: slide.id, objectId: element.id, geometry };
}
export function attachedLine(element: ElementInput): boolean {
  return element.type === 'line' && Boolean(element.connector && ('objectId' in element.connector.start || 'objectId' in element.connector.end));
}
/** Copy only relationships inside the copied selection; external links become free endpoints. */
export function copyConnector(slide: Slide, element: ElementInput, idMap: Map<string, string>, offset = 0): Connector | undefined {
  if (!element.connector) return undefined;
  const map = (endpoint: Endpoint): Endpoint => {
    if ('objectId' in endpoint && idMap.has(endpoint.objectId)) return { ...endpoint, objectId: idMap.get(endpoint.objectId)! };
    const p = resolveEndpoint(slide, endpoint);
    return { x: p.x + offset, y: p.y + offset };
  };
  return { ...element.connector, start: map(element.connector.start), end: map(element.connector.end) };
}
export function detachForDeletion(slide: Slide, ids: string[]): Operation[] {
  return slide.elements.filter(e => e.connector && !ids.includes(e.id)).flatMap(e => {
    const map = (p: Endpoint): Endpoint => 'objectId' in p && ids.includes(p.objectId) ? resolveEndpoint(slide, p) : p;
    const c = e.connector!;
    return [c.start, c.end].some(p => 'objectId' in p && ids.includes(p.objectId))
      ? [{ type: 'setConnector', slideId: slide.id, objectId: e.id, connector: { ...c, start: map(c.start), end: map(c.end) } } as Operation] : [];
  });
}
