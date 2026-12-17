export { RenderCache } from './renderCache.ts';
import { z } from 'zod';
export { measureFontText, metricFontFamily, metricFontNames } from './fontMetrics.ts';
import { validateDeck } from './validation.ts';
export { parseDeck, validateDeck } from './validation.ts';
export { planSelection, selectionCommandSchema, transformGeometry, type SelectionCommand } from './commands.ts';
import { vectorPathSchema } from './path.ts';
export { vectorPathSchema, pathData, paintColor, type PathCommand, type VectorPath } from './path.ts';
export { compareDecks, compareSlideObjects, forkDeck, versionFieldLabels, type DeckComparison, type SlideChange, type ObjectChange, type VersionField } from './versions.ts';
import { chartSchema, chartDataSchema, chartSeriesSchema, chartOptionsSchema, chartThemeColors, type Chart } from './chart.ts';
export { chartSchema, chartDataSchema, chartSeriesSchema, chartOptionsSchema, chartThemeColors, defaultChartOptions, chartKindLabels, chartSeriesKind, chartSeriesMarkers, chartSeriesOrder, createChart, copyChart, parseChartTsv, chartEditOperations, chartDrawing, chartSvg, type Chart, type ChartSeries, type ChartOptions, type ChartPrimitive } from './chart.ts';
import { cellsForBatch, tableSchema, tableCellSchema, tableCellStyleSchema, tableCellUpdateSchema, tableColumnSchema, tableRowSchema, tableOptionsSchema, tableIds, tableLayout, tableGrid, themedTableOptions, type Table, type TableCell } from './table.ts';
export { cellsForBatch, tableSchema, tableCellSchema, tableCellStyleSchema, tableCellUpdateSchema, tableColumnSchema, tableRowSchema, tableOptionsSchema, tableIds, tableGrid, tableMinimumGrid, tableContentHeights, tableGeometry, resolvedTable, tableMinimumHeightForDisplay, tableCellStyle, tableCellPadding, tableCellBorders, tableLayout, tableBorderLines, createTable, tableMetricOperations, tableEditOperations, copyTable, themedTableOptions, parseTableTsv, defaultTableOptions, type Table, type TableCell, type TableCellStyle, type TableOptions } from './table.ts';
import { logoSchema, type Logo } from './logo.ts';
export { logoSchema, logoElements, defaultLogoBox, type Logo } from './logo.ts';
import { slideLayoutSchema, layoutOperations, layoutLabels, layoutChangedObjectIds, placeholderRole, type SlideLayout } from './layouts.ts';
export { slideLayoutSchema, layoutNameSchema, placeholderRoleSchema, layoutOperations, layoutAdditions, layoutChangedObjectIds, placeholderKindMatches, layoutLabels, placeholderLabels, layoutSlots, placeholderRole, detachPlaceholders, copySlideLayout, type SlideLayout, type LayoutName, type PlaceholderRole } from './layouts.ts';
import { themeSchema, themeBindingsSchema, themeBindings, themeOperations, themedStyle, type Theme } from './theme.ts';
export { themeSchema, themeBindingsSchema, themeBindings, defaultThemeBindings, themedStyle, themeOperations, themeOptions, themes, defaultTheme, type Theme, type ThemeBindings } from './theme.ts';
import { footerSchema, footerOptions, type Footer } from './footer.ts';
import {
  applyDeckSemanticsPatch,
  applySlideSemanticsPatch,
  deckSemanticsPatchSchema,
  deckSemanticsSchema,
  normalizeSlideSemantics,
  reconcileSlideSemanticsAfterBatch,
  slideSemanticsPatchSchema,
  slideSemanticsSchema,
  snapshotDeckSemanticsPatch,
  snapshotSlideSemanticsPatch,
  type DeckSemantics,
  type SlideSemantics,
} from './semantics.ts';
export { footerSchema, footerOptions, footerElements, defaultFooter, type Footer } from './footer.ts';
import { anchorLabels, connectorSchema, resolveGeometry, type Connector } from './connectors.ts';
export { connectorSchema, endpointSchema, anchorSchema, anchorLabels, anchorPoint, resolveEndpoint, resolveGeometry, resolvedSlide, lineGeometry, connectorForGeometry, geometryOperation, attachedLine, copyConnector, detachForDeletion, type Connector, type Endpoint, type Anchor, type Point } from './connectors.ts';
import { richTextSchema, plainText, layoutText, hasTextBody, refreshSlideNumberFields } from './text.ts';
import { imageOptionsSchema, cropSchema, imageFitSchema, imageFitLabels, imageOptions } from './image.ts';
export { cameraOrientation, rawPhotoCrop, imageUsesCameraExif, cropSchema, imageFitSchema, imageFitLabels, imageOptionsSchema, imageOptions, imageLayout, fullCrop, type ImageCrop, type ImageOptions, type ImageLayout } from './image.ts';
export { hasTextBody, refreshSlideNumberFields, richTextSchema, paragraphSchema, runStyleSchema, scriptFontScale, sameRunStyle, plainText, paragraphsFromText, textParagraphs, hasRichFormatting, normalizeParagraphs, resolveRunStyle, listMarkers, paragraphIndent, layoutText,
  type TextParagraph, type RunStyle, type ResolvedRunStyle, type TextFragment } from './text.ts';
export { geometryBounds, selectionBounds, alignSelection, distributeSelection, snapTranslation, type Bounds, type Alignment, type SnapGuide } from './geometry.ts';
export { expandSelection, selectionUnits, translateUnits } from './groups.ts';
export { dependencyValue, operationAffectsDependency } from './history.ts';
export { diagnoseDeck, planQualityRepair, compareQuality, qualityContent, qualityRole, contrastRatio, qualityEngineVersion, type QualityProfile, type QualityIssue, type QualityAnalysis, type QualityOptions } from './quality.ts';
export {
  designModeSchema,
  visualWorkflowStageSchema,
  verificationShapeSchema,
  slideReviewScoresSchema,
  slideScoreWeights,
  maxSlideReworks,
  slidePassScoreThreshold,
  plannedCandidateSchema,
  plannedSlideSchema,
  designPalettePlanSchema,
  designTypographyPlanSchema,
  designPlanContentSchema,
  sumSlideReviewScores,
  slideContentSignature,
  deckContentSignature,
  slideVisualContentFingerprint,
  detectStackedCards,
  evaluateSlideHardCheck,
  classifySlideArchetype,
  evaluateDeckVisualHardCheck,
  extractReferenceLayoutProfile,
  verificationAlphabet,
  renderVerificationBadgeSvg,
  injectSvgOverlay,
  cloneSlideElementsWithFreshIds,
  replaceSlideContentOps,
  type DesignMode,
  type VisualWorkflowStage,
  type VerificationShape,
  type SlideReviewScores,
  type PlannedCandidate,
  type PlannedSlideSpec,
  type DesignPalettePlan,
  type DesignTypographyPlan,
  type DesignPlanContent,
  type HardCheckFinding,
  type SlideHardCheckResult,
  type DeckVisualHardCheckResult,
  type ReferenceZoneSummary,
  type ReferenceLayoutProfile,
} from './visual-design.ts';

export const maxElementsPerSlide = 300;
export const maxOperationsPerBatch = 600;
export const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const geometrySchema = z.object({
  x: z.number().finite().min(-2560).max(3840),
  y: z.number().finite().min(-1440).max(2160),
  width: z.number().finite().min(4).max(2560),
  height: z.number().finite().min(4).max(1440),
  rotation: z.number().finite().min(-360).max(360),
});
export const styleSchema = z.object({
  theme: themeBindingsSchema.nullable().optional(),
  fill: color,
  fillOpacity: z.number().min(0).max(1).optional(),
  stroke: color,
  strokeOpacity: z.number().min(0).max(1).optional(),
  shadow: z.object({ color, opacity: z.number().min(0).max(1), blur: z.number().min(0).max(100), x: z.number().min(-200).max(200), y: z.number().min(-200).max(200), rotateWithShape: z.boolean() }).nullable().optional(),
  strokeWidth: z.number().min(0).max(20),
  color,
  fontFamily: z.string().min(1).max(100),
  fontSizePt: z.number().min(6).max(144),
  bold: z.boolean(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  lineHeight: z.number().min(0.8).max(3).optional(),
  align: z.enum(['left', 'center', 'right']),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  textOverflow: z.enum(['clip','visible']).optional(),
  opacity: z.number().min(0).max(1),
});
export const elementInputSchema = z.object({
  id: idSchema,
  type: z.enum(['text', 'rect', 'roundRect', 'triangle', 'ellipse', 'image', 'line', 'table', 'chart', 'path']),
  name: z.string().min(1).max(100),
  text: z.string().max(10000),
  paragraphs: richTextSchema.optional(),
  assetId: idSchema.optional(),
  emptyImage: z.literal(true).optional(),
  image: imageOptionsSchema.optional(),
  table: tableSchema.optional(),
  chart: chartSchema.optional(),
  connector: connectorSchema.optional(),
  path: vectorPathSchema.optional(),
  officeFallback: z.string().min(1).max(300).optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  geometry: geometrySchema,
  style: styleSchema,
}).refine(e => e.type !== 'image' || (Boolean(e.assetId) !== Boolean(e.emptyImage)), '图片必须引用资源，或显式声明为空图框')
  .refine(e => (e.type === 'table') === Boolean(e.table), '表格必须提供 table 数据，其他对象不使用 table')
  .refine(e => (e.type === 'chart') === Boolean(e.chart), '图表必须提供 chart 数据，其他对象不使用 chart')
  .refine(e => (e.type === 'path') === Boolean(e.path), '矢量对象必须提供 path 数据')
  .refine(e => !e.officeFallback || e.type === 'image', 'Office 预览标记仅用于图片')
  .refine(e => e.type !== 'chart' || e.geometry.rotation === 0 && e.style.opacity === 1, '原生图表暂不支持旋转与透明度')
  .refine(e => e.type !== 'table' || e.geometry.rotation === 0, '原生表格暂不支持旋转')
  .refine(e => !e.emptyImage || e.type === 'image', '空图框仅用于图片对象')
  .refine(e => !e.paragraphs || (hasTextBody(e.type) && plainText(e.paragraphs) === e.text), '段落必须属于支持文字的对象，且纯文本需与段落内容一致')
  .refine(e => !e.image || e.type === 'image', '裁剪和适应方式只用于图片')
  .refine(e => (e.type === 'line') === Boolean(e.connector), '直线必须提供 connector 端点，其他对象不使用 connector');
export type ElementInput = z.infer<typeof elementInputSchema>;
export type Geometry = z.infer<typeof geometrySchema>;
export type Style = z.infer<typeof styleSchema>;
export type Element = ElementInput & {
  version: number;
  fieldVersions: { text: number; geometry: number; style: number; state?: number; image?: number; connector?: number; table?: number; chart?: number };
};
export const groupInputSchema = z.object({
  id: idSchema, name: z.string().min(1).max(100), objectIds: z.array(idSchema).min(2).max(maxElementsPerSlide),
});
export type GroupInput = z.infer<typeof groupInputSchema>;
export type ElementGroup = GroupInput & { version: number };
export type Slide = {
  id: string;
  name: string;
  notes?: string;
  background: string;
  themeBackground?: boolean;
  layout?: SlideLayout;
  elements: Element[];
  groups?: ElementGroup[];
  semantics?: SlideSemantics;
  version: number;
  fieldVersions: { name: number; background: number; elements: number; groups?: number; layout?: number; notes?: number; semantics?: number };
};
export type Deck = {
  id: string;
  schemaVersion: 1;
  title: string;
  revision: number;
  pageSize: { width: 1280; height: 720 };
  slides: Slide[];
  footer?: Footer;
  firstSlideNumber?: number;
  logo?: Logo;
  theme?: Theme;
  semantics?: DeckSemantics;
  fieldVersions: { title: number; slides: number; footer?: number; logo?: number; theme?: number; semantics?: number };
  deletedIds: Record<string, number>;
  pptxSource?: { id: string; name: string };
};
export const dependencySchema = z.object({
  targetId: idSchema,
  field: z.enum(['all', 'title', 'slides', 'footer', 'logo', 'theme', 'semantics', 'layout', 'name', 'background', 'elements', 'groups', 'notes', 'text', 'geometry', 'style', 'state', 'image', 'connector', 'table', 'chart', 'data']),
  version: z.number().int().positive(),
});
export type Dependency = z.infer<typeof dependencySchema>;
const geometryPatch = geometrySchema.partial().refine(p => Object.keys(p).length > 0, '缺少位置修改');
const stylePatch = styleSchema.partial().refine(p => Object.keys(p).length > 0, '缺少样式修改');
export const objectStateSchema = z.object({ locked: z.boolean().optional(), hidden: z.boolean().optional() }).refine(p => Object.keys(p).length > 0, '缺少对象状态修改');
export type ObjectState = z.infer<typeof objectStateSchema>;
const imagePatchSchema = imageOptionsSchema.partial().extend({ assetId: idSchema.nullable().optional(), exif: imageOptionsSchema.shape.exif.nullable(), flipH: z.boolean().nullable().optional(), flipV: z.boolean().nullable().optional(), clipPath: vectorPathSchema.nullable().optional() }).refine(p => Object.keys(p).length > 0, '缺少图片修改');
export type ImagePatch = z.infer<typeof imagePatchSchema>;
export const notesSchema = z.string().max(20000, '每页备注最多 20,000 字').refine(t => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(t), '备注包含不支持的控制字符');
export const operationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('setNotes'), slideId: idSchema, notes: notesSchema }),
  z.object({ type: z.literal('setText'), slideId: idSchema, objectId: idSchema, text: z.string().max(10000) }),
  z.object({ type: z.literal('setRichText'), slideId: idSchema, objectId: idSchema, paragraphs: richTextSchema }),
  z.object({ type: z.literal('setConnector'), slideId: idSchema, objectId: idSchema, connector: connectorSchema }),
  z.object({ type: z.literal('setChartData'), slideId: idSchema, objectId: idSchema, categories: chartDataSchema.shape.categories, series: chartDataSchema.shape.series }),
  z.object({ type: z.literal('setChartSeries'), slideId: idSchema, objectId: idSchema, seriesId: idSchema, name: chartSeriesSchema.shape.name.optional(), values: chartSeriesSchema.shape.values.optional(), color: color.nullable().optional(), pointColors: chartSeriesSchema.shape.pointColors.nullable().optional(), plotKind: chartSeriesSchema.shape.plotKind.nullable().optional(), markers: chartSeriesSchema.shape.markers.nullable().optional() }).refine(p => p.name !== undefined || p.values !== undefined || p.color !== undefined || p.pointColors !== undefined || p.plotKind !== undefined || p.markers !== undefined, '缺少系列修改'),
  z.object({ type: z.literal('setChartOptions'), slideId: idSchema, objectId: idSchema, options: chartOptionsSchema.partial().refine(o => Object.keys(o).length > 0, '缺少图表选项'), replace: z.boolean().optional() }),
  z.object({ type: z.literal('setTableCells'), slideId: idSchema, objectId: idSchema, cells: z.array(tableCellUpdateSchema).min(1).max(1000).refine(cells => new Set(cells.map(c => c.cellId)).size === cells.length, '批量单元格 ID 不能重复') }),
  z.object({ type: z.literal('setTableCell'), slideId: idSchema, objectId: idSchema, cellId: idSchema, text: z.string().max(2000).optional(), style: tableCellStyleSchema.optional() }).refine(p => p.text !== undefined || p.style !== undefined, '缺少单元格修改'),
  z.object({ type: z.literal('setTableOptions'), slideId: idSchema, objectId: idSchema, options: tableOptionsSchema.partial().refine(p => Object.keys(p).length > 0, '缺少表格样式修改') }),
  z.object({ type: z.literal('setTableGrid'), slideId: idSchema, objectId: idSchema, columnWidths: z.array(z.number().finite().min(.001).max(2560)).min(1).max(20).optional(), rowHeights: z.array(z.number().finite().min(.001).max(1440)).min(1).max(50).optional() }).refine(p => p.columnWidths !== undefined || p.rowHeights !== undefined, '缺少行高或列宽'),
  z.object({ type: z.literal('insertTableRow'), slideId: idSchema, objectId: idSchema, index: z.number().int().min(0), row: tableRowSchema }),
  z.object({ type: z.literal('deleteTableRow'), slideId: idSchema, objectId: idSchema, rowId: idSchema }),
  z.object({ type: z.literal('insertTableColumn'), slideId: idSchema, objectId: idSchema, index: z.number().int().min(0), column: tableColumnSchema, cells: z.array(tableCellSchema).min(1).max(50) }),
  z.object({ type: z.literal('deleteTableColumn'), slideId: idSchema, objectId: idSchema, columnId: idSchema }),
  z.object({ type: z.literal('setImage'), slideId: idSchema, objectId: idSchema, image: imagePatchSchema }),
  z.object({ type: z.literal('setGeometry'), slideId: idSchema, objectId: idSchema, geometry: geometryPatch }),
  z.object({ type: z.literal('setStyle'), slideId: idSchema, objectId: idSchema, style: stylePatch, replace: z.boolean().optional() }),
  z.object({ type: z.literal('setObjectState'), slideId: idSchema, objectId: idSchema, state: objectStateSchema }),
  z.object({ type: z.literal('addElement'), slideId: idSchema, element: elementInputSchema, index: z.number().int().min(0).optional() }),
  z.object({ type: z.literal('deleteElement'), slideId: idSchema, objectId: idSchema }),
  z.object({ type: z.literal('addSlide'), slideId: idSchema, name: z.string().min(1).max(100), notes: notesSchema.optional(), background: color.optional(), themeBackground: z.boolean().optional(), layout: slideLayoutSchema.optional(), elements: z.array(elementInputSchema).max(maxElementsPerSlide).optional(), groups: z.array(groupInputSchema).max(150).optional(), semantics: slideSemanticsSchema.optional(), index: z.number().int().min(0).optional() }),
  z.object({ type: z.literal('deleteSlide'), slideId: idSchema }),
  z.object({ type: z.literal('reorderSlides'), slideIds: z.array(idSchema).min(1).max(100) }),
  z.object({ type: z.literal('reorderElements'), slideId: idSchema, objectIds: z.array(idSchema).max(maxElementsPerSlide) }),
  z.object({ type: z.literal('groupElements'), slideId: idSchema, groupId: idSchema, name: z.string().min(1).max(100), objectIds: z.array(idSchema).min(2).max(maxElementsPerSlide) }),
  z.object({ type: z.literal('ungroupElements'), slideId: idSchema, groupId: idSchema }),
  z.object({ type: z.literal('renameSlide'), slideId: idSchema, name: z.string().min(1).max(100) }),
  z.object({ type: z.literal('setBackground'), slideId: idSchema, background: color, followTheme: z.boolean().nullable().optional() }),
  z.object({ type: z.literal('applyLayout'), slideId: idSchema, layout: slideLayoutSchema }),
  z.object({ type: z.literal('setLayout'), slideId: idSchema, layout: slideLayoutSchema.nullable() }),
  z.object({ type: z.literal('setTheme'), theme: themeSchema.nullable(), applyToContent: z.boolean().optional() }),
  z.object({ type: z.literal('setLogo'), logo: logoSchema.nullable() }),
  z.object({ type: z.literal('setFooter'), footer: footerSchema }),
  z.object({ type: z.literal('renameDeck'), title: z.string().min(1).max(150) }),
  z.object({ type: z.literal('setDeckSemantics'), semantics: deckSemanticsPatchSchema }),
  z.object({ type: z.literal('setSlideSemantics'), slideId: idSchema, semantics: slideSemanticsPatchSchema }),
]);
export type Operation = z.infer<typeof operationSchema>;
export const batchSchema = z.object({
  idempotencyKey: idSchema,
  readSet: z.array(dependencySchema).max(5000),
  ops: z.array(operationSchema).min(1).max(maxOperationsPerBatch),
});
export type Batch = z.infer<typeof batchSchema>;
export type OperationDetail = {
  type: Operation['type'];
  slideId?: string;
  objectId?: string;
  objectIds?: string[];
  cellId?: string;
  seriesId?: string;
  label: string;
  before?: string;
  after?: string;
};
export class DocumentError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const defaultStyle: Style = {
  fill: '#E7EEFF', stroke: '#4F6FE8', strokeWidth: 0,
  color: '#17213B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 24,
  bold: false, italic: false, underline: false, lineHeight: 1.2, align: 'left', opacity: 1,
};
export function makeElement(input: Partial<ElementInput> & Pick<ElementInput, 'id' | 'type'>): ElementInput {
  const g = input.geometry ?? { x: 120, y: 120, width: 400, height: input.type === 'line' ? 4 : 100, rotation: 0 };
  const angle = g.rotation * Math.PI / 180;
  const start = { x: g.x + g.width / 2 - g.width / 2 * Math.cos(angle), y: g.y + g.height / 2 - g.width / 2 * Math.sin(angle) };
  const end = { x: g.x + g.width / 2 + g.width / 2 * Math.cos(angle), y: g.y + g.height / 2 + g.width / 2 * Math.sin(angle) };
  return {
    id: input.id, type: input.type,
    name: input.name ?? (input.type === 'text' ? '文本框' : input.type === 'image' ? '图片' : '形状'),
    text: input.paragraphs ? plainText(input.paragraphs) : input.text ?? '', assetId: input.assetId,
    ...(input.emptyImage ? { emptyImage: true } : {}),
    ...(input.paragraphs ? { paragraphs: structuredClone(input.paragraphs) } : {}),
    ...(input.type === 'line' ? { connector: input.connector ? structuredClone(input.connector) : { start, end, endArrow: false } } : {}),
    ...(input.table ? { table: structuredClone(input.table) } : {}),
    ...(input.chart ? { chart: structuredClone(input.chart) } : {}),
    ...(input.path ? { path: structuredClone(input.path) } : {}),
    ...(input.officeFallback ? { officeFallback: input.officeFallback } : {}),
    ...(input.image ? { image: structuredClone(input.image) } : {}),
    ...(input.locked !== undefined ? { locked: input.locked } : {}), ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
    geometry: g,
    style: input.style ?? { ...defaultStyle },
  };
}
export function newDeck(id: string, title: string, slideId: string): Deck {
  const deck: Deck = {
    id, title, schemaVersion: 1, revision: 1,
    pageSize: { width: 1280, height: 720 },
    fieldVersions: { title: 1, slides: 1 }, deletedIds: {},
    slides: [{ id: slideId, name: '第 1 页', background: '#FFFFFF', elements: [], version: 1,
      fieldVersions: { name: 1, background: 1, elements: 1 } }],
  };
  validateDeck(deck);
  return deck;
}
function slideOf(deck: Deck, id: string): Slide {
  const slide = deck.slides.find(s => s.id === id);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { targetId: id });
  return slide;
}
function elementOf(deck: Deck, slideId: string, id: string): Element {
  const element = slideOf(deck, slideId).elements.find(e => e.id === id);
  if (!element) throw new DocumentError(410, 'TARGET_DELETED', '目标对象已不存在', { targetId: id });
  return element;
}
function cellVersion(cell: TableCell, field: Dependency['field']): number | undefined {
  if (field === 'all') return cell.version ?? 1;
  if (field === 'text' || field === 'style') return cell.fieldVersions?.[field] ?? cell.version ?? 1;
}
export function fieldVersion(deck: Deck, targetId: string, field: Dependency['field'], cells?: ReadonlyMap<string, TableCell>): number {
  const indexed = cells?.get(targetId);
  if (indexed) {
    const version = cellVersion(indexed, field);
    if (version !== undefined) return version;
  }
  if (targetId === deck.id) {
    if (field === 'all') return deck.revision;
    if (field === 'logo') return deck.fieldVersions.logo ?? 1;
    if (field === 'theme') return deck.fieldVersions.theme ?? 1;
    if (field === 'footer') return deck.fieldVersions.footer ?? 1;
    if (field === 'semantics') return deck.fieldVersions.semantics ?? 1;
    if (field === 'title' || field === 'slides') return deck.fieldVersions[field];
  }
  for (const slide of deck.slides) {
    if (slide.id === targetId) {
      if (field === 'all') return slide.version;
      if (field === 'notes') return slide.fieldVersions.notes ?? 1;
      if (field === 'name' || field === 'background' || field === 'elements') return slide.fieldVersions[field];
      if (field === 'layout') return slide.fieldVersions.layout ?? 1;
      if (field === 'groups') return slide.fieldVersions.groups ?? 1;
      if (field === 'semantics') return slide.fieldVersions.semantics ?? 1;
    }
    const group = slide.groups?.find(g => g.id === targetId);
    if (group && field === 'all') return group.version;
    const element = slide.elements.find(e => e.id === targetId);
    if (element) {
      if (field === 'all') return element.version;
      if (field === 'text' || field === 'geometry' || field === 'style') return element.fieldVersions[field];
      if (field === 'state') return element.fieldVersions.state ?? 1;
      if (field === 'table' && element.type === 'table') return element.fieldVersions.table ?? 1;
      if (field === 'chart' && element.type === 'chart') return element.fieldVersions.chart ?? 1;
      if (field === 'connector' && element.type === 'line') return element.fieldVersions.connector ?? 1;
      if (field === 'image' && element.type === 'image') return element.fieldVersions.image ?? 1;
    }
    for (const chart of slide.elements) { const series = chart.chart?.series.find(s => s.id === targetId); if (series && (field === 'data' || field === 'all')) return series.version ?? 1; }
    for (const table of slide.elements) for (const row of table.table?.rows ?? []) {
      const cell = row.cells.find(c => c.id === targetId);
      const version = cell && cellVersion(cell, field);
      if (version !== undefined) return version;
    }
  }
  throw new DocumentError(410, 'TARGET_DELETED', '依赖字段或对象已不存在', { targetId, field });
}
export function dependenciesFor(deck: Deck, ops: Operation[], cells = cellsForBatch(deck, ops)): Dependency[] {
  const dependencies = new Map<string, Dependency>();
  const created = new Set<string>();
  const add = (targetId: string, field: Dependency['field']) => {
    if (created.has(targetId)) return;
    dependencies.set(`${targetId}:${field}`, { targetId, field, version: fieldVersion(deck, targetId, field, cells) });
  };
  const inBatch = new Set(ops.flatMap(item => item.type === 'addElement' ? [item.element.id] : item.type === 'addSlide' ? [item.slideId, ...(item.elements ?? []).map(e => e.id)] : item.type === 'applyLayout' ? Object.values(item.layout.slots).filter((id): id is string => Boolean(id && !deck.slides.some(s => s.elements.some(e => e.id === id || e.table && tableIds(e.table).some(item => item.id === id))))) : []));
  for (const op of ops) {
    const connectors: (Connector | undefined)[] = op.type === 'setConnector' ? [op.connector, deck.slides.find(s => s.id === op.slideId)?.elements.find(e => e.id === op.objectId)?.connector]
      : op.type === 'addElement' ? [op.element.connector] : op.type === 'addSlide' ? (op.elements ?? []).map(e => e.connector) : [];
    for (const c of connectors) if (c) for (const endpoint of [c.start, c.end]) if ('objectId' in endpoint && !inBatch.has(endpoint.objectId)) add(endpoint.objectId, 'geometry');
    if ('slideId' in op && 'objectId' in op && deck.slides.find(s => s.id === op.slideId)?.groups?.some(g => g.objectIds.includes(op.objectId))) add(op.slideId, 'groups');
    switch (op.type) {
      case 'applyLayout': add(op.slideId, 'all'); add(deck.id, 'theme'); Object.values(op.layout.slots).forEach(id => { if (id && inBatch.has(id)) created.add(id); }); break;
      case 'setLayout': {
        add(op.slideId, 'layout'); add(op.slideId, 'groups');
        const previous = deck.slides.find(s => s.id === op.slideId)?.layout;
        for (const objectId of layoutChangedObjectIds(previous, op.layout)) if (!inBatch.has(objectId)) add(objectId, 'state');
        break;
      }
      case 'setTableCells': for (const cell of op.cells) { if (cell.text !== undefined) add(cell.cellId, 'text'); if (cell.style !== undefined) add(cell.cellId, 'style'); } break;
      case 'setTableCell': if (op.text !== undefined) add(op.cellId, 'text'); if (op.style !== undefined) add(op.cellId, 'style'); break;
      case 'setChartSeries': add(op.objectId, 'chart'); add(op.seriesId, 'data'); break;
      case 'setChartOptions': add(op.objectId, 'chart'); break;
      case 'setChartData': {
        add(op.objectId, 'chart');
        const chart = deck.slides.find(s => s.id === op.slideId)?.elements.find(e => e.id === op.objectId)?.chart;
        chart?.series.forEach(s => add(s.id, 'data')); op.series.forEach(s => { if (!chart?.series.some(p => p.id === s.id)) created.add(s.id); }); break;
      }
      case 'setTableOptions': case 'setTableGrid': add(op.objectId, 'table'); break;
      case 'insertTableRow': add(op.objectId, 'table'); created.add(op.row.id); op.row.cells.forEach(c => created.add(c.id)); break;
      case 'insertTableColumn': add(op.objectId, 'table'); created.add(op.column.id); op.cells.forEach(c => created.add(c.id)); break;
      case 'deleteTableRow': case 'deleteTableColumn': {
        add(op.objectId, 'table');
        const table = deck.slides.find(s => s.id === op.slideId)?.elements.find(e => e.id === op.objectId)?.table;
        if (op.type === 'deleteTableRow') table?.rows.find(r => r.id === op.rowId)?.cells.forEach(c => add(c.id, 'all'));
        else { const index = table?.columns.findIndex(c => c.id === op.columnId) ?? -1; if (index >= 0) table?.rows.forEach(r => add(r.cells[index].id, 'all')); }
        break;
      }
      case 'setText': add(op.objectId, 'text'); break;
      case 'setRichText': add(op.objectId, 'text'); break;
      case 'setConnector': add(op.objectId, 'connector'); break;
      case 'setImage': add(op.objectId, 'image'); break;
      case 'setGeometry': add(op.objectId, 'geometry'); break;
      case 'setStyle': add(op.objectId, 'style'); break;
      case 'setObjectState': add(op.objectId, 'state'); break;
      case 'deleteElement': add(op.objectId, 'all'); break;
      case 'addElement': add(op.slideId, 'elements'); created.add(op.element.id); if (op.element.table) tableIds(op.element.table).forEach(item => created.add(item.id)); op.element.chart?.series.forEach(s => created.add(s.id)); break;
      case 'addSlide': add(deck.id, 'slides'); created.add(op.slideId); op.elements?.forEach(e => { created.add(e.id); if (e.table) tableIds(e.table).forEach(item => created.add(item.id)); e.chart?.series.forEach(s => created.add(s.id)); }); op.groups?.forEach(g => created.add(g.id)); break;
      case 'deleteSlide': add(deck.id, 'slides'); add(op.slideId, 'all'); break;
      case 'reorderSlides': add(deck.id, 'slides'); break;
      case 'reorderElements': add(op.slideId, 'elements'); if (deck.slides.find(s => s.id === op.slideId)?.groups?.length) add(op.slideId, 'groups'); break;
      case 'groupElements': add(op.slideId, 'groups'); add(op.slideId, 'elements'); created.add(op.groupId); break;
      case 'ungroupElements': add(op.slideId, 'groups'); add(op.groupId, 'all'); break;
      case 'renameSlide': add(op.slideId, 'name'); break;
      case 'setNotes': add(op.slideId, 'notes'); break;
      case 'setBackground': add(op.slideId, 'background'); break;
      case 'setTheme': add(deck.id, op.applyToContent === false ? 'theme' : 'all'); break;
      case 'setLogo': add(deck.id, 'logo'); break;
      case 'setFooter': add(deck.id, 'footer'); break;
      case 'renameDeck': add(deck.id, 'title'); break;
      case 'setDeckSemantics': add(deck.id, 'semantics'); break;
      case 'setSlideSemantics': {
        add(op.slideId, 'semantics');
        add(op.slideId, 'elements');
        if (!op.semantics.replace) {
          const slide = deck.slides.find(s => s.id === op.slideId);
          const refIds = new Set<string>();
          for (const blk of op.semantics.upsertBlocks ?? []) {
            for (const id of blk.objectIds) refIds.add(id);
            for (const r of blk.roles ?? []) refIds.add(r.objectId);
            for (const rel of blk.relations ?? []) {
              refIds.add(rel.from);
              refIds.add(rel.to);
              if (rel.connectorId) refIds.add(rel.connectorId);
            }
          }
          for (const objId of refIds) {
            if (created.has(objId) || inBatch.has(objId)) continue;
            const el = slide?.elements.find(e => e.id === objId);
            if (!el) {
              add(objId, 'all');
              continue;
            }
            if (hasTextBody(el.type)) add(el.id, 'text');
            if (el.type === 'table' && el.table) {
              add(el.id, 'table');
              for (const row of el.table.rows) {
                for (const cell of row.cells) {
                  if (!created.has(cell.id)) add(cell.id, 'text');
                }
              }
            }
            if (el.type === 'chart' && el.chart) {
              add(el.id, 'chart');
              for (const ser of el.chart.series) {
                if (!created.has(ser.id)) add(ser.id, 'data');
              }
            }
            if (el.type === 'line') add(el.id, 'connector');
            if (el.type === 'image') add(el.id, 'image');
          }
        }
        break;
      }
    }
  }
  return [...dependencies.values()];
}
export function checkDependencies(deck: Deck, readSet: Dependency[], ops: Operation[]) {
  const cells = cellsForBatch(deck, ops);
  const supplied = new Set<string>();
  for (const dependency of readSet) {
    supplied.add(`${dependency.targetId}:${dependency.field}`);
    const actual = fieldVersion(deck, dependency.targetId, dependency.field, cells);
    if (actual !== dependency.version) {
      throw new DocumentError(409, 'VERSION_CONFLICT', '内容已被修改，请刷新或重新生成提案', { ...dependency, actualVersion: actual });
    }
  }
  for (const required of dependenciesFor(deck, ops, cells)) {
    if (!supplied.has(`${required.targetId}:${required.field}`) && !supplied.has(`${required.targetId}:all`)) {
      throw new DocumentError(422, 'MISSING_DEPENDENCY', '写入缺少基准字段版本', required);
    }
  }
}
function inputOf(element: Element): ElementInput {
  const { version: _version, fieldVersions: _fields, ...input } = element;
  return input;
}
function assertAvailableId(deck: Deck, id: string, restore: boolean): number {
  if (id === deck.id || deck.slides.some(s => s.id === id || s.elements.some(e => e.id === id || e.table && tableIds(e.table).some(item => item.id === id) || e.chart?.series.some(s => s.id === id)) || s.groups?.some(g => g.id === id))) {
    throw new DocumentError(409, 'ID_EXISTS', '对象 ID 已存在', { id });
  }
  const deletedVersion = Object.hasOwn(deck.deletedIds, id) ? deck.deletedIds[id] : undefined;
  if (deletedVersion && !restore) throw new DocumentError(410, 'ID_RETIRED', '已删除的对象 ID 不可重复使用', { id });
  if (deletedVersion) delete deck.deletedIds[id];
  return deletedVersion ? deletedVersion + 1 : 1;
}
function retireId(deck: Deck, id: string, version: number) {
  Object.defineProperty(deck.deletedIds, id, { value: version + 1, enumerable: true, writable: true, configurable: true });
}
function initializeTable(deck: Deck, table: Table, parentId: string, restore: boolean): Table {
  const result = structuredClone(table);
  if (deck.theme && !restore) result.options = themedTableOptions(result.options, deck.theme.colors);
  if (tableIds(result).some(item => item.id === parentId)) throw new DocumentError(409, 'ID_EXISTS', '表格子对象不能与表格使用同一 ID');
  for (const column of result.columns) assertAvailableId(deck, column.id, restore);
  for (const row of result.rows) {
    assertAvailableId(deck, row.id, restore);
    for (const cell of row.cells) { const v = assertAvailableId(deck, cell.id, restore); cell.version = v; cell.fieldVersions = { text: v, style: v }; }
  }
  return result;
}
function retireTable(deck: Deck, table: Table) { for (const item of tableIds(table)) retireId(deck, item.id, item.version); }
function initializeChart(deck: Deck, chart: Chart, parentId: string, restore: boolean): Chart {
  const next = structuredClone(chart);
  if (deck.theme && next.options.themeColors && !restore) next.options.colors = chartThemeColors(deck.theme);
  next.series.forEach(s => { if (s.id === parentId) throw new DocumentError(409, 'ID_EXISTS', '图表与系列 ID 不能相同'); s.version = assertAvailableId(deck, s.id, restore); }); return next;
}
function retireChart(deck: Deck, chart: Chart) { for (const s of chart.series) retireId(deck, s.id, s.version ?? 1); }
export function applyBatch(source: Deck, input: Batch, options: { restore?: boolean; actorRole?: 'editor' | 'agent' } = {}) {
  // Theme undo can restore all styles in a 100 × 300 deck. These limits apply only
  // to server-owned inverse operations; public requests retain the smaller batch limit.
  const batch = (options.restore ? batchSchema.extend({ ops: z.array(operationSchema).min(1).max(65000), readSet: z.array(dependencySchema).max(65000) }) : batchSchema).parse(input);
  if (!options.restore && batch.ops.some(op => op.type === 'setTheme' && op.applyToContent === false)) throw new DocumentError(422, 'THEME_RESTORE_ONLY', 'applyToContent=false 仅供服务端撤销恢复；请省略此字段应用整稿主题');
  if (!options.restore && batch.ops.some(op => (op.type === 'setDeckSemantics' || op.type === 'setSlideSemantics') && op.semantics.replace)) throw new DocumentError(422, 'SEMANTICS_RESTORE_ONLY', 'semantics.replace=true 仅供服务端撤销恢复使用');
  checkDependencies(source, batch.readSet, batch.ops);
  const deck = structuredClone(source);
  const inverse: Operation[] = [];
  const details: OperationDetail[] = [];
  const explicitlyUpdatedBlocksBySlide = new Map<string, Set<string>>();
  const editable = (element: Element) => {
    if (element.locked) throw new DocumentError(409, 'OBJECT_LOCKED', `“${element.name}”已锁定，请先解锁`, { objectId: element.id });
  };
  const pending = [...batch.ops];
  while (pending.length) {
    const op = pending.shift()!;
    if (op.type === 'setTableCells') { pending.unshift(...op.cells.map(cell => ({ type: 'setTableCell' as const, slideId: op.slideId, objectId: op.objectId, ...cell }))); continue; }
    if (op.type === 'applyLayout') {
      pending.unshift(...layoutOperations(deck, slideOf(deck, op.slideId), op.layout));
      continue;
    }
    if (op.type === 'setTheme' && op.applyToContent !== false) {
      pending.unshift({ ...op, applyToContent: false }, ...(op.theme ? themeOperations(deck, op.theme) : []));
      continue;
    }
    if (op.type === 'setTheme') {
      inverse.unshift({ type: 'setTheme', theme: deck.theme ? structuredClone(deck.theme) : null, applyToContent: false });
      const before = deck.theme?.name ?? '默认样式';
      if (op.theme) deck.theme = structuredClone(op.theme); else delete deck.theme;
      deck.fieldVersions.theme = (deck.fieldVersions.theme ?? 1) + 1;
      details.push({ type: op.type, slideId: deck.slides[0].id, label: '切换整稿主题', before, after: op.theme?.name ?? '默认样式' });
    } else if (op.type === 'setLogo') {
      inverse.unshift({ type: 'setLogo', logo: deck.logo ? structuredClone(deck.logo) : null });
      const before = deck.logo ? '显示整稿 Logo' : '未设置 Logo';
      if (op.logo) deck.logo = structuredClone(op.logo); else delete deck.logo;
      deck.fieldVersions.logo = (deck.fieldVersions.logo ?? 1) + 1;
      details.push({ type: op.type, slideId: deck.slides[op.logo?.showOnFirstSlide === false ? Math.min(1, deck.slides.length - 1) : 0].id, label: op.logo ? '设置整稿 Logo' : '移除整稿 Logo', before, after: op.logo ? op.logo.showOnFirstSlide ? '所有页面显示' : '首页隐藏，其他页面显示' : '不显示 Logo' });
    } else if (op.type === 'setFooter') {
      const previous = footerOptions(deck);
      inverse.unshift({ type: 'setFooter', footer: previous });
      deck.footer = structuredClone(op.footer); deck.fieldVersions.footer = (deck.fieldVersions.footer ?? 1) + 1;
      const summary = (f: Footer) => `${f.text || '无页脚文字'} · ${f.showSlideNumber ? '显示页码' : '无页码'} · ${f.showOnFirstSlide ? '包含首页' : '首页隐藏'}`;
      details.push({ type: op.type, slideId: deck.slides[op.footer.showOnFirstSlide ? 0 : Math.min(1, deck.slides.length - 1)].id, label: '调整整稿页码与页脚', before: summary(previous), after: summary(op.footer) });
    } else if (op.type === 'renameDeck') {
      inverse.unshift({ type: 'renameDeck', title: deck.title });
      details.push({ type: op.type, label: '重命名文稿', before: deck.title, after: op.title });
      deck.title = op.title; deck.fieldVersions.title++;
    } else if (op.type === 'setDeckSemantics') {
      inverse.unshift({ type: 'setDeckSemantics', semantics: snapshotDeckSemanticsPatch(deck.semantics) });
      const before = deck.semantics?.intent ?? deck.semantics?.audience ?? '';
      const next = applyDeckSemanticsPatch(deck.semantics, op.semantics);
      if (next) deck.semantics = next; else delete deck.semantics;
      deck.fieldVersions.semantics = (deck.fieldVersions.semantics ?? 1) + 1;
      details.push({ type: op.type, slideId: deck.slides[0]?.id, label: '更新文稿语义目标与受众', before, after: next?.intent ?? next?.audience ?? '' });
    } else if (op.type === 'addSlide') {
      if (deck.slides.length >= 100) throw new DocumentError(422, 'SLIDE_LIMIT', '原型最多支持 100 页');
      const version = assertAvailableId(deck, op.slideId, Boolean(options.restore));
      const slide: Slide = { id: op.slideId, name: op.name, background: op.themeBackground && deck.theme && !options.restore ? deck.theme.colors.background : op.background ?? deck.theme?.colors.background ?? '#FFFFFF',
        ...(op.themeBackground !== undefined ? { themeBackground: op.themeBackground } : op.background === undefined && deck.theme ? { themeBackground: true } : {}), ...(op.notes !== undefined ? { notes: op.notes } : {}), ...(op.layout ? { layout: structuredClone(op.layout) } : {}), elements: [], version, fieldVersions: { name: version, background: version, elements: version, layout: version, notes: version } };
      deck.slides.splice(Math.min(op.index ?? deck.slides.length, deck.slides.length), 0, slide);
      for (const elementInput of op.elements ?? []) {
        const v = assertAvailableId(deck, elementInput.id, Boolean(options.restore));
        slide.elements.push({ ...structuredClone(elementInput), ...(elementInput.table ? { table: initializeTable(deck, elementInput.table, elementInput.id, Boolean(options.restore)) } : {}), ...(elementInput.chart ? { chart: initializeChart(deck, elementInput.chart, elementInput.id, Boolean(options.restore)) } : {}), ...(deck.theme && elementInput.style.theme && !options.restore && !elementInput.locked ? { style: themedStyle(elementInput, deck.theme) } : {}), version: v, fieldVersions: { text: v, geometry: v, style: v, state: v, ...(elementInput.type === 'image' ? { image: v } : {}), ...(elementInput.type === 'line' ? { connector: v } : {}), ...(elementInput.type === 'table' ? { table: v } : {}), ...(elementInput.type === 'chart' ? { chart: v } : {}) } });
      }
      if (op.groups?.length) {
        slide.groups = [];
        for (const group of op.groups) slide.groups.push({ ...structuredClone(group), version: assertAvailableId(deck, group.id, Boolean(options.restore)) });
        slide.fieldVersions.groups = version;
      }
      if (op.semantics) {
        const forcedSource = options.actorRole === 'agent' ? 'agent' : 'human';
        const stamped = options.restore
          ? structuredClone(op.semantics)
          : {
              ...structuredClone(op.semantics),
              ...(op.semantics.blocks
                ? { blocks: op.semantics.blocks.map(b => ({ ...b, source: forcedSource as 'human' | 'agent' })) }
                : {}),
            };
        const normalized = normalizeSlideSemantics(stamped);
        if (normalized) {
          slide.semantics = normalized;
          slide.fieldVersions.semantics = version;
          if (normalized.blocks?.length) {
            explicitlyUpdatedBlocksBySlide.set(slide.id, new Set(normalized.blocks.map(b => b.id)));
          }
        }
      }
      deck.fieldVersions.slides++;
      inverse.unshift({ type: 'deleteSlide', slideId: slide.id });
      details.push({ type: op.type, slideId: slide.id, label: '新增页面', after: slide.name });
    } else if (op.type === 'deleteSlide') {
      const slide = slideOf(deck, op.slideId);
      if (!options.restore) slide.elements.forEach(editable);
      if (deck.slides.length === 1) throw new DocumentError(422, 'LAST_SLIDE', '至少保留一页');
      const index = deck.slides.indexOf(slide);
      inverse.unshift({ type: 'addSlide', slideId: slide.id, name: slide.name, notes: slide.notes, background: slide.background, themeBackground: slide.themeBackground, layout: slide.layout, elements: slide.elements.map(inputOf), groups: slide.groups?.map(({ version, ...group }) => group), ...(slide.semantics ? { semantics: structuredClone(slide.semantics) } : {}), index });
      retireId(deck, slide.id, slide.version);
      slide.elements.forEach(e => { retireId(deck, e.id, e.version); if (e.table) retireTable(deck, e.table); if (e.chart) retireChart(deck, e.chart); });
      slide.groups?.forEach(g => { retireId(deck, g.id, g.version); });
      deck.slides.splice(index, 1); deck.fieldVersions.slides++;
      details.push({ type: op.type, slideId: slide.id, label: '删除页面', before: slide.name });
    } else if (op.type === 'reorderSlides') {
      if (op.slideIds.length !== deck.slides.length || new Set(op.slideIds).size !== deck.slides.length || op.slideIds.some(id => !deck.slides.some(s => s.id === id))) {
        throw new DocumentError(422, 'INVALID_SLIDE_ORDER', '页面顺序必须包含全部页面且不能重复');
      }
      inverse.unshift({ type: 'reorderSlides', slideIds: deck.slides.map(s => s.id) });
      deck.slides = op.slideIds.map(id => slideOf(deck, id)); deck.fieldVersions.slides++;
      details.push({ type: op.type, label: '调整页面顺序' });
    } else {
      const slide = slideOf(deck, op.slideId);
      if (op.type === 'setLayout') {
        const ids = layoutChangedObjectIds(slide.layout, op.layout);
        for (const id of ids) { const element = slide.elements.find(e => e.id === id); if (element) editable(element); }
        inverse.unshift({ type: 'setLayout', slideId: slide.id, layout: slide.layout ? structuredClone(slide.layout) : null });
        const before = slide.layout ? layoutLabels[slide.layout.type] : '自由排版';
        if (op.layout) slide.layout = structuredClone(op.layout); else delete slide.layout;
        slide.fieldVersions.layout = (slide.fieldVersions.layout ?? 1) + 1;
        details.push({ type: op.type, slideId: slide.id, objectIds: Object.values(op.layout?.slots ?? {}).filter((id): id is string => Boolean(id)), label: '调整页面版式与占位符', before, after: op.layout ? layoutLabels[op.layout.type] : '自由排版' });
      } else if (op.type === 'groupElements') {
        if (op.objectIds.some(id => placeholderRole(slide, id))) throw new DocumentError(422, 'PLACEHOLDER_GROUP', '占位符不能组合，请先转为普通对象');
        if (new Set(op.objectIds).size !== op.objectIds.length || op.objectIds.some(id => !slide.elements.some(e => e.id === id))) throw new DocumentError(422, 'INVALID_GROUP', '组合必须引用当前页中不同的对象');
        if (slide.groups?.some(g => g.objectIds.some(id => op.objectIds.includes(id)))) throw new DocumentError(422, 'OVERLAPPING_GROUPS', '对象已有组合，请先解组');
        const version = assertAvailableId(deck, op.groupId, Boolean(options.restore));
        const previous = slide.elements.map(e => e.id), chosen = new Set(op.objectIds);
        const members = slide.elements.filter(e => chosen.has(e.id));
        members.forEach(editable);
        const top = Math.max(...members.map(e => slide.elements.indexOf(e)));
        const insertion = slide.elements.slice(0, top + 1).filter(e => !chosen.has(e.id)).length;
        slide.elements = slide.elements.filter(e => !chosen.has(e.id));
        slide.elements.splice(insertion, 0, ...members);
        const group: ElementGroup = { id: op.groupId, name: op.name, objectIds: members.map(e => e.id), version };
        slide.groups = [...(slide.groups ?? []), group];
        slide.fieldVersions.groups = (slide.fieldVersions.groups ?? 1) + 1; slide.fieldVersions.elements++;
        inverse.unshift({ type: 'ungroupElements', slideId: slide.id, groupId: group.id }, { type: 'reorderElements', slideId: slide.id, objectIds: previous });
        details.push({ type: op.type, slideId: slide.id, objectId: group.id, objectIds: group.objectIds, label: `组合为${group.name}`, after: members.map(e => e.name).join('、') });
      } else if (op.type === 'ungroupElements') {
        const group = slide.groups?.find(g => g.id === op.groupId);
        if (!group) throw new DocumentError(410, 'TARGET_DELETED', '组合已不存在');
        slide.elements.filter(e => group.objectIds.includes(e.id)).forEach(editable);
        inverse.unshift({ type: 'groupElements', slideId: slide.id, groupId: group.id, name: group.name, objectIds: [...group.objectIds] });
        slide.groups = slide.groups!.filter(g => g.id !== group.id);
        slide.fieldVersions.groups = (slide.fieldVersions.groups ?? 1) + 1;
        retireId(deck, group.id, group.version);
        details.push({ type: op.type, slideId: slide.id, objectId: group.id, objectIds: group.objectIds, label: `解组${group.name}`, before: group.name, after: `${group.objectIds.length} 个独立对象` });
      } else if (op.type === 'reorderElements') {
        if (op.objectIds.length !== slide.elements.length || new Set(op.objectIds).size !== slide.elements.length || op.objectIds.some(id => !slide.elements.some(element => element.id === id))) {
          throw new DocumentError(422, 'INVALID_ELEMENT_ORDER', '层级顺序必须包含当前页全部对象且不能重复');
        }
        inverse.unshift({ type: 'reorderElements', slideId: slide.id, objectIds: slide.elements.map(element => element.id) });
        slide.elements = op.objectIds.map(id => slide.elements.find(element => element.id === id)!);
        slide.fieldVersions.elements++;
        details.push({ type: op.type, slideId: slide.id, label: '调整对象层级' });
      } else if (op.type === 'setNotes') {
        inverse.unshift({ type: 'setNotes', slideId: slide.id, notes: slide.notes ?? '' });
        details.push({ type: op.type, slideId: slide.id, label: '修改演讲者备注', before: slide.notes ?? '', after: op.notes });
        slide.notes = op.notes; slide.fieldVersions.notes = (slide.fieldVersions.notes ?? 1) + 1;
      } else if (op.type === 'renameSlide') {
        inverse.unshift({ type: op.type, slideId: slide.id, name: slide.name });
        details.push({ type: op.type, slideId: slide.id, label: '重命名页面', before: slide.name, after: op.name });
        slide.name = op.name; slide.fieldVersions.name++;
      } else if (op.type === 'setBackground') {
        inverse.unshift({ type: op.type, slideId: slide.id, background: slide.background, followTheme: slide.themeBackground ?? null });
        details.push({ type: op.type, slideId: slide.id, label: '修改页面背景', before: slide.background, after: op.background });
        slide.background = op.background;
        if (op.followTheme === null) delete slide.themeBackground; else slide.themeBackground = op.followTheme ?? false;
        slide.fieldVersions.background++;
      } else if (op.type === 'setSlideSemantics') {
        const slideElIds = new Set(slide.elements.map(e => e.id));
        const otherSlideBlockIds = new Set(
          deck.slides.filter(s => s.id !== slide.id).flatMap(s => (s.semantics?.blocks ?? []).map(b => b.id)),
        );
        for (const blk of op.semantics.upsertBlocks ?? []) {
          if (otherSlideBlockIds.has(blk.id)) {
            throw new DocumentError(409, 'SEMANTIC_BLOCK_ID_EXISTS', '语义块 ID 已存在于其他页面', { slideId: slide.id, blockId: blk.id });
          }
          for (const objId of blk.objectIds) {
            if (!slideElIds.has(objId)) {
              throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义块只能引用当前页现存的原生对象', { slideId: slide.id, blockId: blk.id, objectId: objId });
            }
          }
          for (const r of blk.roles ?? []) {
            if (!slideElIds.has(r.objectId)) {
              throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义角色只能引用当前页现存的原生对象', { slideId: slide.id, blockId: blk.id, objectId: r.objectId });
            }
          }
          for (const rel of blk.relations ?? []) {
            if (!slideElIds.has(rel.from) || !slideElIds.has(rel.to) || (rel.connectorId && !slideElIds.has(rel.connectorId))) {
              throw new DocumentError(422, 'INVALID_SEMANTIC_TARGET', '语义关系只能引用当前页现存的原生对象与连接线', { slideId: slide.id, blockId: blk.id });
            }
          }
        }
        inverse.unshift({ type: 'setSlideSemantics', slideId: slide.id, semantics: snapshotSlideSemanticsPatch(slide.semantics) });
        const next = applySlideSemanticsPatch(slide.semantics, op.semantics, {
          restore: Boolean(options.restore),
          actorRole: options.actorRole,
          slideElementIds: slideElIds,
        });
        if (next) slide.semantics = next; else delete slide.semantics;
        slide.fieldVersions.semantics = (slide.fieldVersions.semantics ?? 1) + 1;
        if (op.semantics.upsertBlocks?.length) {
          const touched = explicitlyUpdatedBlocksBySlide.get(slide.id) ?? new Set<string>();
          op.semantics.upsertBlocks.forEach(b => touched.add(b.id));
          explicitlyUpdatedBlocksBySlide.set(slide.id, touched);
        }
        const blockIds = op.semantics.upsertBlocks?.flatMap(b => b.objectIds);
        details.push({
          type: op.type,
          slideId: slide.id,
          ...(blockIds?.length ? { objectIds: [...new Set(blockIds)] } : {}),
          label: op.semantics.upsertBlocks?.length
            ? `更新语义标注：${op.semantics.upsertBlocks.map(b => b.title).slice(0, 3).join('、')}`
            : '更新页面语义意图',
        });
      } else if (op.type === 'addElement') {
        if (slide.elements.length >= maxElementsPerSlide) throw new DocumentError(422, 'ELEMENT_LIMIT', `每页最多支持 ${maxElementsPerSlide} 个对象`);
        const v = assertAvailableId(deck, op.element.id, Boolean(options.restore));
        slide.elements.splice(Math.min(op.index ?? slide.elements.length, slide.elements.length), 0,
          { ...structuredClone(op.element), ...(op.element.table ? { table: initializeTable(deck, op.element.table, op.element.id, Boolean(options.restore)) } : {}), ...(op.element.chart ? { chart: initializeChart(deck, op.element.chart, op.element.id, Boolean(options.restore)) } : {}), ...(deck.theme && op.element.style.theme && !options.restore && !op.element.locked ? { style: themedStyle(op.element, deck.theme) } : {}), version: v, fieldVersions: { text: v, geometry: v, style: v, state: v, ...(op.element.type === 'image' ? { image: v } : {}), ...(op.element.type === 'line' ? { connector: v } : {}), ...(op.element.type === 'table' ? { table: v } : {}), ...(op.element.type === 'chart' ? { chart: v } : {}) } });
        slide.fieldVersions.elements++;
        inverse.unshift({ type: 'deleteElement', slideId: slide.id, objectId: op.element.id });
        details.push({ type: op.type, slideId: slide.id, objectId: op.element.id, label: `新增${op.element.name}`, after: op.element.type === 'text' ? op.element.text : op.element.name });
      } else {
        const element = elementOf(deck, slide.id, op.objectId);
        if (op.type === 'setObjectState') {
          if (options.actorRole === 'agent' && op.state.locked === false) throw new DocumentError(403, 'AGENT_CANNOT_UNLOCK', 'Agent 不能解除用户设置的对象锁定');
          if (element.locked && op.state.locked !== false && op.state.hidden !== undefined) editable(element);
          inverse.unshift({ ...op, state: { locked: Boolean(element.locked), hidden: Boolean(element.hidden) } });
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `调整${element.name}状态`,
            before: `${element.locked ? '锁定' : '可编辑'} · ${element.hidden ? '隐藏' : '显示'}`,
            after: `${(op.state.locked ?? element.locked) ? '锁定' : '可编辑'} · ${(op.state.hidden ?? element.hidden) ? '隐藏' : '显示'}` });
          Object.assign(element, op.state); element.fieldVersions.state = (element.fieldVersions.state ?? 1) + 1; element.version++;
        } else if (op.type === 'deleteElement') {
          if (!options.restore) editable(element);
          if (slide.groups?.some(g => g.objectIds.includes(element.id))) throw new DocumentError(422, 'GROUPED_OBJECT', '请先解组，再删除组内对象；两步可在同一修改组提交');
          inverse.unshift({ type: 'addElement', slideId: slide.id, element: inputOf(element), index: slide.elements.indexOf(element) });
          retireId(deck, element.id, element.version); if (element.table) retireTable(deck, element.table); if (element.chart) retireChart(deck, element.chart);
          slide.elements = slide.elements.filter(e => e.id !== element.id); slide.fieldVersions.elements++;
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `删除${element.name}`, before: element.text || element.name });
        } else if (op.type === 'setChartData' || op.type === 'setChartSeries' || op.type === 'setChartOptions') {
          editable(element); const chart = element.chart;
          if (!chart) throw new DocumentError(422, 'NOT_CHART', '该对象不是图表');
          if (op.type === 'setChartSeries') {
            const series = chart.series.find(s => s.id === op.seriesId); if (!series) throw new DocumentError(410, 'TARGET_DELETED', '目标系列已不存在');
            inverse.unshift({ type: op.type, slideId: slide.id, objectId: element.id, seriesId: series.id, ...(op.name !== undefined ? { name: series.name } : {}), ...(op.values !== undefined ? { values: [...series.values] } : {}), ...(op.color !== undefined ? { color: series.color ?? null } : {}), ...(op.pointColors !== undefined ? { pointColors: series.pointColors ? [...series.pointColors] : null } : {}), ...(op.plotKind !== undefined ? { plotKind: series.plotKind ?? null } : {}), ...(op.markers !== undefined ? { markers: series.markers ?? null } : {}) });
            const before = `${series.name}: ${series.values.join(', ')}`;
            if (op.name !== undefined) series.name = op.name; if (op.values !== undefined) series.values = [...op.values];
            if (op.color === null) delete series.color; else if (op.color) series.color = op.color;
            if (op.pointColors === null) delete series.pointColors; else if (op.pointColors) series.pointColors = [...op.pointColors];
            if (op.plotKind === null) delete series.plotKind; else if (op.plotKind) series.plotKind = op.plotKind;
            if (op.markers === null) delete series.markers; else if (op.markers !== undefined) series.markers = op.markers;
            series.version = (series.version ?? 1) + 1;
            details.push({ type: op.type, slideId: slide.id, objectId: element.id, seriesId: series.id, label: `修改${element.name} · ${series.name}`, before, after: `${series.name}: ${series.values.join(', ')}` });
          } else {
            if (op.type === 'setChartOptions') {
              inverse.unshift({ ...op, options: structuredClone(chart.options), replace: true });
              chart.options = chartOptionsSchema.parse({ ...(op.replace ? {} : chart.options), ...op.options, ...(op.options.colors && op.options.themeColors === undefined ? { themeColors: false } : {}) });
              if (op.options.themeColors && deck.theme && !options.restore) chart.options.colors = chartThemeColors(deck.theme);
            } else {
              const data = chartDataSchema.parse({ categories: op.categories, series: op.series });
              inverse.unshift({ ...op, categories: [...chart.categories], series: structuredClone(chart.series) });
              for (const s of chart.series) if (!data.series.some(n => n.id === s.id)) retireId(deck, s.id, s.version ?? 1);
              const next = data.series.map(s => { const previous = chart.series.find(p => p.id === s.id); if (s.id === element.id) throw new DocumentError(409, 'ID_EXISTS', '图表与系列 ID 不能相同'); return { ...s, version: previous ? (previous.version ?? 1) + 1 : assertAvailableId(deck, s.id, Boolean(options.restore)) }; });
              chart.categories = data.categories; chart.series = next;
            }
            element.fieldVersions.chart = (element.fieldVersions.chart ?? 1) + 1;
            details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}${op.type === 'setChartData' ? '分类与系列数据' : '类型与选项'}`, after: `${chart.categories.length} 个分类 · ${chart.series.length} 个系列` });
          }
          element.version++;
        } else if (op.type === 'setTableCell' || op.type === 'setTableOptions' || op.type === 'setTableGrid' || op.type === 'insertTableRow' || op.type === 'deleteTableRow' || op.type === 'insertTableColumn' || op.type === 'deleteTableColumn') {
          editable(element);
          const table = element.table;
          if (element.type !== 'table' || !table) throw new DocumentError(422, 'NOT_TABLE', '该对象不是表格');
          const freshCell = (input: Table['rows'][number]['cells'][number]) => { const v = assertAvailableId(deck, input.id, Boolean(options.restore)); return { ...structuredClone(input), version: v, fieldVersions: { text: v, style: v } }; };
          if (op.type === 'setTableCell') {
            const rowIndex = table.rows.findIndex(r => r.cells.some(c => c.id === op.cellId));
            const columnIndex = rowIndex < 0 ? -1 : table.rows[rowIndex].cells.findIndex(c => c.id === op.cellId);
            if (rowIndex < 0) throw new DocumentError(410, 'TARGET_DELETED', '目标单元格已不存在', { cellId: op.cellId });
            const cell = table.rows[rowIndex].cells[columnIndex];
            inverse.unshift({ type: 'setTableCell', slideId: slide.id, objectId: element.id, cellId: cell.id, ...(op.text !== undefined ? { text: cell.text } : {}), ...(op.style !== undefined ? { style: structuredClone(cell.style ?? {}) } : {}) });
            const before = cell.text, version = cell.version ?? 1, fields = cell.fieldVersions ?? { text: version, style: version };
            if (op.text !== undefined) { cell.text = op.text; fields.text++; }
            if (op.style !== undefined) { if (Object.keys(op.style).length) cell.style = structuredClone(op.style); else delete cell.style; fields.style++; }
            cell.version = version + 1; cell.fieldVersions = fields;
            details.push({ type: op.type, slideId: slide.id, objectId: element.id, cellId: cell.id, label: `修改${element.name}第 ${rowIndex + 1} 行第 ${columnIndex + 1} 列`, before, after: op.text ?? '已更新单元格样式' });
          } else {
            if (op.type === 'setTableOptions') {
              inverse.unshift({ ...op, options: { ...structuredClone(table.options), theme: table.options.theme ?? null } });
              const theme = { ...table.options.theme };
              for (const key of ['headerFill', 'headerColor', 'bandFill', 'borderColor'] as const) if (key in op.options) delete theme[key];
              table.options = tableOptionsSchema.parse({ ...table.options, ...op.options, theme: op.options.theme === undefined ? theme : op.options.theme });
              if (table.options.theme === null) delete table.options.theme;
              if (op.options.theme && deck.theme && !options.restore) table.options = themedTableOptions(table.options, deck.theme.colors);
            } else if (op.type === 'setTableGrid') {
              if (op.columnWidths && op.columnWidths.length !== table.columns.length || op.rowHeights && op.rowHeights.length !== table.rows.length) throw new DocumentError(422, 'TABLE_DIMENSIONS', '列宽/行高数量必须与当前行列匹配');
              inverse.unshift({ ...op, columnWidths: table.columns.map(c => c.width), rowHeights: table.rows.map(r => r.height) });
              op.columnWidths?.forEach((width, i) => { table.columns[i].width = width; }); op.rowHeights?.forEach((height, i) => { table.rows[i].height = height; });
            } else if (op.type === 'insertTableRow') {
              if (op.row.cells.length !== table.columns.length) throw new DocumentError(422, 'TABLE_DIMENSIONS', '新行必须包含每一列的单元格');
              assertAvailableId(deck, op.row.id, Boolean(options.restore));
              const row = { ...structuredClone(op.row), cells: op.row.cells.map(freshCell) };
              table.rows.splice(Math.min(op.index, table.rows.length), 0, row);
              inverse.unshift({ type: 'deleteTableRow', slideId: slide.id, objectId: element.id, rowId: row.id });
            } else if (op.type === 'deleteTableRow') {
              const index = table.rows.findIndex(r => r.id === op.rowId);
              if (index < 0) throw new DocumentError(410, 'TARGET_DELETED', '目标行已不存在');
              if (table.rows.length === 1) throw new DocumentError(422, 'TABLE_LAST_ROW', '至少保留一行');
              const row = table.rows[index]; inverse.unshift({ type: 'insertTableRow', slideId: slide.id, objectId: element.id, index, row: structuredClone(row) });
              retireId(deck, row.id, 1); row.cells.forEach(c => { retireId(deck, c.id, c.version ?? 1); }); table.rows.splice(index, 1);
            } else if (op.type === 'insertTableColumn') {
              if (op.cells.length !== table.rows.length) throw new DocumentError(422, 'TABLE_DIMENSIONS', '新列必须为每一行提供单元格');
              assertAvailableId(deck, op.column.id, Boolean(options.restore)); const index = Math.min(op.index, table.columns.length);
              const cells = op.cells.map(freshCell); table.columns.splice(index, 0, structuredClone(op.column)); table.rows.forEach((r, i) => r.cells.splice(index, 0, cells[i]));
              inverse.unshift({ type: 'deleteTableColumn', slideId: slide.id, objectId: element.id, columnId: op.column.id });
            } else if (op.type === 'deleteTableColumn') {
              const index = table.columns.findIndex(c => c.id === op.columnId);
              if (index < 0) throw new DocumentError(410, 'TARGET_DELETED', '目标列已不存在');
              if (table.columns.length === 1) throw new DocumentError(422, 'TABLE_LAST_COLUMN', '至少保留一列');
              const column = table.columns[index], cells = table.rows.map(r => structuredClone(r.cells[index]));
              inverse.unshift({ type: 'insertTableColumn', slideId: slide.id, objectId: element.id, index, column: structuredClone(column), cells });
              retireId(deck, column.id, 1); cells.forEach(c => { retireId(deck, c.id, c.version ?? 1); }); table.columns.splice(index, 1); table.rows.forEach(r => r.cells.splice(index, 1));
            }
            element.fieldVersions.table = (element.fieldVersions.table ?? 1) + 1;
            details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `${op.type === 'setTableOptions' ? '设置表格样式' : op.type === 'setTableGrid' ? '调整行高与列宽' : op.type === 'insertTableRow' ? '插入表格行' : op.type === 'deleteTableRow' ? '删除表格行' : op.type === 'insertTableColumn' ? '插入表格列' : '删除表格列'} · ${element.name}`, after: `${table.rows.length} 行 × ${table.columns.length} 列` });
          }
          element.version++;
        } else if (op.type === 'setText') {
          editable(element);
          if (!hasTextBody(element.type)) throw new DocumentError(422, 'NOT_TEXT', '该对象不支持文字');
          if (element.paragraphs && !options.restore) throw new DocumentError(422, 'RICH_TEXT_REQUIRED', '该文本框含有段落格式，请使用 setRichText 保留局部样式');
          inverse.unshift(element.paragraphs ? { type: 'setRichText', slideId: slide.id, objectId: element.id, paragraphs: structuredClone(element.paragraphs) } : { ...op, text: element.text });
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}`, before: element.text, after: op.text });
          element.text = op.text; delete element.paragraphs; element.fieldVersions.text++; element.version++;
        } else if (op.type === 'setRichText') {
          editable(element);
          if (!hasTextBody(element.type)) throw new DocumentError(422, 'NOT_TEXT', '该对象不支持文字');
          inverse.unshift(element.paragraphs ? { ...op, paragraphs: structuredClone(element.paragraphs) } : { type: 'setText', slideId: slide.id, objectId: element.id, text: element.text });
          const text = plainText(op.paragraphs);
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}文字与段落格式`, before: element.text, after: text });
          element.text = text; element.paragraphs = structuredClone(op.paragraphs); element.fieldVersions.text++; element.version++;
        } else if (op.type === 'setImage') {
          editable(element);
          if (element.type !== 'image') throw new DocumentError(422, 'NOT_IMAGE', '该对象不是图片');
          const previous = imageOptions(element), previousAsset = element.assetId;
          inverse.unshift({ ...op, image: { ...previous, assetId: element.assetId ?? null, exif:previous.exif ?? null, flipH:previous.flipH ?? null, flipV:previous.flipV ?? null, clipPath: previous.clipPath ?? null } });
          const summary = (image: typeof previous) => `${imageFitLabels[image.fit]} · (${Math.round(image.crop.x * 100)}%, ${Math.round(image.crop.y * 100)}%) ${Math.round(image.crop.width * 100)}% × ${Math.round(image.crop.height * 100)}%${image.clipPath ? ' · 矢量遮罩' : ''}`;
          const before = previousAsset ? `原图 · ${summary(previous)}` : '空图框';
          if (op.image.assetId === null) { delete element.assetId; element.emptyImage = true; }
          else if (op.image.assetId) { element.assetId = op.image.assetId; delete element.emptyImage; }
          const next = { ...previous, ...op.image };
          for (const key of ['exif','flipH','flipV','clipPath'] as const) if (next[key] === null) delete next[key];
          element.image = imageOptionsSchema.parse(next);
          const current = element.image;
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `${op.image.assetId === null ? '清空' : op.image.assetId ? previousAsset ? '替换' : '填入' : '裁剪或调整'}${element.name}`,
            before, after: element.assetId ? `${previousAsset !== element.assetId ? previousAsset ? '已替换原图 · ' : '已填入原图 · ' : ''}${summary(current)}` : '空图框' });
          element.fieldVersions.image = (element.fieldVersions.image ?? 1) + 1; element.version++;
        } else if (op.type === 'setConnector') {
          editable(element);
          if (element.type !== 'line') throw new DocumentError(422, 'NOT_CONNECTOR', '该对象不是直线或连接线');
          const previous = structuredClone(element.connector!);
          inverse.unshift({ ...op, connector: previous });
          element.connector = structuredClone(op.connector);
          element.fieldVersions.connector = (element.fieldVersions.connector ?? 1) + 1; element.version++;
          const summary = (c: Connector) => [c.start, c.end].map(p => 'objectId' in p ? `${slide.elements.find(e => e.id === p.objectId)?.name ?? p.objectId} · ${anchorLabels[p.anchor]}` : `${Math.round(p.x)}, ${Math.round(p.y)}`).join(' → ') + (c.endArrow ? ' · 箭头' : ' · 无箭头');
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `调整${element.name}端点与箭头`, before: summary(previous), after: summary(op.connector) });
        } else if (op.type === 'setGeometry') {
          editable(element);
          if (element.type === 'line') throw new DocumentError(422, 'CONNECTOR_ENDPOINTS_REQUIRED', '直线或连接线请使用 setConnector 修改端点，附着端点随目标图形移动');
          inverse.unshift({ ...op, geometry: { ...element.geometry } });
          const previous = `${Math.round(element.geometry.x)}, ${Math.round(element.geometry.y)} · ${Math.round(element.geometry.width)} × ${Math.round(element.geometry.height)}`;
          element.geometry = geometrySchema.parse({ ...element.geometry, ...op.geometry });
          if (element.type === 'table' && element.geometry.rotation !== 0) throw new DocumentError(422, 'TABLE_ROTATION', '原生表格暂不支持旋转');
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `移动或调整${element.name}`, before: previous,
            after: `${Math.round(element.geometry.x)}, ${Math.round(element.geometry.y)} · ${Math.round(element.geometry.width)} × ${Math.round(element.geometry.height)}` });
          element.fieldVersions.geometry++; element.version++;
        } else if (op.type === 'setStyle') {
          editable(element);
          const previous = { textOverflow: 'clip' as const, shadow: null, fillOpacity: 1, strokeOpacity: 1, italic: false, underline: false, lineHeight: 1.2, valign: element.type === 'table' ? 'middle' as const : 'top' as const, ...element.style };
          inverse.unshift({ ...op, style: structuredClone(element.style), replace: true });
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}样式`, after: Object.keys(op.style).map(key => ({ theme: '主题继承', fill: '填充色', stroke: '描边色', strokeWidth: '描边宽度', color: '文字颜色', fontFamily: '字体', fontSizePt: '字号', bold: '粗体', italic: '斜体', underline: '下划线', lineHeight: '行距', align: '段落对齐', valign: '垂直对齐', textOverflow: '文字溢出显示', opacity: '不透明度' } as Record<string, string>)[key] ?? key).join('、') });
          const bindings = { ...themeBindings(element) };
          for (const field of ['fill', 'stroke', 'color', 'fontFamily'] as const) if (field in op.style) delete bindings[field];
          element.style = styleSchema.parse(op.replace ? op.style : { ...previous, ...op.style, theme: op.style.theme === undefined ? bindings : op.style.theme });
          if (!op.replace && element.style.theme === null) delete element.style.theme;
          if (op.style.theme && deck.theme && !options.restore) element.style = themedStyle(element, deck.theme);
          element.fieldVersions.style++; element.version++;
        }
      }
      slide.version++;
    }
  }
  if (!options.restore) {
    const sourceSlides = new Map(source.slides.map(s => [s.id, s]));
    for (const slide of deck.slides) {
      if (!slide.semantics?.blocks?.length) continue;
      const beforeAuto = snapshotSlideSemanticsPatch(slide.semantics);
      const reconciled = reconcileSlideSemanticsAfterBatch(
        sourceSlides.get(slide.id),
        slide,
        explicitlyUpdatedBlocksBySlide.get(slide.id),
      );
      if (reconciled.changed) {
        if (reconciled.semantics) slide.semantics = reconciled.semantics;
        else delete slide.semantics;
        slide.fieldVersions.semantics = (slide.fieldVersions.semantics ?? 1) + 1;
        slide.version++;
        inverse.push({ type: 'setSlideSemantics', slideId: slide.id, semantics: beforeAuto });
      }
    }
  }
  deck.revision = source.revision + 1;
  const needsPageNumbers = batch.ops.some(op => op.type === 'addSlide' || op.type === 'deleteSlide' || op.type === 'reorderSlides'
    || (op.type === 'addElement' ? op.element.paragraphs : op.type === 'setRichText' ? op.paragraphs : undefined)?.some(p => p.runs.some(r => r.field === 'slideNumber')));
  if (needsPageNumbers) refreshSlideNumberFields(deck,source);
  validateDeck(deck);
  const changedTableHeights: string[] = [];
  deck.slides.forEach(slide => {
    for (const element of slide.elements) if (element.table) {
      const previous = source.slides.find(s => s.id === slide.id)?.elements.find(e => e.id === element.id);
      // Geometry versions include content-driven growth so stale alignment/glue reads cannot use an old frame.
      if (previous?.table && element.version !== previous.version && element.fieldVersions.geometry === previous.fieldVersions.geometry && Math.abs(tableGrid(element).rowHeights.reduce((s, h) => s + h, 0) - tableGrid(previous).rowHeights.reduce((s, h) => s + h, 0)) > .001) {
        changedTableHeights.push(element.id);
        element.fieldVersions.geometry++;
        if (!Number.isSafeInteger(element.fieldVersions.geometry)) throw new DocumentError(422, 'VERSION_LIMIT', '对象版本计数超出范围');
      }
    }
    for (const element of slide.elements) if (element.connector) {
      const previousSlide = source.slides.find(s => s.id === slide.id);
      const previous = previousSlide?.elements.find(e => e.id === element.id);
      if (previous?.connector) {
        const before = resolveGeometry(previousSlide!, previous), after = resolveGeometry(slide, element);
        if ((Object.keys(before) as (keyof Geometry)[]).some(key => Math.abs(before[key] - after[key]) > 1e-7)) {
          element.fieldVersions.geometry++;
          if (element.version === previous.version) element.version++;
          if (!Number.isSafeInteger(element.fieldVersions.geometry) || !Number.isSafeInteger(element.version)) throw new DocumentError(422, 'VERSION_LIMIT', '对象版本计数超出范围');
        }
      }
    }
  });
  return { deck, inverse, undoReadSet: dependenciesFor(deck, inverse), details, changedTableHeights };
}
export function layoutWarnings(deck: Deck, measure?: Parameters<typeof layoutText>[1]) {
  return deck.slides.flatMap(slide => slide.elements.flatMap(element => {
    if (element.hidden) return [];
    const g = resolveGeometry(slide, element);
    const warnings: { slideId: string; objectId: string; cellId?: string; message: string }[] = [];
    if (element.chart) {
      const chart = element.chart, legendCount = chart.options.kind === 'pie' ? chart.categories.length : chart.series.length, font = element.style.fontSizePt * 4 / 3, legendCapacity = Math.max(1, Math.floor((g.width - 32) / 160)) * Math.max(1, Math.floor(g.height * .3 / (font + 10)));
      if (chart.options.legend && legendCount > legendCapacity) warnings.push({ slideId: slide.id, objectId: element.id, message: '图例过多，网页预览仅显示部分；请增大图表、减少分类或隐藏图例，完整数据仍保留' });
      if (chart.options.title.length > g.width / (font * .85) || chart.categories.some(c => c.length > 10) || chart.series.some(s => s.name.length > 11)) warnings.push({ slideId: slide.id, objectId: element.id, message: '图表标签较长，网页预览可能省略；完整文字保留在数据和 PPTX 中' });
    }
    if (element.table) for (const cell of tableLayout(element, measure)) if (cell.text.overflow) warnings.push({ slideId: slide.id, objectId: element.id, cellId: cell.cell.id, message: `第 ${cell.rowIndex + 1} 行第 ${cell.columnIndex + 1} 列文字超出单元格，请增大行高/列宽或缩小字号` });
    if (hasTextBody(element.type) && (element.type === 'text' || element.text) && layoutText(element, measure).overflow) warnings.push({ slideId: slide.id, objectId: element.id, message: '文字超出文本框，请增大文本框或调整字号与行距' });
    const angle = g.rotation * Math.PI / 180;
    const width = Math.abs(g.width * Math.cos(angle)) + Math.abs(g.height * Math.sin(angle));
    const height = Math.abs(g.width * Math.sin(angle)) + Math.abs(g.height * Math.cos(angle));
    const left = g.x + (g.width - width) / 2, top = g.y + (g.height - height) / 2;
    if (left < -0.01 || top < -0.01 || left + width > 1280.01 || top + height > 720.01) {
      warnings.push({ slideId: slide.id, objectId: element.id, message: '对象超出页面边界' });
    }
    return warnings;
  }));
}

export {
  importSvgToElements,
  extractSvgFromClipboardPayload,
  parseSvgPathD,
  parseSvgPaint,
  pathCommandsBounds,
  transformPathCommands,
  normalizeVectorElementFromWorldPaths,
  maxSvgInputChars,
  type SvgImportOptions,
  type SvgImportResult,
} from './svg.ts';
export {
  vectorMaskPresetSchema,
  vectorMaskSpecSchema,
  booleanOperandSchema,
  vectorBooleanOpSchema,
  vectorSceneItemSchema,
  vectorRefEndpointSchema,
  vectorConnectionSpecSchema,
  vectorCalloutSpecSchema,
  vectorSceneSpecSchema,
  buildMaskClipPath,
  buildSmoothBezierCommands,
  buildWorldCurveSubpathsWithArrows,
  buildBooleanVectorElement,
  routeAvoidingPathCommands,
  buildVectorScene,
  type VectorMaskPreset,
  type VectorMaskSpec,
  type BooleanOperand,
  type VectorBooleanOp,
  type VectorSceneItem,
  type VectorRefEndpoint,
  type VectorConnectionSpec,
  type VectorCalloutSpec,
  type VectorSceneSpec,
} from './vector.ts';
export {
  editorialCompositions,
  editorialCompositionSchema,
  editorialCompositionCatalog,
  editorialBarItemSchema,
  heroSpotlightSchema,
  buildEditorialSlide,
  type EditorialComposition,
  type EditorialBarItem,
  type HeroSpotlightSpec,
} from './editorial.ts';
export {
  designBlockStatusSchema,
  blockBoundsSchema,
  designBlockSchema,
  blockPlanSchema,
  blockStateSchema,
  blockUserActionKindSchema,
  blockUserControlInputSchema,
  blockPlanItemInputSchema,
  conciseBlockItemTypeSchema,
  conciseBlockItemSchema,
  compileBlockItemsToElements,
  computeBlockBounds,
  hasVisibleBlockContent,
  isAbusiveWholeSlideSingleBlock,
  cloneBlockElementsWithFreshIds,
  type DesignBlockStatus,
  type BlockBounds,
  type DesignBlock,
  type BlockPlan,
  type BlockState,
  type BlockUserActionKind,
  type BlockUserControlRequest,
  type BlockPlanItemInput,
  type ConciseBlockItem,
  type CompileBlockItemOptions,
} from './designBlocks.ts';
export {
  blockGraphicKindSchema,
  blockGraphicDensitySchema,
  blockGraphicSeedSchema,
  blockGraphicSpecSchema,
  maxBlockGraphicElements,
  compileBlockGraphic,
  evaluateBlockLocalHints,
  type BlockGraphicKind,
  type BlockGraphicSpec,
  type BlockLocalQualityHintCode,
  type BlockLocalQualityHint,
} from './blockGraphics.ts';
export {
  slideRhythmSchema,
  slideRhythmLabels,
  slideCompositionTypeSchema,
  slideCompositionTypeLabels,
  designSpecDomainSchema,
  designSpecDomainLabels,
  designSpecFindingCodeSchema,
  buildDeckDesignSpec,
  extractSlideLayoutSkeleton,
  computeSkeletonSimilarity,
  evaluateSlideDesignSpec,
  evaluateDeckDesignSpec,
  compareVariantSkeletons,
  type SlideRhythm,
  type SlideCompositionType,
  type DesignSpecDomain,
  type DesignSpecFindingCode,
  type DesignSpecFinding,
  type SlideDesignSpec,
  type DeckDesignSpec,
  type SlideSpecCheckResult,
  type DeckSpecEvaluation,
  type SlideLayoutSkeleton,
  type VariantSkeletonComparison,
} from './designSpec.ts';
export {
  nativeIconIds,
  nativeResearchDiagramIds,
  nativeIllustrationIds,
  nativeIllustrationIdSchema,
  nativeIllustrationCategorySchema,
  nativeIllustrationCategoryLabels,
  nativeIllustrationLabelsSchema,
  nativeIllustrationSpecSchema,
  maxNativeIllustrationElements,
  nativeIllustrationCatalog,
  getNativeIllustrationMeta,
  searchNativeIllustrations,
  compileNativeIllustration,
  type NativeIllustrationId,
  type NativeIllustrationCategory,
  type NativeIllustrationLabelsInput,
  type NativeIllustrationSpec,
  type NativeIllustrationLabelSlot,
  type NativeIllustrationMeta,
  type CompileNativeIllustrationOptions,
  type CompiledNativeIllustration,
} from './nativeIllustrations.ts';
export {
  semanticSourceSchema,
  persistedSemanticSourceSchema,
  semanticStatusSchema,
  semanticRoleSchema,
  semanticRelationSchema,
  storedSemanticBlockSchema,
  deckSemanticsSchema,
  slideSemanticsSchema,
  deckSemanticsPatchSchema,
  semanticBlockUpsertSchema,
  slideSemanticsPatchSchema,
  sanitizeSemanticText,
  normalizeDeckSemantics,
  normalizeSlideSemantics,
  normalizeStoredSemanticBlock,
  snapshotDeckSemanticsPatch,
  snapshotSlideSemanticsPatch,
  applyDeckSemanticsPatch,
  applySlideSemanticsPatch,
  reconcileSlideSemanticsAfterBatch,
  remapSemanticBlocksWithIdMap,
  cloneSlideSemanticsWithIdMap,
  extractSelectionSemanticsForClipboard,
  inferConnectorRelationsForObjects,
  inferElementRolesForObjects,
  resolveSlideSemantics,
  resolveDeckSemantics,
  searchDeckSemantics,
  type SemanticSource,
  type PersistedSemanticSource,
  type SemanticStatus,
  type SemanticRole,
  type SemanticRelation,
  type StoredSemanticBlock,
  type DeckSemantics,
  type SlideSemantics,
  type DeckSemanticsPatch,
  type SemanticBlockUpsert,
  type SlideSemanticsPatch,
  type SemanticBlock,
  type SlideSemanticsView,
  type DeckSemanticsView,
  type ResolveSemanticsOptions,
  type SemanticSearchMatch,
} from './semantics.ts';
