import { z } from 'zod';
import { chartKindLabels } from './chart.ts';
import { attachedLine, resolveGeometry } from './connectors.ts';
import { placeholderLabels, type PlaceholderRole } from './layouts.ts';
import { nativeIllustrationCatalog } from './nativeIllustrations.ts';
import { plainText } from './text.ts';
import type { Deck, Element, Slide } from './index.ts';

const maxSemanticElements = 300;
const semanticIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const noControlChars = (value: string) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);

function boundedCleanString(maxLen: number, label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label}不能为空`)
    .max(maxLen, `${label}不能超过 ${maxLen} 字`)
    .refine(noControlChars, `${label}包含不支持的控制字符`);
}

export const semanticSourceSchema = z.enum(['human', 'agent', 'native', 'inferred']);
export type SemanticSource = z.infer<typeof semanticSourceSchema>;

export const persistedSemanticSourceSchema = z.enum(['human', 'agent']);
export type PersistedSemanticSource = z.infer<typeof persistedSemanticSourceSchema>;

export const semanticStatusSchema = z.enum(['valid', 'stale', 'invalid']);
export type SemanticStatus = z.infer<typeof semanticStatusSchema>;

export const semanticRoleSchema = z.strictObject({
  objectId: semanticIdSchema,
  role: boundedCleanString(64, '元素语义角色'),
});
export type SemanticRole = z.infer<typeof semanticRoleSchema>;

export const semanticRelationSchema = z.strictObject({
  from: semanticIdSchema,
  to: semanticIdSchema,
  meaning: boundedCleanString(160, '语义关系说明'),
  connectorId: semanticIdSchema.optional(),
});
export type SemanticRelation = z.infer<typeof semanticRelationSchema>;

export const storedSemanticBlockSchema = z.strictObject({
  id: semanticIdSchema,
  title: boundedCleanString(120, '语义块标题'),
  intent: boundedCleanString(600, '语义块意图'),
  kind: boundedCleanString(64, '语义块类别'),
  objectIds: z
    .array(semanticIdSchema)
    .min(1, '语义块至少关联一个原生对象')
    .max(maxSemanticElements)
    .refine(ids => new Set(ids).size === ids.length, '语义块内的对象 ID 不能重复'),
  source: persistedSemanticSourceSchema,
  status: semanticStatusSchema,
  roles: z.array(semanticRoleSchema).max(maxSemanticElements).optional(),
  relations: z.array(semanticRelationSchema).max(maxSemanticElements).optional(),
  updatedAt: z.string().max(40).optional(),
});
export type StoredSemanticBlock = z.infer<typeof storedSemanticBlockSchema>;

export const deckSemanticsSchema = z.strictObject({
  intent: boundedCleanString(600, '文稿意图').optional(),
  audience: boundedCleanString(240, '目标受众').optional(),
});
export type DeckSemantics = z.infer<typeof deckSemanticsSchema>;

export const slideSemanticsSchema = z.strictObject({
  intent: boundedCleanString(600, '页面意图').optional(),
  blocks: z.array(storedSemanticBlockSchema).max(150).optional(),
});
export type SlideSemantics = z.infer<typeof slideSemanticsSchema>;

export const deckSemanticsPatchSchema = z
  .strictObject({
    intent: boundedCleanString(600, '文稿意图').nullable().optional(),
    audience: boundedCleanString(240, '目标受众').nullable().optional(),
    replace: z.boolean().optional(),
  })
  .refine(
    v => v.replace === true || v.intent !== undefined || v.audience !== undefined,
    '缺少文稿语义修改内容',
  );
export type DeckSemanticsPatch = z.infer<typeof deckSemanticsPatchSchema>;

export const semanticBlockUpsertSchema = z.strictObject({
  id: semanticIdSchema,
  title: boundedCleanString(120, '语义块标题'),
  intent: boundedCleanString(600, '语义块意图'),
  kind: boundedCleanString(64, '语义块类别'),
  objectIds: z
    .array(semanticIdSchema)
    .min(1, '语义块至少关联一个原生对象')
    .max(maxSemanticElements)
    .refine(ids => new Set(ids).size === ids.length, '语义块内的对象 ID 不能重复'),
  source: persistedSemanticSourceSchema.optional(),
  status: semanticStatusSchema.optional(),
  roles: z.array(semanticRoleSchema).max(maxSemanticElements).optional(),
  relations: z.array(semanticRelationSchema).max(maxSemanticElements).optional(),
  updatedAt: z.string().max(40).optional(),
});
export type SemanticBlockUpsert = z.infer<typeof semanticBlockUpsertSchema>;

export const slideSemanticsPatchSchema = z
  .strictObject({
    intent: boundedCleanString(600, '页面意图').nullable().optional(),
    upsertBlocks: z.array(semanticBlockUpsertSchema).max(150).optional(),
    removeBlockIds: z.array(semanticIdSchema).max(150).optional(),
    replace: z.boolean().optional(),
  })
  .refine(
    v =>
      v.replace === true ||
      v.intent !== undefined ||
      Boolean(v.upsertBlocks?.length) ||
      Boolean(v.removeBlockIds?.length),
    '缺少页面语义修改内容',
  );
export type SlideSemanticsPatch = z.infer<typeof slideSemanticsPatchSchema>;

export type SemanticBlock = {
  id: string;
  slideId: string;
  title: string;
  intent: string;
  kind: string;
  objectIds: string[];
  source: SemanticSource;
  status: SemanticStatus;
  roles?: SemanticRole[];
  relations?: SemanticRelation[];
  updatedAt?: string;
};

export type SlideSemanticsView = {
  slideId: string;
  title: string;
  intent?: string;
  blocks: SemanticBlock[];
};

export type DeckSemanticsView = {
  revision: number;
  deck: {
    title: string;
    intent?: string;
    audience?: string;
  };
  slides: SlideSemanticsView[];
};

export function sanitizeSemanticText(raw: string, maxLen: number, fallback = ''): string {
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function normalizeDeckSemantics(value: DeckSemantics | undefined | null): DeckSemantics | undefined {
  if (!value) return undefined;
  const intent = value.intent?.trim() || undefined;
  const audience = value.audience?.trim() || undefined;
  if (!intent && !audience) return undefined;
  return {
    ...(intent ? { intent } : {}),
    ...(audience ? { audience } : {}),
  };
}

export function normalizeSlideSemantics(value: SlideSemantics | undefined | null): SlideSemantics | undefined {
  if (!value) return undefined;
  const intent = value.intent?.trim() || undefined;
  const blocks = value.blocks?.length ? value.blocks.map(b => normalizeStoredSemanticBlock(b)) : undefined;
  if (!intent && !blocks?.length) return undefined;
  return {
    ...(intent ? { intent } : {}),
    ...(blocks?.length ? { blocks } : {}),
  };
}

export function normalizeStoredSemanticBlock(block: StoredSemanticBlock): StoredSemanticBlock {
  const roles = block.roles?.length
    ? dedupeRoles(block.roles.filter(r => block.objectIds.includes(r.objectId) || Boolean(r.objectId)))
    : undefined;
  const relations = block.relations?.length ? dedupeRelations(block.relations) : undefined;
  return {
    id: block.id,
    title: sanitizeSemanticText(block.title, 120, '内容块'),
    intent: sanitizeSemanticText(block.intent, 600, '页面语义单元'),
    kind: sanitizeSemanticText(block.kind, 64, 'content'),
    objectIds: [...new Set(block.objectIds)],
    source: block.source,
    status: block.status,
    ...(roles?.length ? { roles } : {}),
    ...(relations?.length ? { relations } : {}),
    ...(block.updatedAt ? { updatedAt: block.updatedAt } : {}),
  };
}

function dedupeRoles(roles: readonly SemanticRole[]): SemanticRole[] {
  const map = new Map<string, SemanticRole>();
  for (const r of roles) {
    map.set(r.objectId, { objectId: r.objectId, role: sanitizeSemanticText(r.role, 64, 'member') });
  }
  return [...map.values()];
}

function dedupeRelations(relations: readonly SemanticRelation[]): SemanticRelation[] {
  const seen = new Set<string>();
  const out: SemanticRelation[] = [];
  for (const rel of relations) {
    const key = `${rel.from}->${rel.to}:${rel.connectorId ?? ''}:${rel.meaning}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      from: rel.from,
      to: rel.to,
      meaning: sanitizeSemanticText(rel.meaning, 160, '关联'),
      ...(rel.connectorId ? { connectorId: rel.connectorId } : {}),
    });
  }
  return out;
}

export function snapshotDeckSemanticsPatch(current: DeckSemantics | undefined): DeckSemanticsPatch {
  return {
    intent: current?.intent ?? null,
    audience: current?.audience ?? null,
    replace: true,
  };
}

export function snapshotSlideSemanticsPatch(current: SlideSemantics | undefined): SlideSemanticsPatch {
  return {
    intent: current?.intent ?? null,
    upsertBlocks: current?.blocks ? structuredClone(current.blocks) : [],
    replace: true,
  };
}

export function applyDeckSemanticsPatch(
  current: DeckSemantics | undefined,
  patch: DeckSemanticsPatch,
): DeckSemantics | undefined {
  const base: DeckSemantics = patch.replace ? {} : structuredClone(current ?? {});
  if (patch.intent === null) delete base.intent;
  else if (patch.intent !== undefined) base.intent = patch.intent;
  if (patch.audience === null) delete base.audience;
  else if (patch.audience !== undefined) base.audience = patch.audience;
  return normalizeDeckSemantics(base);
}

export function applySlideSemanticsPatch(
  current: SlideSemantics | undefined,
  patch: SlideSemanticsPatch,
  options: { restore?: boolean; actorRole?: 'editor' | 'agent'; slideElementIds?: ReadonlySet<string> } = {},
): SlideSemantics | undefined {
  const forcedSource: PersistedSemanticSource = options.actorRole === 'agent' ? 'agent' : 'human';
  const base: SlideSemantics = patch.replace ? {} : structuredClone(current ?? {});
  if (patch.intent === null) delete base.intent;
  else if (patch.intent !== undefined) base.intent = patch.intent;

  const map = new Map<string, StoredSemanticBlock>((base.blocks ?? []).map(b => [b.id, b]));
  for (const removedId of patch.removeBlockIds ?? []) {
    map.delete(removedId);
  }
  for (const incoming of patch.upsertBlocks ?? []) {
    const prev = map.get(incoming.id);
    const objectIdSet = new Set(incoming.objectIds);
    // Preserve previous roles/relations when omitted, filtering out any removed objectIds
    const preservedRoles =
      incoming.roles !== undefined
        ? incoming.roles
        : prev?.roles?.filter(r => objectIdSet.has(r.objectId));
    const preservedRelations =
      incoming.relations !== undefined
        ? incoming.relations
        : prev?.relations?.filter(
            rel =>
              objectIdSet.has(rel.from) &&
              objectIdSet.has(rel.to) &&
              (!rel.connectorId ||
                objectIdSet.has(rel.connectorId) ||
                Boolean(options.slideElementIds?.has(rel.connectorId))),
          );
    const block: StoredSemanticBlock = normalizeStoredSemanticBlock({
      id: incoming.id,
      title: incoming.title,
      intent: incoming.intent,
      kind: incoming.kind,
      objectIds: [...incoming.objectIds],
      source: options.restore && incoming.source ? incoming.source : forcedSource,
      status: options.restore && incoming.status ? incoming.status : incoming.status ?? 'valid',
      ...(preservedRoles?.length ? { roles: preservedRoles } : {}),
      ...(preservedRelations?.length ? { relations: preservedRelations } : {}),
      ...(incoming.updatedAt ?? prev?.updatedAt ? { updatedAt: incoming.updatedAt ?? prev?.updatedAt } : {}),
    });
    map.set(block.id, block);
  }

  if (map.size > 0) base.blocks = [...map.values()];
  else delete base.blocks;
  return normalizeSlideSemantics(base);
}

function elementTextContent(element: Pick<Element, 'text' | 'paragraphs'>): string {
  return (element.paragraphs ? plainText(element.paragraphs) : element.text).trim();
}

function tableSemanticSignature(element: Element): string {
  if (!element.table) return '';
  const cols = element.table.columns.map(c => c.id).join(',');
  const rows = element.table.rows
    .map(r => `${r.id}:[${r.cells.map(c => `${c.id}=${c.text.trim()}`).join('|')}]`)
    .join(';');
  return `${cols}#${rows}`;
}

function chartSemanticSignature(element: Element): string {
  if (!element.chart) return '';
  const title = element.chart.options.title.trim();
  const cats = element.chart.categories.join('|');
  const series = element.chart.series.map(s => `${s.id}:${s.name.trim()}=[${s.values.join(',')}]`).join(';');
  return `${element.chart.options.kind}#${title}#${cats}#${series}`;
}

function connectorSemanticSignature(element: Element): string {
  if (!element.connector) return '';
  const ep = (p: NonNullable<Element['connector']>['start']) =>
    'objectId' in p ? `obj:${p.objectId}@${p.anchor}` : `pt:${Math.round(p.x)},${Math.round(p.y)}`;
  return `${ep(element.connector.start)}->${ep(element.connector.end)}:${Boolean(element.connector.startArrow)}:${Boolean(element.connector.endArrow)}`;
}

function hasElementSemanticContentChanged(before: Element, after: Element): boolean {
  if (before.type !== after.type) return true;
  if (elementTextContent(before) !== elementTextContent(after)) return true;
  if (before.type === 'table' && tableSemanticSignature(before) !== tableSemanticSignature(after)) return true;
  if (before.type === 'chart' && chartSemanticSignature(before) !== chartSemanticSignature(after)) return true;
  if (
    before.type === 'image' &&
    ((before.assetId ?? null) !== (after.assetId ?? null) || Boolean(before.emptyImage) !== Boolean(after.emptyImage))
  ) {
    return true;
  }
  if (before.type === 'line' && connectorSemanticSignature(before) !== connectorSemanticSignature(after)) {
    return true;
  }
  return false;
}

function findTouchedBlockShapeId(
  blockShapes: readonly Element[],
  point: { x: number; y: number },
  excludeId: string,
): string | undefined {
  let bestId: string | undefined;
  let bestDist = Infinity;
  let bestArea = Infinity;
  for (const cand of blockShapes) {
    if (cand.id === excludeId || cand.hidden || cand.type === 'line' || cand.type === 'text') continue;
    const g = cand.geometry;
    const dx = Math.max(0, g.x - point.x, point.x - (g.x + g.width));
    const dy = Math.max(0, g.y - point.y, point.y - (g.y + g.height));
    const dist = Math.hypot(dx, dy);
    if (dist > 6) continue;
    const area = g.width * g.height;
    if (dist < bestDist - 0.01 || (Math.abs(dist - bestDist) <= 0.01 && area < bestArea)) {
      bestDist = dist;
      bestArea = area;
      bestId = cand.id;
    }
  }
  return bestId;
}

function resolveBoundConnectorEndpointsInBlock(
  el: Element,
  objectIdSet: ReadonlySet<string>,
  blockShapes: readonly Element[],
): { fromId: string; toId: string } | null {
  if (el.hidden || el.type !== 'line' || !el.connector || !attachedLine(el)) return null;
  const { start, end } = el.connector;
  const startAnchored = 'objectId' in start ? start.objectId : undefined;
  const endAnchored = 'objectId' in end ? end.objectId : undefined;
  if (startAnchored && endAnchored) {
    if (!objectIdSet.has(startAnchored) || !objectIdSet.has(endAnchored) || startAnchored === endAnchored) {
      return null;
    }
    return { fromId: startAnchored, toId: endAnchored };
  }
  // Support half-anchored bound arrows belonging to the same block (e.g. pipeline stage <-> bypass bus)
  if (!objectIdSet.has(el.id)) return null;
  if (startAnchored && objectIdSet.has(startAnchored) && !('objectId' in end)) {
    const touched = findTouchedBlockShapeId(blockShapes, end, startAnchored);
    if (touched && touched !== startAnchored) return { fromId: startAnchored, toId: touched };
  }
  if (endAnchored && objectIdSet.has(endAnchored) && !('objectId' in start)) {
    const touched = findTouchedBlockShapeId(blockShapes, start, endAnchored);
    if (touched && touched !== endAnchored) return { fromId: touched, toId: endAnchored };
  }
  return null;
}

function connectorLinksPair(
  el: Element | undefined,
  fromId: string,
  toId: string,
  blockObjectIdSet: ReadonlySet<string>,
  blockShapes: readonly Element[],
): boolean {
  if (!el) return false;
  const resolved = resolveBoundConnectorEndpointsInBlock(el, blockObjectIdSet, blockShapes);
  if (!resolved) return false;
  if (resolved.fromId === fromId && resolved.toId === toId) return true;
  if (el.connector?.startArrow && resolved.fromId === toId && resolved.toId === fromId) return true;
  return false;
}

/**
 * Reconcile persisted `slide.semantics` after native operations on `slide`:
 * - Pure geometry (move/resize/rotate), style/theme, layer order, lock/hide, and group/ungroup preserve `'valid'`.
 * - Text, table data/structure, chart data/title, image asset replacement, or connector re-wiring marks affected blocks `'stale'`.
 * - Element deletion strips all references (`objectIds`, `roles`, `relations`), removing empty blocks and marking partially pruned blocks `'stale'`.
 * - Blocks explicitly written in the same batch (`untouchedSkipBlockIds`) are only pruned for deleted references, not marked stale by same-batch content writes.
 */
export function reconcileSlideSemanticsAfterBatch(
  beforeSlide: Slide | undefined,
  afterSlide: Slide,
  explicitlyUpdatedBlockIds: ReadonlySet<string> = new Set(),
): { semantics: SlideSemantics | undefined; changed: boolean } {
  const current = afterSlide.semantics;
  if (!current?.blocks?.length) {
    return { semantics: normalizeSlideSemantics(current), changed: false };
  }

  const beforeMap = new Map<string, Element>((beforeSlide?.elements ?? []).map(e => [e.id, e]));
  const afterMap = new Map<string, Element>(afterSlide.elements.map(e => [e.id, e]));
  const dirtyElementIds = new Set<string>();

  for (const [id, afterEl] of afterMap) {
    const beforeEl = beforeMap.get(id);
    if (beforeEl && hasElementSemanticContentChanged(beforeEl, afterEl)) {
      dirtyElementIds.add(id);
    }
  }

  const nextBlocks: StoredSemanticBlock[] = [];
  for (const orig of current.blocks) {
    const explicitlyTouched = explicitlyUpdatedBlockIds.has(orig.id);
    const survivingObjectIds = orig.objectIds.filter(id => afterMap.has(id));
    if (survivingObjectIds.length === 0) {
      // All referenced elements were deleted -> drop block cleanly so dead IDs never linger
      continue;
    }

    const lostMember = survivingObjectIds.length !== orig.objectIds.length;
    let lostOrBrokenRelation = false;

    const survivingSet = new Set(survivingObjectIds);
    const survivingShapes = survivingObjectIds
      .map(id => afterMap.get(id))
      .filter((e): e is Element => Boolean(e && e.type !== 'line'));
    const nextRoles = orig.roles?.filter(r => afterMap.has(r.objectId));
    const nextRelations: SemanticRelation[] = [];
    for (const rel of orig.relations ?? []) {
      if (!afterMap.has(rel.from) || !afterMap.has(rel.to)) {
        lostOrBrokenRelation = true;
        continue;
      }
      if (rel.connectorId) {
        const connEl = afterMap.get(rel.connectorId);
        if (!connEl) {
          lostOrBrokenRelation = true;
          nextRelations.push({ from: rel.from, to: rel.to, meaning: rel.meaning });
          continue;
        }
        const pairSet = new Set([...survivingSet, rel.from, rel.to, rel.connectorId]);
        const pairShapes = [...pairSet]
          .map(id => afterMap.get(id))
          .filter((e): e is Element => Boolean(e && e.type !== 'line'));
        if (
          dirtyElementIds.has(rel.connectorId) &&
          !connectorLinksPair(connEl, rel.from, rel.to, pairSet, pairShapes.length ? pairShapes : survivingShapes)
        ) {
          lostOrBrokenRelation = true;
          nextRelations.push({ from: rel.from, to: rel.to, meaning: rel.meaning });
          continue;
        }
      }
      nextRelations.push(rel);
    }

    const referencedDirty =
      !explicitlyTouched &&
      (survivingObjectIds.some(id => dirtyElementIds.has(id)) ||
        (orig.roles?.some(r => dirtyElementIds.has(r.objectId)) ?? false) ||
        (orig.relations?.some(
          rel =>
            dirtyElementIds.has(rel.from) ||
            dirtyElementIds.has(rel.to) ||
            Boolean(rel.connectorId && dirtyElementIds.has(rel.connectorId)),
        ) ??
          false));

    let nextStatus: SemanticStatus = orig.status;
    if ((lostMember || lostOrBrokenRelation || referencedDirty) && nextStatus === 'valid') {
      nextStatus = 'stale';
    }

    nextBlocks.push(
      normalizeStoredSemanticBlock({
        ...orig,
        objectIds: survivingObjectIds,
        status: nextStatus,
        roles: nextRoles,
        relations: nextRelations,
      }),
    );
  }

  const nextSemantics = normalizeSlideSemantics({
    intent: current.intent,
    blocks: nextBlocks,
  });
  const changed = JSON.stringify(normalizeSlideSemantics(current) ?? null) !== JSON.stringify(nextSemantics ?? null);
  return { semantics: nextSemantics, changed };
}

/**
 * Remap semantic blocks across element ID remapping (object copy/paste or slide duplication).
 * Never retains unmapped element IDs, so copied blocks cannot hijack or point back to original elements.
 */
export function remapSemanticBlocksWithIdMap(
  blocks: readonly (StoredSemanticBlock | SemanticBlock)[],
  idMap: ReadonlyMap<string, string>,
  options: {
    makeBlockId: (oldBlockId: string) => string;
    allowPartial?: boolean;
  },
): StoredSemanticBlock[] {
  const out: StoredSemanticBlock[] = [];
  for (const block of blocks) {
    const allMapped = block.objectIds.every(id => idMap.has(id));
    if (!allMapped && !options.allowPartial) continue;
    const mappedIds = block.objectIds.map(id => idMap.get(id)).filter((id): id is string => Boolean(id));
    if (!mappedIds.length) continue;

    const roles = block.roles
      ?.filter(r => idMap.has(r.objectId))
      .map(r => ({ objectId: idMap.get(r.objectId)!, role: r.role }));
    const relations = block.relations
      ?.filter(rel => idMap.has(rel.from) && idMap.has(rel.to))
      .map(rel => ({
        from: idMap.get(rel.from)!,
        to: idMap.get(rel.to)!,
        meaning: rel.meaning,
        ...(rel.connectorId && idMap.has(rel.connectorId)
          ? { connectorId: idMap.get(rel.connectorId)! }
          : {}),
      }));

    const persistedSource: PersistedSemanticSource =
      block.source === 'agent' ? 'agent' : 'human';
    out.push(
      normalizeStoredSemanticBlock({
        id: options.makeBlockId(block.id),
        title: block.title,
        intent: block.intent,
        kind: block.kind,
        objectIds: mappedIds,
        source: persistedSource,
        status: !allMapped && block.status === 'valid' ? 'stale' : block.status,
        ...(roles?.length ? { roles } : {}),
        ...(relations?.length ? { relations } : {}),
      }),
    );
  }
  return out;
}

export function cloneSlideSemanticsWithIdMap(
  semantics: SlideSemantics | undefined,
  idMap: ReadonlyMap<string, string>,
  makeBlockId: (oldBlockId: string) => string,
): SlideSemantics | undefined {
  if (!semantics) return undefined;
  const blocks = semantics.blocks
    ? remapSemanticBlocksWithIdMap(semantics.blocks, idMap, { makeBlockId, allowPartial: true })
    : undefined;
  return normalizeSlideSemantics({
    intent: semantics.intent,
    blocks,
  });
}

export function extractSelectionSemanticsForClipboard(
  slide: Pick<Slide, 'semantics'>,
  selectedObjectIds: readonly string[],
): StoredSemanticBlock[] {
  if (!slide.semantics?.blocks?.length || !selectedObjectIds.length) return [];
  const selected = new Set(selectedObjectIds);
  return slide.semantics.blocks
    .filter(block => block.objectIds.every(id => selected.has(id)))
    .map(block => structuredClone(block));
}

// ---- Pure Local On-Demand Semantic Inference ----

const nativeIllustrationNameSet = new Set(nativeIllustrationCatalog.map(item => item.name));

function isDecorativeBackdrop(slide: Pick<Slide, 'background'>, el: Element): boolean {
  if (el.hidden) return true;
  if ((el.type === 'rect' || el.type === 'roundRect') && !elementTextContent(el)) {
    const area = el.geometry.width * el.geometry.height;
    if (area >= 1280 * 720 * 0.72) return true;
    if (
      el.style.strokeWidth === 0 &&
      el.style.fill.toUpperCase() === (slide.background || '#FFFFFF').toUpperCase()
    ) {
      return true;
    }
  }
  return false;
}

function summarizeElementText(el: Element, maxLen = 42): string {
  const txt = elementTextContent(el);
  if (txt) return sanitizeSemanticText(txt, maxLen);
  if (el.chart) {
    const title = el.chart.options.title.trim();
    if (title) return sanitizeSemanticText(title, maxLen);
  }
  if (el.table) {
    const headers = el.table.rows[0]?.cells
      .map(c => c.text.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' / ');
    if (headers) return sanitizeSemanticText(headers, maxLen);
  }
  return sanitizeSemanticText(el.name || el.type, maxLen, '页面元素');
}

export function inferConnectorRelationsForObjects(
  slide: Pick<Slide, 'elements'>,
  objectIdSet: ReadonlySet<string>,
): SemanticRelation[] {
  const relations: SemanticRelation[] = [];
  const blockShapes = slide.elements.filter(e => !e.hidden && objectIdSet.has(e.id) && e.type !== 'line');
  for (const el of slide.elements) {
    const resolved = resolveBoundConnectorEndpointsInBlock(el, objectIdSet, blockShapes);
    if (!resolved) continue;
    const genericLineName = /^(直线|箭头|连接线|连接箭头|line|arrow|connector)(\s*\d+)?$/i.test(el.name.trim());
    const meaning = !genericLineName && el.name.trim()
      ? sanitizeSemanticText(el.name, 120)
      : el.connector?.startArrow && el.connector?.endArrow
        ? '双向交互与反馈连接'
        : el.connector?.endArrow
          ? '有向流转与推导指向'
          : '结构关联连接';
    relations.push({
      from: resolved.fromId,
      to: resolved.toId,
      meaning,
      connectorId: el.id,
    });
  }
  return dedupeRelations(relations);
}

export function inferElementRolesForObjects(
  slide: Pick<Slide, 'elements' | 'layout'>,
  objectIds: readonly string[],
  kindHint?: string,
): SemanticRole[] {
  const idSet = new Set(objectIds);
  const members = slide.elements.filter(e => idSet.has(e.id));
  if (!members.length) return [];

  const slotByObj = new Map<string, PlaceholderRole>();
  if (slide.layout) {
    for (const [role, objId] of Object.entries(slide.layout.slots)) {
      if (objId) slotByObj.set(objId, role as PlaceholderRole);
    }
  }

  return members.map(el => {
    const slotRole = slotByObj.get(el.id);
    if (slotRole) return { objectId: el.id, role: slotRole };
    if (el.type === 'line') return { objectId: el.id, role: attachedLine(el) ? 'connector' : 'divider' };
    if (el.type === 'chart') return { objectId: el.id, role: 'chart' };
    if (el.type === 'table') return { objectId: el.id, role: 'table' };
    if (el.type === 'image') return { objectId: el.id, role: el.emptyImage ? 'image-placeholder' : 'image' };
    const txt = elementTextContent(el);
    if (el.type === 'text') {
      if (el.geometry.y < 185 && (el.style.fontSizePt >= 24 || (el.style.bold && el.style.fontSizePt >= 20))) {
        return { objectId: el.id, role: 'title' };
      }
      if (el.geometry.y < 245 && el.style.fontSizePt >= 14 && kindHint === 'header') {
        return { objectId: el.id, role: 'subtitle' };
      }
      if (el.geometry.y >= 615 && el.style.fontSizePt <= 15) {
        return { objectId: el.id, role: 'footnote' };
      }
      return { objectId: el.id, role: kindHint === 'diagram' ? 'annotation' : 'body-text' };
    }
    if (txt) {
      return { objectId: el.id, role: kindHint === 'diagram' ? 'node' : 'card' };
    }
    return { objectId: el.id, role: kindHint === 'illustration' ? 'icon-part' : 'shape' };
  });
}

function isDefaultSlideName(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed || /^(第\s*\d+\s*页|幻灯片\s*\d+|新建页面|空白页|Slide\s*\d+)$/i.test(trimmed);
}

export type ResolveSemanticsOptions = {
  slideIds?: readonly string[] | null;
  objectIds?: readonly string[] | null;
  /** When true, strictly hides any element/block/intent outside `objectIds` (used for object-scoped Agent credentials). */
  strictObjectIsolation?: boolean;
  /** When true, omits deck-level intent/audience so restricted slide/object scopes never see cross-slide goals. */
  hideDeckSemantics?: boolean;
  query?: string;
};

export function resolveSlideSemantics(
  deck: Pick<Deck, 'id' | 'title' | 'pptxSource'>,
  rawSlide: Slide,
  options: { objectIds?: readonly string[] | null; strictObjectIsolation?: boolean } = {},
): SlideSemanticsView {
  const filterSet = options.objectIds ? new Set(options.objectIds) : null;
  const strictIsolation = Boolean(filterSet && options.strictObjectIsolation);

  // When strict object isolation is active, project slide so zero text/metadata from unauthorized elements can be read or inferred.
  const slide: Slide = strictIsolation
    ? {
        ...rawSlide,
        layout: rawSlide.layout
          ? {
              type: rawSlide.layout.type,
              slots: Object.fromEntries(
                Object.entries(rawSlide.layout.slots).filter(([, id]) => Boolean(id && filterSet!.has(id))),
              ),
            }
          : undefined,
        elements: rawSlide.elements.filter(e => filterSet!.has(e.id)),
        groups: rawSlide.groups
          ?.map(g => ({ ...g, objectIds: g.objectIds.filter(id => filterSet!.has(id)) }))
          .filter(g => g.objectIds.length >= 2),
        semantics: rawSlide.semantics
          ? {
              // Omit whole-slide intent under strict object scope so page-wide summaries cannot leak sibling objects
              blocks: rawSlide.semantics.blocks?.filter(b => b.objectIds.every(id => filterSet!.has(id))),
            }
          : undefined,
      }
    : rawSlide;

  const elementById = new Map<string, Element>(slide.elements.map(e => [e.id, e]));
  const elementOrder = new Map<string, number>(slide.elements.map((e, idx) => [e.id, idx]));
  const sortByLayer = (ids: readonly string[]) =>
    [...new Set(ids)].filter(id => elementById.has(id)).sort((a, b) => (elementOrder.get(a) ?? 0) - (elementOrder.get(b) ?? 0));

  const claimed = new Set<string>();
  const blocks: SemanticBlock[] = [];

  // 1. Persisted human/agent blocks take first priority
  for (const stored of slide.semantics?.blocks ?? []) {
    const validObjectIds = sortByLayer(stored.objectIds);
    const status: SemanticStatus =
      validObjectIds.length === 0
        ? 'invalid'
        : validObjectIds.length < stored.objectIds.length && stored.status === 'valid'
          ? 'stale'
          : stored.status;
    if (validObjectIds.length === 0) continue;

    for (const id of validObjectIds) claimed.add(id);
    const idSet = new Set(validObjectIds);
    const roles = stored.roles?.length
      ? stored.roles.filter(r => elementById.has(r.objectId))
      : inferElementRolesForObjects(slide, validObjectIds, stored.kind);
    const inferredRels = inferConnectorRelationsForObjects(slide, idSet);
    for (const rel of inferredRels) {
      if (rel.connectorId && elementById.has(rel.connectorId) && !idSet.has(rel.connectorId)) {
        claimed.add(rel.connectorId);
      }
    }
    const relations = stored.relations?.length
      ? stored.relations.filter(r => elementById.has(r.from) && elementById.has(r.to))
      : inferredRels;

    blocks.push({
      id: stored.id,
      slideId: slide.id,
      title: stored.title,
      intent: stored.intent,
      kind: stored.kind,
      objectIds: validObjectIds,
      source: stored.source,
      status,
      ...(roles.length ? { roles } : {}),
      ...(relations.length ? { relations } : {}),
      ...(stored.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    });
  }

  const isImportedPptx = Boolean(deck.pptxSource);

  // 2. Native layout placeholder slots (`source: 'native'`)
  if (slide.layout) {
    const slotEntries = (Object.entries(slide.layout.slots) as [PlaceholderRole, string | undefined][]).filter(
      (entry): entry is [PlaceholderRole, string] => Boolean(entry[1] && elementById.has(entry[1]) && !claimed.has(entry[1])),
    );
    const headerSlots = slotEntries.filter(([role]) => role === 'title' || role === 'subtitle');
    if (headerSlots.length > 0) {
      const ids = sortByLayer(headerSlots.map(([, id]) => id));
      ids.forEach(id => claimed.add(id));
      const titleEl = elementById.get((headerSlots.find(([r]) => r === 'title') ?? headerSlots[0])[1])!;
      const titleSummary = summarizeElementText(titleEl, 64);
      blocks.push({
        id: `sem_layout_${slide.id}_header`,
        slideId: slide.id,
        title: titleSummary || '版式标题区',
        intent: `通过原生「${placeholderLabels.title}」版式槽传达本页核心主题${headerSlots.length > 1 ? '与副标题导引' : ''}`,
        kind: 'header',
        objectIds: ids,
        source: 'native',
        status: 'valid',
        roles: headerSlots.map(([role, objectId]) => ({ objectId, role })),
      });
    }
    for (const [role, objId] of slotEntries) {
      if (claimed.has(objId)) continue;
      claimed.add(objId);
      const el = elementById.get(objId)!;
      const roleLabel = placeholderLabels[role] ?? role;
      const preview = summarizeElementText(el, 56);
      blocks.push({
        id: `sem_layout_${slide.id}_${role}`,
        slideId: slide.id,
        title: preview || roleLabel,
        intent: `承载版式占位槽「${roleLabel}」的${role === 'picture' ? '视觉画面' : role === 'data' ? '量化数据' : '主体信息'}`,
        kind: role === 'picture' ? 'visual' : role === 'data' ? 'chart' : 'content',
        objectIds: [objId],
        source: 'native',
        status: 'valid',
        roles: [{ objectId: objId, role }],
      });
    }
  }

  // 3. Native grouped objects & native illustrations/research diagrams
  for (const group of slide.groups ?? []) {
    const groupIds = sortByLayer(group.objectIds.filter(id => !claimed.has(id)));
    if (groupIds.length === 0) continue;
    groupIds.forEach(id => claimed.add(id));
    const groupSet = new Set(groupIds);
    // Also claim any unclaimed connector line linking two nodes inside this group
    for (const el of slide.elements) {
      if (
        !claimed.has(el.id) &&
        el.type === 'line' &&
        el.connector &&
        'objectId' in el.connector.start &&
        'objectId' in el.connector.end &&
        groupSet.has(el.connector.start.objectId) &&
        groupSet.has(el.connector.end.objectId)
      ) {
        claimed.add(el.id);
        groupSet.add(el.id);
      }
    }
    const finalIds = sortByLayer([...groupSet]);
    const relations = inferConnectorRelationsForObjects(slide, groupSet);
    const members = finalIds.map(id => elementById.get(id)!);
    const hasText = members.some(m => elementTextContent(m).length > 0);
    const isKnownNativeIllustration =
      nativeIllustrationNameSet.has(group.name.trim()) ||
      members.some(m => m.id.startsWith('ill_') || m.id.includes('_ill_'));
    const kind = relations.length > 0 ? 'diagram' : !hasText && finalIds.length <= 16 ? 'illustration' : 'group';
    const source: SemanticSource =
      isKnownNativeIllustration || relations.length > 0 || !isImportedPptx ? 'native' : 'inferred';
    const textSnippets = members
      .map(m => elementTextContent(m))
      .filter(Boolean)
      .slice(0, 4);
    const groupLabel = !/^组合(\s*\d+)?$/i.test(group.name.trim()) ? group.name.trim() : '';
    const title = sanitizeSemanticText(
      groupLabel || textSnippets[0] || (kind === 'diagram' ? '关系结构图示' : '组合视觉模块'),
      80,
      '组合模块',
    );
    const intent =
      kind === 'diagram'
        ? `以 ${finalIds.length} 个原生对象与 ${relations.length} 条锚定连接关系表达「${title}」的结构流向${textSnippets.length > 1 ? `（含 ${textSnippets.slice(0, 3).join('、')}）` : ''}`
        : kind === 'illustration'
          ? `提供「${title}」可解组原生几何图标视觉符号`
          : `组合呈现「${title}」关联视觉与说明单元（共 ${finalIds.length} 项）`;

    blocks.push({
      id: `sem_group_${group.id}`,
      slideId: slide.id,
      title,
      intent: sanitizeSemanticText(intent, 600),
      kind,
      objectIds: finalIds,
      source,
      status: 'valid',
      roles: inferElementRolesForObjects(slide, finalIds, kind),
      ...(relations.length ? { relations } : {}),
    });
  }

  // 4. Native Charts & Tables (`source: 'native'`)
  for (const el of slide.elements) {
    if (el.hidden || claimed.has(el.id)) continue;
    if (el.type === 'chart' && el.chart) {
      claimed.add(el.id);
      const kindLabel = chartKindLabels[el.chart.options.kind] ?? el.chart.options.kind;
      const seriesNames = el.chart.series.map(s => s.name.trim()).filter(Boolean).slice(0, 4).join('、');
      const catPreview = el.chart.categories.filter(Boolean).slice(0, 4).join('、');
      const title = sanitizeSemanticText(el.chart.options.title.trim() || el.name || kindLabel, 100, '数据图表');
      const intent = sanitizeSemanticText(
        `使用原生${kindLabel}展示${seriesNames ? `「${seriesNames}」` : '数据系列'}${catPreview ? `在 ${catPreview} 等维度的` : ''}量化趋势与对比`,
        600,
      );
      blocks.push({
        id: `sem_native_${el.id}`,
        slideId: slide.id,
        title,
        intent,
        kind: 'chart',
        objectIds: [el.id],
        source: 'native',
        status: 'valid',
        roles: [{ objectId: el.id, role: 'chart' }],
      });
    } else if (el.type === 'table' && el.table) {
      claimed.add(el.id);
      const headers = (el.table.rows[0]?.cells ?? [])
        .map(c => c.text.trim())
        .filter(Boolean)
        .slice(0, 5);
      const customName = !/^表格(\s*\d+)?$/i.test(el.name.trim()) ? el.name.trim() : '';
      const title = sanitizeSemanticText(
        customName || (headers.length ? `${headers.slice(0, 3).join(' · ')} 对比表` : '结构化数据表'),
        100,
        '数据表格',
      );
      const intent = sanitizeSemanticText(
        `以 ${el.table.rows.length} 行 × ${el.table.columns.length} 列原生表格对照${headers.length ? `（${headers.join('、')}）` : '结构化指标与条目'}`,
        600,
      );
      blocks.push({
        id: `sem_native_${el.id}`,
        slideId: slide.id,
        title,
        intent,
        kind: 'table',
        objectIds: [el.id],
        source: 'native',
        status: 'valid',
        roles: [{ objectId: el.id, role: 'table' }],
      });
    }
  }

  // 5. Ungrouped Connected Diagram Components (`source: 'inferred'`)
  const unclaimedConnectorLines = slide.elements.filter(
    el =>
      !el.hidden &&
      !claimed.has(el.id) &&
      el.type === 'line' &&
      Boolean(
        el.connector &&
          'objectId' in el.connector.start &&
          'objectId' in el.connector.end &&
          !claimed.has(el.connector.start.objectId) &&
          !claimed.has(el.connector.end.objectId) &&
          elementById.has(el.connector.start.objectId) &&
          elementById.has(el.connector.end.objectId),
      ),
  );
  if (unclaimedConnectorLines.length > 0) {
    const adjacency = new Map<string, Set<string>>();
    const linesByNode = new Map<string, Set<string>>();
    const link = (a: string, b: string, lineId: string) => {
      if (!adjacency.has(a)) adjacency.set(a, new Set());
      if (!adjacency.has(b)) adjacency.set(b, new Set());
      adjacency.get(a)!.add(b);
      adjacency.get(b)!.add(a);
      if (!linesByNode.has(a)) linesByNode.set(a, new Set());
      if (!linesByNode.has(b)) linesByNode.set(b, new Set());
      linesByNode.get(a)!.add(lineId);
      linesByNode.get(b)!.add(lineId);
    };
    for (const line of unclaimedConnectorLines) {
      const s = (line.connector!.start as { objectId: string }).objectId;
      const e = (line.connector!.end as { objectId: string }).objectId;
      if (s !== e) link(s, e, line.id);
    }

    const visited = new Set<string>();
    for (const startNode of adjacency.keys()) {
      if (visited.has(startNode)) continue;
      const queue = [startNode];
      const compNodes: string[] = [];
      const compLines = new Set<string>();
      visited.add(startNode);
      while (queue.length) {
        const cur = queue.shift()!;
        compNodes.push(cur);
        for (const lId of linesByNode.get(cur) ?? []) compLines.add(lId);
        for (const nxt of adjacency.get(cur) ?? []) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      if (compNodes.length >= 2) {
        const allIds = sortByLayer([...compNodes, ...compLines]);
        allIds.forEach(id => claimed.add(id));
        const idSet = new Set(allIds);
        const relations = inferConnectorRelationsForObjects(slide, idSet);
        const labels = sortByLayer(compNodes)
          .map(id => elementTextContent(elementById.get(id)!))
          .filter(Boolean)
          .slice(0, 4);
        const anchorId = [...compNodes].sort()[0];
        const title = sanitizeSemanticText(
          labels.length >= 2 ? `${labels[0]} → ${labels[labels.length - 1]} 流程拓扑` : labels[0] || '节点关系流程图',
          100,
          '关系流程图',
        );
        blocks.push({
          id: `sem_conn_${anchorId}`,
          slideId: slide.id,
          title,
          intent: sanitizeSemanticText(
            `由 ${compNodes.length} 个节点与 ${relations.length} 条连接线构成的拓扑流程${labels.length ? `（涵盖 ${labels.join('、')}）` : ''}`,
            600,
          ),
          kind: 'diagram',
          objectIds: allIds,
          source: 'inferred',
          status: 'valid',
          roles: inferElementRolesForObjects(slide, allIds, 'diagram'),
          ...(relations.length ? { relations } : {}),
        });
      }
    }
  }

  // 6. Spatial / Typographic Inference on Remaining Unclaimed Elements (`source: 'inferred'`)
  const remaining = slide.elements.filter(el => !el.hidden && !claimed.has(el.id) && !isDecorativeBackdrop(slide, el));

  // 6a. Detect slide title + optional subtitle/eyebrow header band
  const headerCandidates = remaining
    .filter(el => el.type === 'text' && elementTextContent(el).length > 0 && el.geometry.y < 195)
    .sort((a, b) => b.style.fontSizePt - a.style.fontSizePt || a.geometry.y - b.geometry.y);

  const hasHeaderBlockAlready = blocks.some(b => b.kind === 'header' || b.kind === 'title');
  if (!hasHeaderBlockAlready && headerCandidates.length > 0 && headerCandidates[0].style.fontSizePt >= 20) {
    const mainTitle = headerCandidates[0];
    const headerIds = [mainTitle.id];
    claimed.add(mainTitle.id);

    for (const other of remaining) {
      if (claimed.has(other.id) || other.type !== 'text') continue;
      const txt = elementTextContent(other);
      if (!txt) continue;
      const nearTopBand = other.geometry.y < Math.max(225, mainTitle.geometry.y + mainTitle.geometry.height + 56);
      const smallerFont = other.style.fontSizePt < mainTitle.style.fontSizePt;
      const horizOverlap =
        Math.min(mainTitle.geometry.x + mainTitle.geometry.width, other.geometry.x + other.geometry.width) -
          Math.max(mainTitle.geometry.x, other.geometry.x) >
        40;
      if (nearTopBand && smallerFont && horizOverlap && headerIds.length < 3) {
        headerIds.push(other.id);
        claimed.add(other.id);
      }
    }

    const orderedHeaderIds = sortByLayer(headerIds);
    const mainText = summarizeElementText(mainTitle, 80);
    blocks.push({
      id: `sem_inf_${mainTitle.id}`,
      slideId: slide.id,
      title: mainText,
      intent: sanitizeSemanticText(
        `确立本页核心标题「${mainText}」${orderedHeaderIds.length > 1 ? '及导引副标题/眉题' : ''}`,
        600,
      ),
      kind: 'header',
      objectIds: orderedHeaderIds,
      source: 'inferred',
      status: 'valid',
      roles: orderedHeaderIds.map(id => ({
        objectId: id,
        role:
          id === mainTitle.id
            ? 'title'
            : elementById.get(id)!.geometry.y < mainTitle.geometry.y
              ? 'eyebrow'
              : 'subtitle',
      })),
    });
  }

  // 6b. Pair backing card shapes with overlapping inner text boxes, then emit remaining semantic items
  const leftAfterHeader = remaining.filter(el => !claimed.has(el.id));
  const cardContainers = leftAfterHeader.filter(
    el =>
      (el.type === 'rect' || el.type === 'roundRect') &&
      el.geometry.width >= 100 &&
      el.geometry.height >= 40,
  );

  for (const card of cardContainers) {
    if (claimed.has(card.id)) continue;
    const g = card.geometry;
    const innerTexts = leftAfterHeader.filter(other => {
      if (other.id === card.id || claimed.has(other.id) || other.type !== 'text') return false;
      if (!elementTextContent(other)) return false;
      const og = other.geometry;
      const cx = og.x + og.width / 2;
      const cy = og.y + og.height / 2;
      return cx >= g.x - 12 && cx <= g.x + g.width + 12 && cy >= g.y - 12 && cy <= g.y + g.height + 12;
    });
    if (innerTexts.length > 0 || elementTextContent(card).length > 0) {
      const clusterIds = sortByLayer([card.id, ...innerTexts.map(t => t.id)]);
      clusterIds.forEach(id => claimed.add(id));
      const texts = [elementTextContent(card), ...innerTexts.map(t => elementTextContent(t))].filter(Boolean);
      const title = sanitizeSemanticText(texts[0] || card.name, 80, '信息卡片');
      blocks.push({
        id: `sem_inf_${card.id}`,
        slideId: slide.id,
        title,
        intent: sanitizeSemanticText(
          texts.length > 1 ? `承载「${title}」及卡片要点说明` : `展示要点模块「${title}」`,
          600,
        ),
        kind: 'callout',
        objectIds: clusterIds,
        source: 'inferred',
        status: 'valid',
        roles: clusterIds.map((id, idx) => ({
          objectId: id,
          role: id === card.id && innerTexts.length > 0 ? 'container' : idx === 0 || id === innerTexts[0]?.id ? 'heading' : 'detail',
        })),
      });
    }
  }

  for (const el of leftAfterHeader) {
    if (claimed.has(el.id)) continue;
    // Skip tiny pure decorative dividers/accents without text
    const txt = elementTextContent(el);
    const g = resolveGeometry(slide, el);
    if (!txt && el.type !== 'image' && (g.width < 24 || g.height < 14 || el.type === 'line')) {
      continue;
    }
    claimed.add(el.id);
    const isFooter = el.type === 'text' && g.y >= 615 && el.style.fontSizePt <= 16;
    const kind = el.type === 'image' ? 'visual' : isFooter ? 'footer' : txt ? 'content' : 'visual';
    const title =
      el.type === 'image'
        ? sanitizeSemanticText(!/^图片(\s*\d+)?$/i.test(el.name.trim()) ? el.name : '配图视觉区', 80, '配图视觉区')
        : summarizeElementText(el, 80);
    const intent =
      el.type === 'image'
        ? el.emptyImage
          ? `预留「${title}」图像占位区域`
          : `呈现「${title}」图像视觉证据`
        : isFooter
          ? `标注页脚来源或辅助说明：${summarizeElementText(el, 120)}`
          : txt
            ? `阐述正文要点：${summarizeElementText(el, 140)}`
            : `呈现辅助几何视觉图形「${title}」`;

    blocks.push({
      id: `sem_inf_${el.id}`,
      slideId: slide.id,
      title,
      intent: sanitizeSemanticText(intent, 600),
      kind,
      objectIds: [el.id],
      source: 'inferred',
      status: 'valid',
      roles: inferElementRolesForObjects(slide, [el.id], kind),
    });
  }

  // Filter blocks by optional selection `objectIds` when non-strict filter was requested (e.g. Agent passing subset `objectIds`)
  const visibleBlocks = filterSet
    ? blocks.filter(b => b.objectIds.some(id => filterSet.has(id)))
    : blocks;

  // Derive slide title without ever leaking elements outside `slide`
  const headerBlock = visibleBlocks.find(b => b.kind === 'header' || b.kind === 'title');
  const slideTitle = !strictIsolation && !isDefaultSlideName(slide.name)
    ? sanitizeSemanticText(slide.name, 120)
    : headerBlock
      ? headerBlock.title
      : sanitizeSemanticText(slide.name, 120, '未命名页面');

  const storedSlideIntent = slide.semantics?.intent?.trim();
  const synthesizedIntent =
    storedSlideIntent ||
    (visibleBlocks.length > 0
      ? sanitizeSemanticText(
          `围绕「${slideTitle}」组织 ${visibleBlocks
            .slice(0, 3)
            .map(b => b.title)
            .join('、')}${visibleBlocks.length > 3 ? ` 等 ${visibleBlocks.length} 个语义模块` : ''}`,
          600,
        )
      : undefined);

  return {
    slideId: slide.id,
    title: slideTitle,
    ...(synthesizedIntent ? { intent: synthesizedIntent } : {}),
    blocks: visibleBlocks,
  };
}

function blockMatchesKeywordQuery(
  slide: Pick<Slide, 'elements'>,
  slideTitle: string,
  slideIntent: string | undefined,
  block: SemanticBlock,
  tokens: readonly string[],
): boolean {
  if (!tokens.length) return true;
  const elMap = new Map(slide.elements.map(e => [e.id, e]));
  const nativeTextParts: string[] = [];
  for (const id of block.objectIds) {
    const el = elMap.get(id);
    if (!el) continue;
    nativeTextParts.push(el.name, elementTextContent(el));
    if (el.chart) {
      nativeTextParts.push(el.chart.options.title, ...el.chart.categories, ...el.chart.series.map(s => s.name));
    }
    if (el.table) {
      for (const row of el.table.rows) {
        for (const cell of row.cells) nativeTextParts.push(cell.text);
      }
    }
  }
  const haystack = [
    block.id,
    block.title,
    block.intent,
    block.kind,
    block.source,
    block.status,
    slideTitle,
    slideIntent ?? '',
    ...(block.roles?.map(r => r.role) ?? []),
    ...(block.relations?.map(r => r.meaning) ?? []),
    ...nativeTextParts,
  ]
    .join(' ')
    .toLowerCase();

  return tokens.every(tok => haystack.includes(tok));
}

export function resolveDeckSemantics(
  deck: Deck,
  options: ResolveSemanticsOptions = {},
): DeckSemanticsView {
  const allowedSlideSet = options.slideIds ? new Set(options.slideIds) : null;
  const tokens = (options.query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const targetSlides = allowedSlideSet
    ? deck.slides.filter(s => allowedSlideSet.has(s.id))
    : deck.slides;

  const slides: SlideSemanticsView[] = [];
  for (const slide of targetSlides) {
    const view = resolveSlideSemantics(deck, slide, {
      objectIds: options.objectIds,
      strictObjectIsolation: options.strictObjectIsolation,
    });
    if (!tokens.length) {
      slides.push(view);
      continue;
    }
    const visibleSlideForSearch =
      options.strictObjectIsolation && options.objectIds
        ? { elements: slide.elements.filter(e => options.objectIds!.includes(e.id)) }
        : slide;
    const matchedBlocks = view.blocks.filter(b =>
      blockMatchesKeywordQuery(visibleSlideForSearch, view.title, view.intent, b, tokens),
    );
    const slideMetaHaystack = `${view.title} ${view.intent ?? ''}`.toLowerCase();
    const slideMetaMatches = tokens.every(tok => slideMetaHaystack.includes(tok));
    if (matchedBlocks.length > 0 || (allowedSlideSet?.size === 1 && slideMetaMatches)) {
      slides.push({
        ...view,
        blocks: matchedBlocks,
      });
    } else if (allowedSlideSet?.size === 1 && options.slideIds?.length === 1) {
      slides.push({
        ...view,
        blocks: [],
      });
    }
  }

  // Never synthesize or leak deck-level intent/audience when caller has restricted slide/object scope
  const hideDeckMeta = Boolean(
    options.hideDeckSemantics ||
      options.strictObjectIsolation ||
      allowedSlideSet ||
      options.objectIds?.length,
  );
  const storedDeckIntent = !hideDeckMeta ? deck.semantics?.intent : undefined;
  const storedAudience = !hideDeckMeta ? deck.semantics?.audience : undefined;
  const inferredDeckIntent =
    !hideDeckMeta && !storedDeckIntent && slides.length > 0
      ? sanitizeSemanticText(
          `围绕「${deck.title}」展开 ${slides
            .slice(0, 3)
            .map(s => s.title)
            .join('、')}${slides.length > 3 ? ` 等共 ${slides.length} 页表达` : ''}`,
          600,
        )
      : storedDeckIntent;

  return {
    revision: deck.revision,
    deck: {
      title: deck.title,
      ...(inferredDeckIntent ? { intent: inferredDeckIntent } : {}),
      ...(storedAudience ? { audience: storedAudience } : {}),
    },
    slides,
  };
}

export type SemanticSearchMatch = {
  slideId: string;
  slideTitle: string;
  block: SemanticBlock;
};

export function searchDeckSemantics(
  deck: Deck,
  query: string,
  options: Omit<ResolveSemanticsOptions, 'query'> & { limit?: number } = {},
): { revision: number; query: string; total: number; matches: SemanticSearchMatch[] } {
  const q = query.trim();
  const view = resolveDeckSemantics(deck, { ...options, query: q });
  const allMatches: SemanticSearchMatch[] = [];
  for (const slide of view.slides) {
    for (const block of slide.blocks) {
      allMatches.push({
        slideId: slide.slideId,
        slideTitle: slide.title,
        block,
      });
    }
  }
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  return {
    revision: deck.revision,
    query: q,
    total: allMatches.length,
    matches: allMatches.slice(0, limit),
  };
}
