import { z } from 'zod';
import { createChart } from './chart.ts';
import { resolveGeometry } from './connectors.ts';
import { geometryBounds } from './geometry.ts';
import { vectorPathSchema } from './path.ts';
import { createTable } from './table.ts';
import { hasTextBody, paragraphsFromText, plainText, richTextSchema } from './text.ts';
import { themeBindingsSchema, type Theme } from './theme.ts';
import {
  defaultStyle,
  elementInputSchema,
  groupInputSchema,
  makeElement,
  styleSchema,
  type Anchor,
  type Chart,
  type Connector,
  type Element,
  type ElementGroup,
  type ElementInput,
  type Geometry,
  type GroupInput,
  type Slide,
  type Style,
  type Table,
} from './index.ts';

const blockIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const maxSlideObjects = 300;

const localGeometryPatchSchema = z.object({
  x: z.number().finite().min(-2560).max(3840).optional(),
  y: z.number().finite().min(-1440).max(2160).optional(),
  width: z.number().finite().min(4).max(2560).optional(),
  height: z.number().finite().min(4).max(1440).optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
});

const localShadowSchema = z.object({
  color: hexColorSchema,
  opacity: z.number().min(0).max(1),
  blur: z.number().min(0).max(100),
  x: z.number().min(-200).max(200),
  y: z.number().min(-200).max(200),
  rotateWithShape: z.boolean(),
});

const localStylePatchSchema = z.object({
  theme: themeBindingsSchema.nullable().optional(),
  fill: hexColorSchema.optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  stroke: hexColorSchema.optional(),
  strokeOpacity: z.number().min(0).max(1).optional(),
  shadow: localShadowSchema.nullable().optional(),
  strokeWidth: z.number().min(0).max(20).optional(),
  color: hexColorSchema.optional(),
  fontFamily: z.string().min(1).max(100).optional(),
  fontSizePt: z.number().min(6).max(144).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  lineHeight: z.number().min(0.8).max(3).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  textOverflow: z.enum(['clip', 'visible']).optional(),
  opacity: z.number().min(0).max(1).optional(),
});

export const designBlockStatusSchema = z.enum(['planned', 'building', 'review', 'done', 'rework']);
export type DesignBlockStatus = z.infer<typeof designBlockStatusSchema>;

export const blockBoundsSchema = z.object({
  x: z.number().finite().min(-2560).max(3840),
  y: z.number().finite().min(-1440).max(2160),
  width: z.number().finite().min(1).max(3840),
  height: z.number().finite().min(1).max(2160),
});
export type BlockBounds = z.infer<typeof blockBoundsSchema>;

export const designBlockSchema = z.object({
  id: blockIdSchema,
  title: z.string().trim().min(1).max(120),
  intent: z.string().trim().min(1).max(500),
  status: designBlockStatusSchema,
  bounds: blockBoundsSchema.optional(),
  objectIds: z.array(blockIdSchema).max(maxSlideObjects),
  locked: z.boolean().optional(),
  feedback: z.array(z.string().min(1).max(1200)).max(50).optional(),
  historyCount: z.number().int().nonnegative().optional(),
  redoCount: z.number().int().nonnegative().optional(),
  review: z.string().max(1200).optional(),
  shared: z.boolean().optional(),
  updatedAt: z.string().optional(),
});
export type DesignBlock = z.infer<typeof designBlockSchema>;

export const blockPlanSchema = z.object({
  slideId: blockIdSchema,
  variantId: blockIdSchema.optional(),
  variantLabel: z.string().trim().min(1).max(120).optional(),
  blocks: z.array(designBlockSchema).max(24),
  retired: z.boolean().optional(),
  rationale: z.string().trim().max(400).optional(),
  adopted: z.boolean().optional(),
});
export type BlockPlan = z.infer<typeof blockPlanSchema>;

export const blockStateSchema = z.object({
  version: z.number().int().positive(),
  activeSlideId: blockIdSchema.optional(),
  activeBlockId: blockIdSchema.optional(),
  activeVariantId: blockIdSchema.optional(),
  plans: z.array(blockPlanSchema).max(400),
  updatedAt: z.string(),
});
export type BlockState = z.infer<typeof blockStateSchema>;

export const blockUserActionKindSchema = z.enum([
  'lock',
  'unlock',
  'feedback',
  'redesign',
  'restore',
  'adoptVariant',
  'copyFromVariant',
]);
export type BlockUserActionKind = z.infer<typeof blockUserActionKindSchema>;

export const blockUserControlInputSchema = z
  .object({
    slideId: blockIdSchema,
    variantId: blockIdSchema.optional(),
    blockId: blockIdSchema.optional(),
    expectedVersion: z.number().int().positive(),
    idempotencyKey: blockIdSchema,
    action: blockUserActionKindSchema,
    comment: z.string().trim().max(1200).optional(),
    sourceVariantId: blockIdSchema.optional(),
    sourceBlockId: blockIdSchema.optional(),
    redo: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.action !== 'adoptVariant' && !val.blockId) {
      ctx.addIssue({
        code: 'custom',
        path: ['blockId'],
        message: '除 adoptVariant 外必须指定目标 blockId',
      });
    }
    if (val.action === 'feedback' && !val.comment?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['comment'],
        message: '提交内容块反馈时必须提供非空 comment',
      });
    }
    if (val.action === 'adoptVariant' && !val.variantId) {
      ctx.addIssue({
        code: 'custom',
        path: ['variantId'],
        message: 'adoptVariant 必须提供要采用的 variantId',
      });
    }
  });

export type BlockUserControlRequest = {
  slideId: string;
  variantId?: string;
  blockId: string;
  expectedVersion: number;
  idempotencyKey: string;
  action: BlockUserActionKind;
  comment?: string;
  sourceVariantId?: string;
  sourceBlockId?: string;
  redo?: boolean;
};

export const blockPlanItemInputSchema = z.object({
  id: blockIdSchema,
  title: z.string().trim().min(1).max(120),
  intent: z.string().trim().min(1).max(500),
  bounds: blockBoundsSchema.optional(),
});
export type BlockPlanItemInput = z.infer<typeof blockPlanItemInputSchema>;

const endpointShorthandSchema = z.union([
  z.object({ x: z.number().finite().min(-2560).max(3840), y: z.number().finite().min(-1440).max(2160) }),
  z.object({ objectId: blockIdSchema, anchor: z.enum(['top', 'right', 'bottom', 'left']) }),
]);

const compactTableSpecSchema = z.object({
  headers: z.array(z.string().max(500)).min(1).max(16),
  rows: z.array(z.array(z.string().max(1000)).min(1).max(16)).min(1).max(40),
  headerFill: hexColorSchema.optional(),
  headerColor: hexColorSchema.optional(),
  bandFill: hexColorSchema.optional(),
  borderColor: hexColorSchema.optional(),
});

const compactChartSpecSchema = z.object({
  kind: z.enum(['bar', 'horizontalBar', 'line', 'pie', 'combo']),
  title: z.string().max(160).optional(),
  categories: z.array(z.string().min(1).max(80)).min(1).max(40),
  series: z
    .array(
      z.object({
        id: blockIdSchema.optional(),
        name: z.string().min(1).max(80),
        values: z.array(z.number().finite()).min(1).max(40),
        color: hexColorSchema.optional(),
        plotKind: z.enum(['bar', 'line']).optional(),
        markers: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(12),
});

export const conciseBlockItemTypeSchema = z.enum([
  'text',
  'rect',
  'roundRect',
  'card',
  'triangle',
  'ellipse',
  'image',
  'line',
  'table',
  'chart',
  'path',
]);

export const conciseBlockItemSchema = z.object({
  id: blockIdSchema.optional(),
  type: conciseBlockItemTypeSchema.optional(),
  kind: conciseBlockItemTypeSchema.optional(),
  name: z.string().trim().min(1).max(100).optional(),
  text: z.string().max(10000).optional(),
  paragraphs: richTextSchema.optional(),
  x: z.number().finite().min(-2560).max(3840).optional(),
  y: z.number().finite().min(-1440).max(2160).optional(),
  width: z.number().finite().min(4).max(2560).optional(),
  w: z.number().finite().min(4).max(2560).optional(),
  height: z.number().finite().min(4).max(1440).optional(),
  h: z.number().finite().min(4).max(1440).optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
  geometry: localGeometryPatchSchema.optional(),
  style: localStylePatchSchema.optional(),
  fill: hexColorSchema.optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  stroke: hexColorSchema.optional(),
  strokeOpacity: z.number().min(0).max(1).optional(),
  strokeWidth: z.number().min(0).max(20).optional(),
  color: hexColorSchema.optional(),
  fontFamily: z.string().min(1).max(100).optional(),
  fontSizePt: z.number().min(6).max(144).optional(),
  fontSize: z.number().min(6).max(144).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  lineHeight: z.number().min(0.8).max(3).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  textOverflow: z.enum(['clip', 'visible']).optional(),
  opacity: z.number().min(0).max(1).optional(),
  assetId: blockIdSchema.optional(),
  emptyImage: z.literal(true).optional(),
  from: endpointShorthandSchema.optional(),
  to: endpointShorthandSchema.optional(),
  startArrow: z.boolean().optional(),
  endArrow: z.boolean().optional(),
  connector: z
    .object({
      start: endpointShorthandSchema,
      end: endpointShorthandSchema,
      startArrow: z.boolean().optional(),
      endArrow: z.boolean().optional(),
      startArrowStyle: z.enum(['triangle', 'open']).optional(),
      endArrowStyle: z.enum(['triangle', 'open']).optional(),
    })
    .optional(),
  path: vectorPathSchema.optional(),
  tableSpec: compactTableSpecSchema.optional(),
  chartSpec: compactChartSpecSchema.optional(),
});
export type ConciseBlockItem = z.infer<typeof conciseBlockItemSchema>;

function isDarkColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 0.36;
}

export type CompileBlockItemOptions = {
  idPrefix: string;
  slideBackground?: string;
  theme?: Theme;
  defaultBounds?: BlockBounds;
};

/**
 * Convert either a full `ElementInput` or a concise text/shape/line/table/chart/path/image item
 * into a validated `ElementInput` via `makeElement`.
 */
export function compileBlockItemsToElements(
  items: readonly (ElementInput | ConciseBlockItem)[],
  options: CompileBlockItemOptions,
): ElementInput[] {
  let seq = 0;
  const nextId = (prefix = 'el') => `${options.idPrefix}_${prefix}_${++seq}`;
  const darkBg = options.slideBackground ? isDarkColor(options.slideBackground) : false;
  const defaultInk = options.theme?.colors.heading ?? (darkBg ? '#F8FAFC' : '#17213B');
  const defaultFill = options.theme?.colors.softAccent ?? (darkBg ? '#1E293B' : '#EDF2FF');
  const defaultAccent = options.theme?.colors.accent ?? (darkBg ? '#60A5FA' : '#3B63E6');
  const defaultFont = options.theme?.fonts.body ?? defaultStyle.fontFamily;

  const compiled: ElementInput[] = [];
  const rawIdToFinalId = new Map<string, string>();

  const assignedIds = items.map(raw => {
    const chosen = raw.id ?? nextId('obj');
    if (raw.id) rawIdToFinalId.set(raw.id, chosen);
    return chosen;
  });

  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx];
    const id = assignedIds[idx];

    if (
      'geometry' in raw &&
      raw.geometry &&
      'style' in raw &&
      raw.style &&
      typeof raw.type === 'string' &&
      !('tableSpec' in raw && raw.tableSpec) &&
      !('chartSpec' in raw && raw.chartSpec) &&
      !('from' in raw && raw.from) &&
      !('w' in raw && raw.w !== undefined) &&
      !('h' in raw && raw.h !== undefined) &&
      !('fontSize' in raw && raw.fontSize !== undefined)
    ) {
      const fullParsed = elementInputSchema.safeParse({ ...raw, id });
      if (fullParsed.success) {
        compiled.push(fullParsed.data);
        continue;
      }
    }

    const item = conciseBlockItemSchema.parse(raw);
    const rawType = item.type ?? item.kind;
    const normalizedType: ElementInput['type'] | undefined =
      rawType === 'card' ? 'roundRect' : rawType;
    const inferredType: ElementInput['type'] =
      normalizedType ??
      (item.tableSpec
        ? 'table'
        : item.chartSpec
          ? 'chart'
          : item.path
            ? 'path'
            : item.connector || item.from || item.to
              ? 'line'
              : item.assetId || item.emptyImage
                ? 'image'
                : item.fill !== undefined
                  ? 'roundRect'
                  : 'text');

    const fallbackX = options.defaultBounds?.x ?? 88;
    const fallbackY = options.defaultBounds ? options.defaultBounds.y + idx * 64 : 80 + idx * 72;
    const fallbackW = options.defaultBounds?.width ?? (inferredType === 'text' ? 960 : 420);
    const fallbackH =
      inferredType === 'line'
        ? 4
        : options.defaultBounds
          ? Math.max(36, Math.min(options.defaultBounds.height, inferredType === 'text' ? 84 : options.defaultBounds.height))
          : inferredType === 'text'
            ? 72
            : 220;

    let geometry: Geometry = {
      x: item.geometry?.x ?? item.x ?? fallbackX,
      y: item.geometry?.y ?? item.y ?? fallbackY,
      width: Math.max(4, item.geometry?.width ?? item.width ?? item.w ?? fallbackW),
      height: Math.max(4, item.geometry?.height ?? item.height ?? item.h ?? fallbackH),
      rotation: item.geometry?.rotation ?? item.rotation ?? 0,
    };

    const isTextOnly = inferredType === 'text';
    const fontSizePt = item.style?.fontSizePt ?? item.fontSizePt ?? item.fontSize ?? (isTextOnly ? 24 : 20);
    const mergedStyle: Style = styleSchema.parse({
      ...defaultStyle,
      fontFamily: defaultFont,
      fill: isTextOnly ? (options.slideBackground ?? '#FFFFFF') : defaultFill,
      ...(isTextOnly &&
      item.fill === undefined &&
      item.style?.fill === undefined &&
      item.fillOpacity === undefined &&
      item.style?.fillOpacity === undefined
        ? { fillOpacity: 0 }
        : {}),
      stroke: defaultAccent,
      strokeWidth: inferredType === 'line' ? 2.5 : 0,
      color: defaultInk,
      fontSizePt,
      ...item.style,
      ...(item.fill !== undefined ? { fill: item.fill } : {}),
      ...(item.fillOpacity !== undefined ? { fillOpacity: item.fillOpacity } : {}),
      ...(item.stroke !== undefined ? { stroke: item.stroke } : {}),
      ...(item.strokeOpacity !== undefined ? { strokeOpacity: item.strokeOpacity } : {}),
      ...(item.strokeWidth !== undefined ? { strokeWidth: item.strokeWidth } : {}),
      ...(item.color !== undefined ? { color: item.color } : {}),
      ...(item.fontFamily !== undefined ? { fontFamily: item.fontFamily } : {}),
      ...(item.bold !== undefined ? { bold: item.bold } : {}),
      ...(item.italic !== undefined ? { italic: item.italic } : {}),
      ...(item.underline !== undefined ? { underline: item.underline } : {}),
      ...(item.lineHeight !== undefined ? { lineHeight: item.lineHeight } : {}),
      ...(item.align !== undefined ? { align: item.align } : {}),
      ...(item.valign !== undefined ? { valign: item.valign } : {}),
      ...(item.textOverflow !== undefined ? { textOverflow: item.textOverflow } : {}),
      ...(item.opacity !== undefined ? { opacity: item.opacity } : { opacity: 1 }),
    });

    if (inferredType === 'table' && item.tableSpec) {
      const cols = item.tableSpec.headers.length;
      const allRows = [item.tableSpec.headers, ...item.tableSpec.rows];
      const baseTbl = createTable(id, allRows.length, cols, () => nextId('cell'));
      baseTbl.geometry = { ...geometry, rotation: 0 };
      baseTbl.style = { ...mergedStyle, opacity: mergedStyle.opacity };
      if (item.name) baseTbl.name = item.name;
      for (let r = 0; r < allRows.length; r++) {
        for (let c = 0; c < cols; c++) {
          baseTbl.table!.rows[r].cells[c].text = allRows[r][c] ?? '';
        }
      }
      if (item.tableSpec.headerFill) baseTbl.table!.options.headerFill = item.tableSpec.headerFill;
      if (item.tableSpec.headerColor) baseTbl.table!.options.headerColor = item.tableSpec.headerColor;
      if (item.tableSpec.bandFill) baseTbl.table!.options.bandFill = item.tableSpec.bandFill;
      if (item.tableSpec.borderColor) baseTbl.table!.options.borderColor = item.tableSpec.borderColor;
      compiled.push(elementInputSchema.parse(baseTbl));
      continue;
    }

    if (inferredType === 'chart' && item.chartSpec) {
      const baseChart = createChart(id, item.chartSpec.kind, () => nextId('ser'));
      baseChart.geometry = { ...geometry, rotation: 0 };
      baseChart.style = { ...mergedStyle, opacity: 1 };
      if (item.name) baseChart.name = item.name;
      baseChart.chart!.categories = [...item.chartSpec.categories];
      if (item.chartSpec.title !== undefined) {
        baseChart.chart!.options.title = item.chartSpec.title;
      }
      baseChart.chart!.series = item.chartSpec.series.map(s => ({
        id: s.id ?? nextId('ser'),
        name: s.name,
        values: [...s.values],
        ...(s.color ? { color: s.color } : {}),
        ...(s.plotKind ? { plotKind: s.plotKind } : {}),
        ...(s.markers !== undefined ? { markers: s.markers } : {}),
      }));
      compiled.push(elementInputSchema.parse(baseChart));
      continue;
    }

    let connector: Connector | undefined;
    if (inferredType === 'line') {
      const rawConn =
        item.connector ??
        (item.from || item.to
          ? {
              start: item.from ?? { x: geometry.x, y: geometry.y },
              end: item.to ?? { x: geometry.x + geometry.width, y: geometry.y },
              ...(item.startArrow !== undefined ? { startArrow: item.startArrow } : {}),
              ...(item.endArrow !== undefined ? { endArrow: item.endArrow } : {}),
            }
          : undefined);
      if (rawConn) {
        const mapEp = (ep: z.infer<typeof endpointShorthandSchema>): Connector['start'] =>
          'objectId' in ep
            ? { objectId: rawIdToFinalId.get(ep.objectId) ?? ep.objectId, anchor: ep.anchor as Anchor }
            : { x: ep.x, y: ep.y };
        const start = mapEp(rawConn.start);
        const end = mapEp(rawConn.end);
        connector = {
          start,
          end,
          startArrow: rawConn.startArrow ?? false,
          endArrow: rawConn.endArrow ?? true,
          ...(rawConn.startArrowStyle ? { startArrowStyle: rawConn.startArrowStyle } : {}),
          ...(rawConn.endArrowStyle ? { endArrowStyle: rawConn.endArrowStyle } : {}),
        };
        if ('x' in start && 'x' in end) {
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const dist = Math.max(4, Math.hypot(dx, dy));
          geometry = {
            x: Math.min(start.x, end.x),
            y: Math.min(start.y, end.y),
            width: dist,
            height: 4,
            rotation: (Math.atan2(dy, dx) * 180) / Math.PI,
          };
        }
      }
      if (mergedStyle.strokeWidth <= 0) mergedStyle.strokeWidth = 2;
    }

    const paragraphs = hasTextBody(inferredType) ? item.paragraphs : undefined;
    const textValue = paragraphs
      ? plainText(paragraphs)
      : hasTextBody(inferredType)
        ? (item.text ?? '')
        : '';

    const built = makeElement({
      id,
      type: inferredType,
      ...(item.name ? { name: item.name } : {}),
      text: textValue,
      ...(paragraphs
        ? { paragraphs }
        : textValue && hasTextBody(inferredType) && textValue.includes('\n') && item.paragraphs === undefined
          ? { paragraphs: paragraphsFromText(textValue) }
          : {}),
      ...(inferredType === 'image'
        ? item.assetId
          ? { assetId: item.assetId }
          : { emptyImage: true as const }
        : {}),
      ...(connector ? { connector } : {}),
      ...(inferredType === 'path' && item.path ? { path: item.path } : {}),
      geometry,
      style: mergedStyle,
    });

    compiled.push(elementInputSchema.parse(built));
  }

  return compiled;
}

/**
 * Compute union bounding box of a block's elements on a slide.
 */
export function computeBlockBounds(slide: Slide, objectIds: readonly string[], fallback?: BlockBounds): BlockBounds | undefined {
  if (!objectIds.length) return fallback;
  const idSet = new Set(objectIds);
  const matching = slide.elements.filter(e => idSet.has(e.id) && !e.hidden);
  if (!matching.length) return fallback;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of matching) {
    const b = geometryBounds(resolveGeometry(slide, el));
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return fallback;
  return {
    x: Math.round(minX * 10) / 10,
    y: Math.round(minY * 10) / 10,
    width: Math.max(4, Math.round((maxX - minX) * 10) / 10),
    height: Math.max(4, Math.round((maxY - minY) * 10) / 10),
  };
}

export function hasVisibleBlockContent(slide: Slide, objectIds: readonly string[]): boolean {
  if (!objectIds.length) return false;
  const idSet = new Set(objectIds);
  return slide.elements.some(e => {
    if (!idSet.has(e.id) || e.hidden) return false;
    if ((e.style.opacity ?? 1) <= 0.01) return false;
    if (e.type === 'text') {
      const hasRuns = Boolean(e.paragraphs?.some(p => p.runs.some(r => r.text.trim().length > 0)));
      return e.text.trim().length > 0 || hasRuns || (e.style.fillOpacity ?? 0) > 0.1 || e.style.strokeWidth > 0;
    }
    if (e.type === 'image') {
      return Boolean(e.assetId) || Boolean(e.emptyImage);
    }
    return true;
  });
}

/**
 * Detect whether a single block is abusively dumping an entire multi-zone complex slide into one block
 * (whether in a 1-block plan OR in block 1 of a multi-block plan while leaving remaining blocks empty),
 * while permitting genuine minimalist quote/title blocks and single cohesive connected diagrams/charts/tables/vectors.
 */
export function isAbusiveWholeSlideSingleBlock(
  planBlockCount: number,
  blockTitle: string,
  slide: Slide,
  blockObjectIds: readonly string[],
): { rejected: boolean; reason?: string } {
  const idSet = new Set(blockObjectIds);
  const els = slide.elements.filter(e => idSet.has(e.id) && !e.hidden);
  if (els.length <= 4) return { rejected: false };

  const normalizedTitle = blockTitle.trim().toLowerCase();
  if (
    planBlockCount <= 2 &&
    els.length >= 6 &&
    /^(整页|全页|全部内容|整张幻灯片|整页内容|whole[-_ ]?slide|full[-_ ]?slide|full[-_ ]?page|entire[-_ ]?slide)$/.test(
      normalizedTitle,
    )
  ) {
    return {
      rejected: true,
      reason: `禁止将整页 ${els.length} 个元素一口气塞入“${blockTitle}”单块；请先提交标题块，再分区域完成主视觉/正文/落款`,
    };
  }

  const lineOrPathCount = els.filter(e => e.type === 'line' || e.type === 'path').length;
  const connectedNodeIds = new Set<string>();
  for (const el of els) {
    if (el.connector) {
      if ('objectId' in el.connector.start && idSet.has(el.connector.start.objectId)) {
        connectedNodeIds.add(el.connector.start.objectId);
      }
      if ('objectId' in el.connector.end && idSet.has(el.connector.end.objectId)) {
        connectedNodeIds.add(el.connector.end.objectId);
      }
    }
  }
  if (
    lineOrPathCount >= Math.ceil(els.length * 0.36) ||
    connectedNodeIds.size + lineOrPathCount >= Math.ceil(els.length * 0.72)
  ) {
    return { rejected: false };
  }

  let minTop = Infinity;
  let maxBottom = -Infinity;
  let topHeaderCount = 0;
  let midBodyCount = 0;
  let bottomFooterCount = 0;
  let textCount = 0;
  let cardOrDataCount = 0;
  const verticalBands = new Set<number>();

  for (const el of els) {
    const b = geometryBounds(resolveGeometry(slide, el));
    minTop = Math.min(minTop, b.y);
    maxBottom = Math.max(maxBottom, b.y + b.height);
    const cy = b.y + b.height / 2;
    verticalBands.add(Math.max(0, Math.min(3, Math.floor(cy / 180))));

    const isHeadingLike =
      b.y < 140 &&
      b.y + b.height <= 235 &&
      !connectedNodeIds.has(el.id) &&
      ((el.type === 'text' && (el.style.fontSizePt >= 24 || b.width >= 380)) || b.width >= 600);
    if (isHeadingLike) {
      topHeaderCount++;
    } else if (cy > 580) {
      bottomFooterCount++;
    } else if (cy >= 150 && cy <= 580) {
      midBodyCount++;
    }

    if (el.type === 'text' || el.text.trim().length > 0) textCount++;
    if (
      ((el.type === 'rect' || el.type === 'roundRect') && b.width >= 140 && b.height >= 48) ||
      el.type === 'table' ||
      el.type === 'chart' ||
      (el.type === 'image' && !el.emptyImage)
    ) {
      cardOrDataCount++;
    }
  }

  const spanY = maxBottom - minTop;
  const hasFullThreeZoneDump =
    els.length >= 6 &&
    spanY >= 460 &&
    topHeaderCount >= 1 &&
    midBodyCount >= 2 &&
    bottomFooterCount >= 1 &&
    (cardOrDataCount >= 2 || textCount >= 5);
  const hasHeavyMultiZoneDump =
    els.length >= 8 &&
    spanY >= 430 &&
    verticalBands.size >= 3 &&
    topHeaderCount >= 1 &&
    midBodyCount >= 4 &&
    cardOrDataCount >= 2 &&
    textCount >= 4;

  if (hasFullThreeZoneDump || hasHeavyMultiZoneDump) {
    return {
      rejected: true,
      reason: `单个内容块《${blockTitle}》一次性塞入了跨顶栏标题、中区主体${bottomFooterCount > 0 ? '与底栏落款' : ''}共 ${els.length} 个多区域元素（纵向跨度 ${Math.round(spanY)}px）；请先提交标题块，再分区域逐块提交主视觉/正文与落款`,
    };
  }
  return { rejected: false };
}

function remapTableIds(table: Table, makeId: (old: string) => string): Table {
  const copy = structuredClone(table);
  copy.columns = copy.columns.map(col => ({ ...col, id: makeId(col.id) }));
  copy.rows = copy.rows.map(row => ({
    ...row,
    id: makeId(row.id),
    cells: row.cells.map(cell => {
      const { version: _v, fieldVersions: _fv, ...rest } = cell;
      return { ...rest, id: makeId(cell.id) };
    }),
  }));
  return copy;
}

function remapChartIds(chart: Chart, makeId: (old: string) => string): Chart {
  const copy = structuredClone(chart);
  copy.series = copy.series.map(s => {
    const { version: _v, ...rest } = s;
    return { ...rest, id: makeId(s.id) };
  });
  return copy;
}

/**
 * Clone a subset of elements (and any intra-subset groups) with fresh deterministic IDs,
 * remapping internal connector endpoints, table sub-IDs, and chart series IDs cleanly.
 */
export function cloneBlockElementsWithFreshIds(
  sourceSlide: Slide,
  objectIds: readonly string[],
  idPrefix: string,
  options: { preserveExternalObjectRefs?: ReadonlySet<string> } = {},
): {
  elements: ElementInput[];
  groups: GroupInput[];
  idMap: Map<string, string>;
} {
  const idSet = new Set(objectIds);
  const selected = sourceSlide.elements.filter(e => idSet.has(e.id));
  let seq = 0;
  const idMap = new Map<string, string>();
  const fresh = (oldId: string) => {
    const existing = idMap.get(oldId);
    if (existing) return existing;
    const next = `${idPrefix}_${++seq}`;
    idMap.set(oldId, next);
    return next;
  };

  for (const el of selected) fresh(el.id);
  const intraGroups: ElementGroup[] = (sourceSlide.groups ?? []).filter(
    g => g.objectIds.length >= 2 && g.objectIds.every(id => idSet.has(id)),
  );
  for (const grp of intraGroups) fresh(grp.id);

  const elements: ElementInput[] = selected.map((el: Element) => {
    const { version: _v, fieldVersions: _fv, ...raw } = structuredClone(el);
    const nextId = fresh(el.id);
    let connector = raw.connector;
    if (connector) {
      const mapEndpoint = (ep: Connector['start']): Connector['start'] => {
        if (!('objectId' in ep)) return { x: ep.x, y: ep.y };
        if (idMap.has(ep.objectId)) {
          return { objectId: idMap.get(ep.objectId)!, anchor: ep.anchor };
        }
        if (options.preserveExternalObjectRefs?.has(ep.objectId)) {
          return { objectId: ep.objectId, anchor: ep.anchor };
        }
        const targetEl = sourceSlide.elements.find(o => o.id === ep.objectId);
        if (!targetEl) return { x: raw.geometry.x, y: raw.geometry.y };
        const g = resolveGeometry(sourceSlide, targetEl);
        return ep.anchor === 'top'
          ? { x: g.x + g.width / 2, y: g.y }
          : ep.anchor === 'bottom'
            ? { x: g.x + g.width / 2, y: g.y + g.height }
            : ep.anchor === 'left'
              ? { x: g.x, y: g.y + g.height / 2 }
              : { x: g.x + g.width, y: g.y + g.height / 2 };
      };
      connector = {
        ...connector,
        start: mapEndpoint(connector.start),
        end: mapEndpoint(connector.end),
      };
    }
    return {
      ...raw,
      id: nextId,
      ...(connector ? { connector } : {}),
      ...(raw.table ? { table: remapTableIds(raw.table, fresh) } : {}),
      ...(raw.chart ? { chart: remapChartIds(raw.chart, fresh) } : {}),
    };
  });

  const groups: GroupInput[] = intraGroups.map(g =>
    groupInputSchema.parse({
      id: fresh(g.id),
      name: g.name,
      objectIds: g.objectIds.map(id => idMap.get(id)).filter((id): id is string => Boolean(id)),
    }),
  );

  return { elements, groups, idMap };
}
