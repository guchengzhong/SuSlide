import { z } from 'zod';
import { cropSchema, fullCrop } from './image.ts';
import { contrastRatio } from './quality.ts';
import { layoutText, type TextFragment, type TextParagraph } from './text.ts';
import { measureFontText } from './fontMetrics.ts';
import { themedStyle, type Theme } from './theme.ts';
import type { SlideLayout } from './layouts.ts';
import {
  defaultStyle,
  DocumentError,
  elementInputSchema,
  makeElement,
  type ElementInput,
  type Geometry,
  type GroupInput,
} from './index.ts';
import { importSvgToElements, normalizeVectorElementFromWorldPaths } from './svg.ts';
import {
  buildMaskClipPath,
  buildSmoothBezierCommands,
  buildVectorScene,
  buildWorldCurveSubpathsWithArrows,
  routeAvoidingPathCommands,
  type VectorSceneSpec,
} from './vector.ts';

export const editorialCompositions = [
  'editorial-cover',
  'editorial-section',
  'thesis-bars',
  'asymmetric-figure',
  'hero-spotlight',
  'curve-architecture',
] as const;

export const editorialCompositionSchema = z.enum(editorialCompositions);
export type EditorialComposition = z.infer<typeof editorialCompositionSchema>;

export const editorialCompositionCatalog: Record<
  EditorialComposition,
  { label: string; silhouette: string; recommendedFields: string[] }
> = {
  'editorial-cover': {
    label: '留白封面',
    silhouette: '顶部细标尺 + >65% 呼吸留白 + 左下黄金分割大字主标题与底部克制署名',
    recommendedFields: ['title', 'subtitle', 'kicker', 'body', 'caption', 'source'],
  },
  'editorial-section': {
    label: '留白章节过渡',
    silhouette: '左侧大号章节锚点 + 垂直细线分割 + 右侧章节核心主张与导读要点',
    recommendedFields: ['kicker', 'title', 'subtitle', 'body', 'caption', 'source'],
  },
  'thesis-bars': {
    label: '中心观点与对齐条形证据',
    silhouette: '一侧大字号核心论断（无底卡），另一侧零基线强势对齐比较条形或原生图表',
    recommendedFields: ['title', 'subtitle', 'kicker', 'body', 'bars | chart | metrics', 'focalSide', 'caption', 'source'],
  },
  'asymmetric-figure': {
    label: '非对称科学插图与图注',
    silhouette: '窄栏结论机理批注 + 68% 宽幅科学插图（SVG/矢量场景/流程图/实景图）+ 规范图注与来源',
    recommendedFields: ['title', 'subtitle', 'kicker', 'body', 'svg | illustration | diagram | chart | assetId', 'caption', 'focalSide', 'source'],
  },
  'hero-spotlight': {
    label: '主角全幅图片与局部放大',
    silhouette: '全高大画幅主图 + 可选矢量遮罩局部放大镜与贝塞尔引线 + 留白叙事边栏',
    recommendedFields: ['title', 'subtitle', 'kicker', 'body', 'assetId', 'spotlight', 'caption', 'focalSide', 'source'],
  },
  'curve-architecture': {
    label: '自由曲线演进与分层架构',
    silhouette: '有机贝塞尔演进轨迹与悬浮里程碑，或带避让曲线连接的无框分层拓扑',
    recommendedFields: ['kicker', 'title', 'subtitle', 'steps | diagram | illustration | svg', 'body', 'caption', 'source'],
  },
};

export const editorialBarItemSchema = z.object({
  label: z.string().trim().min(1).max(80),
  value: z.number().finite().min(-1e12).max(1e12),
  displayValue: z.string().trim().min(1).max(60).optional(),
  note: z.string().trim().max(120).optional(),
  emphasis: z.boolean().optional(),
});
export type EditorialBarItem = z.infer<typeof editorialBarItemSchema>;

export const heroSpotlightSchema = z.object({
  crop: cropSchema,
  shape: z.enum(['circle', 'roundRect']).default('circle'),
  label: z.string().trim().max(120).optional(),
});
export type HeroSpotlightSpec = z.input<typeof heroSpotlightSchema>;

export type EditorialPageData = {
  title: string;
  subtitle?: string;
  kicker?: string;
  body?: string[];
  bars?: EditorialBarItem[];
  metrics?: { value: string; label: string; detail?: string }[];
  steps?: { title: string; detail?: string }[];
  diagram?: {
    kind: 'flow' | 'timeline' | 'hierarchy' | 'matrix' | 'hub';
    direction: 'horizontal' | 'vertical';
    nodes: { key?: string; label: string; detail?: string; shape?: 'roundRect' | 'rect' | 'ellipse' }[];
    edges?: { from: number | string; to: number | string; startArrow?: boolean; endArrow?: boolean; arrowStyle?: 'triangle' | 'open' }[];
  };
  chartElementBuilder?: (geometry: Geometry) => ElementInput;
  hasChart?: boolean;
  hasTable?: boolean;
  hasColumns?: boolean;
  svg?: string;
  illustration?: VectorSceneSpec;
  assetId?: string;
  imageFit?: 'cover' | 'contain';
  spotlight?: HeroSpotlightSpec;
  caption?: string;
  focalSide?: 'left' | 'right';
  source?: string;
  notes?: string;
  name?: string;
};

function throwUnsupportedEditorialField(composition: EditorialComposition, field: string, guidance: string): never {
  throw new DocumentError(
    422,
    'EDITORIAL_FIELD_UNSUPPORTED',
    `${composition} 构图不支持 ${field} 字段（${guidance}）`,
    { composition, field },
  );
}

function assertSupportedEditorialFields(composition: EditorialComposition, page: EditorialPageData) {
  if (page.hasTable) {
    throwUnsupportedEditorialField(composition, 'table', '请改用 data 版式或独立调用 table_create');
  }
  if (page.hasColumns) {
    throwUnsupportedEditorialField(composition, 'columns', '请改用 columns 或 comparison 版式');
  }

  if (composition === 'editorial-cover' || composition === 'editorial-section') {
    if (page.bars?.length) throwUnsupportedEditorialField(composition, 'bars', '条形比较请改用 thesis-bars 构图');
    if (page.metrics?.length) throwUnsupportedEditorialField(composition, 'metrics', '定量指标请改用 thesis-bars 或 metrics 版式');
    if (page.steps?.length) throwUnsupportedEditorialField(composition, 'steps', '演进步骤请改用 curve-architecture 构图');
    if (page.diagram) throwUnsupportedEditorialField(composition, 'diagram', '拓扑架构请改用 curve-architecture 或 asymmetric-figure 构图');
    if (page.hasChart) throwUnsupportedEditorialField(composition, 'chart', '原生图表请改用 thesis-bars、asymmetric-figure 或 data 版式');
    if (page.svg) throwUnsupportedEditorialField(composition, 'svg', 'SVG 插图请改用 asymmetric-figure 或 curve-architecture 构图');
    if (page.illustration) throwUnsupportedEditorialField(composition, 'illustration', '矢量场景请改用 asymmetric-figure 或 curve-architecture 构图');
    if (page.assetId) throwUnsupportedEditorialField(composition, 'assetId', '图片展示请改用 hero-spotlight 或 asymmetric-figure 构图');
    if (page.spotlight) throwUnsupportedEditorialField(composition, 'spotlight', '局部放大特写请改用 hero-spotlight 构图');
    return;
  }

  if (composition === 'thesis-bars') {
    if (page.steps?.length) throwUnsupportedEditorialField(composition, 'steps', '演进步骤请改用 curve-architecture 构图');
    if (page.diagram) throwUnsupportedEditorialField(composition, 'diagram', '流程图/架构图请改用 curve-architecture 或 asymmetric-figure 构图');
    if (page.svg) throwUnsupportedEditorialField(composition, 'svg', 'SVG 插图请改用 asymmetric-figure 构图');
    if (page.illustration) throwUnsupportedEditorialField(composition, 'illustration', '矢量场景请改用 asymmetric-figure 构图');
    if (page.assetId) throwUnsupportedEditorialField(composition, 'assetId', '图片请改用 hero-spotlight 或 asymmetric-figure 构图');
    if (page.spotlight) throwUnsupportedEditorialField(composition, 'spotlight', '局部放大特写请改用 hero-spotlight 构图');
    const evidenceSources = [Boolean(page.hasChart), Boolean(page.bars?.length), Boolean(page.metrics?.length)].filter(Boolean).length;
    if (evidenceSources > 1) {
      throwUnsupportedEditorialField(composition, 'chart/bars/metrics', '同一页 thesis-bars 仅能选择 chart、bars 或 metrics 之一，避免静默丢弃数据');
    }
    return;
  }

  if (composition === 'asymmetric-figure') {
    if (page.bars?.length) throwUnsupportedEditorialField(composition, 'bars', '条形比较请改用 thesis-bars 构图');
    if (page.metrics?.length) throwUnsupportedEditorialField(composition, 'metrics', '定量指标请改用 thesis-bars 构图');
    if (page.steps?.length) throwUnsupportedEditorialField(composition, 'steps', '演进步骤请改用 curve-architecture 构图');
    if (page.spotlight) throwUnsupportedEditorialField(composition, 'spotlight', '局部放大特写请改用 hero-spotlight 构图');
    const figureSources = [
      Boolean(page.illustration),
      Boolean(page.svg),
      Boolean(page.hasChart),
      Boolean(page.assetId),
      Boolean(page.diagram),
    ].filter(Boolean).length;
    if (figureSources > 1) {
      throwUnsupportedEditorialField(composition, 'illustration/svg/chart/assetId/diagram', '同一页 asymmetric-figure 主图区仅能指定一种视觉载体，避免静默丢弃其他图形');
    }
    return;
  }

  if (composition === 'hero-spotlight') {
    if (page.bars?.length) throwUnsupportedEditorialField(composition, 'bars', '条形比较请改用 thesis-bars 构图');
    if (page.metrics?.length) throwUnsupportedEditorialField(composition, 'metrics', '定量指标请改用 thesis-bars 构图');
    if (page.steps?.length) throwUnsupportedEditorialField(composition, 'steps', '演进步骤请改用 curve-architecture 构图');
    if (page.diagram) throwUnsupportedEditorialField(composition, 'diagram', '拓扑架构请改用 curve-architecture 构图');
    if (page.hasChart) throwUnsupportedEditorialField(composition, 'chart', '原生图表请改用 thesis-bars 或 asymmetric-figure 构图');
    if (page.svg) throwUnsupportedEditorialField(composition, 'svg', 'SVG 插图请改用 asymmetric-figure 构图');
    if (page.illustration) throwUnsupportedEditorialField(composition, 'illustration', '矢量场景请改用 asymmetric-figure 构图');
    return;
  }

  // curve-architecture
  if (page.bars?.length) throwUnsupportedEditorialField(composition, 'bars', '条形比较请改用 thesis-bars 构图');
  if (page.metrics?.length) throwUnsupportedEditorialField(composition, 'metrics', '定量指标请改用 thesis-bars 构图');
  if (page.hasChart) throwUnsupportedEditorialField(composition, 'chart', '原生图表请改用 thesis-bars 或 asymmetric-figure 构图');
  if (page.assetId) throwUnsupportedEditorialField(composition, 'assetId', '图片请改用 hero-spotlight 或 asymmetric-figure 构图');
  if (page.spotlight) throwUnsupportedEditorialField(composition, 'spotlight', '局部放大特写请改用 hero-spotlight 构图');
  const archSources = [
    Boolean(page.illustration),
    Boolean(page.svg),
    Boolean(page.diagram),
    Boolean(page.steps?.length),
  ].filter(Boolean).length;
  if (archSources > 1) {
    throwUnsupportedEditorialField(composition, 'illustration/svg/diagram/steps', '同一页 curve-architecture 仅能指定一种拓扑/步骤输入，避免静默丢弃另一字段');
  }
}

function throwEditorialOverflow(composition: EditorialComposition, title: string, reason: string): never {
  throw new DocumentError(
    422,
    'EDITORIAL_CONTENT_OVERFLOW',
    `“${title.slice(0, 36)}”在 ${composition} 高留白构图中超出容量（${reason}）。为保持原文完整且不缩至过小字号，请拆分为多页、将补充细节移入 notes 备注，或改用常规 content/columns/data 版式。`,
    {
      composition,
      title,
      reason,
      choices: ['split_pages', 'move_detail_to_notes', 'use_standard_layout'],
    },
  );
}

function readableAccentColor(theme: Theme): string {
  return contrastRatio(theme.colors.accent, theme.colors.background) >= 3.2
    ? theme.colors.accent
    : theme.colors.heading;
}

function makeHairline(
  id: string,
  name: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  opacity = 0.25,
  strokeWidth = 1,
): ElementInput {
  const width = Math.max(4, Math.hypot(x2 - x1, y2 - y1));
  return elementInputSchema.parse(
    makeElement({
      id,
      type: 'line',
      name,
      text: '',
      connector: {
        start: { x: Math.round(x1 * 100) / 100, y: Math.round(y1 * 100) / 100 },
        end: { x: Math.round(x2 * 100) / 100, y: Math.round(y2 * 100) / 100 },
        endArrow: false,
      },
      geometry: {
        x: (x1 + x2 - width) / 2,
        y: (y1 + y2) / 2 - 2,
        width,
        height: 4,
        rotation: (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI,
      },
      style: {
        ...defaultStyle,
        fill: color,
        stroke: color,
        strokeOpacity: opacity,
        strokeWidth,
        opacity: 1,
      },
    }),
  );
}

function makeAccentTick(id: string, geometry: Geometry, theme: Theme, name = '构图锚线'): ElementInput {
  const safeGeometry: Geometry = {
    ...geometry,
    width: Math.max(4, geometry.width),
    height: Math.max(4, geometry.height),
  };
  const el = makeElement({
    id,
    type: 'rect',
    name,
    text: '',
    geometry: safeGeometry,
    style: {
      ...defaultStyle,
      fill: theme.colors.accent,
      stroke: theme.colors.accent,
      strokeWidth: 0,
      opacity: 1,
      theme: { fill: 'accent', stroke: 'accent' },
    },
  });
  el.style = themedStyle(el, theme);
  return elementInputSchema.parse(el);
}

const orphanUnitHeadRegex =
  /^(?:[%‰‱°℃℉²³⁺⁻±×]|°[CF]\b|(?:[pnμmckMGT]?[BVWAHzJFsSΩmgtL]|dB|ppm|ppb|bps|fps|ops|QPS|TPS|RPS|Wh|Ah|kWh|GWh|mAh|mol|Pa|kPa|MPa|GPa|bar|atm|cal|kcal|eV|px|pt|em|rem|倍|万|亿|元|秒|分|时|天|年|次|个|台|卡|核|项|页|条|组|层)(?:$|[\s,，.。;；:：!！?？)）\]】/·]))/;

function hasOrphanNumericUnitLine(fragments: TextFragment[]): boolean {
  const lines: string[] = [];
  let currentY: number | null = null;
  for (const frag of fragments) {
    if (frag.marker) continue;
    if (currentY === null || Math.abs(frag.y - currentY) > 1.5) {
      lines.push(frag.text);
      currentY = frag.y;
    } else {
      lines[lines.length - 1] += frag.text;
    }
  }
  for (let i = 0; i < lines.length - 1; i++) {
    const prev = lines[i];
    const next = lines[i + 1].trimStart();
    if (!next) continue;
    if (/\d\s*$/.test(prev) && orphanUnitHeadRegex.test(next)) {
      return true;
    }
    if (i + 1 === lines.length - 1 && /^[%‰‱°℃℉.,，。、;；:：!！?？)）\]】”’'"]+$/.test(next.trim())) {
      return true;
    }
  }
  return false;
}

function fitEditorialText(params: {
  id: string;
  name: string;
  composition: EditorialComposition;
  pageTitle: string;
  geometry: Geometry;
  paragraphs: TextParagraph[];
  theme: Theme;
  role: 'heading' | 'text';
  baseStylePt: number;
  preferredRunPt?: number;
  minPt: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  lineHeight?: number;
  maxBottom?: number;
  shrinkWrap?: boolean;
}): ElementInput {
  const align = params.align ?? 'left';
  const valign = params.valign ?? 'top';
  const shouldShrink = params.shrinkWrap ?? (valign === 'top');
  const text = params.paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');
  const startPt = params.preferredRunPt ?? params.baseStylePt;
  const lastIdx = params.paragraphs.length - 1;

  const buildAt = (targetPt: number, geo: Geometry): ElementInput => {
    const scale = targetPt / startPt;
    const scaledParagraphs = params.paragraphs.map((p, pIdx) => {
      const cloned = structuredClone(p);
      if (pIdx === lastIdx) {
        delete cloned.spaceAfterPt;
      } else if (cloned.spaceAfterPt !== undefined) {
        cloned.spaceAfterPt = Math.max(3, Math.round(cloned.spaceAfterPt * scale));
      }
      return {
        ...cloned,
        runs: cloned.runs.map(r => {
          const baseRunPt = r.style?.fontSizePt ?? startPt;
          const nextRunPt = Math.max(params.minPt, Math.round(baseRunPt * scale));
          return {
            ...r,
            ...(targetPt !== params.baseStylePt || params.preferredRunPt !== undefined || r.style?.fontSizePt !== undefined
              ? { style: { ...r.style, fontSizePt: nextRunPt } }
              : {}),
          };
        }),
      };
    });

    const stylePt = params.baseStylePt;
    const el = makeElement({
      id: params.id,
      type: 'text',
      name: params.name,
      text,
      paragraphs: scaledParagraphs,
      geometry: geo,
      style: {
        ...defaultStyle,
        fill: params.theme.colors.background,
        fillOpacity: 0,
        stroke: params.theme.colors.background,
        strokeWidth: 0,
        color: params.role === 'heading' ? params.theme.colors.heading : params.theme.colors.text,
        fontFamily: params.role === 'heading' ? params.theme.fonts.heading : params.theme.fonts.body,
        fontSizePt: stylePt,
        bold: Boolean(params.bold),
        lineHeight: params.lineHeight ?? 1.24,
        align,
        valign,
        opacity: 1,
        theme: {
          color: params.role,
          fontFamily: params.role === 'heading' ? 'heading' : 'body',
        },
      },
    });
    el.style = themedStyle(el, params.theme);
    el.style.fillOpacity = 0;
    return elementInputSchema.parse(el);
  };

  const finalize = (candidate: ElementInput, measuredHeight: number): ElementInput => {
    if (!shouldShrink) return candidate;
    const tightH = Math.max(4, Math.ceil(measuredHeight) + 2);
    if (tightH >= candidate.geometry.height) return candidate;
    const shrunk = elementInputSchema.parse({
      ...candidate,
      geometry: { ...candidate.geometry, height: tightH },
    });
    return layoutText(shrunk, measureFontText).overflow ? candidate : shrunk;
  };

  const baseGeo = {
    ...params.geometry,
    width: Math.max(4, params.geometry.width),
    height: Math.max(4, params.geometry.height),
  };

  const tryEvaluateGeo = (pt: number, geo: Geometry): { el: ElementInput; height: number; orphan: boolean } | null => {
    const probe = buildAt(pt, geo);
    const measured = layoutText(probe, measureFontText);
    if (!measured.overflow) {
      return { el: probe, height: measured.height, orphan: hasOrphanNumericUnitLine(measured.fragments) };
    }
    if (params.maxBottom && params.maxBottom > geo.y + geo.height) {
      const allowedH = params.maxBottom - geo.y;
      const neededH = Math.max(4, Math.ceil(measured.height) + 2);
      if (neededH <= allowedH) {
        const grown = buildAt(pt, { ...geo, height: neededH });
        const grownMeasured = layoutText(grown, measureFontText);
        if (!grownMeasured.overflow) {
          return { el: grown, height: grownMeasured.height, orphan: hasOrphanNumericUnitLine(grownMeasured.fragments) };
        }
      }
    }
    return null;
  };

  let fallbackFit: { el: ElementInput; height: number } | null = null;
  const maxWidthTrim = Math.min(72, Math.floor(baseGeo.width * 0.22));

  for (let pt = startPt; pt >= params.minPt; pt--) {
    const direct = tryEvaluateGeo(pt, baseGeo);
    if (direct) {
      if (!direct.orphan) return finalize(direct.el, direct.height);
      if (!fallbackFit) fallbackFit = { el: direct.el, height: direct.height };
      for (let trim = 10; trim <= maxWidthTrim; trim += 10) {
        const nextW = baseGeo.width - trim;
        if (nextW < 40) break;
        const nextX = align === 'right' ? baseGeo.x + trim : align === 'center' ? baseGeo.x + trim / 2 : baseGeo.x;
        const adjusted = tryEvaluateGeo(pt, { ...baseGeo, x: nextX, width: nextW });
        if (adjusted && !adjusted.orphan) {
          return finalize(adjusted.el, adjusted.height);
        }
      }
    }
  }

  if (fallbackFit) return finalize(fallbackFit.el, fallbackFit.height);

  throwEditorialOverflow(params.composition, params.pageTitle, `“${params.name}”文字在 ${params.minPt}pt 下仍超出留白框`);
}

function editorialParagraphsFromLines(lines: string[], spaceAfterPt = 8): TextParagraph[] {
  const useBullets = lines.length >= 3;
  return lines.map((item, idx) => {
    const kv = /^([^：:]{1,22}[：:]\s*)(.+)$/.exec(item);
    return {
      ...(useBullets ? { list: 'bullet' as const } : {}),
      ...(idx < lines.length - 1 ? { spaceAfterPt } : {}),
      lineHeight: 1.3,
      runs: kv
        ? [{ text: kv[1], style: { bold: true } }, { text: kv[2] }]
        : [{ text: item }],
    };
  });
}

function normalizeEditorialSource(source: string): string {
  const trimmed = source.trim().replace(/[\r\n]+/g, ' ');
  if (!trimmed) return '';
  return /^(?:数据来源|资料来源|来源|出处|参考|统计口径|source)\s*[：:]/i.test(trimmed)
    ? trimmed
    : `来源：${trimmed}`;
}

function appendCaptionAndSourceBand(
  elements: ElementInput[],
  params: {
    composition: EditorialComposition;
    pageTitle: string;
    caption?: string;
    source?: string;
    x: number;
    width: number;
    upperSlot?: { x: number; y: number; width: number; maxBottom: number };
    theme: Theme;
    freshId: (prefix?: string) => string;
  },
) {
  const caption = params.caption?.trim() ?? '';
  const source = params.source ? normalizeEditorialSource(params.source) : '';
  if (!caption && !source) return;

  const buildBandBox = (text: string, hasSource: boolean, pt: 13 | 12): ElementInput => {
    const el = makeElement({
      id: params.freshId('cap'),
      type: 'text',
      name: hasSource ? '图注与来源说明' : '图注说明',
      text,
      // Placed at y=630..674 (>= 630 caption/source zone, above deck footer at y>=675).
      geometry: { x: params.x, y: 630, width: params.width, height: 44, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: params.theme.colors.background,
        fillOpacity: 0,
        stroke: params.theme.colors.background,
        strokeWidth: 0,
        color: params.theme.colors.text,
        fontFamily: params.theme.fonts.body,
        fontSizePt: pt,
        bold: false,
        lineHeight: 1.1,
        align: 'left',
        valign: 'middle',
        opacity: 0.92,
        theme: { color: 'text', fontFamily: 'body' },
      },
    });
    el.style = themedStyle(el, params.theme);
    el.style.fillOpacity = 0;
    return elementInputSchema.parse(el);
  };

  const combined = caption && source ? `${caption} · ${source}` : caption || source;
  for (const pt of [13, 12] as const) {
    const parsed = buildBandBox(combined, Boolean(source), pt);
    if (!layoutText(parsed, measureFontText).overflow) {
      elements.push(parsed);
      return;
    }
  }

  // When both caption and source are lengthy and free narrative room exists above y=630,
  // place caption in the upper narrative slot (>=18pt) and keep source in the y=630 band (>=12pt).
  if (caption && source && params.upperSlot && params.upperSlot.maxBottom - params.upperSlot.y >= 34) {
    let sourceBox: ElementInput | null = null;
    for (const pt of [13, 12] as const) {
      const candidate = buildBandBox(source, true, pt);
      if (!layoutText(candidate, measureFontText).overflow) {
        sourceBox = candidate;
        break;
      }
    }
    if (sourceBox) {
      const capEl = fitEditorialText({
        id: params.freshId('cap'),
        name: '图注说明',
        composition: params.composition,
        pageTitle: params.pageTitle,
        geometry: {
          x: params.upperSlot.x,
          y: params.upperSlot.y,
          width: params.upperSlot.width,
          height: Math.max(34, params.upperSlot.maxBottom - params.upperSlot.y),
          rotation: 0,
        },
        paragraphs: [{ lineHeight: 1.22, runs: [{ text: caption }] }],
        theme: params.theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        maxBottom: params.upperSlot.maxBottom,
      });
      elements.push(capEl, sourceBox);
      return;
    }
  }

  throwEditorialOverflow(params.composition, params.pageTitle, '底部图注或来源说明超出双行高度');
}

function deriveBarsFromMetrics(
  metrics: { value: string; label: string; detail?: string }[] | undefined,
): EditorialBarItem[] | null {
  if (!metrics || metrics.length < 2) return null;
  const parsed: EditorialBarItem[] = [];
  for (const m of metrics) {
    const match = /([+-]?\d[\d,]*(?:\.\d+)?)/.exec(m.value);
    if (!match) return null;
    const num = Number(match[1].replaceAll(',', ''));
    if (!Number.isFinite(num)) return null;
    parsed.push({
      label: m.label,
      value: num,
      displayValue: m.value,
      note: m.detail,
    });
  }
  return parsed;
}

function countVisibleChars(page: EditorialPageData): number {
  let total = [...page.title].length;
  if (page.subtitle) total += [...page.subtitle].length;
  if (page.kicker) total += [...page.kicker].length;
  if (page.caption) total += [...page.caption].length;
  for (const line of page.body ?? []) total += [...line].length;
  for (const bar of page.bars ?? []) {
    total += [...bar.label].length + [...(bar.displayValue ?? String(bar.value))].length + [...(bar.note ?? '')].length;
  }
  for (const s of page.steps ?? []) {
    total += [...s.title].length + [...(s.detail ?? '')].length;
  }
  for (const n of page.diagram?.nodes ?? []) {
    total += [...n.label].length + [...(n.detail ?? '')].length;
  }
  return total;
}

export function buildEditorialSlide(
  composition: EditorialComposition,
  page: EditorialPageData,
  options: {
    theme: Theme;
    freshId: (prefix?: string) => string;
  },
): {
  elements: ElementInput[];
  groups?: GroupInput[];
  layout?: SlideLayout;
} {
  const { theme, freshId } = options;
  assertSupportedEditorialFields(composition, page);
  const elements: ElementInput[] = [];
  const groups: GroupInput[] = [];
  const accentText = readableAccentColor(theme);
  const totalChars = countVisibleChars(page);

  if (composition === 'editorial-cover') {
    if (totalChars > 260 || (page.body?.length ?? 0) > 4) {
      throwEditorialOverflow(composition, page.title, '留白封面建议总字数不超过 260 字且附加信息不超过 4 项');
    }

    // Top ultra-thin editorial rule + subtle geometric arc in upper-right negative space
    elements.push(makeHairline(freshId('hl'), '封面顶线', 88, 76, 1192, 76, theme.colors.heading, 0.2, 1));

    const arcEl = normalizeVectorElementFromWorldPaths({
      id: freshId('arc'),
      name: '留白几何弧线',
      subpaths: [{
        fill: false,
        stroke: true,
        commands: [
          { type: 'M', x: 960, y: 112 },
          { type: 'C', x1: 1108, y1: 112, x2: 1188, y2: 192, x: 1188, y: 340 },
        ],
      }],
      fillColor: theme.colors.accent,
      fillOpacity: 0,
      strokeColor: theme.colors.accent,
      strokeOpacity: 0.22,
      strokeWidth: 1.5,
      opacity: 1,
    });
    if (arcEl) elements.push(arcEl);

    if (page.kicker) {
      elements.push(
        fitEditorialText({
          id: freshId('kk'),
          name: '眉题标签',
          composition,
          pageTitle: page.title,
          geometry: { x: 88, y: 92, width: 760, height: 36, rotation: 0 },
          paragraphs: [{ lineHeight: 1.22, runs: [{ text: page.kicker, style: { bold: true, color: accentText } }] }],
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          bold: true,
          maxBottom: 164,
        }),
      );
    }

    const hasBottomCaptionBand = Boolean(page.caption?.trim() || page.source?.trim());
    const titleStartY = hasBottomCaptionBand && page.body?.length ? 236 : 268;
    const titleId = freshId('ti');
    const titleEl = fitEditorialText({
      id: titleId,
      name: '标题',
      composition,
      pageTitle: page.title,
      geometry: { x: 88, y: titleStartY, width: 940, height: 132, rotation: 0 },
      paragraphs: [{ lineHeight: 1.15, runs: [{ text: page.title }] }],
      theme,
      role: 'heading',
      baseStylePt: 46,
      minPt: 30,
      bold: true,
      maxBottom: 424,
    });
    elements.push(titleEl);

    const afterTitleY = titleEl.geometry.y + titleEl.geometry.height + 16;
    elements.push(makeAccentTick(freshId('ac'), { x: 88, y: afterTitleY, width: 52, height: 4, rotation: 0 }, theme));

    let flowY = afterTitleY + 22;
    let subtitleId: string | undefined;
    if (page.subtitle) {
      subtitleId = freshId('sb');
      const subEl = fitEditorialText({
        id: subtitleId,
        name: '副标题',
        composition,
        pageTitle: page.title,
        geometry: { x: 88, y: flowY, width: 840, height: 72, rotation: 0 },
        paragraphs: [{ lineHeight: 1.3, runs: [{ text: page.subtitle }] }],
        theme,
        role: 'text',
        baseStylePt: 21,
        minPt: 18,
        maxBottom: hasBottomCaptionBand && page.body?.length ? 524 : 560,
      });
      elements.push(subEl);
      flowY = subEl.geometry.y + subEl.geometry.height + 18;
    }

    if (page.body?.length) {
      const bodyMaxBottom = hasBottomCaptionBand ? 622 : 656;
      const ruleY = Math.max(flowY + 6, hasBottomCaptionBand ? 548 : 576);
      if (ruleY + 46 > bodyMaxBottom) {
        throwEditorialOverflow(composition, page.title, '封面标题、副标题与署名叠加后超出留白区');
      }
      elements.push(
        makeHairline(freshId('hlb'), '署名分隔线', 88, ruleY, 1192, ruleY, theme.colors.heading, 0.14, 1),
        fitEditorialText({
          id: freshId('bd'),
          name: '封面署名信息',
          composition,
          pageTitle: page.title,
          geometry: { x: 88, y: ruleY + 12, width: 1080, height: 38, rotation: 0 },
          paragraphs: [{ lineHeight: 1.24, runs: [{ text: page.body.join('    ·    ') }] }],
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          maxBottom: bodyMaxBottom,
        }),
      );
    }

    appendCaptionAndSourceBand(elements, {
      composition,
      pageTitle: page.title,
      caption: page.caption,
      source: page.source,
      x: 88,
      width: 1104,
      theme,
      freshId,
    });

    return {
      elements,
      layout: { type: 'title', slots: { title: titleId, ...(subtitleId ? { subtitle: subtitleId } : {}) } },
    };
  }

  if (composition === 'editorial-section') {
    if (totalChars > 260 || (page.body?.length ?? 0) > 4) {
      throwEditorialOverflow(composition, page.title, '留白过渡页应聚焦章节核心主张，总字数不超过 260 字且要点不超过 4 条');
    }

    const markerText = page.kicker?.trim() || 'SECTION';
    const compactAsciiMarker = /^[A-Za-z0-9._-]{1,4}$/.test(markerText);
    elements.push(
      fitEditorialText({
        id: freshId('kk'),
        name: '章节编号',
        composition,
        pageTitle: page.title,
        geometry: { x: 88, y: 224, width: 256, height: 88, rotation: 0 },
        paragraphs: [{ align: 'right', lineHeight: 1.12, runs: [{ text: markerText, style: { bold: true, color: accentText } }] }],
        theme,
        role: 'text',
        baseStylePt: 22,
        preferredRunPt: compactAsciiMarker ? 46 : 24,
        minPt: 18,
        bold: true,
        align: 'right',
        maxBottom: 380,
      }),
      makeHairline(freshId('vd'), '过渡分割线', 376, 168, 376, 556, theme.colors.accent, 0.45, 1.5),
    );

    const hasBothSubAndBody = Boolean(page.subtitle?.trim() && page.body?.length);
    const titleStartY = hasBothSubAndBody ? 204 : 234;
    const titleId = freshId('ti');
    const titleEl = fitEditorialText({
      id: titleId,
      name: '标题',
      composition,
      pageTitle: page.title,
      geometry: { x: 424, y: titleStartY, width: 760, height: 118, rotation: 0 },
      paragraphs: [{ lineHeight: 1.18, runs: [{ text: page.title, style: { fontSizePt: 40, bold: true } }] }],
      theme,
      role: 'heading',
      baseStylePt: 34,
      preferredRunPt: 40,
      minPt: 26,
      bold: true,
      maxBottom: 380,
    });
    elements.push(titleEl);
    let rightY = titleEl.geometry.y + titleEl.geometry.height + 18;

    let subtitleId: string | undefined;
    if (page.subtitle?.trim()) {
      subtitleId = freshId('sb');
      const subEl = fitEditorialText({
        id: subtitleId,
        name: '副标题',
        composition,
        pageTitle: page.title,
        geometry: { x: 424, y: rightY, width: 736, height: 76, rotation: 0 },
        paragraphs: [{ lineHeight: 1.32, runs: [{ text: page.subtitle.trim() }] }],
        theme,
        role: 'text',
        baseStylePt: 20,
        minPt: 18,
        maxBottom: page.body?.length ? 496 : 568,
      });
      elements.push(subEl);
      rightY = subEl.geometry.y + subEl.geometry.height + 16;
    }

    if (page.body?.length) {
      const bodyEl = fitEditorialText({
        id: freshId('bd'),
        name: '章节导读要点',
        composition,
        pageTitle: page.title,
        geometry: { x: 424, y: rightY, width: 736, height: Math.max(44, 608 - rightY), rotation: 0 },
        paragraphs: editorialParagraphsFromLines(page.body, 8),
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        maxBottom: 616,
      });
      elements.push(bodyEl);
      if (!subtitleId) subtitleId = bodyEl.id;
    }

    appendCaptionAndSourceBand(elements, {
      composition,
      pageTitle: page.title,
      caption: page.caption,
      source: page.source,
      x: 88,
      width: 1104,
      theme,
      freshId,
    });

    return {
      elements,
      layout: { type: 'section', slots: { title: titleId, ...(subtitleId ? { subtitle: subtitleId } : {}) } },
    };
  }

  if (composition === 'thesis-bars') {
    if (totalChars > 440) {
      throwEditorialOverflow(composition, page.title, `当前页共 ${totalChars} 字，超过中心观点+条形证据留白上限 440 字`);
    }

    const thesisLeft = (page.focalSide ?? 'left') === 'left';
    const thesisX = thesisLeft ? 88 : 776;
    const thesisW = 416;
    const evidenceX = thesisLeft ? 560 : 88;
    const evidenceW = 632;
    const dividerX = thesisLeft ? 528 : 744;

    elements.push(makeHairline(freshId('vd'), '观点证据分隔线', dividerX, 92, dividerX, 608, theme.colors.heading, 0.14, 1));

    let curY = 88;
    if (page.kicker) {
      const kickerEl = fitEditorialText({
        id: freshId('kk'),
        name: '眉题标签',
        composition,
        pageTitle: page.title,
        geometry: { x: thesisX, y: curY, width: thesisW, height: 36, rotation: 0 },
        paragraphs: [{ lineHeight: 1.22, runs: [{ text: page.kicker, style: { bold: true, color: accentText } }] }],
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        bold: true,
        maxBottom: curY + 72,
      });
      elements.push(kickerEl);
      curY = kickerEl.geometry.y + kickerEl.geometry.height + 12;
    }

    elements.push(makeAccentTick(freshId('ac'), { x: thesisX, y: curY, width: 44, height: 4, rotation: 0 }, theme));
    curY += 18;

    const titleEl = fitEditorialText({
      id: freshId('ti'),
      name: '标题',
      composition,
      pageTitle: page.title,
      geometry: { x: thesisX, y: curY, width: thesisW, height: 156, rotation: 0 },
      paragraphs: [{ lineHeight: 1.18, runs: [{ text: page.title, style: { fontSizePt: 36, bold: true } }] }],
      theme,
      role: 'heading',
      baseStylePt: 34,
      preferredRunPt: 36,
      minPt: 24,
      bold: true,
      maxBottom: Math.min(430, curY + 260),
    });
    elements.push(titleEl);
    curY = titleEl.geometry.y + titleEl.geometry.height + 16;

    const narrativeLines = [
      ...(page.subtitle ? [page.subtitle] : []),
      ...(page.body ?? []),
    ];
    if (narrativeLines.length) {
      if (narrativeLines.length > 5) {
        throwEditorialOverflow(composition, page.title, '左侧中心观点补充论据最多 5 条');
      }
      if (curY + 36 > 618) {
        throwEditorialOverflow(composition, page.title, '左侧标题与论点说明叠加后超出留白高度');
      }
      const availH = Math.max(40, 614 - curY);
      elements.push(
        fitEditorialText({
          id: freshId('bd'),
          name: '核心论点说明',
          composition,
          pageTitle: page.title,
          geometry: { x: thesisX, y: curY, width: thesisW, height: availH, rotation: 0 },
          paragraphs: editorialParagraphsFromLines(narrativeLines, 8),
          theme,
          role: 'text',
          baseStylePt: 19,
          minPt: 18,
          maxBottom: 620,
        }),
      );
    }

    // Evidence Zone: native chart OR native aligned comparative bars
    if (page.hasChart && page.chartElementBuilder) {
      elements.push(page.chartElementBuilder({ x: evidenceX, y: 98, width: evidenceW, height: 506, rotation: 0 }));
    } else {
      const bars = page.bars?.length ? page.bars : deriveBarsFromMetrics(page.metrics);
      if (!bars || bars.length < 2) {
        throw new DocumentError(
          422,
          'MISSING_THESIS_EVIDENCE',
          'thesis-bars 构图需要提供 chart（原生图表）、bars（2-7 项对比条）或含数值的 metrics',
        );
      }
      if (bars.length > 7) {
        throwEditorialOverflow(composition, page.title, '带标签比较条最多 7 项，更多分项请改用原生 chart');
      }

      if (bars.some(b => b.value < 0)) {
        throw new DocumentError(
          422,
          'NEGATIVE_THESIS_BAR',
          'thesis-bars 零基线单向对比条不支持负值数据，请改用 chart（原生 horizontalBar / bar 图表）表达正负双向对比',
        );
      }

      const maxVal = Math.max(0, ...bars.map(b => b.value));
      const explicitEmphasis = bars.some(b => b.emphasis !== undefined);
      const peakVal = Math.max(...bars.map(b => b.value));

      const stageTopY = 94;
      const stageMaxBottomY = 618;
      const availStageH = stageMaxBottomY - stageTopY; // 524px
      const valueColW = 148;
      const barTrackW = evidenceW - valueColW - 18;
      const labelW = evidenceW - 12;
      const barH = bars.length <= 4 ? 16 : 12;
      const valBoxH = bars.length >= 7 ? 32 : 38;
      const leadValPt = bars.length >= 7 ? 21 : 24;
      const baseValPt = bars.length >= 7 ? 19 : 20;

      // First measure each bar's label height (allowing 1-3 lines dynamically)
      const measuredRows = bars.map((bar, idx) => {
        const isLead = explicitEmphasis
          ? Boolean(bar.emphasis)
          : bar.value === peakVal && idx === bars.findIndex(b => b.value === peakVal);
        const probeLabel = fitEditorialText({
          id: freshId('blb'),
          name: `比较项标签 ${idx + 1}`,
          composition,
          pageTitle: page.title,
          geometry: { x: evidenceX + 12, y: stageTopY, width: labelW, height: 34, rotation: 0 },
          paragraphs: [{
            lineHeight: 1.2,
            runs: [
              { text: bar.label, style: { bold: isLead, color: theme.colors.heading } },
              ...(bar.note ? [{ text: `   ${bar.note}`, style: { color: theme.colors.text } }] : []),
            ],
          }],
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          bold: isLead,
          maxBottom: stageTopY + 102,
        });
        const rowH = probeLabel.geometry.height + 2 + valBoxH;
        return { bar, idx, isLead, probeLabel, rowH };
      });

      const minGap = bars.length >= 6 ? 6 : 10;
      const contentH = measuredRows.reduce((s, r) => s + r.rowH, 0);
      if (contentH + minGap * (bars.length - 1) > availStageH) {
        throwEditorialOverflow(composition, page.title, '右侧比较条标签与附注总高度超出单页留白容量');
      }

      const maxGap = bars.length <= 3 ? 38 : 24;
      const rowGap = Math.min(maxGap, Math.floor((availStageH - contentH) / Math.max(1, bars.length - 1)));
      const usedTotalH = contentH + rowGap * (bars.length - 1);
      let rowY = stageTopY + Math.max(0, Math.floor((availStageH - usedTotalH) * 0.35));

      // Zero-baseline vertical tick line spanning the actual comparative bar block
      elements.push(
        makeHairline(
          freshId('ax'),
          '零基线对齐轴',
          evidenceX,
          Math.max(88, rowY - 8),
          evidenceX,
          Math.min(620, rowY + usedTotalH + 4),
          theme.colors.heading,
          0.24,
          1.2,
        ),
      );

      for (const { bar, idx, isLead, probeLabel, rowH } of measuredRows) {
        const labelEl = elementInputSchema.parse({
          ...probeLabel,
          geometry: { ...probeLabel.geometry, y: rowY },
        });
        elements.push(labelEl);

        const valY = rowY + labelEl.geometry.height + 2;
        const barCenterY = valY + valBoxH / 2;
        const barY = Math.round(barCenterY - barH / 2);

        const trackEl = makeElement({
          id: freshId('btk'),
          type: 'rect',
          name: `比较基准槽 ${idx + 1}`,
          text: '',
          geometry: { x: evidenceX + 12, y: barY, width: barTrackW, height: barH, rotation: 0 },
          style: {
            ...defaultStyle,
            fill: theme.colors.softAccent,
            fillOpacity: 0.85,
            stroke: theme.colors.softAccent,
            strokeWidth: 0,
            opacity: 1,
            theme: { fill: 'softAccent' },
          },
        });
        trackEl.style = themedStyle(trackEl, theme);
        elements.push(elementInputSchema.parse(trackEl));

        if (bar.value > 0 && maxVal > 0) {
          const exactW = (bar.value / maxVal) * barTrackW;
          if (exactW >= 4) {
            const fillEl = makeElement({
              id: freshId('bfl'),
              type: 'rect',
              name: `比较数据条 ${idx + 1}`,
              text: '',
              geometry: { x: evidenceX + 12, y: barY, width: Math.round(exactW * 100) / 100, height: barH, rotation: 0 },
              style: {
                ...defaultStyle,
                fill: isLead ? theme.colors.accent : theme.colors.text,
                fillOpacity: isLead ? 1 : 0.42,
                stroke: theme.colors.accent,
                strokeWidth: 0,
                opacity: 1,
                ...(isLead ? { theme: { fill: 'accent' } } : {}),
              },
            });
            if (isLead) fillEl.style = themedStyle(fillEl, theme);
            elements.push(elementInputSchema.parse(fillEl));
          } else {
            // Sub-4px ultra-small positive value: exact proportional vector path inside a 4px frame (zero visual exaggeration)
            const exactU = Math.max(1e-4, Math.min(1, Math.round((exactW / 4) * 1e6) / 1e6));
            const microEl = makeElement({
              id: freshId('bfl'),
              type: 'path',
              name: `比较数据条 ${idx + 1}`,
              text: '',
              path: [{
                fill: true,
                stroke: false,
                commands: [
                  { type: 'M', x: 0, y: 0 },
                  { type: 'L', x: exactU, y: 0 },
                  { type: 'L', x: exactU, y: 1 },
                  { type: 'L', x: 0, y: 1 },
                  { type: 'Z' },
                ],
              }],
              geometry: { x: evidenceX + 12, y: barY, width: 4, height: barH, rotation: 0 },
              style: {
                ...defaultStyle,
                fill: isLead ? theme.colors.accent : theme.colors.text,
                fillOpacity: isLead ? 1 : 0.42,
                stroke: theme.colors.accent,
                strokeWidth: 0,
                opacity: 1,
                ...(isLead ? { theme: { fill: 'accent' } } : {}),
              },
            });
            if (isLead) microEl.style = themedStyle(microEl, theme);
            elements.push(elementInputSchema.parse(microEl));
          }
        }

        const valStr = bar.displayValue ?? String(bar.value);
        elements.push(
          fitEditorialText({
            id: freshId('bvl'),
            name: `比较数值 ${idx + 1}`,
            composition,
            pageTitle: page.title,
            geometry: { x: evidenceX + evidenceW - valueColW, y: valY, width: valueColW, height: valBoxH, rotation: 0 },
            paragraphs: [{
              align: 'right',
              lineHeight: 1.1,
              runs: [{ text: valStr, style: { bold: true, fontSizePt: isLead ? leadValPt : baseValPt, color: isLead ? accentText : theme.colors.heading } }],
            }],
            theme,
            role: 'heading',
            baseStylePt: baseValPt,
            preferredRunPt: isLead ? leadValPt : baseValPt,
            minPt: 18,
            bold: true,
            align: 'right',
            valign: 'middle',
            maxBottom: valY + valBoxH + 8,
          }),
        );

        rowY += rowH + rowGap;
      }
    }

    appendCaptionAndSourceBand(elements, {
      composition,
      pageTitle: page.title,
      caption: page.caption,
      source: page.source,
      x: 88,
      width: 1104,
      theme,
      freshId,
    });
    return { elements };
  }

  if (composition === 'asymmetric-figure') {
    if (totalChars > 460) {
      throwEditorialOverflow(composition, page.title, `当前页共 ${totalChars} 字，非对称科学插图页建议文字不超过 460 字以留出图版空间`);
    }

    const figureRight = (page.focalSide ?? 'right') === 'right';
    const railX = figureRight ? 88 : 868;
    const railW = 324;
    const figX = figureRight ? 452 : 88;
    const figW = 740;
    const figY = 72;
    const figH = 524;

    // Narrow scientific commentary rail
    let railY = 74;
    if (page.kicker) {
      const kickerEl = fitEditorialText({
        id: freshId('kk'),
        name: '图版编号',
        composition,
        pageTitle: page.title,
        geometry: { x: railX, y: railY, width: railW, height: 36, rotation: 0 },
        paragraphs: [{ lineHeight: 1.22, runs: [{ text: page.kicker, style: { bold: true, color: accentText } }] }],
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        bold: true,
        maxBottom: railY + 72,
      });
      elements.push(kickerEl);
      railY = kickerEl.geometry.y + kickerEl.geometry.height + 12;
    }

    const titleEl = fitEditorialText({
      id: freshId('ti'),
      name: '标题',
      composition,
      pageTitle: page.title,
      geometry: { x: railX, y: railY, width: railW, height: 148, rotation: 0 },
      paragraphs: [{ lineHeight: 1.18, runs: [{ text: page.title }] }],
      theme,
      role: 'heading',
      baseStylePt: 34,
      minPt: 24,
      bold: true,
      maxBottom: Math.min(410, railY + 230),
    });
    elements.push(titleEl);
    railY = titleEl.geometry.y + titleEl.geometry.height + 14;

    elements.push(makeAccentTick(freshId('ac'), { x: railX, y: railY, width: 36, height: 4, rotation: 0 }, theme));
    railY += 18;

    const commentary = [...(page.subtitle ? [page.subtitle] : []), ...(page.body ?? [])];
    if (commentary.length) {
      if (commentary.length > 5) {
        throwEditorialOverflow(composition, page.title, '非对称插图侧栏要点最多 5 条');
      }
      if (railY + 36 > 618) {
        throwEditorialOverflow(composition, page.title, '非对称插图侧栏标题与说明叠加后超出留白高度');
      }
      elements.push(
        fitEditorialText({
          id: freshId('bd'),
          name: '机理与观察说明',
          composition,
          pageTitle: page.title,
          geometry: { x: railX, y: railY, width: railW, height: Math.max(40, 612 - railY), rotation: 0 },
          paragraphs: editorialParagraphsFromLines(commentary, 8),
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          maxBottom: 620,
        }),
      );
    }

    // Top & bottom plate hairlines framing the 68% scientific figure zone (no boxy card fill)
    elements.push(
      makeHairline(freshId('fgt'), '图版上界线', figX, figY, figX + figW, figY, theme.colors.heading, 0.18, 1),
      makeHairline(freshId('fgb'), '图版下界线', figX, figY + figH, figX + figW, figY + figH, theme.colors.heading, 0.18, 1),
    );

    const innerBox = { x: figX + 16, y: figY + 16, width: figW - 32, height: figH - 32 };
    if (page.illustration) {
      const scene = buildVectorScene(page.illustration, { box: innerBox, theme, freshId });
      elements.push(...scene.elements);
      groups.push(...scene.groups);
    } else if (page.svg) {
      const imported = importSvgToElements(page.svg, {
        targetBox: innerBox,
        freshId,
        defaultFill: theme.colors.accent,
        defaultStroke: theme.colors.heading,
      });
      elements.push(...imported.elements);
      groups.push(...imported.groups);
    } else if (page.hasChart && page.chartElementBuilder) {
      elements.push(page.chartElementBuilder({ ...innerBox, rotation: 0 }));
    } else if (page.assetId) {
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('im'),
            type: 'image',
            name: '科学插图',
            text: '',
            assetId: page.assetId,
            image: { crop: { ...fullCrop }, fit: page.imageFit ?? 'contain' },
            geometry: { ...innerBox, rotation: 0 },
          }),
        ),
      );
    } else if (page.diagram) {
      // Render clean hairline scientific node-link schematic
      const count = page.diagram.nodes.length;
      const cols = Math.min(3, count);
      const rows = Math.ceil(count / cols);
      const gapX = 48, gapY = 56;
      const nodeW = (innerBox.width - gapX * (cols - 1)) / cols;
      const nodeH = Math.min(110, (innerBox.height - gapY * (rows - 1)) / rows);
      const startY = innerBox.y + (innerBox.height - (rows * nodeH + (rows - 1) * gapY)) / 2;
      const items = page.diagram.nodes.map((n, idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        return {
          kind: 'shape' as const,
          key: n.key ?? `n_${idx}`,
          shape: n.shape ?? 'roundRect',
          x: innerBox.x + c * (nodeW + gapX),
          y: startY + r * (nodeH + gapY),
          width: nodeW,
          height: nodeH,
          rotation: 0,
          label: n.label,
          detail: n.detail,
          fill: idx === 0 ? theme.colors.softAccent : theme.colors.background,
          stroke: idx === 0 ? theme.colors.accent : theme.colors.heading,
          strokeOpacity: idx === 0 ? 1 : 0.4,
          strokeWidth: idx === 0 ? 2 : 1.2,
        };
      });
      const edges = page.diagram.edges?.length
        ? page.diagram.edges.map(e => ({
            from: { ref: typeof e.from === 'number' ? (page.diagram!.nodes[e.from]?.key ?? `n_${e.from}`) : e.from },
            to: { ref: typeof e.to === 'number' ? (page.diagram!.nodes[e.to]?.key ?? `n_${e.to}`) : e.to },
            routing: 'auto' as const,
            startArrow: Boolean(e.startArrow),
            endArrow: e.endArrow ?? true,
            arrowStyle: e.arrowStyle ?? ('triangle' as const),
            strokeWidth: 2,
          }))
        : Array.from({ length: count - 1 }, (_, i) => ({
            from: { ref: page.diagram!.nodes[i]?.key ?? `n_${i}` },
            to: { ref: page.diagram!.nodes[i + 1]?.key ?? `n_${i + 1}` },
            routing: 'auto' as const,
            startArrow: false,
            endArrow: true,
            arrowStyle: 'triangle' as const,
            strokeWidth: 2,
          }));
      const scene = buildVectorScene({ items, connections: edges }, { box: innerBox, theme, freshId });
      elements.push(...scene.elements);
    } else {
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('im'),
            type: 'image',
            name: '待填科学插图',
            text: '',
            emptyImage: true,
            image: { crop: { ...fullCrop }, fit: 'contain' },
            geometry: { ...innerBox, rotation: 0 },
          }),
        ),
      );
    }

    appendCaptionAndSourceBand(elements, {
      composition,
      pageTitle: page.title,
      caption: page.caption,
      source: page.source,
      x: 88,
      width: 1104,
      theme,
      freshId,
    });
    return { elements, ...(groups.length ? { groups } : {}) };
  }

  if (composition === 'hero-spotlight') {
    if (totalChars > 360 || (page.body?.length ?? 0) > 4) {
      throwEditorialOverflow(composition, page.title, '主角全幅图构图需保持侧栏精炼，文字不超过 360 字且要点不超过 4 条');
    }

    const imageLeft = (page.focalSide ?? 'left') === 'left';
    const heroW = 680;
    const heroX = imageLeft ? 0 : 1280 - heroW; // 0 or 600
    const panelX = imageLeft ? 760 : 56;
    const panelW = 464;
    const captionX = imageLeft ? heroW + 16 : 48; // 696 or 48 (clear of hero image and below loupe y<=618)
    const captionW = 536;

    const heroGeo: Geometry = { x: heroX, y: 0, width: heroW, height: 720, rotation: 0 };
    elements.push(
      elementInputSchema.parse(
        makeElement({
          id: freshId('im'),
          type: 'image',
          name: '全幅主角图片',
          text: '',
          ...(page.assetId ? { assetId: page.assetId } : { emptyImage: true }),
          image: { crop: { ...fullCrop }, fit: page.imageFit ?? 'cover' },
          geometry: heroGeo,
        }),
      ),
    );

    const parsedSpotlight = page.spotlight ? heroSpotlightSchema.parse(page.spotlight) : null;
    const loupeSize = 168;
    const loupeX = imageLeft ? heroW - 104 : heroX - 64;
    const loupeY = 444;

    // Optional vector-masked magnified spotlight loupe + target ring + Bezier leader
    if (parsedSpotlight) {
      const sp = parsedSpotlight;
      const srcCx = heroX + (sp.crop.x + sp.crop.width / 2) * heroW;
      const srcCy = (sp.crop.y + sp.crop.height / 2) * 720;
      const ringW = Math.max(28, Math.min(180, sp.crop.width * heroW));
      const ringH = Math.max(28, Math.min(180, sp.crop.height * 720));
      const ringX = Math.max(heroX + 8, Math.min(heroX + heroW - ringW - 8, srcCx - ringW / 2));
      const ringY = Math.max(8, Math.min(712 - ringH, srcCy - ringH / 2));

      // Target region marker on hero image
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('spt'),
            type: sp.shape === 'circle' ? 'ellipse' : 'roundRect',
            name: '局部采样框',
            text: '',
            geometry: { x: ringX, y: ringY, width: ringW, height: ringH, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: theme.colors.accent,
              fillOpacity: 0,
              stroke: theme.colors.accent,
              strokeWidth: 2.2,
              opacity: 1,
            },
          }),
        ),
      );

      // Loupe inset straddling the seam between hero image and editorial narrative rail (stays clear of panelX)
      const clipPath = buildMaskClipPath(sp.shape);

      // Halo backing ring separating loupe from hero image
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('sph'),
            type: sp.shape === 'circle' ? 'ellipse' : 'roundRect',
            name: '局部放大衬底',
            text: '',
            geometry: { x: loupeX - 6, y: loupeY - 6, width: loupeSize + 12, height: loupeSize + 12, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: theme.colors.background,
              fillOpacity: 1,
              stroke: theme.colors.background,
              strokeWidth: 0,
              opacity: 1,
            },
          }),
        ),
      );

      // Bezier leader curve from source region to loupe
      const leaderStart = {
        x: imageLeft ? ringX + ringW : ringX,
        y: ringY + ringH / 2,
      };
      const leaderEnd = {
        x: imageLeft ? loupeX : loupeX + loupeSize,
        y: loupeY + loupeSize * 0.42,
      };
      const leaderEl = normalizeVectorElementFromWorldPaths({
        id: freshId('spl'),
        name: '局部放大引线',
        subpaths: [{
          fill: false,
          stroke: true,
          commands: [
            { type: 'M', x: leaderStart.x, y: leaderStart.y },
            {
              type: 'C',
              x1: leaderStart.x + (leaderEnd.x - leaderStart.x) * 0.5,
              y1: leaderStart.y,
              x2: leaderStart.x + (leaderEnd.x - leaderStart.x) * 0.5,
              y2: leaderEnd.y,
              x: leaderEnd.x,
              y: leaderEnd.y,
            },
          ],
        }],
        fillColor: theme.colors.accent,
        fillOpacity: 0,
        strokeColor: theme.colors.accent,
        strokeOpacity: 0.9,
        strokeWidth: 2,
        opacity: 1,
      });
      if (leaderEl) elements.push(leaderEl);

      // Vector-masked magnified image
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('spi'),
            type: 'image',
            name: '局部放大特写',
            text: '',
            ...(page.assetId ? { assetId: page.assetId } : { emptyImage: true }),
            image: { crop: sp.crop, fit: 'cover', clipPath },
            geometry: { x: loupeX, y: loupeY, width: loupeSize, height: loupeSize, rotation: 0 },
          }),
        ),
      );

      // Crisp vector rim over the masked zoom image
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('spr'),
            type: 'path',
            name: '局部放大镜框',
            text: '',
            path: clipPath.map(p => ({ ...p, fill: false, stroke: true })),
            geometry: { x: loupeX, y: loupeY, width: loupeSize, height: loupeSize, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: theme.colors.accent,
              fillOpacity: 0,
              stroke: theme.colors.accent,
              strokeWidth: 2.5,
              opacity: 1,
            },
          }),
        ),
      );
    }

    // Editorial narrative side column (sized by real lineHeight with generous vertical room above spotlight label & caption)
    let textY = 56;
    if (page.kicker) {
      const kickerEl = fitEditorialText({
        id: freshId('kk'),
        name: '眉题标签',
        composition,
        pageTitle: page.title,
        geometry: { x: panelX, y: textY, width: panelW, height: 34, rotation: 0 },
        paragraphs: [{ lineHeight: 1.2, runs: [{ text: page.kicker, style: { bold: true, color: accentText } }] }],
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        bold: true,
        maxBottom: textY + 68,
      });
      elements.push(kickerEl);
      textY = kickerEl.geometry.y + kickerEl.geometry.height + 10;
    }

    elements.push(makeAccentTick(freshId('ac'), { x: panelX, y: textY, width: 40, height: 4, rotation: 0 }, theme));
    textY += 16;

    const hasSpotlightLabel = Boolean(parsedSpotlight?.label?.trim());
    const titleEl = fitEditorialText({
      id: freshId('ti'),
      name: '标题',
      composition,
      pageTitle: page.title,
      geometry: { x: panelX, y: textY, width: panelW, height: 140, rotation: 0 },
      paragraphs: [{ lineHeight: 1.18, runs: [{ text: page.title }] }],
      theme,
      role: 'heading',
      baseStylePt: 34,
      minPt: 24,
      bold: true,
      maxBottom: Math.min(hasSpotlightLabel ? 336 : 410, textY + 216),
    });
    elements.push(titleEl);
    textY = titleEl.geometry.y + titleEl.geometry.height + 14;

    const narrative = [...(page.subtitle ? [page.subtitle] : []), ...(page.body ?? [])];
    const maxNarrativeBottom = hasSpotlightLabel ? 532 : 620;
    if (narrative.length) {
      if (textY + 34 > maxNarrativeBottom) {
        throwEditorialOverflow(composition, page.title, '主角全幅图侧栏标题与叙事文字叠加后超出留白高度');
      }
      const narrativeEl = fitEditorialText({
        id: freshId('bd'),
        name: '主图叙事正文',
        composition,
        pageTitle: page.title,
        geometry: { x: panelX, y: textY, width: panelW, height: Math.max(40, maxNarrativeBottom - textY), rotation: 0 },
        paragraphs: editorialParagraphsFromLines(narrative, 6),
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        maxBottom: maxNarrativeBottom,
      });
      elements.push(narrativeEl);
      textY = narrativeEl.geometry.y + narrativeEl.geometry.height + 14;
    }

    if (parsedSpotlight?.label?.trim()) {
      const labelY = Math.max(loupeY + 36, textY);
      if (labelY + 32 > 624) {
        throwEditorialOverflow(composition, page.title, '主角全幅图侧栏叙事正文与局部放大批注叠加后挤占底部图注空间');
      }
      const spLabelEl = fitEditorialText({
        id: freshId('spn'),
        name: '局部放大批注',
        composition,
        pageTitle: page.title,
        geometry: { x: panelX, y: labelY, width: panelW, height: Math.max(36, 622 - labelY), rotation: 0 },
        paragraphs: [{ lineHeight: 1.24, runs: [{ text: parsedSpotlight.label.trim(), style: { bold: true, color: theme.colors.heading } }] }],
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        bold: true,
        maxBottom: 624,
      });
      elements.push(spLabelEl);
      textY = spLabelEl.geometry.y + spLabelEl.geometry.height + 10;
    }

    appendCaptionAndSourceBand(elements, {
      composition,
      pageTitle: page.title,
      caption: page.caption,
      source: page.source,
      x: captionX,
      width: captionW,
      upperSlot: { x: panelX, y: textY, width: panelW, maxBottom: 624 },
      theme,
      freshId,
    });
    return { elements };
  }

  // composition === 'curve-architecture'
  if (totalChars > 480) {
    throwEditorialOverflow(composition, page.title, `当前页共 ${totalChars} 字，自由曲线/架构页建议不超过 480 字以保持清晰拓扑留白`);
  }

  let headerY = 40;
  if (page.kicker) {
    const kickerEl = fitEditorialText({
      id: freshId('kk'),
      name: '眉题标签',
      composition,
      pageTitle: page.title,
      geometry: { x: 88, y: headerY, width: 1104, height: 34, rotation: 0 },
      paragraphs: [{ lineHeight: 1.2, runs: [{ text: page.kicker, style: { bold: true, color: accentText } }] }],
      theme,
      role: 'text',
      baseStylePt: 18,
      minPt: 18,
      bold: true,
      maxBottom: headerY + 64,
    });
    elements.push(kickerEl);
    headerY = kickerEl.geometry.y + kickerEl.geometry.height + 6;
  } else {
    headerY = 48;
  }

  // Clean editorial top header (single line / asymmetric left title, hairline separator instead of thick block)
  const titleEl = fitEditorialText({
    id: freshId('ti'),
    name: '标题',
    composition,
    pageTitle: page.title,
    geometry: { x: 88, y: headerY, width: 1104, height: 76, rotation: 0 },
    paragraphs: [{ lineHeight: 1.16, runs: [{ text: page.title }] }],
    theme,
    role: 'heading',
    baseStylePt: 34,
    minPt: 26,
    bold: true,
    maxBottom: headerY + 116,
  });
  elements.push(titleEl);
  let stageTop = titleEl.geometry.y + titleEl.geometry.height + 8;
  elements.push(makeHairline(freshId('hl'), '标题细线', 88, stageTop, 1192, stageTop, theme.colors.heading, 0.16, 1));
  stageTop += 14;

  if (page.subtitle) {
    const subEl = fitEditorialText({
      id: freshId('sb'),
      name: '架构导语',
      composition,
      pageTitle: page.title,
      geometry: { x: 88, y: stageTop, width: 1080, height: 34, rotation: 0 },
      paragraphs: [{ lineHeight: 1.22, runs: [{ text: page.subtitle }] }],
      theme,
      role: 'text',
      baseStylePt: 18,
      minPt: 18,
      maxBottom: stageTop + 66,
    });
    elements.push(subEl);
    stageTop = subEl.geometry.y + subEl.geometry.height + 10;
  }

  const hasBottomNote = Boolean(page.body?.length && (page.steps?.length || page.diagram || page.illustration || page.svg));
  const stageBottom = hasBottomNote ? 548 : 616;
  const stageBox = { x: 88, y: stageTop, width: 1104, height: Math.max(220, stageBottom - stageTop) };

  if (page.illustration) {
    const scene = buildVectorScene(page.illustration, { box: stageBox, theme, freshId });
    elements.push(...scene.elements);
    groups.push(...scene.groups);
  } else if (page.svg) {
    const imported = importSvgToElements(page.svg, {
      targetBox: stageBox,
      freshId,
      defaultFill: theme.colors.accent,
      defaultStroke: theme.colors.heading,
    });
    elements.push(...imported.elements);
    groups.push(...imported.groups);
  } else if (page.diagram && (page.diagram.kind === 'hierarchy' || page.diagram.kind === 'hub' || page.diagram.edges?.length)) {
    // Layered / Hierarchical Topology with smooth Bezier & obstacle-avoiding curves (zero heavy cards)
    const nodes = page.diagram.nodes;
    if (nodes.length > 9) {
      throwEditorialOverflow(composition, page.title, '分层架构节点建议不超过 9 个');
    }
    const count = nodes.length;
    const nodeGeos: Geometry[] = [];

    if (page.diagram.kind === 'hub') {
      const cx = stageBox.x + stageBox.width / 2;
      const cy = stageBox.y + stageBox.height / 2;
      const hubW = 248, hubH = 88;
      nodeGeos.push({ x: cx - hubW / 2, y: cy - hubH / 2, width: hubW, height: hubH, rotation: 0 });
      const sats = count - 1;
      const rx = stageBox.width * 0.36;
      const ry = stageBox.height * 0.34;
      const satW = 216, satH = 74;
      for (let i = 0; i < sats; i++) {
        const ang = -Math.PI / 2 + (i / sats) * Math.PI * 2;
        nodeGeos.push({
          x: cx + rx * Math.cos(ang) - satW / 2,
          y: cy + ry * Math.sin(ang) - satH / 2,
          width: satW,
          height: satH,
          rotation: 0,
        });
      }
    } else {
      // Clean 2- or 3-tier hierarchy with horizontal strata hairlines
      const rootW = 320, rootH = 78;
      nodeGeos.push({
        x: stageBox.x + (stageBox.width - rootW) / 2,
        y: stageBox.y + 8,
        width: rootW,
        height: rootH,
        rotation: 0,
      });
      const rest = count - 1;
      const tier2Count = rest <= 4 ? rest : Math.ceil(rest / 2);
      const tier3Count = rest - tier2Count;
      const placeRow = (rowCount: number, yPos: number, h: number) => {
        const gap = 28;
        const w = Math.min(280, (stageBox.width - gap * (rowCount - 1)) / rowCount);
        const totalRowW = w * rowCount + gap * (rowCount - 1);
        const startX = stageBox.x + (stageBox.width - totalRowW) / 2;
        for (let c = 0; c < rowCount; c++) {
          nodeGeos.push({ x: startX + c * (w + gap), y: yPos, width: w, height: h, rotation: 0 });
        }
      };
      if (tier3Count === 0) {
        const y2 = stageBox.y + stageBox.height - 108;
        elements.push(makeHairline(freshId('str'), '架构分层基线', stageBox.x + 24, y2 - 24, stageBox.x + stageBox.width - 24, y2 - 24, theme.colors.heading, 0.1, 1));
        placeRow(tier2Count, y2, 88);
      } else {
        const y2 = stageBox.y + Math.round(stageBox.height * 0.42);
        const y3 = stageBox.y + stageBox.height - 86;
        placeRow(tier2Count, y2, 76);
        placeRow(tier3Count, y3, 76);
      }
    }

    const keyMap = new Map<string, number>();
    nodes.forEach((n, idx) => {
      if (n.key) keyMap.set(n.key, idx);
    });

    const nodeEls: ElementInput[] = nodes.map((n, idx) => {
      const g = nodeGeos[idx];
      const isRoot = idx === 0;
      const pill = makeElement({
        id: freshId('nd'),
        type: n.shape ?? 'roundRect',
        name: `架构节点 ${idx + 1}`,
        text: '',
        geometry: g,
        style: {
          ...defaultStyle,
          fill: isRoot ? theme.colors.accent : theme.colors.background,
          fillOpacity: 1,
          stroke: isRoot ? theme.colors.accent : theme.colors.heading,
          strokeOpacity: isRoot ? 1 : 0.42,
          strokeWidth: isRoot ? 0 : 1.5,
          opacity: 1,
        },
      });
      elements.push(elementInputSchema.parse(pill));

      const titleColor = isRoot ? theme.colors.background : theme.colors.heading;
      const detailColor = isRoot ? theme.colors.background : theme.colors.text;
      const paragraphs: TextParagraph[] = n.detail
        ? [
            { align: 'center', spaceAfterPt: 2, lineHeight: 1.18, runs: [{ text: n.label, style: { bold: true, fontSizePt: 19, color: titleColor } }] },
            { align: 'center', lineHeight: 1.2, runs: [{ text: n.detail, style: { fontSizePt: 18, color: detailColor } }] },
          ]
        : [{ align: 'center', lineHeight: 1.2, runs: [{ text: n.label, style: { bold: true, fontSizePt: 19, color: titleColor } }] }];
      elements.push(
        fitEditorialText({
          id: freshId('ndt'),
          name: `节点文本 ${idx + 1}`,
          composition,
          pageTitle: page.title,
          geometry: { x: g.x + 12, y: g.y + 8, width: g.width - 24, height: g.height - 16, rotation: 0 },
          paragraphs,
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          align: 'center',
          valign: 'middle',
          maxBottom: g.y + g.height + 16,
        }),
      );
      return pill;
    });

    const resolveIdx = (ref: number | string): number => {
      if (typeof ref === 'number' && ref >= 0 && ref < count) return ref;
      const byKey = typeof ref === 'string' ? keyMap.get(ref) : undefined;
      if (byKey !== undefined) return byKey;
      const num = Number(ref);
      if (Number.isInteger(num) && num >= 0 && num < count) return num;
      throw new DocumentError(422, 'INVALID_DIAGRAM_EDGE', `找不到架构连接引用的节点: ${String(ref)}`);
    };

    const rawEdges: NonNullable<NonNullable<EditorialPageData['diagram']>['edges']> = page.diagram.edges?.length
      ? page.diagram.edges
      : Array.from({ length: count - 1 }, (_, i) => ({ from: 0, to: i + 1, endArrow: true }));

    for (const [eIdx, edge] of rawEdges.entries()) {
      const fromIdx = resolveIdx(edge.from);
      const toIdx = resolveIdx(edge.to);
      if (fromIdx === toIdx) continue;
      const fg = nodeGeos[fromIdx], tg = nodeGeos[toIdx];
      const fCx = fg.x + fg.width / 2, fCy = fg.y + fg.height / 2;
      const tCx = tg.x + tg.width / 2, tCy = tg.y + tg.height / 2;
      const vertical = Math.abs(tCy - fCy) >= Math.abs(tCx - fCx) * 0.7;
      const startAnchor = vertical ? (tCy >= fCy ? 'bottom' : 'top') : (tCx >= fCx ? 'right' : 'left');
      const endAnchor = vertical ? (tCy >= fCy ? 'top' : 'bottom') : (tCx >= fCx ? 'left' : 'right');
      const startPt = startAnchor === 'bottom' ? { x: fCx, y: fg.y + fg.height }
        : startAnchor === 'top' ? { x: fCx, y: fg.y }
          : startAnchor === 'right' ? { x: fg.x + fg.width, y: fCy }
            : { x: fg.x, y: fCy };
      const endPt = endAnchor === 'top' ? { x: tCx, y: tg.y }
        : endAnchor === 'bottom' ? { x: tCx, y: tg.y + tg.height }
          : endAnchor === 'left' ? { x: tg.x, y: tCy }
            : { x: tg.x + tg.width, y: tCy };

      const obstacles = nodeGeos.filter((_, idx) => idx !== fromIdx && idx !== toIdx);
      const routed = routeAvoidingPathCommands({
        start: startPt,
        end: endPt,
        startAnchor,
        endAnchor,
        obstacles,
        routing: 'smooth',
      });
      const subpaths = buildWorldCurveSubpathsWithArrows(routed.commands, {
        startArrow: Boolean(edge.startArrow),
        endArrow: edge.endArrow ?? true,
        arrowStyle: edge.arrowStyle ?? 'triangle',
        strokeWidth: 2,
      });
      const curveEl = normalizeVectorElementFromWorldPaths({
        id: freshId('ecn'),
        name: `曲线连接 ${eIdx + 1}`,
        subpaths,
        fillColor: theme.colors.accent,
        fillOpacity: 0.88,
        strokeColor: theme.colors.accent,
        strokeOpacity: 0.88,
        strokeWidth: 2,
        opacity: 1,
      });
      if (curveEl) elements.push(curveEl);
      void nodeEls;
    }
  } else {
    // Free Sweeping Cubic Bezier Evolution Trajectory with Alternating Floating Milestones (no card boxes!)
    const rawSteps = page.steps?.length
      ? page.steps
      : page.diagram?.nodes.length
        ? page.diagram.nodes.map(n => ({ title: n.label, detail: n.detail }))
        : (page.body ?? []).map((line, i) =>
            line.length <= 16 ? { title: line } : { title: `阶段 ${i + 1}`, detail: line },
          );

    if (rawSteps.length < 2) {
      throw new DocumentError(
        422,
        'MISSING_CURVE_STEPS',
        'curve-architecture 构图至少需要 2 个步骤/节点（steps、diagram 或至少 2 条 body），或提供自定义 illustration / svg',
      );
    }
    if (rawSteps.length > 6) {
      throwEditorialOverflow(composition, page.title, '自由曲线演进轨迹建议不超过 6 个关键节点');
    }

    const count = rawSteps.length;
    const padX = 110;
    const startX = stageBox.x + padX;
    const endX = stageBox.x + stageBox.width - padX;
    const midY = stageBox.y + stageBox.height * 0.5;
    const amp = Math.min(54, stageBox.height * 0.16);

    const waypoints = rawSteps.map((_, idx) => {
      const t = count === 1 ? 0.5 : idx / (count - 1);
      const x = startX + (endX - startX) * t;
      // Smooth rising wave trajectory
      const wave = Math.sin(t * Math.PI * 1.45 - 0.35) * amp - t * 18;
      return { x: Math.round(x), y: Math.round(midY + wave) };
    });

    const leadIn = { x: stageBox.x + 16, y: waypoints[0].y + 24 };
    const leadOut = { x: stageBox.x + stageBox.width - 16, y: waypoints.at(-1)!.y - 18 };
    const fullCurvePts = [leadIn, ...waypoints, leadOut];
    const bezierCmds = buildSmoothBezierCommands(fullCurvePts, { tension: 0.38 });

    // Subtle translucent echo curve beneath primary trajectory
    const echoCmds = bezierCmds.map(c =>
      c.type === 'Z' ? c : c.type === 'M' || c.type === 'L'
        ? { ...c, y: c.y + 8 }
        : c.type === 'Q'
          ? { ...c, y1: c.y1 + 8, y: c.y + 8 }
          : { ...c, y1: c.y1 + 8, y2: c.y2 + 8, y: c.y + 8 },
    );
    const echoEl = normalizeVectorElementFromWorldPaths({
      id: freshId('ech'),
      name: '轨迹投影曲线',
      subpaths: [{ commands: echoCmds, fill: false, stroke: true }],
      fillColor: theme.colors.accent,
      fillOpacity: 0,
      strokeColor: theme.colors.accent,
      strokeOpacity: 0.16,
      strokeWidth: 5,
      opacity: 1,
    });
    if (echoEl) elements.push(echoEl);

    const curveWithArrow = buildWorldCurveSubpathsWithArrows(bezierCmds, {
      endArrow: true,
      arrowStyle: 'triangle',
      strokeWidth: 3,
    });
    const mainCurveEl = normalizeVectorElementFromWorldPaths({
      id: freshId('crv'),
      name: '演进主曲线',
      subpaths: curveWithArrow,
      fillColor: theme.colors.accent,
      fillOpacity: 1,
      strokeColor: theme.colors.accent,
      strokeOpacity: 1,
      strokeWidth: 3,
      opacity: 1,
    });
    if (mainCurveEl) elements.push(mainCurveEl);

    const colSpan = count > 1 ? (endX - startX) / (count - 1) : 260;
    const labelW = Math.min(248, Math.max(176, Math.round(colSpan * 0.96)));

    rawSteps.forEach((step, idx) => {
      const pt = waypoints[idx];
      const placeAbove = idx % 2 === 0;
      const isFinal = idx === count - 1;

      // Waypoint halo + core dot
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('wh'),
            type: 'ellipse',
            name: `节点光环 ${idx + 1}`,
            text: '',
            geometry: { x: pt.x - 13, y: pt.y - 13, width: 26, height: 26, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: theme.colors.background,
              fillOpacity: 1,
              stroke: theme.colors.accent,
              strokeWidth: isFinal ? 3 : 2,
              opacity: 1,
            },
          }),
        ),
        elementInputSchema.parse(
          makeElement({
            id: freshId('wc'),
            type: 'ellipse',
            name: `节点核心 ${idx + 1}`,
            text: '',
            geometry: { x: pt.x - 5, y: pt.y - 5, width: 10, height: 10, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: theme.colors.accent,
              fillOpacity: 1,
              stroke: theme.colors.accent,
              strokeWidth: 0,
              opacity: 1,
            },
          }),
        ),
      );

      // Vertical hairline stem connecting waypoint to floating label
      const stemLen = 30;
      const stemEndY = placeAbove ? pt.y - 14 - stemLen : pt.y + 14 + stemLen;
      elements.push(
        makeHairline(
          freshId('st'),
          `节点引线 ${idx + 1}`,
          pt.x,
          placeAbove ? pt.y - 14 : pt.y + 14,
          pt.x,
          stemEndY,
          theme.colors.accent,
          0.55,
          1.4,
        ),
      );

      const boxX = Math.max(48, Math.min(1232 - labelW, Math.round(pt.x - labelW / 2)));
      const availAbove = Math.max(76, stemEndY - 6 - stageBox.y);
      const availBelow = Math.max(76, stageBottom - (stemEndY + 6));
      const boxH = Math.min(124, placeAbove ? availAbove : availBelow);
      const boxY = placeAbove ? stemEndY - 6 - boxH : stemEndY + 6;

      const stepParagraphs: TextParagraph[] = [
        {
          align: 'center',
          spaceAfterPt: step.detail ? 4 : 0,
          lineHeight: 1.2,
          runs: [
            { text: `0${idx + 1}  `, style: { bold: true, fontSizePt: 18, color: accentText } },
            { text: step.title, style: { bold: true, fontSizePt: 19, color: theme.colors.heading } },
          ],
        },
        ...(step.detail
          ? [{ align: 'center' as const, lineHeight: 1.26, runs: [{ text: step.detail, style: { fontSizePt: 18, color: theme.colors.text } }] }]
          : []),
      ];

      elements.push(
        fitEditorialText({
          id: freshId('ms'),
          name: `演进节点 ${idx + 1}`,
          composition,
          pageTitle: page.title,
          geometry: { x: boxX, y: boxY, width: labelW, height: boxH, rotation: 0 },
          paragraphs: stepParagraphs,
          theme,
          role: 'text',
          baseStylePt: 18,
          minPt: 18,
          align: 'center',
          valign: placeAbove ? 'bottom' : 'top',
          maxBottom: placeAbove ? stemEndY - 2 : stageBottom + 4,
        }),
      );
    });
  }

  if (hasBottomNote && page.body) {
    elements.push(
      makeHairline(freshId('bnl'), '补充说明分隔线', 88, 554, 1192, 554, theme.colors.heading, 0.12, 1),
      fitEditorialText({
        id: freshId('bd'),
        name: '架构补充说明',
        composition,
        pageTitle: page.title,
        geometry: { x: 88, y: 562, width: 1104, height: 62, rotation: 0 },
        paragraphs: [{ lineHeight: 1.22, runs: [{ text: page.body.join('   ·   ') }] }],
        theme,
        role: 'text',
        baseStylePt: 18,
        minPt: 18,
        maxBottom: 626,
      }),
    );
  }

  appendCaptionAndSourceBand(elements, {
    composition,
    pageTitle: page.title,
    caption: page.caption,
    source: page.source,
    x: 88,
    width: 1104,
    theme,
    freshId,
  });
  return { elements, ...(groups.length ? { groups } : {}) };
}
