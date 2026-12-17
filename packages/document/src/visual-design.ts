import { z } from 'zod';
import {
  dependenciesFor,
  layoutWarnings,
  type Anchor,
  type Chart,
  type Connector,
  type Deck,
  type Dependency,
  type Element,
  type ElementGroup,
  type ElementInput,
  type Operation,
  type Slide,
  type SlideLayout,
  type Table,
} from './index.ts';
import { geometryBounds } from './geometry.ts';
import { resolveGeometry, resolvedSlide } from './connectors.ts';
import { footerElements } from './footer.ts';
import { logoElements } from './logo.ts';
import { measureFontText } from './fontMetrics.ts';
import { contrastRatio, diagnoseDeck } from './quality.ts';
import {
  isDecorativeBackdropOrInvisibleElement,
  nativeDataPayloadFingerprint,
  slideCompositionTypeSchema,
  slideRhythmSchema,
} from './designSpec.ts';

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const designModeSchema = z.enum(['quick', 'fine', 'studio']);
export type DesignMode = z.infer<typeof designModeSchema>;

export const visualWorkflowStageSchema = z.enum([
  'art_direction',
  'content',
  'illustration',
  'data_chart',
  'page_render',
  'visual_review',
  'rework',
  'human_review',
  'overview',
  'ready',
]);
export type VisualWorkflowStage = z.infer<typeof visualWorkflowStageSchema>;

export const verificationShapeSchema = z.enum(['circle', 'triangle', 'square', 'diamond']);
export type VerificationShape = z.infer<typeof verificationShapeSchema>;

export const slideReviewScoresSchema = z.object({
  expression: z.number().min(0).max(20),
  hierarchy: z.number().min(0).max(15),
  composition: z.number().min(0).max(15),
  graphics: z.number().min(0).max(15),
  typography: z.number().min(0).max(10),
  color: z.number().min(0).max(10),
  creativity: z.number().min(0).max(10),
  coherence: z.number().min(0).max(5),
});
export type SlideReviewScores = z.infer<typeof slideReviewScoresSchema>;

export const slideScoreWeights = {
  expression: { max: 20, label: '表达' },
  hierarchy: { max: 15, label: '层级' },
  composition: { max: 15, label: '构图' },
  graphics: { max: 15, label: '图形' },
  typography: { max: 10, label: '字体' },
  color: { max: 10, label: '色彩' },
  creativity: { max: 10, label: '创意' },
  coherence: { max: 5, label: '协调' },
} as const;

export const maxSlideReworks = 2;
export const slidePassScoreThreshold = 75;

export const plannedCandidateSchema = z.object({
  id: idSchema,
  label: z.string().trim().min(1).max(120),
  composition: z.string().trim().min(1).max(400),
  focalType: z.enum(['hero', 'split', 'diagram', 'chart', 'table', 'visual', 'minimal']).default('split'),
});
export type PlannedCandidate = z.infer<typeof plannedCandidateSchema>;

export const plannedSlideSchema = z.object({
  slideId: idSchema.optional(),
  title: z.string().trim().min(1).max(200),
  intent: z.string().trim().min(1).max(500),
  composition: z.string().trim().min(1).max(500),
  evidence: z.string().trim().min(1).max(500),
  assets: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  notesRequirement: z.string().trim().max(500).default(''),
  keySlide: z.boolean().default(false),
  stageFocus: z.enum(['art_direction', 'content', 'illustration', 'data_chart']).optional(),
  rhythm: slideRhythmSchema.optional(),
  compositionType: slideCompositionTypeSchema.optional(),
  primaryMessage: z.string().trim().min(1).max(240).optional(),
  visualRole: z.string().trim().min(1).max(240).optional(),
  candidates: z.array(plannedCandidateSchema).min(1).max(4),
  selectedCandidateId: idSchema,
}).refine(
  s => s.candidates.some(c => c.id === s.selectedCandidateId),
  'selectedCandidateId 必须属于当前页规划的 candidates',
);
export type PlannedSlideSpec = z.infer<typeof plannedSlideSchema>;

export const designPalettePlanSchema = z.object({
  name: z.string().trim().min(1).max(80),
  background: hexColorSchema,
  heading: hexColorSchema,
  text: hexColorSchema,
  accent: hexColorSchema,
  softAccent: hexColorSchema,
  rationale: z.string().trim().min(1).max(400),
});
export type DesignPalettePlan = z.infer<typeof designPalettePlanSchema>;

export const designTypographyPlanSchema = z.object({
  headingFont: z.string().trim().min(1).max(100),
  bodyFont: z.string().trim().min(1).max(100),
  coverTitlePt: z.number().min(22).max(96),
  slideTitlePt: z.number().min(18).max(64),
  bodyPt: z.number().min(12).max(36),
  rationale: z.string().trim().min(1).max(400),
});
export type DesignTypographyPlan = z.infer<typeof designTypographyPlanSchema>;

export const designPlanContentSchema = z.object({
  goal: z.string().trim().min(1).max(600),
  audience: z.string().trim().min(1).max(400),
  storyline: z.string().trim().min(1).max(1200),
  palette: designPalettePlanSchema,
  typography: designTypographyPlanSchema,
  slides: z.array(plannedSlideSchema).min(1).max(100),
});
export type DesignPlanContent = z.infer<typeof designPlanContentSchema>;

export type HardCheckFinding = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  objectIds: string[];
};

export type SlideHardCheckResult = {
  passed: boolean;
  hardScoreCap: number;
  metrics: {
    elementCount: number;
    visibleElementCount: number;
    textChars: number;
    graphicCount: number;
    dataObjectCount: number;
    coverageRatio: number;
    whitespaceRatio: number;
    overflowCount: number;
    outOfBoundsCount: number;
    lowContrastCount: number;
    stackedCardCount: number;
  };
  findings: HardCheckFinding[];
  reworkSuggestions?: string[];
};

export type DeckVisualHardCheckResult = {
  passed: boolean;
  hardScoreCap: number;
  duplicateGroups: { archetype: string; slideIds: string[]; message: string }[];
  rhythmSequence: { slideId: string; slideName: string; archetype: string; density: number; background: string }[];
  consistencyFindings: HardCheckFinding[];
};

export function sumSlideReviewScores(scores: SlideReviewScores): number {
  const total =
    scores.expression +
    scores.hierarchy +
    scores.composition +
    scores.graphics +
    scores.typography +
    scores.color +
    scores.creativity +
    scores.coherence;
  return Math.round(total * 100) / 100;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .filter(k => obj[k] !== undefined && k !== 'version' && k !== 'fieldVersions' && k !== 'revision')
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function slideContentSignature(slide: Slide, deck?: Deck): string {
  const resolved = resolvedSlide(slide);
  const slideIndex = deck ? deck.slides.findIndex(s => s.id === slide.id) : -1;
  const effectiveBackground =
    deck && slide.themeBackground && deck.theme ? deck.theme.colors.background : resolved.background;
  const visibleFooter = deck ? footerElements(deck, slide).map(f => f.element) : null;
  const visibleLogo = deck ? logoElements(deck, slide) : null;
  return `sig_${fnv1aHex(stableStringify({
    id: resolved.id,
    ...(deck
      ? {
          slideIndex,
          theme: deck.theme ?? null,
          visibleFooter,
          visibleLogo,
        }
      : {}),
    background: effectiveBackground,
    themeBackground: resolved.themeBackground ?? false,
    layout: resolved.layout ?? null,
    notes: resolved.notes ?? '',
    elements: resolved.elements,
    groups: resolved.groups ?? [],
  }))}`;
}

export function deckContentSignature(deck: Deck, orderedSlideIds?: string[] | null): string {
  const slides: (Slide | { missingId: string })[] = orderedSlideIds?.length
    ? orderedSlideIds.map(id => deck.slides.find(s => s.id === id) ?? { missingId: id })
    : deck.slides;
  return `decksig_${fnv1aHex(stableStringify({
    title: deck.title,
    firstSlideNumber: deck.firstSlideNumber ?? 1,
    theme: deck.theme ?? null,
    footer: deck.footer ?? null,
    logo: deck.logo ?? null,
    deckSlideOrder: orderedSlideIds?.length
      ? orderedSlideIds.map(id => deck.slides.findIndex(s => s.id === id))
      : deck.slides.map((_, idx) => idx),
    slides: slides.map(s => ('missingId' in s ? `missing:${s.missingId}` : slideContentSignature(s, deck))),
  }))}`;
}

/**
 * Compute an ID-independent visual content fingerprint for a slide or candidate variant
 * so identical candidate variants cannot bypass multi-variant diversity checks merely by having fresh object IDs.
 */
export function slideVisualContentFingerprint(
  slide: Pick<Slide, 'background' | 'themeBackground' | 'elements'>,
): string {
  const pseudoSlide: Slide = {
    id: 'fp_slide',
    name: 'fp_slide',
    background: slide.background,
    ...(slide.themeBackground !== undefined ? { themeBackground: slide.themeBackground } : {}),
    elements: slide.elements,
    version: 1,
    fieldVersions: { name: 1, background: 1, elements: 1 },
  };
  const resolved = resolvedSlide(pseudoSlide);
  const items = resolved.elements
    .filter(e => !e.hidden)
    .map(el => {
      const g = resolveGeometry(resolved, el);
      return stableStringify({
        type: el.type,
        g: {
          x: Math.round(g.x),
          y: Math.round(g.y),
          w: Math.round(g.width),
          h: Math.round(g.height),
          r: Math.round(g.rotation * 10) / 10,
        },
        text: el.text.trim(),
        assetId: el.assetId ?? null,
        emptyImage: Boolean(el.emptyImage),
        style: {
          fill: el.style.fill.toUpperCase(),
          stroke: el.style.stroke.toUpperCase(),
          strokeWidth: el.style.strokeWidth,
          color: el.style.color.toUpperCase(),
          fontFamily: el.style.fontFamily,
          fontSizePt: el.style.fontSizePt,
          bold: Boolean(el.style.bold),
          italic: Boolean(el.style.italic),
          align: el.style.align,
          opacity: el.style.opacity,
        },
        path: el.path ?? null,
        table: el.table
          ? {
              cols: el.table.columns.map(c => Math.round(c.width)),
              rows: el.table.rows.map(r => ({
                h: Math.round(r.height),
                cells: r.cells.map(c => ({ t: c.text.trim(), s: c.style ?? null })),
              })),
            }
          : null,
        chart: el.chart
          ? {
              kind: el.chart.options.kind,
              title: el.chart.options.title,
              categories: el.chart.categories,
              series: el.chart.series.map(s => ({
                name: s.name,
                values: s.values,
                color: s.color ?? null,
                plotKind: s.plotKind ?? null,
              })),
            }
          : null,
        connector: el.connector
          ? {
              startArrow: Boolean(el.connector.startArrow),
              endArrow: Boolean(el.connector.endArrow),
            }
          : null,
      });
    })
    .sort();
  return `vfp_${fnv1aHex(stableStringify({
    background: slide.background.toUpperCase(),
    themeBackground: Boolean(slide.themeBackground),
    items,
  }))}`;
}

/**
 * Detect monotonous or unrelated stacked cards (e.g., >= 3 overlapping cards or >= 5 uniform filled rectangles/roundRects
 * with near-identical dimensions piled without distinct visual focal hierarchy).
 */
/**
 * Detect monotonous, overlapping, or equal-area block/card anti-patterns
 * (including "两个同面积色块+文字" equal-area blocks without visual focal hierarchy)
 * and return actionable rework guidance.
 */
export function detectStackedCards(slide: Slide): {
  count: number;
  offendingIds: string[];
  reason?: string;
  reworkSuggestion?: string;
  capLimit?: number;
} {
  const shapes = slide.elements.filter(
    e => !e.hidden && (e.type === 'rect' || e.type === 'roundRect') && e.geometry.width >= 140 && e.geometry.height >= 52 && e.style.opacity > 0.15,
  );
  if (shapes.length < 2) return { count: 0, offendingIds: [] };

  const buckets = new Map<string, Element[]>();
  for (const shape of shapes) {
    const wKey = Math.round(shape.geometry.width / 36);
    const hKey = Math.round(shape.geometry.height / 24);
    const key = `${shape.type}:${wKey}x${hKey}:${shape.style.fill.toLowerCase()}`;
    const list = buckets.get(key) ?? [];
    list.push(shape);
    buckets.set(key, list);
  }

  let worst: Element[] = [];
  for (const group of buckets.values()) {
    if (group.length > worst.length) worst = group;
  }

  const hasChartOrTableOrDiagram = slide.elements.some(
    e =>
      !e.hidden &&
      (e.type === 'chart' ||
        e.type === 'table' ||
        e.type === 'path' ||
        e.type === 'line' ||
        (e.type === 'image' && !e.emptyImage) ||
        ((e.type === 'ellipse' || e.type === 'triangle') && e.geometry.width >= 96 && e.geometry.height >= 96)),
  );

  // Overlapping stacked cards on top of each other (card pile anti-pattern)
  const overlappingIds = new Set<string>();
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i].geometry;
      const b = shapes[j].geometry;
      const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      const minArea = Math.min(a.width * a.height, b.width * b.height);
      if (minArea > 0 && (ix * iy) / minArea > 0.35) {
        overlappingIds.add(shapes[i].id);
        overlappingIds.add(shapes[j].id);
      }
    }
  }
  if (overlappingIds.size >= 3) {
    return {
      count: overlappingIds.size,
      offendingIds: [...overlappingIds],
      reason: `检测到 ${overlappingIds.size} 个互相遮挡堆叠的卡片底框，破坏阅读层级`,
      reworkSuggestion: '请移除互相遮挡的卡片底框，使用清晰分区的主视觉舞台或原生关系流程图 (diagram_create) 重排元素。',
      capLimit: 68,
    };
  }

  if (worst.length >= 4 && !hasChartOrTableOrDiagram) {
    return {
      count: worst.length,
      offendingIds: worst.map(e => e.id),
      reason: `检测到 ${worst.length} 张同尺寸同色重复堆叠卡片，缺乏主次视觉焦点与多元图形表达`,
      reworkSuggestion:
        '建议用 slide_redesign 拆除均分方卡片网格：提炼 1 个主视觉焦点（如 65:35 非对称主次构图、editorial 焦点版式、原生连接图或自由矢量图形），次要信息改为无框列表。',
      capLimit: 70,
    };
  }

  // Detect "两个(或多个)同面积色块+纯文字" without charts/tables/diagrams/vectors or differentiated big-number KPI callouts
  if (!hasChartOrTableOrDiagram && shapes.length >= 2) {
    const largeBlocks = shapes.filter(s => s.geometry.width * s.geometry.height >= 32_000);
    if (largeBlocks.length >= 2) {
      const equalAreaIds = new Set<string>();
      for (let i = 0; i < largeBlocks.length; i++) {
        for (let j = i + 1; j < largeBlocks.length; j++) {
          const areaA = largeBlocks[i].geometry.width * largeBlocks[i].geometry.height;
          const areaB = largeBlocks[j].geometry.width * largeBlocks[j].geometry.height;
          if (Math.min(areaA, areaB) / Math.max(areaA, areaB) >= 0.82) {
            equalAreaIds.add(largeBlocks[i].id);
            equalAreaIds.add(largeBlocks[j].id);
          }
        }
      }
      const distinctFills = new Set(largeBlocks.map(s => s.style.fill.toLowerCase())).size;
      const heroKpiTexts = slide.elements.filter(
        e =>
          !e.hidden &&
          e.type === 'text' &&
          (e.paragraphs?.some(p =>
            p.runs.some(
              r => (r.style?.fontSizePt ?? e.style.fontSizePt) >= 34 && /\d/.test(r.text) && r.text.trim().length <= 14,
            ),
          ) ||
            (e.style.fontSizePt >= 34 && /\d/.test(e.text) && e.text.trim().length <= 14)),
      );
      const isDifferentiatedKpiCallout = distinctFills >= 2 && heroKpiTexts.length >= 2;
      if (equalAreaIds.size >= 2 && !isDifferentiatedKpiCallout) {
        return {
          count: equalAreaIds.size,
          offendingIds: [...equalAreaIds],
          reason: `检测到 ${equalAreaIds.size} 个同面积均分色块/方卡片加纯文字构图，缺乏主次视觉焦点与创意层次`,
          reworkSuggestion:
            '请用 slide_redesign 打破同面积色块平铺：改为 65:35 非对称主次焦点舞台、选用 editorial 版式（如 hero-spotlight / asymmetric-figure / thesis-bars / curve-architecture），或结合原生流程图 (diagram_create) 与自由矢量路径塑造视觉锚点。',
          capLimit: 72,
        };
      }
    }
  }

  if (worst.length >= 3 && !hasChartOrTableOrDiagram) {
    return {
      count: worst.length,
      offendingIds: worst.map(e => e.id),
      reason: `检测到 ${worst.length} 张同尺寸同色方卡片堆叠倾向，视觉焦点分散`,
      reworkSuggestion: '建议减少重复方框底板，仅保留核心论点主色块，其余并列项改为精炼排版或结构化关系图。',
      capLimit: 74,
    };
  }

  return { count: 0, offendingIds: [] };
}

export function evaluateSlideHardCheck(
  deck: Deck,
  slide: Slide,
  planned?: PlannedSlideSpec,
  measure = measureFontText,
): SlideHardCheckResult {
  const visible = slide.elements.filter(e => !e.hidden);
  const findings: HardCheckFinding[] = [];
  let cap = 100;

  if (visible.length === 0) {
    findings.push({ code: 'EMPTY_SLIDE', severity: 'error', message: '页面没有任何可见视觉元素', objectIds: [] });
    cap = Math.min(cap, 20);
  }

  let textChars = 0;
  let graphicCount = 0;
  let dataObjectCount = 0;

  // Coarse 32x18 grid to measure actual visual coverage & whitespace accurately even when elements overlap
  const cols = 32;
  const rows = 18;
  const cellW = 1280 / cols;
  const cellH = 720 / rows;
  const occupied = new Uint8Array(cols * rows);

  for (const el of visible) {
    if (el.text) textChars += el.text.trim().length;
    if (el.table) {
      dataObjectCount++;
      for (const r of el.table.rows) for (const c of r.cells) textChars += c.text.trim().length;
    }
    if (el.chart) dataObjectCount++;
    if (['rect', 'roundRect', 'ellipse', 'triangle', 'path', 'line', 'image'].includes(el.type)) {
      graphicCount++;
    }
    const bounds = geometryBounds(resolveGeometry(slide, el));
    const c0 = Math.max(0, Math.floor(bounds.x / cellW));
    const c1 = Math.min(cols - 1, Math.floor(Math.max(0, bounds.x + bounds.width - 0.01) / cellW));
    const r0 = Math.max(0, Math.floor(bounds.y / cellH));
    const r1 = Math.min(rows - 1, Math.floor(Math.max(0, bounds.y + bounds.height - 0.01) / cellH));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) occupied[r * cols + c] = 1;
    }
  }

  const coveredCells = occupied.reduce((sum, v) => sum + v, 0);
  const coverageRatio = Math.round((coveredCells / (cols * rows)) * 1000) / 1000;
  const whitespaceRatio = Math.round((1 - coverageRatio) * 1000) / 1000;

  if (visible.length > 0 && textChars === 0 && dataObjectCount === 0) {
    findings.push({ code: 'NO_READABLE_COPY', severity: 'error', message: '页面缺少可读标题或核心信息文字', objectIds: [] });
    cap = Math.min(cap, 45);
  }

  const singleDeck: Deck = { ...deck, slides: [slide] };
  const warnings = layoutWarnings(singleDeck, measure);
  const quality = diagnoseDeck(singleDeck, { profile: 'general', measure });

  let overflowCount = 0;
  let outOfBoundsCount = 0;
  let lowContrastCount = 0;

  for (const w of warnings) {
    if (w.message.includes('超出页面边界')) {
      outOfBoundsCount++;
      findings.push({ code: 'OUT_OF_BOUNDS', severity: 'error', message: w.message, objectIds: [w.objectId] });
    } else if (w.message.includes('文字超出')) {
      overflowCount++;
      findings.push({ code: 'TEXT_OVERFLOW', severity: 'error', message: w.message, objectIds: [w.objectId] });
    }
  }

  for (const issue of quality.issues) {
    if (issue.kind === 'low-contrast') {
      lowContrastCount++;
      findings.push({ code: 'LOW_CONTRAST', severity: 'error', message: issue.title + '：' + issue.evidence, objectIds: issue.objectIds });
    } else if (issue.kind === 'text-overlap' && issue.severity === 'error') {
      findings.push({ code: 'TEXT_OVERLAP', severity: 'error', message: issue.title + '：' + issue.evidence, objectIds: issue.objectIds });
    } else if (issue.kind === 'small-text') {
      findings.push({ code: 'SMALL_TEXT', severity: 'warning', message: issue.title + '：' + issue.evidence, objectIds: issue.objectIds });
    }
  }

  if (overflowCount > 0) cap -= Math.min(30, overflowCount * 15);
  if (outOfBoundsCount > 0) cap -= Math.min(30, outOfBoundsCount * 15);
  if (lowContrastCount > 0) cap -= Math.min(25, lowContrastCount * 12);

  if (whitespaceRatio < 0.14 && visible.length > 3) {
    findings.push({
      code: 'OVERCROWDED_CANVAS',
      severity: 'warning',
      message: `版面留白率仅 ${Math.round(whitespaceRatio * 100)}%，视觉呼吸感不足`,
      objectIds: [],
    });
    cap -= 10;
  }

  const reworkSuggestions: string[] = [];
  if (overflowCount > 0) reworkSuggestions.push('存在文字溢出：请精简文本框文案、调大文本框高度或拆分为主副层次。');
  if (outOfBoundsCount > 0) reworkSuggestions.push('存在对象越界：请将越界元素收拢至 1280×720 安全版心边距内。');
  if (lowContrastCount > 0) reworkSuggestions.push('存在低对比度文字：请提高文字与底色的明度反差（正文建议 >= 4.5:1）。');
  if (whitespaceRatio < 0.14 && visible.length > 3) {
    reworkSuggestions.push('版面过于拥挤：请删减次要装饰框并将补充细节移入演讲备注，恢复呼吸留白。');
  }

  const stacked = detectStackedCards(slide);
  if (stacked.count > 0) {
    findings.push({
      code: 'MONOTONOUS_STACKED_CARDS',
      severity: stacked.reason?.includes('遮挡') ? 'error' : 'warning',
      message: stacked.reason ?? '避免堆叠无关的重复卡片',
      objectIds: stacked.offendingIds,
    });
    cap -= stacked.reason?.includes('遮挡') ? 22 : 14;
    if (stacked.capLimit !== undefined) {
      cap = Math.min(cap, stacked.capLimit);
    }
    if (stacked.reworkSuggestion) {
      reworkSuggestions.push(stacked.reworkSuggestion);
    }
  }

  if (planned) {
    if (planned.notesRequirement.trim() && !(slide.notes && slide.notes.trim().length >= 4)) {
      findings.push({
        code: 'MISSING_PLANNED_NOTES',
        severity: 'warning',
        message: '设计计划要求填写本页演讲备注，但当前备注为空',
        objectIds: [],
      });
      cap -= 8;
      reworkSuggestions.push('请按 design_plan 的 notesRequirement 补齐本页演讲者备注。');
    }
  }

  const hardScoreCap = Math.max(0, Math.min(100, cap));
  const hasBlockingError = findings.some(f => f.severity === 'error');
  return {
    passed: !hasBlockingError && hardScoreCap >= slidePassScoreThreshold,
    hardScoreCap,
    metrics: {
      elementCount: slide.elements.length,
      visibleElementCount: visible.length,
      textChars,
      graphicCount,
      dataObjectCount,
      coverageRatio,
      whitespaceRatio,
      overflowCount,
      outOfBoundsCount,
      lowContrastCount,
      stackedCardCount: stacked.count,
    },
    findings,
    ...(reworkSuggestions.length ? { reworkSuggestions } : {}),
  };
}

export function classifySlideArchetype(slide: Slide): string {
  const visible = slide.elements.filter(e => !e.hidden);
  if (!visible.length) return 'blank';
  const hasChart = visible.some(e => e.type === 'chart');
  const hasTable = visible.some(e => e.type === 'table');
  const hasImage = visible.some(e => e.type === 'image' && !e.emptyImage);
  const lineCount = visible.filter(e => e.type === 'line').length;
  const pathCount = visible.filter(e => e.type === 'path').length;
  if (hasChart && hasTable) return 'data-combo';
  if (hasChart) return 'data-chart';
  if (hasTable) return 'data-table';
  if (lineCount >= 2 || pathCount >= 3) return 'diagram-illustration';
  if (hasImage) return 'visual-media';

  const texts = visible.filter(e => e.type === 'text' && e.text.trim().length > 0);
  const maxFont = texts.reduce((m, e) => Math.max(m, e.style.fontSizePt), 0);
  if (visible.length <= 4 && maxFont >= 38) return 'hero-focal';

  const leftCols = visible.filter(e => e.geometry.x < 560 && e.geometry.width <= 620 && e.geometry.y >= 130).length;
  const rightCols = visible.filter(e => e.geometry.x >= 560 && e.geometry.width <= 640 && e.geometry.y >= 130).length;
  if (leftCols >= 1 && rightCols >= 1) return 'split-columns';
  return 'structured-narrative';
}

function layoutFingerprint(slide: Slide): string {
  const resolved = resolvedSlide(slide);
  const visible = resolved.elements
    .filter(e => !isDecorativeBackdropOrInvisibleElement(resolved, e))
    .map(e => {
      const g = resolveGeometry(resolved, e);
      return `${e.type}:${Math.round(g.x / 64)},${Math.round(g.y / 48)},${Math.round(g.width / 64)}x${Math.round(g.height / 48)}`;
    })
    .sort();
  return `${classifySlideArchetype(slide)}|${visible.join(';')}`;
}

export function evaluateDeckVisualHardCheck(deck: Deck, measure = measureFontText): DeckVisualHardCheckResult {
  const rhythmSequence = deck.slides.map(s => {
    const visible = s.elements.filter(e => !e.hidden);
    const chars = visible.reduce((sum, e) => sum + e.text.trim().length, 0);
    return {
      slideId: s.id,
      slideName: s.name,
      archetype: classifySlideArchetype(s),
      density: chars,
      background: s.background,
    };
  });

  const duplicateGroups: { archetype: string; slideIds: string[]; message: string }[] = [];
  const byFingerprint = new Map<string, Slide[]>();
  for (const slide of deck.slides) {
    const resolved = resolvedSlide(slide);
    if (resolved.elements.filter(e => !isDecorativeBackdropOrInvisibleElement(resolved, e)).length === 0) continue;
    const fp = layoutFingerprint(slide);
    const list = byFingerprint.get(fp) ?? [];
    list.push(slide);
    byFingerprint.set(fp, list);
  }
  for (const [fp, slides] of byFingerprint) {
    if (slides.length >= 3) {
      const archetype = fp.split('|')[0];
      if (['data-chart', 'data-table', 'data-combo'].includes(archetype)) {
        const dataPayloads = slides.map(s => nativeDataPayloadFingerprint(s));
        const visualFps = slides.map(s => slideVisualContentFingerprint(s));
        const isDistinctDataSeries =
          dataPayloads.every(p => p !== null) &&
          new Set(dataPayloads).size === slides.length &&
          new Set(visualFps).size === slides.length;
        if (isDistinctDataSeries) {
          continue;
        }
      }
      duplicateGroups.push({
        archetype,
        slideIds: slides.map(s => s.id),
        message: `${slides.length} 页使用了高度雷同的几何构图 (${archetype})，建议拉开版式节奏`,
      });
    }
  }

  // Also check >= 3 consecutive content slides sharing the exact same non-data archetype when deck >= 5 slides
  if (deck.slides.length >= 5) {
    let streakStart = 0;
    for (let i = 1; i <= rhythmSequence.length; i++) {
      const same =
        i < rhythmSequence.length &&
        rhythmSequence[i].archetype === rhythmSequence[streakStart].archetype &&
        !['data-chart', 'data-table', 'data-combo'].includes(rhythmSequence[streakStart].archetype);
      if (!same) {
        if (i - streakStart >= 4) {
          const slice = rhythmSequence.slice(streakStart, i);
          duplicateGroups.push({
            archetype: slice[0].archetype,
            slideIds: slice.map(x => x.slideId),
            message: `连续 ${slice.length} 页采用同一构图类型 (${slice[0].archetype})，缺少视觉节奏变换`,
          });
        }
        streakStart = i;
      }
    }
  }

  const consistencyFindings: HardCheckFinding[] = [];
  const deckDiag = diagnoseDeck(deck, { profile: 'general', measure });
  for (const issue of deckDiag.issues) {
    if (issue.kind === 'title-style') {
      consistencyFindings.push({
        code: 'TITLE_STYLE_INCONSISTENT',
        severity: 'warning',
        message: `${issue.title}：${issue.evidence}`,
        objectIds: issue.objectIds,
      });
    } else if (issue.severity === 'error') {
      consistencyFindings.push({
        code: issue.kind.toUpperCase(),
        severity: 'error',
        message: `${issue.title}：${issue.evidence}`,
        objectIds: issue.objectIds,
      });
    }
  }

  let cap = 100;
  if (duplicateGroups.length > 0) cap -= Math.min(24, duplicateGroups.length * 10);
  const errorCount = consistencyFindings.filter(f => f.severity === 'error').length;
  const warnCount = consistencyFindings.filter(f => f.severity === 'warning').length;
  cap -= Math.min(35, errorCount * 15 + warnCount * 5);

  const hardScoreCap = Math.max(0, Math.min(100, cap));
  return {
    passed: errorCount === 0 && hardScoreCap >= 70,
    hardScoreCap,
    duplicateGroups,
    rhythmSequence,
    consistencyFindings,
  };
}

export type ReferenceZoneSummary = {
  zone: 'top-header' | 'left-column' | 'right-column' | 'center-stage' | 'bottom-band';
  ratio: number;
};

export type ReferenceLayoutProfile = {
  referenceDeckId: string;
  slideCount: number;
  pageSize: { width: number; height: number };
  contentOnlyExcluded: true;
  margins: { leftPx: number; rightPx: number; topPx: number; bottomPx: number };
  whitespace: { averageRatio: number; minRatio: number; maxRatio: number };
  typographyScale: {
    headingPt: number;
    subheadingPt: number;
    bodyPt: number;
    headingToBodyRatio: number;
    dominantAlign: 'left' | 'center' | 'right';
    boldHeadingShare: number;
  };
  paletteRoles: {
    dominantBackground: string;
    primaryInk: string;
    accentColor: string;
    isDarkCanvas: boolean;
    inkContrastRatio: number;
  };
  gridAndRhythm: {
    archetypeSequence: string[];
    zoneDistribution: ReferenceZoneSummary[];
    averageElementsPerSlide: number;
    chartSlideShare: number;
    tableSlideShare: number;
    diagramSlideShare: number;
  };
  explanations: string[];
};

function median(values: number[], fallback: number): number {
  if (!values.length) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
}

function modeValue<T extends string>(items: T[], fallback: T): T {
  if (!items.length) return fallback;
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  let best = fallback;
  let bestCount = -1;
  for (const [val, count] of counts) {
    if (count > bestCount) {
      best = val;
      bestCount = count;
    }
  }
  return best;
}

function isDarkHex(hex: string): boolean {
  return contrastRatio(hex, '#FFFFFF') >= 4.5;
}

/**
 * Explainable reference deck layout extractor.
 * Extracts ONLY geometric margins, whitespace, typography size hierarchy, color role contrast,
 * and slide archetype rhythm. NEVER extracts or retains any text, title, notes, asset IDs, or data labels.
 */
export function extractReferenceLayoutProfile(deck: Deck): ReferenceLayoutProfile {
  const lefts: number[] = [];
  const rights: number[] = [];
  const tops: number[] = [];
  const bottoms: number[] = [];
  const whitespaces: number[] = [];
  const fontSizes: number[] = [];
  const headingBolds: boolean[] = [];
  const aligns: ('left' | 'center' | 'right')[] = [];
  const backgrounds: string[] = [];
  const textColors: string[] = [];
  const accentColors: string[] = [];
  const archetypes: string[] = [];
  const zoneCounts: Record<ReferenceZoneSummary['zone'], number> = {
    'top-header': 0,
    'left-column': 0,
    'right-column': 0,
    'center-stage': 0,
    'bottom-band': 0,
  };

  let totalVisibleElements = 0;
  let totalZoneHits = 0;
  let chartSlides = 0;
  let tableSlides = 0;
  let diagramSlides = 0;

  for (const slide of deck.slides) {
    backgrounds.push(slide.background.toUpperCase());
    archetypes.push(classifySlideArchetype(slide));
    const visible = slide.elements.filter(e => !e.hidden);
    totalVisibleElements += visible.length;
    if (visible.some(e => e.type === 'chart')) chartSlides++;
    if (visible.some(e => e.type === 'table')) tableSlides++;
    if (visible.filter(e => e.type === 'line' || e.type === 'path').length >= 2) diagramSlides++;

    const check = evaluateSlideHardCheck(deck, slide);
    whitespaces.push(check.metrics.whitespaceRatio);

    if (visible.length > 0) {
      let minLeft = 1280;
      let maxRight = 0;
      let minTop = 720;
      let maxBottom = 0;
      for (const el of visible) {
        const b = geometryBounds(resolveGeometry(slide, el));
        const left = b.x;
        const right = b.x + b.width;
        const top = b.y;
        const bottom = b.y + b.height;
        if (left >= 0 && right <= 1280 && b.width < 1220) {
          minLeft = Math.min(minLeft, left);
          maxRight = Math.max(maxRight, right);
        }
        if (top >= 0 && bottom <= 720 && b.height < 680) {
          minTop = Math.min(minTop, top);
          maxBottom = Math.max(maxBottom, bottom);
        }

        const cx = left + b.width / 2;
        const cy = top + b.height / 2;
        const zone: ReferenceZoneSummary['zone'] =
          cy < 155
            ? 'top-header'
            : cy > 610
              ? 'bottom-band'
              : b.width <= 620 && cx < 560
                ? 'left-column'
                : b.width <= 640 && cx >= 700
                  ? 'right-column'
                  : 'center-stage';
        zoneCounts[zone]++;
        totalZoneHits++;

        if (el.type === 'text' || el.text.trim().length > 0) {
          fontSizes.push(el.style.fontSizePt);
          aligns.push(el.style.align);
          textColors.push(el.style.color.toUpperCase());
          if (el.style.fontSizePt >= 26) headingBolds.push(Boolean(el.style.bold));
        }
        if (['rect', 'roundRect', 'ellipse', 'triangle', 'path', 'line'].includes(el.type)) {
          const fill = el.style.fill.toUpperCase();
          if (fill !== slide.background.toUpperCase() && fill !== '#FFFFFF') {
            accentColors.push(fill);
          } else if (el.style.strokeWidth > 0) {
            accentColors.push(el.style.stroke.toUpperCase());
          }
        }
      }
      if (minLeft < 600) lefts.push(Math.round(minLeft));
      if (maxRight > 680) rights.push(Math.round(1280 - maxRight));
      if (minTop < 360) tops.push(Math.round(minTop));
      if (maxBottom > 360) bottoms.push(Math.round(720 - maxBottom));
    }
  }

  const sortedFonts = [...fontSizes].sort((a, b) => b - a);
  const headingPt = sortedFonts.length ? sortedFonts[Math.floor(sortedFonts.length * 0.1)] : (deck.theme ? 34 : 36);
  const subheadingPt = sortedFonts.length ? sortedFonts[Math.floor(sortedFonts.length * 0.35)] : 22;
  const bodyPt = sortedFonts.length ? sortedFonts[Math.floor(sortedFonts.length * 0.72)] : 18;
  const headingToBodyRatio = Math.round((headingPt / Math.max(12, bodyPt)) * 100) / 100;
  const boldHeadingShare = headingBolds.length
    ? Math.round((headingBolds.filter(Boolean).length / headingBolds.length) * 100) / 100
    : 1;

  const dominantBackground = deck.theme?.colors.background.toUpperCase() ?? modeValue(backgrounds, '#FFFFFF');
  const primaryInk = deck.theme?.colors.heading.toUpperCase() ?? modeValue(textColors, isDarkHex(dominantBackground) ? '#F8FAFF' : '#17213B');
  const accentColor = deck.theme?.colors.accent.toUpperCase() ?? modeValue(accentColors, '#3B63E6');
  const isDarkCanvas = isDarkHex(dominantBackground);
  const inkContrastRatio = Math.round(contrastRatio(primaryInk, dominantBackground) * 100) / 100;

  const margins = {
    leftPx: Math.round(median(lefts, 88)),
    rightPx: Math.round(median(rights, 88)),
    topPx: Math.round(median(tops, 56)),
    bottomPx: Math.round(median(bottoms, 54)),
  };

  const avgWs = whitespaces.length
    ? Math.round((whitespaces.reduce((a, b) => a + b, 0) / whitespaces.length) * 1000) / 1000
    : 0.55;
  const minWs = whitespaces.length ? Math.min(...whitespaces) : avgWs;
  const maxWs = whitespaces.length ? Math.max(...whitespaces) : avgWs;

  const slideCount = Math.max(1, deck.slides.length);
  const zoneDistribution = (Object.keys(zoneCounts) as ReferenceZoneSummary['zone'][]).map(zone => ({
    zone,
    ratio: totalZoneHits > 0 ? Math.round((zoneCounts[zone] / totalZoneHits) * 1000) / 1000 : 0,
  }));

  const dominantAlign = modeValue(aligns, 'left');
  const avgElements = Math.round((totalVisibleElements / slideCount) * 10) / 10;

  const explanations = [
    `版心安全边距：左 ${margins.leftPx}px / 右 ${margins.rightPx}px / 上 ${margins.topPx}px / 下 ${margins.bottomPx}px，平均留白率 ${Math.round(avgWs * 100)}%。`,
    `字号层级比例：主标题约 ${headingPt}pt、副标题约 ${subheadingPt}pt、正文约 ${bodyPt}pt（标题/正文比 ${headingToBodyRatio}:1，主对齐方式 ${dominantAlign}）。`,
    `色彩对比特征：${isDarkCanvas ? '深色画布' : '浅色画布'} (${dominantBackground}) 配主文字色 (${primaryInk}，对比度 ${inkContrastRatio}:1) 与强调色 (${accentColor})。`,
    `页面构图节奏：共 ${deck.slides.length} 页，构图序列 [${archetypes.slice(0, 8).join(' → ')}${archetypes.length > 8 ? ' …' : ''}]，单页平均 ${avgElements} 个元素（仅提取几何与样式统计，不含原稿文字与图片素材）。`,
  ];

  return {
    referenceDeckId: deck.id,
    slideCount: deck.slides.length,
    pageSize: { ...deck.pageSize },
    contentOnlyExcluded: true,
    margins,
    whitespace: { averageRatio: avgWs, minRatio: minWs, maxRatio: maxWs },
    typographyScale: {
      headingPt,
      subheadingPt,
      bodyPt,
      headingToBodyRatio,
      dominantAlign,
      boldHeadingShare,
    },
    paletteRoles: {
      dominantBackground,
      primaryInk,
      accentColor,
      isDarkCanvas,
      inkContrastRatio,
    },
    gridAndRhythm: {
      archetypeSequence: archetypes,
      zoneDistribution,
      averageElementsPerSlide: avgElements,
      chartSlideShare: Math.round((chartSlides / slideCount) * 1000) / 1000,
      tableSlideShare: Math.round((tableSlides / slideCount) * 1000) / 1000,
      diagramSlideShare: Math.round((diagramSlides / slideCount) * 1000) / 1000,
    },
    explanations,
  };
}

// 5x7 pixel-matrix glyphs for unambiguous visual verification characters (no 0/O/1/I)
const GLYPHS_5X7: Record<string, string[]> = {
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['10010', '10010', '10010', '11111', '00010', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

export const verificationAlphabet = Object.keys(GLYPHS_5X7).join('');

/**
 * Render a pure vector (<path> + geometric shape, zero <text> nodes) corner verification badge
 * to inject ONLY into transient MCP visual-verification PNG renders. Never touches Deck state.
 */
export function renderVerificationBadgeSvg(
  code: string,
  shape: VerificationShape,
  canvasWidth = 1280,
): string {
  const upper = code.trim().toUpperCase();
  const cell = 3;
  const charW = 5 * cell;
  const charGap = 5;
  const codeWidth = upper.length * charW + Math.max(0, upper.length - 1) * charGap;
  const badgeW = 46 + codeWidth;
  const badgeH = 35;
  const x0 = Math.max(8, canvasWidth - badgeW - 12);
  const y0 = 10;

  const shapeCx = x0 + 18;
  const shapeCy = y0 + badgeH / 2;
  let shapeSvg = '';
  if (shape === 'circle') {
    shapeSvg = `<circle cx="${shapeCx}" cy="${shapeCy}" r="8.5" fill="#FBBF24"/>`;
  } else if (shape === 'square') {
    shapeSvg = `<rect x="${shapeCx - 8}" y="${shapeCy - 8}" width="16" height="16" fill="#34D399"/>`;
  } else if (shape === 'triangle') {
    shapeSvg = `<path d="M ${shapeCx} ${shapeCy - 9} L ${shapeCx + 9} ${shapeCy + 8} L ${shapeCx - 9} ${shapeCy + 8} Z" fill="#F87171"/>`;
  } else {
    shapeSvg = `<path d="M ${shapeCx} ${shapeCy - 9.5} L ${shapeCx + 9.5} ${shapeCy} L ${shapeCx} ${shapeCy + 9.5} L ${shapeCx - 9.5} ${shapeCy} Z" fill="#60A5FA"/>`;
  }

  const subPaths: string[] = [];
  const startX = x0 + 34;
  const startY = y0 + 7;
  for (let idx = 0; idx < upper.length; idx++) {
    const matrix = GLYPHS_5X7[upper[idx]];
    if (!matrix) continue;
    const gx = startX + idx * (charW + charGap);
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < 5; c++) {
        if (matrix[r][c] === '1') {
          const px = gx + c * cell;
          const py = startY + r * cell;
          subPaths.push(`M${px} ${py}h${cell}v${cell}h-${cell}Z`);
        }
      }
    }
  }

  return `<g opacity="0.96"><rect x="${x0}" y="${y0}" width="${badgeW}" height="${badgeH}" rx="6" fill="#0F172A" stroke="#F8FAFC" stroke-width="2"/>${shapeSvg}<path d="${subPaths.join('')}" fill="#FFFFFF"/></g>`;
}

export function injectSvgOverlay(svg: string, overlayMarkup: string): string {
  const closingIdx = svg.lastIndexOf('</svg>');
  if (closingIdx < 0) return svg;
  return `${svg.slice(0, closingIdx)}${overlayMarkup}</svg>`;
}

function remapConnector(connector: Connector, idMap: ReadonlyMap<string, string>): Connector {
  const mapEndpoint = (ep: Connector['start']): Connector['start'] =>
    'objectId' in ep
      ? { objectId: idMap.get(ep.objectId) ?? ep.objectId, anchor: ep.anchor as Anchor }
      : { x: ep.x, y: ep.y };
  return {
    ...structuredClone(connector),
    start: mapEndpoint(connector.start),
    end: mapEndpoint(connector.end),
  };
}

function remapTable(table: Table, makeId: (old: string) => string): Table {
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

function remapChart(chart: Chart, makeId: (old: string) => string): Chart {
  const copy = structuredClone(chart);
  copy.series = copy.series.map(s => {
    const { version: _v, ...rest } = s;
    return { ...rest, id: makeId(s.id) };
  });
  return copy;
}

export function cloneSlideElementsWithFreshIds(
  target: Pick<Slide, 'background' | 'themeBackground' | 'notes' | 'layout' | 'elements' | 'groups'>,
  prefix: string,
): {
  background: string;
  themeBackground?: boolean;
  notes?: string;
  layout: SlideLayout | null;
  elements: ElementInput[];
  groups: Omit<ElementGroup, 'version'>[];
} {
  let seq = 0;
  const idMap = new Map<string, string>();
  const fresh = (oldId: string) => {
    const existing = idMap.get(oldId);
    if (existing) return existing;
    const next = `${prefix}_${++seq}`;
    idMap.set(oldId, next);
    return next;
  };

  for (const el of target.elements) fresh(el.id);
  for (const grp of target.groups ?? []) fresh(grp.id);

  const elements: ElementInput[] = target.elements.map(el => {
    const { version: _v, fieldVersions: _fv, ...raw } = structuredClone(el);
    const nextId = fresh(el.id);
    return {
      ...raw,
      id: nextId,
      ...(raw.connector ? { connector: remapConnector(raw.connector, idMap) } : {}),
      ...(raw.table ? { table: remapTable(raw.table, fresh) } : {}),
      ...(raw.chart ? { chart: remapChart(raw.chart, fresh) } : {}),
    };
  });

  const groups = (target.groups ?? [])
    .map(g => ({
      id: fresh(g.id),
      name: g.name,
      objectIds: g.objectIds.map(id => idMap.get(id)).filter((id): id is string => Boolean(id)),
    }))
    .filter(g => g.objectIds.length >= 2);

  let layout: SlideLayout | null = null;
  if (target.layout) {
    const slots: Record<string, string | undefined> = {};
    for (const [role, objId] of Object.entries(target.layout.slots)) {
      if (objId && idMap.has(objId)) slots[role] = idMap.get(objId);
    }
    layout = { type: target.layout.type, slots: slots as SlideLayout['slots'] };
  }

  return {
    background: target.background,
    themeBackground: target.themeBackground,
    notes: target.notes,
    layout,
    elements,
    groups,
  };
}

/**
 * Construct safe single-slide replacement operations on `draftDeck` (unlocking retired IDs by
 * assigning fresh deterministic IDs, detaching layout & groups first, deleting unlocked elements,
 * and applying the target variant/redesign slide state).
 */
export function replaceSlideContentOps(
  draftDeck: Deck,
  slideId: string,
  targetSlide: Pick<Slide, 'background' | 'themeBackground' | 'notes' | 'layout' | 'elements' | 'groups'>,
  idPrefix: string,
): { ops: Operation[]; readSet: Dependency[]; createdElementIds: string[] } {
  const existing = draftDeck.slides.find(s => s.id === slideId);
  if (!existing) throw new Error(`Slide ${slideId} not found`);

  const ops: Operation[] = [];
  if (existing.layout) {
    ops.push({ type: 'setLayout', slideId, layout: null });
  }
  for (const grp of existing.groups ?? []) {
    if (existing.elements.filter(e => grp.objectIds.includes(e.id)).every(e => !e.locked)) {
      ops.push({ type: 'ungroupElements', slideId, groupId: grp.id });
    }
  }
  // Delete line connectors before other elements so no locked/attached connector blocks target deletion
  const lines = existing.elements.filter(e => !e.locked && e.type === 'line');
  const others = existing.elements.filter(e => !e.locked && e.type !== 'line');
  for (const line of lines) ops.push({ type: 'deleteElement', slideId, objectId: line.id });
  for (const el of others) ops.push({ type: 'deleteElement', slideId, objectId: el.id });

  const remapped = cloneSlideElementsWithFreshIds(targetSlide, idPrefix);
  if (existing.background !== remapped.background || existing.themeBackground !== remapped.themeBackground) {
    ops.push({
      type: 'setBackground',
      slideId,
      background: remapped.background,
      followTheme: remapped.themeBackground ?? null,
    });
  }
  if (remapped.notes !== undefined && (existing.notes ?? '') !== remapped.notes) {
    ops.push({ type: 'setNotes', slideId, notes: remapped.notes });
  }
  // Add non-lines first so attached connectors can reference newly created target elements
  const newNonLines = remapped.elements.filter(e => e.type !== 'line');
  const newLines = remapped.elements.filter(e => e.type === 'line');
  for (const element of [...newNonLines, ...newLines]) {
    ops.push({ type: 'addElement', slideId, element });
  }
  for (const grp of remapped.groups) {
    ops.push({
      type: 'groupElements',
      slideId,
      groupId: grp.id,
      name: grp.name,
      objectIds: grp.objectIds,
    });
  }
  if (remapped.layout) {
    ops.push({ type: 'setLayout', slideId, layout: remapped.layout });
  }

  const readSet = ops.length > 0 ? dependenciesFor(draftDeck, ops) : [];
  return {
    ops,
    readSet,
    createdElementIds: remapped.elements.map(e => e.id),
  };
}
