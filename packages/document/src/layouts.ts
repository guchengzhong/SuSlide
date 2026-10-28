import { z } from 'zod';
import { defaultStyle, DocumentError, makeElement, themedStyle, themeBindings, themeOptions, type Deck, type Geometry, type Operation, type Slide } from './index.ts';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const layoutNameSchema = z.enum(['blank', 'title', 'content', 'columns']);
export type LayoutName = z.infer<typeof layoutNameSchema>;
export const placeholderRoleSchema = z.enum(['title', 'subtitle', 'body', 'body2']);
export type PlaceholderRole = z.infer<typeof placeholderRoleSchema>;
export const layoutLabels: Record<LayoutName, string> = { blank: '空白', title: '标题页', content: '标题与正文', columns: '双栏内容' };
export const placeholderLabels: Record<PlaceholderRole, string> = { title: '标题', subtitle: '副标题', body: '正文', body2: '右栏正文' };
type Slot = { role: PlaceholderRole; geometry: Geometry; fontSizePt: number; bold: boolean; align: 'left' | 'center' };
const slot = (role: PlaceholderRole, x: number, y: number, width: number, height: number, fontSizePt: number, bold = false, align: 'left' | 'center' = 'left'): Slot => ({ role, geometry: { x, y, width, height, rotation: 0 }, fontSizePt, bold, align });
export const layoutSlots: Record<LayoutName, Slot[]> = {
  blank: [],
  title: [slot('title', 90, 220, 1100, 110, 44, true, 'center'), slot('subtitle', 95, 360, 1080, 80, 22, false, 'center')],
  content: [slot('title', 90, 65, 1100, 110, 34, true), slot('body', 95, 205, 1090, 430, 25)],
  columns: [slot('title', 90, 65, 1100, 110, 34, true), slot('body', 95, 215, 510, 420, 25), slot('body2', 675, 215, 510, 420, 25)],
};
export const slideLayoutSchema = z.object({ type: layoutNameSchema, slots: z.object({ title: id.optional(), subtitle: id.optional(), body: id.optional(), body2: id.optional() }) })
  .refine(layout => new Set(Object.values(layout.slots)).size === Object.values(layout.slots).length, '一个对象不能同时充当多个占位符')
  .refine(layout => Object.keys(layout.slots).every(role => layoutSlots[layout.type].some(s => s.role === role)), '占位符角色不属于此版式');
export type SlideLayout = z.infer<typeof slideLayoutSchema>;
export function placeholderRole(slide: Slide, objectId: string): PlaceholderRole | undefined {
  return Object.entries(slide.layout?.slots ?? {}).find(([, id]) => id === objectId)?.[0] as PlaceholderRole | undefined;
}
/** Layout changes preserve every existing object; unassigned former slots become ordinary text boxes. */
export function layoutOperations(deck: Deck, slide: Slide, layout: SlideLayout): Operation[] {
  const ops: Operation[] = [];
  for (const spec of layoutSlots[layout.type]) {
    const objectId = layout.slots[spec.role];
    if (!objectId) throw new DocumentError(422, 'MISSING_PLACEHOLDER', `请为${placeholderLabels[spec.role]}指定现有文本框或新的对象 ID`);
    const existing = slide.elements.find(e => e.id === objectId);
    if (existing && (existing.type !== 'text' || existing.locked || slide.groups?.some(g => g.objectIds.includes(objectId)))) {
      throw new DocumentError(422, 'INVALID_PLACEHOLDER', '占位符必须是未锁定、未组合的文本框', { objectId });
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
      const element = makeElement({ id: objectId, type: 'text', name: layout.type === 'columns' && spec.role === 'body' ? '左栏正文' : placeholderLabels[spec.role], text: '', geometry: spec.geometry,
        style: { ...defaultStyle, fontSizePt: spec.fontSizePt, bold: spec.bold, align: spec.align, theme: { color: role === 'heading' ? 'heading' : 'text', fontFamily: role } } });
      element.style = themedStyle(element, themeOptions(deck));
      ops.push({ type: 'addElement', slideId: slide.id, element });
    }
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
