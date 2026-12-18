import { layoutAdditions, layoutSlots, placeholderKindMatches, placeholderLabels, type Deck, type LayoutName, type Operation, type PlaceholderRole, type Slide, type SlideLayout } from '@suslide/document';

const roleNames: Record<PlaceholderRole, string[]> = {
  title: ['标题'], subtitle: ['副标题'], body: ['正文', '左栏正文'], body2: ['右栏正文'],
  picture: ['图片'], data: ['图表', '柱状图', '折线图', '饼图', '表格'],
};
type Binding = Record<PlaceholderRole, string>;
export type LayoutBindings = { slideId: string; mapping: Binding; newIds: Binding; seriesId: string };

// Allocate once at dialog open. Revisiting a page or retrying a batch must use
// the same IDs that were previewed, including each data chart's own series.
export function initialLayoutBindings(slide: Slide, uid: (prefix: string) => string): LayoutBindings {
  const roles = Object.keys(roleNames) as PlaceholderRole[];
  const mapping = {} as Binding;
  const newIds = {} as Binding;
  for (const role of roles) {
    const kind = role === 'data' ? 'data' : role === 'picture' ? 'image' : 'text';
    mapping[role] = slide.layout?.slots[role] ?? slide.elements.find(e =>
      placeholderKindMatches(kind, e.type) && !e.locked && !e.hidden &&
      roleNames[role].includes(e.name) && !slide.groups?.some(g => g.objectIds.includes(e.id))
    )?.id ?? '';
    newIds[role] = uid('object');
  }
  return { slideId: slide.id, mapping, newIds, seriesId: uid('series') };
}

export function choosePageLayout(page: LayoutBindings, type: LayoutName) {
  const mapping = { ...page.mapping };
  if (['title', 'section', 'closing'].includes(type) && !mapping.subtitle) mapping.subtitle = mapping.body;
  if (['content', 'columns', 'agenda', 'picture', 'data'].includes(type) && !mapping.body) mapping.body = mapping.subtitle;
  return { ...page, mapping };
}

export function resolvePageLayout(page: LayoutBindings, type: LayoutName): SlideLayout {
  return { type, slots: Object.fromEntries(layoutSlots[type].map(({ role }) =>
    [role, page.mapping[role] || page.newIds[role]])) };
}

export function batchLayoutOps(deck: Deck, pages: LayoutBindings[], type: LayoutName): Operation[] {
  if (!pages.length || new Set(pages.map(page => page.slideId)).size !== pages.length)
    throw new Error('请选择有效的目标页面');
  const ops: Operation[] = [];
  for (const page of pages) {
    const index = deck.slides.findIndex(s => s.id === page.slideId);
    const slide = deck.slides[index];
    if (!slide) throw new Error('页面已移除，请重新选择');
    const layout = resolvePageLayout(page, type);
    const used = new Set<string>();
    for (const spec of layoutSlots[type]) {
      const id = layout.slots[spec.role]!;
      const item = slide.elements.find(e => e.id === id);
      if (used.has(id) || (id !== page.newIds[spec.role] &&
        (!item || !placeholderKindMatches(spec.kind, item.type) || item.locked || slide.groups?.some(g => g.objectIds.includes(id))))) {
        throw new Error(`请检查第 ${index + 1} 页的${placeholderLabels[spec.role]}绑定，避免重复、锁定或跨页引用。`);
      }
      used.add(id);
    }
    ops.push(...layoutAdditions(slide, layout, () => page.seriesId),
      { type: 'applyLayout', slideId: slide.id, layout });
  }
  return ops;
}
