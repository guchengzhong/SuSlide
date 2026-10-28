import { z } from 'zod';
import { createChart, defaultStyle, DocumentError, makeElement, themedStyle, themeBindings, themeOptions, type Deck, type Geometry, type Operation, type Slide } from './index.ts';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const layoutNameSchema = z.enum(['blank', 'title', 'content', 'columns', 'agenda', 'section', 'picture', 'closing', 'data']);
export type LayoutName = z.infer<typeof layoutNameSchema>;
export const placeholderRoleSchema = z.enum(['title', 'subtitle', 'body', 'body2', 'picture', 'data']);
export type PlaceholderRole = z.infer<typeof placeholderRoleSchema>;
export const layoutLabels: Record<LayoutName, string> = { blank: '空白', title: '标题页', content: '标题与正文', columns: '双栏内容', agenda: '目录', section: '章节页', picture: '图文介绍', closing: '结束页', data: '数据汇报' };
export const placeholderLabels: Record<PlaceholderRole, string> = { title: '标题', subtitle: '副标题', body: '正文', body2: '右栏正文', picture: '图片', data: '数据' };
type Slot = { role: PlaceholderRole; kind: 'text' | 'image' | 'data'; name?: string; geometry: Geometry; fontSizePt: number; bold: boolean; align: 'left' | 'center' };
const slot = (role: PlaceholderRole, x: number, y: number, width: number, height: number, fontSizePt: number, bold = false, align: 'left' | 'center' = 'left'): Slot => ({ role, kind: role === 'data' ? 'data' : role === 'picture' ? 'image' : 'text', geometry: { x, y, width, height, rotation: 0 }, fontSizePt, bold, align });
export const layoutSlots: Record<LayoutName, Slot[]> = {
  blank: [],
  title: [slot('title', 90, 220, 1100, 110, 44, true, 'center'), slot('subtitle', 95, 360, 1080, 80, 22, false, 'center')],
  content: [slot('title', 90, 65, 1100, 110, 34, true), slot('body', 95, 205, 1090, 430, 25)],
  columns: [slot('title', 90, 65, 1100, 110, 34, true), { ...slot('body', 95, 215, 510, 420, 25), name: '左栏正文' }, slot('body2', 675, 215, 510, 420, 25)],
  agenda: [slot('title', 90, 65, 1100, 110, 34, true), { ...slot('body', 120, 215, 1040, 420, 28), name: '目录条目' }],
  section: [slot('title', 90, 250, 1100, 120, 48, true), slot('subtitle', 95, 390, 1080, 80, 22)],
  picture: [slot('title', 90, 65, 1100, 110, 34, true), slot('body', 95, 205, 465, 430, 23), slot('picture', 620, 205, 565, 430, 24)],
  closing: [slot('title', 90, 245, 1100, 120, 48, true, 'center'), slot('subtitle', 95, 390, 1080, 80, 22, false, 'center')],
  data: [slot('title', 90, 65, 1100, 110, 34, true), { ...slot('body', 95, 215, 270, 420, 21), name: '数据说明' }, slot('data', 400, 215, 785, 420, 12)],
};
export const slideLayoutSchema = z.object({ type: layoutNameSchema, slots: z.object({ title: id.optional(), subtitle: id.optional(), body: id.optional(), body2: id.optional(), picture: id.optional(), data: id.optional() }) })
  .refine(layout => new Set(Object.values(layout.slots)).size === Object.values(layout.slots).length, '一个对象不能同时充当多个占位符')
  .refine(layout => Object.keys(layout.slots).every(role => layoutSlots[layout.type].some(s => s.role === role)), '占位符角色不属于此版式');
export type SlideLayout = z.infer<typeof slideLayoutSchema>;
export function layoutChangedObjectIds(previous: SlideLayout | undefined, next: SlideLayout | null): string[] {
  const roles = new Set([...Object.keys(previous?.slots ?? {}), ...Object.keys(next?.slots ?? {})]);
  const changed = [...roles].filter(role => previous?.type !== next?.type || previous?.slots[role as PlaceholderRole] !== next?.slots[role as PlaceholderRole]);
  return [...new Set(changed.flatMap(role => [previous?.slots[role as PlaceholderRole], next?.slots[role as PlaceholderRole]]).filter((id): id is string => Boolean(id)))];
}
export function placeholderRole(slide: Slide, objectId: string): PlaceholderRole | undefined {
  return Object.entries(slide.layout?.slots ?? {}).find(([, id]) => id === objectId)?.[0] as PlaceholderRole | undefined;
}
export function placeholderKindMatches(kind: Slot['kind'], type: string): boolean { return kind === 'data' ? type === 'table' || type === 'chart' : kind === type; }
/** The caller supplies all IDs before submission so preview, persistence and retries use the same objects. */
export function layoutAdditions(slide: Pick<Slide, 'id' | 'elements'>, layout: SlideLayout, freshId: () => string): Operation[] {
  const objectId = layout.slots.data;
  if (layout.type !== 'data' || !objectId || slide.elements.some(e => e.id === objectId)) return [];
  return [{ type: 'addElement', slideId: slide.id, element: createChart(objectId, 'bar', freshId) }];
}
/** Layout changes preserve every existing object; unassigned former slots become ordinary objects. */
export function layoutOperations(deck: Deck, slide: Slide, layout: SlideLayout): Operation[] {
  const ops: Operation[] = [];
  for (const spec of layoutSlots[layout.type]) {
    const objectId = layout.slots[spec.role];
    if (!objectId) throw new DocumentError(422, 'MISSING_PLACEHOLDER', `请为${placeholderLabels[spec.role]}指定现有文本框或新的对象 ID`);
    const existing = slide.elements.find(e => e.id === objectId);
    if (existing && (!placeholderKindMatches(spec.kind, existing.type) || existing.locked || slide.groups?.some(g => g.objectIds.includes(objectId)))) {
      throw new DocumentError(422, 'INVALID_PLACEHOLDER', '占位符必须绑定类型匹配、未锁定且未组合的对象', { objectId });
    }
    if (spec.kind === 'data') {
      if (!existing) throw new DocumentError(422, 'MISSING_DATA_ELEMENT', '请先用 addElement 建立真实表格/图表，再以同一 ID 绑定数据占位符；可在同一批次提交');
      ops.push({ type: 'setGeometry', slideId: slide.id, objectId, geometry: spec.geometry }); continue;
    }
    if (spec.kind === 'image') {
      if (existing) ops.push({ type: 'setGeometry', slideId: slide.id, objectId, geometry: spec.geometry });
      else ops.push({ type: 'addElement', slideId: slide.id, element: makeElement({ id: objectId, type: 'image', name: '图片', emptyImage: true, image: { crop: { x: 0, y: 0, width: 1, height: 1 }, fit: 'cover' }, geometry: spec.geometry }) });
      continue;
    }
    const role = spec.role === 'title' ? 'heading' : 'body';
    if (existing) {
      const bindings = { ...themeBindings(existing) };
      if (bindings.color === 'heading' || bindings.color === 'text') bindings.color = role === 'heading' ? 'heading' : 'text';
      if (bindings.fontFamily) bindings.fontFamily = role;
      const style = themedStyle(existing, themeOptions(deck), bindings);
      ops.push({ type: 'setGeometry', slideId: slide.id, objectId, geometry: spec.geometry },
        { type: 'setStyle', slideId: slide.id, objectId, style: { fontSizePt: spec.fontSizePt, bold: spec.bold, align: spec.align, valign: 'top', color: style.color, fontFamily: style.fontFamily, theme: bindings } });
    } else {
      const element = makeElement({ id: objectId, type: 'text', name: spec.name ?? placeholderLabels[spec.role], text: '', geometry: spec.geometry,
        style: { ...defaultStyle, fontSizePt: spec.fontSizePt, bold: spec.bold, align: spec.align, theme: { color: role === 'heading' ? 'heading' : 'text', fontFamily: role } } });
      element.style = themedStyle(element, themeOptions(deck));
      ops.push({ type: 'addElement', slideId: slide.id, element });
    }
  }
  const dataId = layout.slots.data;
  if (dataId && slide.layout?.slots.data !== dataId) {
    const ids = [...slide.elements.map(e => e.id), ...ops.flatMap(op => op.type === 'addElement' ? [op.element.id] : [])];
    if (ids.at(-1) !== dataId) ops.push({ type: 'reorderElements', slideId: slide.id, objectIds: [...ids.filter(id => id !== dataId), dataId] });
  }
  ops.push({ type: 'setLayout', slideId: slide.id, layout });
  return ops;
}
export function detachPlaceholders(slide: Slide, objectIds: string[]): Operation[] {
  if (!slide.layout || !Object.values(slide.layout.slots).some(id => objectIds.includes(id!))) return [];
  return [{ type: 'setLayout', slideId: slide.id, layout: { ...slide.layout, slots: Object.fromEntries(Object.entries(slide.layout.slots).filter(([, id]) => !objectIds.includes(id!))) } }];
}
export function copySlideLayout(slide: Slide, ids: Map<string, string>): SlideLayout | undefined {
  return slide.layout ? { type: slide.layout.type, slots: Object.fromEntries(Object.entries(slide.layout.slots).map(([role, id]) => [role, ids.get(id!)!])) } : undefined;
}
