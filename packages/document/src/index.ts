import { z } from 'zod';
import { logoSchema, type Logo } from './logo.ts';
export { logoSchema, logoElements, defaultLogoBox, type Logo } from './logo.ts';
import { slideLayoutSchema, layoutOperations, layoutLabels, layoutSlots, layoutChangedObjectIds, placeholderRole, type SlideLayout } from './layouts.ts';
export { slideLayoutSchema, layoutNameSchema, placeholderRoleSchema, layoutOperations, layoutLabels, placeholderLabels, layoutSlots, placeholderRole, detachPlaceholders, copySlideLayout, type SlideLayout, type LayoutName, type PlaceholderRole } from './layouts.ts';
import { themeSchema, themeBindingsSchema, themeBindings, themeOperations, themedStyle, type Theme } from './theme.ts';
export { themeSchema, themeBindingsSchema, themeBindings, defaultThemeBindings, themedStyle, themeOperations, themeOptions, themes, defaultTheme, type Theme, type ThemeBindings } from './theme.ts';
import { footerSchema, footerOptions, type Footer } from './footer.ts';
export { footerSchema, footerOptions, footerElements, defaultFooter, type Footer } from './footer.ts';
import { anchorLabels, connectorSchema, resolveGeometry, type Connector } from './connectors.ts';
export { connectorSchema, endpointSchema, anchorSchema, anchorLabels, anchorPoint, resolveEndpoint, resolveGeometry, resolvedSlide, lineGeometry, connectorForGeometry, geometryOperation, attachedLine, copyConnector, detachForDeletion, type Connector, type Endpoint, type Anchor, type Point } from './connectors.ts';
import { richTextSchema, plainText, layoutText } from './text.ts';
import { imageOptionsSchema, cropSchema, imageFitSchema, imageFitLabels, imageOptions } from './image.ts';
export { cropSchema, imageFitSchema, imageFitLabels, imageOptionsSchema, imageOptions, imageLayout, fullCrop, type ImageCrop, type ImageOptions, type ImageLayout } from './image.ts';
export { richTextSchema, paragraphSchema, runStyleSchema, plainText, paragraphsFromText, textParagraphs, hasRichFormatting, normalizeParagraphs, resolveRunStyle, listMarkers, paragraphIndent, layoutText,
  type TextParagraph, type RunStyle, type ResolvedRunStyle, type TextFragment } from './text.ts';
export { geometryBounds, selectionBounds, alignSelection, distributeSelection, snapTranslation, type Bounds, type Alignment, type SnapGuide } from './geometry.ts';
export { expandSelection, selectionUnits, translateUnits } from './groups.ts';
export { dependencyValue, operationAffectsDependency } from './history.ts';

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
  stroke: color,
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
  opacity: z.number().min(0).max(1),
});
export const elementInputSchema = z.object({
  id: idSchema,
  type: z.enum(['text', 'rect', 'roundRect', 'triangle', 'ellipse', 'image', 'line']),
  name: z.string().min(1).max(100),
  text: z.string().max(10000),
  paragraphs: richTextSchema.optional(),
  assetId: idSchema.optional(),
  emptyImage: z.literal(true).optional(),
  image: imageOptionsSchema.optional(),
  connector: connectorSchema.optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  geometry: geometrySchema,
  style: styleSchema,
}).refine(e => e.type !== 'image' || (Boolean(e.assetId) !== Boolean(e.emptyImage)), '图片必须引用资源，或显式声明为空图框')
  .refine(e => !e.emptyImage || e.type === 'image', '空图框仅用于图片对象')
  .refine(e => !e.paragraphs || (e.type === 'text' && plainText(e.paragraphs) === e.text), '段落必须属于文本框，且纯文本需与段落内容一致')
  .refine(e => !e.image || e.type === 'image', '裁剪和适应方式只用于图片')
  .refine(e => (e.type === 'line') === Boolean(e.connector), '直线必须提供 connector 端点，其他对象不使用 connector');
export type ElementInput = z.infer<typeof elementInputSchema>;
export type Geometry = z.infer<typeof geometrySchema>;
export type Style = z.infer<typeof styleSchema>;
export type Element = ElementInput & {
  version: number;
  fieldVersions: { text: number; geometry: number; style: number; state?: number; image?: number; connector?: number };
};
export const groupInputSchema = z.object({
  id: idSchema, name: z.string().min(1).max(100), objectIds: z.array(idSchema).min(2).max(100),
});
export type GroupInput = z.infer<typeof groupInputSchema>;
export type ElementGroup = GroupInput & { version: number };
export type Slide = {
  id: string;
  name: string;
  background: string;
  themeBackground?: boolean;
  layout?: SlideLayout;
  elements: Element[];
  groups?: ElementGroup[];
  version: number;
  fieldVersions: { name: number; background: number; elements: number; groups?: number; layout?: number };
};
export type Deck = {
  id: string;
  schemaVersion: 1;
  title: string;
  revision: number;
  pageSize: { width: 1280; height: 720 };
  slides: Slide[];
  footer?: Footer;
  logo?: Logo;
  theme?: Theme;
  fieldVersions: { title: number; slides: number; footer?: number; logo?: number; theme?: number };
  deletedIds: Record<string, number>;
};
export const dependencySchema = z.object({
  targetId: idSchema,
  field: z.enum(['all', 'title', 'slides', 'footer', 'logo', 'theme', 'layout', 'name', 'background', 'elements', 'groups', 'text', 'geometry', 'style', 'state', 'image', 'connector']),
  version: z.number().int().positive(),
});
export type Dependency = z.infer<typeof dependencySchema>;
const geometryPatch = geometrySchema.partial().refine(p => Object.keys(p).length > 0, '缺少位置修改');
const stylePatch = styleSchema.partial().refine(p => Object.keys(p).length > 0, '缺少样式修改');
export const objectStateSchema = z.object({ locked: z.boolean().optional(), hidden: z.boolean().optional() }).refine(p => Object.keys(p).length > 0, '缺少对象状态修改');
export type ObjectState = z.infer<typeof objectStateSchema>;
const imagePatchSchema = z.object({ assetId: idSchema.nullable().optional(), crop: cropSchema.optional(), fit: imageFitSchema.optional() }).refine(p => Object.keys(p).length > 0, '缺少图片修改');
export type ImagePatch = z.infer<typeof imagePatchSchema>;
export const operationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('setText'), slideId: idSchema, objectId: idSchema, text: z.string().max(10000) }),
  z.object({ type: z.literal('setRichText'), slideId: idSchema, objectId: idSchema, paragraphs: richTextSchema }),
  z.object({ type: z.literal('setConnector'), slideId: idSchema, objectId: idSchema, connector: connectorSchema }),
  z.object({ type: z.literal('setImage'), slideId: idSchema, objectId: idSchema, image: imagePatchSchema }),
  z.object({ type: z.literal('setGeometry'), slideId: idSchema, objectId: idSchema, geometry: geometryPatch }),
  z.object({ type: z.literal('setStyle'), slideId: idSchema, objectId: idSchema, style: stylePatch }),
  z.object({ type: z.literal('setObjectState'), slideId: idSchema, objectId: idSchema, state: objectStateSchema }),
  z.object({ type: z.literal('addElement'), slideId: idSchema, element: elementInputSchema, index: z.number().int().min(0).optional() }),
  z.object({ type: z.literal('deleteElement'), slideId: idSchema, objectId: idSchema }),
  z.object({ type: z.literal('addSlide'), slideId: idSchema, name: z.string().min(1).max(100), background: color.optional(), themeBackground: z.boolean().optional(), layout: slideLayoutSchema.optional(), elements: z.array(elementInputSchema).max(100).optional(), groups: z.array(groupInputSchema).max(50).optional(), index: z.number().int().min(0).optional() }),
  z.object({ type: z.literal('deleteSlide'), slideId: idSchema }),
  z.object({ type: z.literal('reorderSlides'), slideIds: z.array(idSchema).min(1).max(100) }),
  z.object({ type: z.literal('reorderElements'), slideId: idSchema, objectIds: z.array(idSchema).max(100) }),
  z.object({ type: z.literal('groupElements'), slideId: idSchema, groupId: idSchema, name: z.string().min(1).max(100), objectIds: z.array(idSchema).min(2).max(100) }),
  z.object({ type: z.literal('ungroupElements'), slideId: idSchema, groupId: idSchema }),
  z.object({ type: z.literal('renameSlide'), slideId: idSchema, name: z.string().min(1).max(100) }),
  z.object({ type: z.literal('setBackground'), slideId: idSchema, background: color, followTheme: z.boolean().nullable().optional() }),
  z.object({ type: z.literal('applyLayout'), slideId: idSchema, layout: slideLayoutSchema }),
  z.object({ type: z.literal('setLayout'), slideId: idSchema, layout: slideLayoutSchema.nullable() }),
  z.object({ type: z.literal('setTheme'), theme: themeSchema.nullable(), applyToContent: z.boolean().optional() }),
  z.object({ type: z.literal('setLogo'), logo: logoSchema.nullable() }),
  z.object({ type: z.literal('setFooter'), footer: footerSchema }),
  z.object({ type: z.literal('renameDeck'), title: z.string().min(1).max(150) }),
]);
export type Operation = z.infer<typeof operationSchema>;
export const batchSchema = z.object({
  idempotencyKey: idSchema,
  readSet: z.array(dependencySchema).max(1000),
  ops: z.array(operationSchema).min(1).max(200),
});
export type Batch = z.infer<typeof batchSchema>;
export type OperationDetail = {
  type: Operation['type'];
  slideId?: string;
  objectId?: string;
  objectIds?: string[];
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
    ...(input.image ? { image: structuredClone(input.image) } : {}),
    ...(input.locked !== undefined ? { locked: input.locked } : {}), ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
    geometry: g,
    style: input.style ?? { ...defaultStyle },
  };
}
export function newDeck(id: string, title: string, slideId: string): Deck {
  return {
    id, title, schemaVersion: 1, revision: 1,
    pageSize: { width: 1280, height: 720 },
    fieldVersions: { title: 1, slides: 1 }, deletedIds: {},
    slides: [{ id: slideId, name: '第 1 页', background: '#FFFFFF', elements: [], version: 1,
      fieldVersions: { name: 1, background: 1, elements: 1 } }],
  };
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
export function fieldVersion(deck: Deck, targetId: string, field: Dependency['field']): number {
  if (targetId === deck.id) {
    if (field === 'all') return deck.revision;
    if (field === 'logo') return deck.fieldVersions.logo ?? 1;
    if (field === 'theme') return deck.fieldVersions.theme ?? 1;
    if (field === 'footer') return deck.fieldVersions.footer ?? 1;
    if (field === 'title' || field === 'slides') return deck.fieldVersions[field];
  }
  for (const slide of deck.slides) {
    if (slide.id === targetId) {
      if (field === 'all') return slide.version;
      if (field === 'name' || field === 'background' || field === 'elements') return slide.fieldVersions[field];
      if (field === 'layout') return slide.fieldVersions.layout ?? 1;
      if (field === 'groups') return slide.fieldVersions.groups ?? 1;
    }
    const group = slide.groups?.find(g => g.id === targetId);
    if (group && field === 'all') return group.version;
    const element = slide.elements.find(e => e.id === targetId);
    if (element) {
      if (field === 'all') return element.version;
      if (field === 'text' || field === 'geometry' || field === 'style') return element.fieldVersions[field];
      if (field === 'state') return element.fieldVersions.state ?? 1;
      if (field === 'connector' && element.type === 'line') return element.fieldVersions.connector ?? 1;
      if (field === 'image' && element.type === 'image') return element.fieldVersions.image ?? 1;
    }
  }
  throw new DocumentError(410, 'TARGET_DELETED', '依赖字段或对象已不存在', { targetId, field });
}
export function dependenciesFor(deck: Deck, ops: Operation[]): Dependency[] {
  const dependencies = new Map<string, Dependency>();
  const created = new Set<string>();
  const add = (targetId: string, field: Dependency['field']) => {
    if (created.has(targetId)) return;
    dependencies.set(`${targetId}:${field}`, { targetId, field, version: fieldVersion(deck, targetId, field) });
  };
  const inBatch = new Set(ops.flatMap(item => item.type === 'addElement' ? [item.element.id] : item.type === 'addSlide' ? [item.slideId, ...(item.elements ?? []).map(e => e.id)] : item.type === 'applyLayout' ? Object.values(item.layout.slots).filter((id): id is string => Boolean(id && !deck.slides.some(s => s.elements.some(e => e.id === id)))) : []));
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
      case 'setText': add(op.objectId, 'text'); break;
      case 'setRichText': add(op.objectId, 'text'); break;
      case 'setConnector': add(op.objectId, 'connector'); break;
      case 'setImage': add(op.objectId, 'image'); break;
      case 'setGeometry': add(op.objectId, 'geometry'); break;
      case 'setStyle': add(op.objectId, 'style'); break;
      case 'setObjectState': add(op.objectId, 'state'); break;
      case 'deleteElement': add(op.objectId, 'all'); break;
      case 'addElement': add(op.slideId, 'elements'); created.add(op.element.id); break;
      case 'addSlide': add(deck.id, 'slides'); created.add(op.slideId); op.elements?.forEach(e => created.add(e.id)); op.groups?.forEach(g => created.add(g.id)); break;
      case 'deleteSlide': add(deck.id, 'slides'); add(op.slideId, 'all'); break;
      case 'reorderSlides': add(deck.id, 'slides'); break;
      case 'reorderElements': add(op.slideId, 'elements'); if (deck.slides.find(s => s.id === op.slideId)?.groups?.length) add(op.slideId, 'groups'); break;
      case 'groupElements': add(op.slideId, 'groups'); add(op.slideId, 'elements'); created.add(op.groupId); break;
      case 'ungroupElements': add(op.slideId, 'groups'); add(op.groupId, 'all'); break;
      case 'renameSlide': add(op.slideId, 'name'); break;
      case 'setBackground': add(op.slideId, 'background'); break;
      case 'setTheme': add(deck.id, op.applyToContent === false ? 'theme' : 'all'); break;
      case 'setLogo': add(deck.id, 'logo'); break;
      case 'setFooter': add(deck.id, 'footer'); break;
      case 'renameDeck': add(deck.id, 'title'); break;
    }
  }
  return [...dependencies.values()];
}
function checkDependencies(deck: Deck, readSet: Dependency[], ops: Operation[]) {
  for (const dependency of readSet) {
    const actual = fieldVersion(deck, dependency.targetId, dependency.field);
    if (actual !== dependency.version) {
      throw new DocumentError(409, 'VERSION_CONFLICT', '内容已被修改，请刷新或重新生成提案', { ...dependency, actualVersion: actual });
    }
  }
  for (const required of dependenciesFor(deck, ops)) {
    if (!readSet.some(d => d.targetId === required.targetId && (d.field === required.field || d.field === 'all'))) {
      throw new DocumentError(422, 'MISSING_DEPENDENCY', '写入缺少基准字段版本', required);
    }
  }
}
function inputOf(element: Element): ElementInput {
  const { version: _version, fieldVersions: _fields, ...input } = element;
  return input;
}
function assertAvailableId(deck: Deck, id: string, restore: boolean): number {
  if (id === deck.id || deck.slides.some(s => s.id === id || s.elements.some(e => e.id === id) || s.groups?.some(g => g.id === id))) {
    throw new DocumentError(409, 'ID_EXISTS', '对象 ID 已存在', { id });
  }
  const deletedVersion = deck.deletedIds[id];
  if (deletedVersion && !restore) throw new DocumentError(410, 'ID_RETIRED', '已删除的对象 ID 不可重复使用', { id });
  if (deletedVersion) delete deck.deletedIds[id];
  return deletedVersion ? deletedVersion + 1 : 1;
}
function checkGroups(slide: Slide) {
  const grouped = new Set<string>();
  for (const group of slide.groups ?? []) {
    if (group.objectIds.length < 2 || new Set(group.objectIds).size !== group.objectIds.length) throw new DocumentError(422, 'INVALID_GROUP', '组合必须包含至少两个不同对象');
    const indexes = group.objectIds.map(id => slide.elements.findIndex(e => e.id === id)).sort((a, b) => a - b);
    if (indexes[0] < 0 || indexes.some((index, i) => i > 0 && index !== indexes[i - 1] + 1)) throw new DocumentError(422, 'INVALID_GROUP_ORDER', '组合成员必须存在并在图层中连续排列');
    for (const id of group.objectIds) {
      if (grouped.has(id)) throw new DocumentError(422, 'OVERLAPPING_GROUPS', '同一对象只能属于一个组合，请先解组');
      grouped.add(id);
    }
  }
}
export function applyBatch(source: Deck, input: Batch, options: { restore?: boolean; actorRole?: 'editor' | 'agent' } = {}) {
  // Theme undo can restore all styles in a 100 × 100 deck. These limits apply only
  // to server-owned inverse operations; public requests retain the smaller batch limit.
  const batch = (options.restore ? batchSchema.extend({ ops: z.array(operationSchema).min(1).max(25000), readSet: z.array(dependencySchema).max(25000) }) : batchSchema).parse(input);
  if (!options.restore && batch.ops.some(op => op.type === 'setTheme' && op.applyToContent === false)) throw new DocumentError(422, 'THEME_RESTORE_ONLY', 'applyToContent=false 仅供服务端撤销恢复；请省略此字段应用整稿主题');
  checkDependencies(source, batch.readSet, batch.ops);
  const deck = structuredClone(source);
  const inverse: Operation[] = [];
  const details: OperationDetail[] = [];
  const editable = (element: Element) => {
    if (element.locked) throw new DocumentError(409, 'OBJECT_LOCKED', `“${element.name}”已锁定，请先解锁`, { objectId: element.id });
  };
  const pending = [...batch.ops];
  while (pending.length) {
    const op = pending.shift()!;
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
    } else if (op.type === 'addSlide') {
      if (deck.slides.length >= 100) throw new DocumentError(422, 'SLIDE_LIMIT', '原型最多支持 100 页');
      const version = assertAvailableId(deck, op.slideId, Boolean(options.restore));
      const slide: Slide = { id: op.slideId, name: op.name, background: op.themeBackground && deck.theme && !options.restore ? deck.theme.colors.background : op.background ?? deck.theme?.colors.background ?? '#FFFFFF',
        ...(op.themeBackground !== undefined ? { themeBackground: op.themeBackground } : op.background === undefined && deck.theme ? { themeBackground: true } : {}), ...(op.layout ? { layout: structuredClone(op.layout) } : {}), elements: [], version, fieldVersions: { name: version, background: version, elements: version, layout: version } };
      deck.slides.splice(Math.min(op.index ?? deck.slides.length, deck.slides.length), 0, slide);
      for (const elementInput of op.elements ?? []) {
        const v = assertAvailableId(deck, elementInput.id, Boolean(options.restore));
        slide.elements.push({ ...structuredClone(elementInput), ...(deck.theme && elementInput.style.theme && !options.restore && !elementInput.locked ? { style: themedStyle(elementInput, deck.theme) } : {}), version: v, fieldVersions: { text: v, geometry: v, style: v, state: v, ...(elementInput.type === 'image' ? { image: v } : {}), ...(elementInput.type === 'line' ? { connector: v } : {}) } });
      }
      if (op.groups?.length) {
        slide.groups = [];
        for (const group of op.groups) slide.groups.push({ ...structuredClone(group), version: assertAvailableId(deck, group.id, Boolean(options.restore)) });
        slide.fieldVersions.groups = version;
      }
      deck.fieldVersions.slides++;
      inverse.unshift({ type: 'deleteSlide', slideId: slide.id });
      details.push({ type: op.type, slideId: slide.id, label: '新增页面', after: slide.name });
    } else if (op.type === 'deleteSlide') {
      const slide = slideOf(deck, op.slideId);
      if (!options.restore) slide.elements.forEach(editable);
      if (deck.slides.length === 1) throw new DocumentError(422, 'LAST_SLIDE', '至少保留一页');
      const index = deck.slides.indexOf(slide);
      inverse.unshift({ type: 'addSlide', slideId: slide.id, name: slide.name, background: slide.background, themeBackground: slide.themeBackground, layout: slide.layout, elements: slide.elements.map(inputOf), groups: slide.groups?.map(({ version, ...group }) => group), index });
      deck.deletedIds[slide.id] = slide.version + 1;
      slide.elements.forEach(e => { deck.deletedIds[e.id] = e.version + 1; });
      slide.groups?.forEach(g => { deck.deletedIds[g.id] = g.version + 1; });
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
        deck.deletedIds[group.id] = group.version + 1;
        details.push({ type: op.type, slideId: slide.id, objectId: group.id, objectIds: group.objectIds, label: `解组${group.name}`, before: group.name, after: `${group.objectIds.length} 个独立对象` });
      } else if (op.type === 'reorderElements') {
        if (op.objectIds.length !== slide.elements.length || new Set(op.objectIds).size !== slide.elements.length || op.objectIds.some(id => !slide.elements.some(element => element.id === id))) {
          throw new DocumentError(422, 'INVALID_ELEMENT_ORDER', '层级顺序必须包含当前页全部对象且不能重复');
        }
        inverse.unshift({ type: 'reorderElements', slideId: slide.id, objectIds: slide.elements.map(element => element.id) });
        slide.elements = op.objectIds.map(id => slide.elements.find(element => element.id === id)!);
        slide.fieldVersions.elements++;
        details.push({ type: op.type, slideId: slide.id, label: '调整对象层级' });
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
      } else if (op.type === 'addElement') {
        if (slide.elements.length >= 100) throw new DocumentError(422, 'ELEMENT_LIMIT', '原型每页最多支持 100 个对象');
        const v = assertAvailableId(deck, op.element.id, Boolean(options.restore));
        slide.elements.splice(Math.min(op.index ?? slide.elements.length, slide.elements.length), 0,
          { ...structuredClone(op.element), ...(deck.theme && op.element.style.theme && !options.restore && !op.element.locked ? { style: themedStyle(op.element, deck.theme) } : {}), version: v, fieldVersions: { text: v, geometry: v, style: v, state: v, ...(op.element.type === 'image' ? { image: v } : {}), ...(op.element.type === 'line' ? { connector: v } : {}) } });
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
          deck.deletedIds[element.id] = element.version + 1;
          slide.elements = slide.elements.filter(e => e.id !== element.id); slide.fieldVersions.elements++;
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `删除${element.name}`, before: element.text || element.name });
        } else if (op.type === 'setText') {
          editable(element);
          if (element.type !== 'text') throw new DocumentError(422, 'NOT_TEXT', '该对象不是文本框');
          if (element.paragraphs && !options.restore) throw new DocumentError(422, 'RICH_TEXT_REQUIRED', '该文本框含有段落格式，请使用 setRichText 保留局部样式');
          inverse.unshift(element.paragraphs ? { type: 'setRichText', slideId: slide.id, objectId: element.id, paragraphs: structuredClone(element.paragraphs) } : { ...op, text: element.text });
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}`, before: element.text, after: op.text });
          element.text = op.text; delete element.paragraphs; element.fieldVersions.text++; element.version++;
        } else if (op.type === 'setRichText') {
          editable(element);
          if (element.type !== 'text') throw new DocumentError(422, 'NOT_TEXT', '该对象不是文本框');
          inverse.unshift(element.paragraphs ? { ...op, paragraphs: structuredClone(element.paragraphs) } : { type: 'setText', slideId: slide.id, objectId: element.id, text: element.text });
          const text = plainText(op.paragraphs);
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}文字与段落格式`, before: element.text, after: text });
          element.text = text; element.paragraphs = structuredClone(op.paragraphs); element.fieldVersions.text++; element.version++;
        } else if (op.type === 'setImage') {
          editable(element);
          if (element.type !== 'image') throw new DocumentError(422, 'NOT_IMAGE', '该对象不是图片');
          const previous = imageOptions(element), previousAsset = element.assetId;
          inverse.unshift({ ...op, image: { ...previous, assetId: element.assetId ?? null } });
          const summary = (image: typeof previous) => `${imageFitLabels[image.fit]} · (${Math.round(image.crop.x * 100)}%, ${Math.round(image.crop.y * 100)}%) ${Math.round(image.crop.width * 100)}% × ${Math.round(image.crop.height * 100)}%`;
          const before = previousAsset ? `原图 · ${summary(previous)}` : '空图框';
          if (op.image.assetId === null) { delete element.assetId; element.emptyImage = true; }
          else if (op.image.assetId) { element.assetId = op.image.assetId; delete element.emptyImage; }
          element.image = imageOptionsSchema.parse({ crop: op.image.crop ?? previous.crop, fit: op.image.fit ?? previous.fit });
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
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `移动或调整${element.name}`, before: previous,
            after: `${Math.round(element.geometry.x)}, ${Math.round(element.geometry.y)} · ${Math.round(element.geometry.width)} × ${Math.round(element.geometry.height)}` });
          element.fieldVersions.geometry++; element.version++;
        } else if (op.type === 'setStyle') {
          editable(element);
          const previous = { italic: false, underline: false, lineHeight: 1.2, valign: 'top' as const, ...element.style };
          inverse.unshift({ ...op, style: { ...previous, theme: previous.theme ?? null } });
          details.push({ type: op.type, slideId: slide.id, objectId: element.id, label: `修改${element.name}样式`, after: Object.keys(op.style).map(key => ({ theme: '主题继承', fill: '填充色', stroke: '描边色', strokeWidth: '描边宽度', color: '文字颜色', fontFamily: '字体', fontSizePt: '字号', bold: '粗体', italic: '斜体', underline: '下划线', lineHeight: '行距', align: '段落对齐', valign: '垂直对齐', opacity: '不透明度' } as Record<string, string>)[key] ?? key).join('、') });
          const bindings = { ...themeBindings(element) };
          for (const field of ['fill', 'stroke', 'color', 'fontFamily'] as const) if (field in op.style) delete bindings[field];
          element.style = styleSchema.parse({ ...previous, ...op.style, theme: op.style.theme === undefined ? bindings : op.style.theme });
          if (element.style.theme === null) delete element.style.theme;
          if (op.style.theme && deck.theme && !options.restore) element.style = themedStyle(element, deck.theme);
          element.fieldVersions.style++; element.version++;
        }
      }
      slide.version++;
    }
  }
  deck.slides.forEach(slide => {
    checkGroups(slide);
    if (slide.layout) for (const [role, id] of Object.entries(slide.layout.slots)) {
      const element = slide.elements.find(e => e.id === id), spec = layoutSlots[slide.layout.type].find(s => s.role === role);
      if (!element || element.type !== spec?.kind || slide.groups?.some(g => g.objectIds.includes(id!))) throw new DocumentError(422, 'INVALID_PLACEHOLDER', '占位符必须引用同页未组合且类型匹配的对象；删除前先移除占位符绑定', { objectId: id });
    }
    for (const element of slide.elements) if (element.connector) {
      for (const endpoint of [element.connector.start, element.connector.end]) if ('objectId' in endpoint) {
        const target = slide.elements.find(e => e.id === endpoint.objectId);
        if (!target || target.type === 'line') throw new DocumentError(422, 'INVALID_CONNECTOR_TARGET', '连接线只能引用同页的图形、图片或文本框；删除目标前需断开连接或同时删除连接线', { objectId: element.id, targetId: endpoint.objectId });
      }
    }
  });
  deck.revision = source.revision + 1;
  return { deck, inverse, undoReadSet: dependenciesFor(deck, inverse), details };
}
export function layoutWarnings(deck: Deck) {
  return deck.slides.flatMap(slide => slide.elements.flatMap(element => {
    if (element.hidden) return [];
    const g = resolveGeometry(slide, element);
    const warnings: { slideId: string; objectId: string; message: string }[] = [];
    if (element.type === 'text' && layoutText(element).overflow) warnings.push({ slideId: slide.id, objectId: element.id, message: '文字超出文本框，请增大文本框或调整字号与行距' });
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
