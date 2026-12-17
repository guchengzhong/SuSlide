import { dependencyValue, resolveGeometry, validateDeck, type Deck, type Element, type Slide } from './index.ts';
import { slideFieldValue } from './history.ts';

export const versionFieldLabels = { title: '文稿名称', theme: '整稿主题', footer: '页码页脚', logo: '统一 Logo', semantics: '语义标注', name: '名称', notes: '演讲者备注', background: '背景', layout: '版式', groups: '组合', elements: '图层顺序', text: '文字/段落', style: '外观', geometry: '位置/尺寸', state: '锁定/隐藏', image: '图片', connector: '连接线', table: '表格数据', chart: '图表数据' };
export type VersionField = keyof typeof versionFieldLabels;
export type ObjectChange = { id: string; name: string; type: string; status: 'added' | 'removed' | 'changed'; fields: VersionField[] };
export type SlideChange = { id: string; name: string; beforeIndex: number | null; afterIndex: number | null; status: 'added' | 'removed' | 'changed' | 'moved' | 'unchanged'; fields: VersionField[]; objects: ObjectChange[] };
export type DeckComparison = { fields: VersionField[]; slides: SlideChange[]; changedSlides: number; addedObjects: number; removedObjects: number; changedObjects: number };
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const different = (a: unknown, b: unknown) => canonical(a) !== canonical(b);
function elementValues(deck: Deck, slide: Slide, element: Element): Partial<Record<VersionField, unknown>> {
  const normalized = dependencyValue({ ...deck, slides: [{ ...slide, elements: [element] }] }, { targetId: element.id, field: 'all' }) as Element;
  return { name: normalized.name, text: [normalized.text, normalized.paragraphs], style: normalized.style,
    geometry: [normalized.geometry, resolveGeometry(slide, element), normalized.path], state: [normalized.locked, normalized.hidden],
    image: [normalized.assetId, normalized.emptyImage, normalized.image], connector: normalized.connector, table: normalized.table, chart: normalized.chart };
}
export function compareSlideObjects(before: Deck, after: Deck, old: Slide | undefined, next: Slide | undefined): ObjectChange[] {
  const previous = new Map(old?.elements.map(e => [e.id, e]));
  const current = new Map(next?.elements.map(e => [e.id, e]));
  const changes: ObjectChange[] = [];
  for (const [id, a] of previous) {
    const b = current.get(id);
    if (!b) {
      changes.push({ id, name: a.name, type: a.type, status: 'removed', fields: [] });
      continue;
    }
    // Moving an anchor can move a connector even when its own stored data is identical.
    if (!a.connector && !b.connector && (a === b || JSON.stringify(a) === JSON.stringify(b))) continue;
    const av = elementValues(before, old!, a), bv = elementValues(after, next!, b);
    const fields = (Object.keys(av) as VersionField[]).filter(key => different(av[key], bv[key]));
    if (fields.length || a.type !== b.type) changes.push({ id, name: b.name, type: b.type, status: 'changed', fields });
  }
  for (const [id, b] of current) {
    if (!previous.has(id)) changes.push({ id, name: b.name, type: b.type, status: 'added', fields: [] });
  }
  return changes;
}
/** Compare document content and visible frames, ignoring monotonically increasing counters. */
export function compareDecks(before: Deck, after: Deck): DeckComparison {
  const fields = (['title', 'theme', 'footer', 'logo', 'semantics'] as const).filter(field => different(dependencyValue(before, { targetId: before.id, field }), dependencyValue(after, { targetId: after.id, field })));
  const ids = [...before.slides.map(s => s.id), ...after.slides.filter(s => !before.slides.some(p => p.id === s.id)).map(s => s.id)];
  const slides: SlideChange[] = ids.map(id => {
    const old = before.slides.find(s => s.id === id), next = after.slides.find(s => s.id === id), beforeIndex = old ? before.slides.indexOf(old) : null, afterIndex = next ? after.slides.indexOf(next) : null;
    const changes = compareSlideObjects(before, after, old, next);
    const fields = old && next ? (['name', 'notes', 'background', 'layout', 'groups', 'elements', 'semantics'] as const).filter(field => different(slideFieldValue(old, field), slideFieldValue(next, field))) : [];
    return { id, name: (next ?? old)!.name, beforeIndex, afterIndex, fields, objects: changes,
      status: !old ? 'added' : !next ? 'removed' : fields.length || changes.length ? 'changed' : beforeIndex !== afterIndex ? 'moved' : 'unchanged' };
  });
  const objects = slides.flatMap(s => s.objects);
  return { fields, slides, changedSlides: slides.filter(s => s.status !== 'unchanged').length, addedObjects: objects.filter(o => o.status === 'added').length, removedObjects: objects.filter(o => o.status === 'removed').length, changedObjects: objects.filter(o => o.status === 'changed').length };
}
/** A restored copy starts its own revision lineage while preserving editable content and stable page IDs. */
export function forkDeck(source: Deck, id: string, title: string): Deck {
  const deck = structuredClone(source); deck.id = id; deck.title = title; deck.revision = 1; deck.deletedIds = {};
  for (const key of Object.keys(deck.fieldVersions) as (keyof Deck['fieldVersions'])[]) deck.fieldVersions[key] = 1;
  for (const slide of deck.slides) {
    slide.version = 1; for (const key of Object.keys(slide.fieldVersions) as (keyof Slide['fieldVersions'])[]) slide.fieldVersions[key] = 1;
    for (const group of slide.groups ?? []) group.version = 1;
    for (const e of slide.elements) {
      e.version = 1; for (const key of Object.keys(e.fieldVersions) as (keyof Element['fieldVersions'])[]) e.fieldVersions[key] = 1;
      for (const row of e.table?.rows ?? []) for (const cell of row.cells) { cell.version = 1; cell.fieldVersions = { text: 1, style: 1 }; }
      for (const series of e.chart?.series ?? []) series.version = 1;
    }
  }
  validateDeck(deck);
  return deck;
}
