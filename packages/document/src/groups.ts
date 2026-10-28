import type { Geometry, Slide } from './index.ts';
import { resolvedSlide } from './connectors.ts';
import { selectionBounds } from './geometry.ts';

export function expandSelection(slide: Slide, ids: string[]): string[] {
  const result = new Set<string>();
  for (const id of ids) {
    const group = slide.groups?.find(g => g.id === id || g.objectIds.includes(id));
    if (group) group.objectIds.forEach(member => result.add(member));
    else if (slide.elements.some(e => e.id === id)) result.add(id);
  }
  return slide.elements.filter(e => result.has(e.id)).map(e => e.id);
}

export function selectionUnits(slide: Slide, ids: string[]) {
  slide = resolvedSlide(slide);
  const selected = new Set(ids), emitted = new Set<string>();
  const result: { id: string; name: string; objectIds: string[]; geometry: Geometry }[] = [];
  for (const element of slide.elements) {
    if (!selected.has(element.id)) continue;
    const group = slide.groups?.find(g => g.objectIds.includes(element.id) && g.objectIds.every(id => selected.has(id)));
    if (group) {
      if (emitted.has(group.id)) continue;
      const bounds = selectionBounds(slide.elements.filter(e => group.objectIds.includes(e.id)))!;
      result.push({ id: group.id, name: group.name, objectIds: slide.elements.filter(e => group.objectIds.includes(e.id)).map(e => e.id), geometry: { ...bounds, rotation: 0 } });
      emitted.add(group.id);
    } else result.push({ id: element.id, name: element.name, objectIds: [element.id], geometry: { ...element.geometry } });
  }
  return result;
}

export function translateUnits(slide: Slide, changes: { id: string; geometry: Geometry }[]) {
  slide = resolvedSlide(slide);
  return changes.flatMap(change => {
    const group = slide.groups?.find(g => g.id === change.id);
    if (!group) return [change];
    const members = slide.elements.filter(e => group.objectIds.includes(e.id));
    const bounds = selectionBounds(members)!;
    const dx = change.geometry.x - bounds.x, dy = change.geometry.y - bounds.y;
    return members.map(element => ({ id: element.id, geometry: { ...element.geometry, x: element.geometry.x + dx, y: element.geometry.y + dy } }));
  });
}
