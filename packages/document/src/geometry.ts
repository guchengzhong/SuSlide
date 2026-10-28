import type { ElementInput, Geometry } from './index.ts';

type Positioned = Pick<ElementInput, 'id' | 'geometry'>;
export type Bounds = { x: number; y: number; width: number; height: number };
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type SnapGuide = { axis: 'x' | 'y'; position: number };
const precise = (value: number) => Math.round(value * 1000) / 1000;

export function geometryBounds(g: Geometry): Bounds {
  const angle = g.rotation * Math.PI / 180;
  const width = Math.abs(g.width * Math.cos(angle)) + Math.abs(g.height * Math.sin(angle));
  const height = Math.abs(g.width * Math.sin(angle)) + Math.abs(g.height * Math.cos(angle));
  return { x: g.x + (g.width - width) / 2, y: g.y + (g.height - height) / 2, width, height };
}

export function selectionBounds(items: Positioned[]): Bounds | null {
  if (!items.length) return null;
  const bounds = items.map(item => geometryBounds(item.geometry));
  const x = Math.min(...bounds.map(b => b.x)), y = Math.min(...bounds.map(b => b.y));
  return { x, y, width: Math.max(...bounds.map(b => b.x + b.width)) - x,
    height: Math.max(...bounds.map(b => b.y + b.height)) - y };
}

export function alignSelection(items: Positioned[], alignment: Alignment, target: Bounds): Positioned[] {
  return items.map(item => {
    const b = geometryBounds(item.geometry);
    let dx = 0, dy = 0;
    if (alignment === 'left') dx = target.x - b.x;
    if (alignment === 'center') dx = target.x + target.width / 2 - b.x - b.width / 2;
    if (alignment === 'right') dx = target.x + target.width - b.x - b.width;
    if (alignment === 'top') dy = target.y - b.y;
    if (alignment === 'middle') dy = target.y + target.height / 2 - b.y - b.height / 2;
    if (alignment === 'bottom') dy = target.y + target.height - b.y - b.height;
    return { id: item.id, geometry: { ...item.geometry, x: precise(item.geometry.x + dx), y: precise(item.geometry.y + dy) } };
  });
}

export function distributeSelection(items: Positioned[], axis: 'x' | 'y'): Positioned[] {
  if (items.length < 3) return [];
  const size = axis === 'x' ? 'width' : 'height';
  const sorted = items.map(item => ({ item, bounds: geometryBounds(item.geometry) })).sort((a, b) => a.bounds[axis] - b.bounds[axis]);
  const first = sorted[0].bounds, last = sorted.at(-1)!.bounds;
  const gap = (last[axis] + last[size] - first[axis] - sorted.reduce((sum, value) => sum + value.bounds[size], 0)) / (items.length - 1);
  let position = first[axis];
  return sorted.map(({ item, bounds }, index) => {
    const geometry = { ...item.geometry, [axis]: index === 0 || index === sorted.length - 1 ? item.geometry[axis] : precise(item.geometry[axis] + position - bounds[axis]) };
    position += bounds[size] + gap;
    return { id: item.id, geometry };
  });
}

export function snapTranslation(moving: Positioned[], stationary: Positioned[], delta: { x: number; y: number }, tolerance: number,
  page = { width: 1280, height: 720 }): { x: number; y: number; guides: SnapGuide[] } {
  const bounds = selectionBounds(moving);
  if (!bounds) return { ...delta, guides: [] };
  const ids = new Set(moving.map(item => item.id));
  const targets = stationary.filter(item => !ids.has(item.id)).map(item => geometryBounds(item.geometry));
  const guides: SnapGuide[] = [];
  const result = { ...delta };
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height';
    const anchors = [bounds[axis], bounds[axis] + bounds[size] / 2, bounds[axis] + bounds[size]].map(value => value + delta[axis]);
    const stops = [0, page[size] / 2, page[size], ...targets.flatMap(b => [b[axis], b[axis] + b[size] / 2, b[axis] + b[size]])];
    let best: { difference: number; position: number } | undefined;
    for (const position of stops) for (const anchor of anchors) {
      const difference = position - anchor;
      if (Math.abs(difference) <= tolerance && (!best || Math.abs(difference) < Math.abs(best.difference))) best = { difference, position };
    }
    if (best) { result[axis] += best.difference; guides.push({ axis, position: best.position }); }
  }
  return { x: precise(result.x), y: precise(result.y), guides };
}
