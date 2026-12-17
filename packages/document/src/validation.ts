import { z } from 'zod';
import { DocumentError, elementInputSchema, groupInputSchema, idSchema, maxElementsPerSlide, notesSchema, type Deck } from './index.ts';
import { themeSchema } from './theme.ts';
import { footerSchema } from './footer.ts';
import { logoSchema } from './logo.ts';
import { layoutSlots, placeholderKindMatches, slideLayoutSchema } from './layouts.ts';
import { tableGrid, tableIds } from './table.ts';
import { deckSemanticsSchema, slideSemanticsSchema } from './semantics.ts';

// Construct lazily: the operation model and validation share the element schema.
let schema: z.ZodType<Deck> | undefined;
function documentSchema() {
  if (schema) return schema;
  const version = z.number().int().positive(), color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
  const element = elementInputSchema.safeExtend({ version, fieldVersions: z.strictObject({
    text: version, geometry: version, style: version, state: version.optional(), image: version.optional(),
    connector: version.optional(), table: version.optional(), chart: version.optional(),
  }) }).strict();
  schema = z.strictObject({
    id: idSchema, schemaVersion: z.literal(1), title: z.string().min(1).max(150), revision: version,
    pageSize: z.strictObject({ width: z.literal(1280), height: z.literal(720) }),
    firstSlideNumber: z.number().int().min(-2147483648).max(2147483647).optional(),
    theme: themeSchema.optional(), footer: footerSchema.optional(), logo: logoSchema.optional(), semantics: deckSemanticsSchema.optional(),
    pptxSource: z.strictObject({ id: idSchema, name: z.string().min(1).max(200) }).optional(),
    fieldVersions: z.strictObject({ title: version, slides: version, theme: version.optional(), footer: version.optional(), logo: version.optional(), semantics: version.optional() }),
    // A record parser discards __proto__. Preserve all legal IDs, including this one.
    deletedIds: z.custom<Record<string, number>>(value => value !== null && typeof value === 'object' && !Array.isArray(value)
      && Object.entries(value).every(([key, v]) => idSchema.safeParse(key).success && version.safeParse(v).success), '删除记录的 ID 或版本无效')
      .transform(value => Object.fromEntries(Object.entries(value))),
    slides: z.array(z.strictObject({
      id: idSchema, name: z.string().min(1).max(100), notes: notesSchema.optional(), background: color,
      themeBackground: z.boolean().optional(), layout: slideLayoutSchema.optional(),
      elements: z.array(element).max(maxElementsPerSlide), groups: z.array(groupInputSchema.extend({ version }).strict()).max(150).optional(),
      semantics: slideSemanticsSchema.optional(),
      version, fieldVersions: z.strictObject({ name: version, background: version, elements: version, groups: version.optional(), layout: version.optional(), notes: version.optional(), semantics: version.optional() }),
    })).min(1).max(100),
  });
  return schema;
}

function checkStructure(deck: Deck) {
  const ids = new Set<string>();
  const semanticBlockIds = new Set<string>();
  const add = (id: string) => {
    if (ids.has(id)) throw new DocumentError(422, 'DUPLICATE_ID', '文稿中的对象 ID 不能重复', { id });
    if (Object.hasOwn(deck.deletedIds, id)) throw new DocumentError(422, 'LIVE_RETIRED_ID', '现有对象不能同时出现在删除记录中', { id });
    ids.add(id);
  };
  add(deck.id);
  for (const slide of deck.slides) {
    add(slide.id);
    const elements = new Map(slide.elements.map((e, index) => [e.id, { element: e, index }]));
    const grouped = new Set<string>();
    for (const element of slide.elements) {
      add(element.id);
      if (element.table) {
        tableIds(element.table).forEach(item => add(item.id));
        const grid = tableGrid(element);
        if (grid.rowHeights.reduce((sum, height) => sum + height, 0) > 1440) throw new DocumentError(422, 'TABLE_TOO_TALL', '表格内容过高，请增宽列、缩小字号或拆分到多页');
        if ([...grid.columnWidths, ...grid.rowHeights].some(value => value < 7.999)) throw new DocumentError(422, 'TABLE_TOO_SMALL', '表格过小，每行每列至少需要 8 px');
      }
      if (element.chart) {
        element.chart.series.forEach(series => add(series.id));
        const minimumHeight = element.chart.options.kind === 'horizontalBar' ? 80 : 180;
        if (element.geometry.width < 240 || element.geometry.height < minimumHeight || element.geometry.rotation !== 0 || element.style.opacity !== 1) throw new DocumentError(422, 'CHART_GEOMETRY', `此图表至少需要 240×${minimumHeight} px，暂不支持旋转与透明度`);
      }
      if (element.connector) for (const endpoint of [element.connector.start, element.connector.end]) if ('objectId' in endpoint) {
        const target = elements.get(endpoint.objectId)?.element;
        if (!target || target.type === 'line') throw new DocumentError(422, 'INVALID_CONNECTOR_TARGET', '连接线只能引用同页的图形、图片或文本框；删除目标前需断开连接或同时删除连接线', { objectId: element.id, targetId: endpoint.objectId });
      }
    }
    for (const group of slide.groups ?? []) {
      add(group.id);
      if (new Set(group.objectIds).size !== group.objectIds.length) throw new DocumentError(422, 'INVALID_GROUP', '组合必须包含至少两个不同对象');
      const indexes = group.objectIds.map(id => elements.get(id)?.index ?? -1).sort((a, b) => a - b);
      if (indexes[0] < 0 || indexes.some((index, i) => i > 0 && index !== indexes[i - 1] + 1)) throw new DocumentError(422, 'INVALID_GROUP_ORDER', '组合成员必须存在并在图层中连续排列');
      for (const id of group.objectIds) {
        if (grouped.has(id)) throw new DocumentError(422, 'OVERLAPPING_GROUPS', '同一对象只能属于一个组合，请先解组');
        grouped.add(id);
      }
    }
    if (slide.layout) for (const [role, id] of Object.entries(slide.layout.slots)) {
      const element = elements.get(id!)?.element, spec = layoutSlots[slide.layout.type].find(s => s.role === role);
      if (!element || !spec || !placeholderKindMatches(spec.kind, element.type) || grouped.has(id!)) throw new DocumentError(422, 'INVALID_PLACEHOLDER', '占位符必须引用同页未组合且类型匹配的对象；删除前先移除占位符绑定', { objectId: id });
    }
    for (const block of slide.semantics?.blocks ?? []) {
      if (semanticBlockIds.has(block.id)) {
        throw new DocumentError(422, 'DUPLICATE_SEMANTIC_BLOCK_ID', '文稿中的语义块 ID 不能重复', { slideId: slide.id, blockId: block.id });
      }
      semanticBlockIds.add(block.id);
      for (const objId of block.objectIds) {
        if (!elements.has(objId)) {
          throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义块只能引用同页现存的原生对象', { slideId: slide.id, blockId: block.id, objectId: objId });
        }
      }
      for (const role of block.roles ?? []) {
        if (!elements.has(role.objectId)) {
          throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义角色只能引用同页现存的原生对象', { slideId: slide.id, blockId: block.id, objectId: role.objectId });
        }
      }
      for (const rel of block.relations ?? []) {
        if (!elements.has(rel.from) || !elements.has(rel.to) || (rel.connectorId && !elements.has(rel.connectorId))) {
          throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义关系只能引用同页现存的原生对象与连接线', { slideId: slide.id, blockId: block.id });
        }
      }
    }
  }
}

/** Parse persisted snapshots without silently dropping unsupported top-level data. */
export function parseDeck(input: unknown): Deck {
  const result = documentSchema().safeParse(input);
  if (!result.success) throw new DocumentError(422, 'INVALID_DOCUMENT', '文稿结构或版本无效', result.error.issues.slice(0, 20));
  checkStructure(result.data);
  return result.data;
}

/** Validate at transaction/export boundaries; never mutate the caller's document. */
export function validateDeck(deck: Deck): void { parseDeck(deck); }
