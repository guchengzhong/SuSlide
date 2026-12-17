import { z } from 'zod';
import type { Deck, Element, Slide } from './index.ts';
import { geometryBounds, type Bounds } from './geometry.ts';
import { resolveGeometry, resolvedSlide } from './connectors.ts';
import { contrastRatio } from './quality.ts';
import {
  classifySlideArchetype,
  type DesignMode,
  type DesignPlanContent,
  type PlannedSlideSpec,
} from './visual-design.ts';

export const slideRhythmSchema = z.enum(['focus', 'information', 'whitespace']);
export type SlideRhythm = z.infer<typeof slideRhythmSchema>;

export const slideRhythmLabels: Record<SlideRhythm, string> = {
  focus: '焦点',
  information: '信息',
  whitespace: '留白',
};

export const slideCompositionTypeSchema = z.enum([
  'cover-hero',
  'section-opener',
  'focal-statement',
  'asymmetric-split',
  'diagram-flow',
  'data-evidence',
  'comparison-matrix',
  'editorial-narrative',
  'closing-anchor',
]);
export type SlideCompositionType = z.infer<typeof slideCompositionTypeSchema>;

export const slideCompositionTypeLabels: Record<SlideCompositionType, string> = {
  'cover-hero': '封面主视觉',
  'section-opener': '章节留白过渡',
  'focal-statement': '核心命题焦点',
  'asymmetric-split': '非对称主次分栏',
  'diagram-flow': '机理与流程拓扑',
  'data-evidence': '数据图表实证',
  'comparison-matrix': '对照矩阵分析',
  'editorial-narrative': '编辑级图文叙事',
  'closing-anchor': '收束结论留白',
};

export const designSpecDomainSchema = z.enum(['research', 'data-report', 'editorial']);
export type DesignSpecDomain = z.infer<typeof designSpecDomainSchema>;

export const designSpecDomainLabels: Record<DesignSpecDomain, string> = {
  research: '科研与学术报告',
  'data-report': '数据与指标汇报',
  editorial: '专业叙事演示',
};

export const designSpecFindingCodeSchema = z.enum([
  'ADJACENT_ISOMORPHIC_LAYOUT',
  'CONSECUTIVE_CARD_LAYOUTS',
  'STYLE_PALETTE_DRIFT',
  'STYLE_TYPOGRAPHY_DRIFT',
  'RHYTHM_DENSITY_MISMATCH',
]);
export type DesignSpecFindingCode = z.infer<typeof designSpecFindingCodeSchema>;

export type DesignSpecFinding = {
  code: DesignSpecFindingCode;
  severity: 'warning';
  slideIds: string[];
  planIndices: number[];
  objectIds: string[];
  title: string;
  message: string;
  suggestion: string;
};

export type SlideDesignSpec = {
  planIndex: number;
  slideId?: string;
  title: string;
  rhythm: SlideRhythm;
  rhythmSource: 'explicit' | 'inferred';
  compositionType: SlideCompositionType;
  compositionSource: 'explicit' | 'inferred';
  primaryMessage: string;
  visualRole: string;
  targetWhitespace: { min: number; max: number };
  targetTextChars: { min: number; max: number };
};

export type DeckDesignSpec = {
  specVersion: 'v0.6';
  domainProfile: DesignSpecDomain;
  isSingleSlide: boolean;
  palette: {
    name: string;
    background: string;
    heading: string;
    text: string;
    accent: string;
    softAccent: string;
    isDarkCanvas: boolean;
    minHeadingContrast: number;
    minBodyContrast: number;
  };
  typography: {
    headingFont: string;
    bodyFont: string;
    coverTitlePt: number;
    slideTitlePt: number;
    bodyPt: number;
    minHeadingToBodyRatio: number;
  };
  rhythmSummary: {
    sequence: SlideRhythm[];
    counts: Record<SlideRhythm, number>;
    maxConsecutiveHomogeneous: number;
    pacingNote: string;
  };
  slides: SlideDesignSpec[];
};

export type SlideSpecCheckResult = {
  planIndex: number;
  slideId: string;
  drafted: boolean;
  plannedRhythm: SlideRhythm;
  actualRhythm: SlideRhythm | 'blank';
  plannedCompositionType: SlideCompositionType;
  actualArchetype: string;
  whitespaceRatio: number;
  targetWhitespace: { min: number; max: number };
  whitespaceDelta: number;
  textChars: number;
  cardCount: number;
  findings: DesignSpecFinding[];
};

export type DeckSpecEvaluation = {
  slideChecks: SlideSpecCheckResult[];
  findings: DesignSpecFinding[];
  suggestions: string[];
};

export type SlideLayoutSkeleton = {
  visibleCount: number;
  whitespaceRatio: number;
  textChars: number;
  isCoverLike: boolean;
  isFullBleedVisual: boolean;
  primaryDataKind: 'chart' | 'table' | 'diagram' | 'vector-graphic' | 'image' | 'cards' | 'typography' | 'blank';
  focalZone: 'left' | 'right' | 'center' | 'top' | 'bottom' | 'balanced';
  headerBox: Bounds | null;
  focalBox: Bounds | null;
  headingMaxPt: number;
  headingAlign: 'left' | 'center' | 'right';
  leftAreaShare: number;
  rightAreaShare: number;
  topAreaShare: number;
  bottomAreaShare: number;
  gridOccupancy: number[];
  cardBoxes: Bounds[];
  cardElementIds: string[];
};

export type VariantSkeletonComparison = {
  slideId: string;
  variantIds: string[];
  status: 'distinct' | 'similar_skeleton';
  maxSkeletonSimilarity: number;
  colorOnlySwap: boolean;
  sameFocalZone: boolean;
  whitespaceSpread: number;
  summary: string;
  dimensionDiffs: {
    focalPosition: string;
    titleHierarchy: string;
    whitespaceAndDensity: string;
    visualSemantics: string;
  };
  suggestions: string[];
};

const RESEARCH_CUE_TOKENS: readonly RegExp[] = [
  /科研|学术|论文|课题|答辩/i,
  /实验|消融|\b(?:ablation|experiment)\b/i,
  /机理|机制|通路|\b(?:mechanism|pathway)\b/i,
  /假设|定理|推论|\b(?:hypothesis|theorem)\b/i,
  /对照组|显著性|p\s*[<≤]\s*0\.0\d|\b(?:control\s*group|p-value)\b/i,
  /算法|模型训练|收敛|梯度|\b(?:algorithm|methodology)\b/i,
  /文献|期刊|引用/i,
];
const RESEARCH_GOAL_GENRE_RE = /科研报告|学术报告|研究报告|论文答辩|课题汇报|实验报告|\b(?:research\s+report|academic)\b/i;

const DATA_REPORT_CUE_TOKENS: readonly RegExp[] = [
  /数据汇报|财报|财务|业绩|经营/i,
  /季度|年度|月度|Q[1-4]|H[12]|\b(?:quarterly|annual)\b/i,
  /营收|收入|利润|毛利|净利|现金流|预算|成本|GMV|ROI|\b(?:revenue|profit|margin)\b/i,
  /同比|环比|增长率|增速|\b(?:yoy|qoq|cagr)\b/i,
  /转化率|留存|客单价|漏斗|份额|销量/i,
  /指标|看板|报表|台账|\b(?:kpi|metrics|dashboard)\b/i,
];
const DATA_REPORT_GOAL_GENRE_RE =
  /数据汇报|财报|财务汇报|经营汇报|经营复盘|业绩汇报|指标汇报|季度汇报|年度汇报|\b(?:financial\s+report|business\s+review|data\s+report)\b/i;

const COVER_CUE_RE = /封面|扉页|开场|主标题页|首页|\b(?:cover|opening|title\s*slide)\b/i;
const SECTION_CUE_RE = /章节|目录|过渡页|篇章|分节|议程|\b(?:agenda|section|divider)\b/i;
const CLOSING_CUE_RE = /致谢|总结收束|结束页|问答|Q\s*&\s*A|下一步行动|结语|\b(?:closing|thank\s*you|next\s*steps)\b/i;
const DATA_CUE_RE =
  /图表|柱状|条形|折线|饼图|组合图|表格|明细表|定量|实验数据|消融结果|统计指标|趋势图|分布图|\b(?:chart|table|plot|benchmark|dataset)\b/i;
const COMPARISON_CUE_RE = /对比|对照|矩阵|优劣|前后|双栏比较|A\s*\/\s*B|vs\.?|\b(?:comparison|matrix|versus)\b/i;
const DIAGRAM_CUE_RE =
  /架构|流程图|拓扑|机理|链路|时序|闭环|层级图|模块关系|路径图|\b(?:architecture|diagram|pipeline|topology|workflow)\b/i;
const FOCAL_CUE_RE = /核心结论|核心主张|金句|关键洞察|痛点焦点|主视觉舞台|焦点|\b(?:hero|spotlight|key\s*takeaway|thesis)\b/i;
const WHITESPACE_CUE_RE = /极简|留白|呼吸感|单句|开篇立意|\b(?:minimal|whitespace)\b/i;

function countTokenMatches(text: string, tokens: readonly RegExp[]): number {
  if (!text) return 0;
  let hits = 0;
  for (const re of tokens) {
    if (re.test(text)) hits++;
  }
  return hits;
}

function inferDomainProfile(plan: DesignPlanContent): DesignSpecDomain {
  const goalText = plan.goal || '';
  const titlesText = plan.slides.map(s => s.title).join(' ');
  const narrativeText = [plan.storyline, ...plan.slides.map(s => s.intent)].join(' ');
  const contextText = [plan.audience, ...plan.slides.map(s => `${s.composition} ${s.evidence}`)].join(' ');

  const goalResearch =
    countTokenMatches(goalText, RESEARCH_CUE_TOKENS) * 4 + (RESEARCH_GOAL_GENRE_RE.test(goalText) ? 3 : 0);
  const goalData =
    countTokenMatches(goalText, DATA_REPORT_CUE_TOKENS) * 4 + (DATA_REPORT_GOAL_GENRE_RE.test(goalText) ? 3 : 0);

  const researchScore =
    goalResearch +
    countTokenMatches(titlesText, RESEARCH_CUE_TOKENS) * 1.8 +
    countTokenMatches(narrativeText, RESEARCH_CUE_TOKENS) * 1.0 +
    countTokenMatches(contextText, RESEARCH_CUE_TOKENS) * 0.5;

  const dataScore =
    goalData +
    countTokenMatches(titlesText, DATA_REPORT_CUE_TOKENS) * 1.8 +
    countTokenMatches(narrativeText, DATA_REPORT_CUE_TOKENS) * 1.0 +
    countTokenMatches(contextText, DATA_REPORT_CUE_TOKENS) * 0.5;

  // Primary report objective (`plan.goal`) takes precedence when mixed domain cues appear in secondary fields
  if (goalData >= 4 && goalData > goalResearch && dataScore * 1.25 >= researchScore) {
    return 'data-report';
  }
  if (goalResearch >= 4 && goalResearch > goalData && researchScore * 1.25 >= dataScore) {
    return 'research';
  }
  if (researchScore < 1.8 && dataScore < 1.8) {
    return 'editorial';
  }
  if (dataScore > researchScore) return 'data-report';
  if (researchScore > dataScore) return 'research';
  return goalData >= goalResearch && goalData > 0 ? 'data-report' : researchScore > 0 ? 'research' : 'editorial';
}

function targetBandsForRhythm(
  rhythm: SlideRhythm,
  compositionType: SlideCompositionType,
): {
  targetWhitespace: { min: number; max: number };
  targetTextChars: { min: number; max: number };
} {
  if (rhythm === 'whitespace') {
    return {
      targetWhitespace:
        compositionType === 'cover-hero' || compositionType === 'section-opener' || compositionType === 'closing-anchor'
          ? { min: 0.46, max: 0.9 }
          : { min: 0.48, max: 0.86 },
      targetTextChars: { min: 4, max: 160 },
    };
  }
  if (rhythm === 'information') {
    return {
      targetWhitespace: { min: 0.22, max: 0.66 },
      targetTextChars: { min: 20, max: 560 },
    };
  }
  return {
    targetWhitespace: { min: 0.34, max: 0.78 },
    targetTextChars: { min: 10, max: 280 },
  };
}

function inferSlideCompositionAndRhythm(
  planned: PlannedSlideSpec,
  idx: number,
  total: number,
  slideLayoutType?: string | null,
): {
  rhythm: SlideRhythm;
  compositionType: SlideCompositionType;
} {
  const selectedCand = planned.candidates.find(c => c.id === planned.selectedCandidateId) ?? planned.candidates[0];
  const text = `${planned.title} ${planned.intent} ${planned.composition} ${planned.evidence} ${planned.assets.join(' ')} ${selectedCand?.composition ?? ''}`;
  const focalType = selectedCand?.focalType;

  let compositionType: SlideCompositionType;
  if (planned.compositionType) {
    compositionType = planned.compositionType;
  } else if (
    slideLayoutType === 'title' ||
    (idx === 0 && (total > 1 || COVER_CUE_RE.test(text) || focalType === 'hero' || focalType === 'minimal'))
  ) {
    compositionType = 'cover-hero';
  } else if (slideLayoutType === 'closing' || (total >= 3 && idx === total - 1 && CLOSING_CUE_RE.test(text))) {
    compositionType = 'closing-anchor';
  } else if (slideLayoutType === 'section' || slideLayoutType === 'agenda' || SECTION_CUE_RE.test(text)) {
    compositionType = 'section-opener';
  } else if (
    slideLayoutType === 'data' ||
    planned.stageFocus === 'data_chart' ||
    focalType === 'chart' ||
    focalType === 'table' ||
    DATA_CUE_RE.test(text)
  ) {
    compositionType = COMPARISON_CUE_RE.test(text) && focalType === 'table' ? 'comparison-matrix' : 'data-evidence';
  } else if (focalType === 'diagram' || DIAGRAM_CUE_RE.test(text)) {
    compositionType = 'diagram-flow';
  } else if (COMPARISON_CUE_RE.test(text) || slideLayoutType === 'columns') {
    compositionType = 'comparison-matrix';
  } else if (focalType === 'hero' || focalType === 'minimal' || FOCAL_CUE_RE.test(text)) {
    compositionType = 'focal-statement';
  } else if (focalType === 'split' || focalType === 'visual' || /左右|65:35|双栏|分栏|主次/.test(text)) {
    compositionType = 'asymmetric-split';
  } else {
    compositionType = 'editorial-narrative';
  }

  let rhythm: SlideRhythm;
  if (planned.rhythm) {
    rhythm = planned.rhythm;
  } else if (
    compositionType === 'cover-hero' ||
    compositionType === 'section-opener' ||
    compositionType === 'closing-anchor' ||
    focalType === 'minimal' ||
    WHITESPACE_CUE_RE.test(text)
  ) {
    rhythm = 'whitespace';
  } else if (compositionType === 'data-evidence' || compositionType === 'comparison-matrix') {
    rhythm = 'information';
  } else if (compositionType === 'diagram-flow' || compositionType === 'focal-statement' || planned.keySlide) {
    rhythm = 'focus';
  } else {
    rhythm = idx % 2 === 1 ? 'focus' : 'information';
  }

  return { rhythm, compositionType };
}

function defaultVisualRoleFor(
  planned: PlannedSlideSpec,
  compositionType: SlideCompositionType,
  domain: DesignSpecDomain,
): string {
  if (planned.visualRole?.trim()) return planned.visualRole.trim();
  switch (compositionType) {
    case 'cover-hero':
      return '大字号主标题锚定第一视觉焦点，辅以克制图形舞台与留白建立专业基调';
    case 'section-opener':
      return '高留白篇章锚点与编号导引，承上启下切换叙事节奏';
    case 'focal-statement':
      return '单一核心命题大字号聚光呈现，弱化次要装饰框';
    case 'diagram-flow':
      return domain === 'research'
        ? '原生连接关系图/矢量拓扑阐明研究机理、算法流程或模块因果链路'
        : '结构化流程/架构拓扑呈现系统层级与关键路径';
    case 'data-evidence':
      return domain === 'research'
        ? '定量实验图表或对照组数据表承载实证结果，突出结论标题与真实口径'
        : '原生趋势/对比图表承载核心指标证据，标题直接点明数据结论';
    case 'comparison-matrix':
      return '结构化对照维度对比（推荐原生表格或非对称主次对比，避免均分堆叠方卡）';
    case 'asymmetric-split':
      return '65:35 非对称主视觉舞台配精炼论点层级，拉开主次面积对比';
    case 'closing-anchor':
      return '高留白总结核心行动建议或研究展望，收束整稿视觉节奏';
    default:
      return '编辑级标题结论 + 精炼论据与视觉锚点协同';
  }
}

/**
 * Synthesize a machine-readable Deck Design Specification from `design_plan` and optional `Deck` state.
 * Preserves all explicit per-slide fields and automatically arranges diversified rhythm & compositions
 * across multi-page decks without forcing single-page tasks into extra turns.
 */
export function buildDeckDesignSpec(
  plan: DesignPlanContent,
  deck?: Deck,
  _options?: { designMode?: DesignMode },
): DeckDesignSpec {
  const domainProfile = inferDomainProfile(plan);
  const total = plan.slides.length;
  const isSingleSlide = total === 1;

  const paletteBg = (plan.palette.background || deck?.theme?.colors.background || '#FFFFFF').toUpperCase();
  const paletteHeading = (plan.palette.heading || deck?.theme?.colors.heading || '#0F172A').toUpperCase();
  const paletteText = (plan.palette.text || deck?.theme?.colors.text || '#334155').toUpperCase();
  const paletteAccent = (plan.palette.accent || deck?.theme?.colors.accent || '#2563EB').toUpperCase();
  const paletteSoft = (plan.palette.softAccent || deck?.theme?.colors.softAccent || '#DBEAFE').toUpperCase();
  const isDarkCanvas = contrastRatio(paletteBg, '#FFFFFF') >= 4.5;

  const headingFont = plan.typography.headingFont.trim() || deck?.theme?.fonts.heading || 'Noto Sans SC';
  const bodyFont = plan.typography.bodyFont.trim() || deck?.theme?.fonts.body || 'Noto Sans SC';
  const slideTitlePt = plan.typography.slideTitlePt;
  const bodyPt = plan.typography.bodyPt;
  const minHeadingToBodyRatio = Math.max(1.25, Math.round((slideTitlePt / Math.max(12, bodyPt)) * 0.82 * 100) / 100);

  const rawSlides: SlideDesignSpec[] = plan.slides.map((planned, idx) => {
    const deckSlide =
      (planned.slideId ? deck?.slides.find(s => s.id === planned.slideId) : undefined) ?? deck?.slides[idx];
    const inferred = inferSlideCompositionAndRhythm(planned, idx, total, deckSlide?.layout?.type ?? null);
    const bands = targetBandsForRhythm(inferred.rhythm, inferred.compositionType);
    const primaryMessage = (planned.primaryMessage?.trim() || `${planned.title}：${planned.intent}`).slice(0, 220);
    const visualRole = defaultVisualRoleFor(planned, inferred.compositionType, domainProfile);

    return {
      planIndex: idx,
      ...(planned.slideId ?? deckSlide?.id ? { slideId: planned.slideId ?? deckSlide?.id } : {}),
      title: planned.title,
      rhythm: inferred.rhythm,
      rhythmSource: planned.rhythm ? 'explicit' : 'inferred',
      compositionType: inferred.compositionType,
      compositionSource: planned.compositionType ? 'explicit' : 'inferred',
      primaryMessage,
      visualRole,
      targetWhitespace: bands.targetWhitespace,
      targetTextChars: bands.targetTextChars,
    };
  });

  // Gentle anti-monotony diversification ONLY for inferred generic body runs (>= 3 pages),
  // never overriding explicit user/agent `rhythm` or `compositionType` or deliberate data/diagram choices.
  if (total >= 3) {
    const fallbackAlternation: { rhythm: SlideRhythm; comp: SlideCompositionType }[] = [
      { rhythm: 'focus', comp: 'asymmetric-split' },
      { rhythm: 'information', comp: 'editorial-narrative' },
      { rhythm: 'focus', comp: 'focal-statement' },
    ];
    for (let i = 1; i < rawSlides.length; i++) {
      const prev = rawSlides[i - 1];
      const curr = rawSlides[i];
      const isGenericInferred =
        curr.rhythmSource === 'inferred' &&
        curr.compositionSource === 'inferred' &&
        (curr.compositionType === 'editorial-narrative' || curr.compositionType === 'asymmetric-split');
      if (isGenericInferred && curr.compositionType === prev.compositionType && curr.rhythm === prev.rhythm) {
        const pick = fallbackAlternation[i % fallbackAlternation.length];
        const nextComp =
          pick.comp === prev.compositionType ? fallbackAlternation[(i + 1) % fallbackAlternation.length].comp : pick.comp;
        const nextRhythm: SlideRhythm =
          prev.rhythm === 'focus' ? 'information' : prev.rhythm === 'information' ? 'focus' : pick.rhythm;
        const bands = targetBandsForRhythm(nextRhythm, nextComp);
        curr.rhythm = nextRhythm;
        curr.compositionType = nextComp;
        curr.visualRole = defaultVisualRoleFor(plan.slides[i], nextComp, domainProfile);
        curr.targetWhitespace = bands.targetWhitespace;
        curr.targetTextChars = bands.targetTextChars;
      }
    }
  }

  const counts: Record<SlideRhythm, number> = { focus: 0, information: 0, whitespace: 0 };
  for (const s of rawSlides) counts[s.rhythm]++;
  const sequence = rawSlides.map(s => s.rhythm);

  const pacingNote = isSingleSlide
    ? `单页${slideRhythmLabels[rawSlides[0].rhythm]}规范（${slideCompositionTypeLabels[rawSlides[0].compositionType]}，目标留白 ${Math.round(rawSlides[0].targetWhitespace.min * 100)}%–${Math.round(rawSlides[0].targetWhitespace.max * 100)}%）`
    : `${designSpecDomainLabels[domainProfile]}节奏：焦点 ${counts.focus} 页 / 信息 ${counts.information} 页 / 留白 ${counts.whitespace} 页；相邻正文页避免同构骨架与连续方卡网格。`;

  return {
    specVersion: 'v0.6',
    domainProfile,
    isSingleSlide,
    palette: {
      name: plan.palette.name,
      background: paletteBg,
      heading: paletteHeading,
      text: paletteText,
      accent: paletteAccent,
      softAccent: paletteSoft,
      isDarkCanvas,
      minHeadingContrast: 4.5,
      minBodyContrast: 4.5,
    },
    typography: {
      headingFont,
      bodyFont,
      coverTitlePt: plan.typography.coverTitlePt,
      slideTitlePt,
      bodyPt,
      minHeadingToBodyRatio,
    },
    rhythmSummary: {
      sequence,
      counts,
      maxConsecutiveHomogeneous: 2,
      pacingNote,
    },
    slides: rawSlides,
  };
}

type Rgb = { r: number; g: number; b: number };

function parseHexRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const v = m[1];
  return {
    r: parseInt(v.slice(0, 2), 16),
    g: parseInt(v.slice(2, 4), 16),
    b: parseInt(v.slice(4, 6), 16),
  };
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function rgbDistance(a: Rgb, b: Rgb): number {
  const rmean = (a.r + b.r) / 2;
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt((2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db);
}

function rgbSaturation(c: Rgb): number {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  return max === 0 ? 0 : (max - min) / max;
}

function classifyFontCategory(family: string): 'serif' | 'mono' | 'decorative' | 'sans' {
  const lower = family.trim().toLowerCase().replace(/['"]/g, '');
  if (/mono|consolas|courier|menlo|fira\s*code|jetbrains/.test(lower)) return 'mono';
  if (/comic|brush|papyrus|fantasy|cursive|hand/.test(lower)) return 'decorative';
  if (/(?:^|\s)serif|georgia|times|garamond|palatino|宋体|明体|思源宋|noto\s*serif|source\s*han\s*serif|楷/.test(lower)) {
    return 'serif';
  }
  return 'sans';
}

function normalizeFontToken(family: string): string {
  return family.trim().toLowerCase().replace(/['"\s_-]+/g, '');
}

function boxIoU(a: Bounds | null, b: Bounds | null): number {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function unionBounds(boxes: Bounds[]): Bounds | null {
  if (!boxes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 1e-9 || nb <= 1e-9) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function isDecorativeBackdropOrInvisibleElement(resolved: Slide, el: Element): boolean {
  if (el.hidden || el.style.opacity <= 0.02) return true;
  if (el.type === 'text' && !el.text.trim()) return true;
  if (el.type === 'line') {
    return el.style.strokeWidth <= 0 || (el.style.strokeOpacity ?? 1) <= 0.02;
  }

  const box = geometryBounds(resolveGeometry(resolved, el));
  const clippedW = Math.max(0, Math.min(1280, box.x + box.width) - Math.max(0, box.x));
  const clippedH = Math.max(0, Math.min(720, box.y + box.height) - Math.max(0, box.y));
  const clippedArea = clippedW * clippedH;
  if (clippedArea <= 0) return true;

  const slideBgUpper = resolved.background.toUpperCase();
  if (el.type === 'image' && el.emptyImage) {
    const fillVis = (el.style.fillOpacity ?? 1) > 0.02 && el.style.fill.toUpperCase() !== slideBgUpper;
    const strokeVis = el.style.strokeWidth > 0 && (el.style.strokeOpacity ?? 1) > 0.02;
    return !fillVis && !strokeVis;
  }

  if (
    (el.type === 'rect' || el.type === 'roundRect' || el.type === 'ellipse' || el.type === 'triangle' || el.type === 'path') &&
    !el.text.trim()
  ) {
    const fillVis = (el.style.fillOpacity ?? 1) > 0.02 && el.style.fill.toUpperCase() !== slideBgUpper;
    const strokeVis =
      el.style.strokeWidth > 0 &&
      (el.style.strokeOpacity ?? 1) > 0.02 &&
      el.style.stroke.toUpperCase() !== slideBgUpper;
    if (!fillVis && !strokeVis) return true;
    if ((el.type === 'rect' || el.type === 'roundRect') && clippedArea >= 1280 * 720 * 0.78) {
      return true;
    }
  }
  return false;
}

export function nativeDataPayloadFingerprint(slide: Slide): string | null {
  const resolved = resolvedSlide(slide);
  const charts: unknown[] = [];
  const tables: unknown[] = [];
  for (const el of resolved.elements) {
    if (el.hidden || el.style.opacity <= 0.02) continue;
    if (el.chart) {
      charts.push({
        kind: el.chart.options.kind,
        title: (el.chart.options.title ?? '').trim(),
        categories: el.chart.categories.map(c => c.trim()),
        series: el.chart.series.map(s => ({
          name: s.name.trim(),
          plotKind: s.plotKind ?? null,
          values: s.values,
        })),
      });
    }
    if (el.table) {
      tables.push(el.table.rows.map(r => r.cells.map(c => c.text.trim())));
    }
  }
  if (!charts.length && !tables.length) return null;
  return JSON.stringify({ charts, tables });
}

/**
 * Extract geometric layout skeleton of a slide:
 * - Excludes invisible elements and full-canvas decorative backdrop rectangles upfront
 * - Coarse 32x18 whitespace measurement + 4x3 spatial zone occupancy vector
 * - Header bounding box, primary focal visual/data bounding box, left/right/top/bottom area balance
 * - Card container detection & primary semantic visual carrier classification
 */
export function extractSlideLayoutSkeleton(slide: Slide): SlideLayoutSkeleton {
  const resolved = resolvedSlide(slide);
  const visible = resolved.elements.filter(e => !isDecorativeBackdropOrInvisibleElement(resolved, e));
  if (visible.length === 0) {
    return {
      visibleCount: 0,
      whitespaceRatio: 1,
      textChars: 0,
      isCoverLike: false,
      isFullBleedVisual: false,
      primaryDataKind: 'blank',
      focalZone: 'balanced',
      headerBox: null,
      focalBox: null,
      headingMaxPt: 0,
      headingAlign: 'left',
      leftAreaShare: 0,
      rightAreaShare: 0,
      topAreaShare: 0,
      bottomAreaShare: 0,
      gridOccupancy: new Array(12).fill(0),
      cardBoxes: [],
      cardElementIds: [],
    };
  }

  const fineCols = 32;
  const fineRows = 18;
  const fineCellW = 1280 / fineCols;
  const fineCellH = 720 / fineRows;
  const fineOccupied = new Uint8Array(fineCols * fineRows);

  const skelCols = 4;
  const skelRows = 3;
  const skelCellW = 1280 / skelCols;
  const skelCellH = 720 / skelRows;
  const gridOccupancy = new Array<number>(skelCols * skelRows).fill(0);

  let textChars = 0;
  let headingMaxPt = 0;
  let headingAlign: 'left' | 'center' | 'right' = 'left';
  const headerBoxes: Bounds[] = [];
  const focalCandidates: { el: Element; box: Bounds; weight: number }[] = [];
  const cardBoxes: Bounds[] = [];
  const cardElementIds: string[] = [];

  let leftArea = 0;
  let rightArea = 0;
  let topArea = 0;
  let bottomArea = 0;
  let maxSingleVisualShare = 0;

  let hasChart = false;
  let hasTable = false;
  let hasRealImage = false;
  let lineCount = 0;
  let vectorPrimitiveCount = 0;

  const slideBgUpper = resolved.background.toUpperCase();

  for (const el of visible) {
    const box = geometryBounds(resolveGeometry(resolved, el));
    const clippedX0 = Math.max(0, box.x);
    const clippedY0 = Math.max(0, box.y);
    const clippedX1 = Math.min(1280, box.x + box.width);
    const clippedY1 = Math.min(720, box.y + box.height);
    const clippedW = Math.max(0, clippedX1 - clippedX0);
    const clippedH = Math.max(0, clippedY1 - clippedY0);
    const area = clippedW * clippedH;

    if (el.text) textChars += el.text.trim().length;
    if (el.table) {
      hasTable = true;
      for (const r of el.table.rows) for (const c of r.cells) textChars += c.text.trim().length;
    }
    if (el.chart) hasChart = true;
    if (el.type === 'image' && !el.emptyImage) hasRealImage = true;
    if (el.type === 'line') lineCount++;
    if (el.type === 'ellipse' || el.type === 'triangle' || el.type === 'path' || el.type === 'line') {
      vectorPrimitiveCount++;
    }

    if (
      (el.type === 'image' && !el.emptyImage) ||
      el.type === 'chart' ||
      el.type === 'path' ||
      ((el.type === 'rect' || el.type === 'roundRect' || el.type === 'ellipse') && !el.text.trim())
    ) {
      maxSingleVisualShare = Math.max(maxSingleVisualShare, area / (1280 * 720));
    }

    const c0 = Math.max(0, Math.floor(clippedX0 / fineCellW));
    const c1 = Math.min(fineCols - 1, Math.floor(Math.max(0, clippedX1 - 0.01) / fineCellW));
    const r0 = Math.max(0, Math.floor(clippedY0 / fineCellH));
    const r1 = Math.min(fineRows - 1, Math.floor(Math.max(0, clippedY1 - 0.01) / fineCellH));
    if (clippedW > 0 && clippedH > 0) {
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) fineOccupied[r * fineCols + c] = 1;
      }
    }

    if (area > 0) {
      for (let sr = 0; sr < skelRows; sr++) {
        const sy0 = sr * skelCellH;
        const sy1 = sy0 + skelCellH;
        const oy = Math.max(0, Math.min(clippedY1, sy1) - Math.max(clippedY0, sy0));
        if (oy <= 0) continue;
        for (let sc = 0; sc < skelCols; sc++) {
          const sx0 = sc * skelCellW;
          const sx1 = sx0 + skelCellW;
          const ox = Math.max(0, Math.min(clippedX1, sx1) - Math.max(clippedX0, sx0));
          if (ox > 0) {
            gridOccupancy[sr * skelCols + sc] += (ox * oy) / (skelCellW * skelCellH);
          }
        }
      }

      const leftW = Math.max(0, Math.min(clippedX1, 640) - clippedX0);
      const rightW = Math.max(0, clippedX1 - Math.max(clippedX0, 640));
      leftArea += leftW * clippedH;
      rightArea += rightW * clippedH;

      const topH = Math.max(0, Math.min(clippedY1, 360) - clippedY0);
      const bottomH = Math.max(0, clippedY1 - Math.max(clippedY0, 360));
      topArea += clippedW * topH;
      bottomArea += clippedW * bottomH;
    }

    const isTextLike = el.type === 'text' || el.text.trim().length > 0;
    if (isTextLike && el.style.fontSizePt >= headingMaxPt) {
      headingMaxPt = el.style.fontSizePt;
      headingAlign = el.style.align;
    }
    if (isTextLike && (el.style.fontSizePt >= 24 || (box.y < 150 && el.style.fontSizePt >= 20))) {
      headerBoxes.push(box);
    }

    const fillUpper = el.style.fill.toUpperCase();
    const fillOpacity = el.style.fillOpacity ?? 1;
    const hasVisibleBoxSurface =
      (fillOpacity > 0.12 && fillUpper !== slideBgUpper) || (el.style.strokeWidth >= 1 && (el.style.strokeOpacity ?? 1) > 0.2);
    if (
      (el.type === 'rect' || el.type === 'roundRect') &&
      box.width >= 135 &&
      box.width <= 1140 &&
      box.height >= 52 &&
      box.height <= 560 &&
      el.style.opacity > 0.15 &&
      hasVisibleBoxSurface
    ) {
      cardBoxes.push(box);
      cardElementIds.push(el.id);
    }

    const isNonHeaderVisual =
      el.type === 'chart' ||
      el.type === 'table' ||
      (el.type === 'image' && !el.emptyImage) ||
      el.type === 'path' ||
      el.type === 'ellipse' ||
      el.type === 'triangle' ||
      el.type === 'line' ||
      ((el.type === 'rect' || el.type === 'roundRect') && area >= 18_000);
    if (isNonHeaderVisual) {
      const typeMultiplier =
        el.type === 'chart' || el.type === 'table' || (el.type === 'image' && !el.emptyImage)
          ? 2.2
          : el.type === 'path' || el.type === 'ellipse' || el.type === 'triangle'
            ? 1.6
            : 1.0;
      focalCandidates.push({ el, box, weight: Math.max(2400, area) * typeMultiplier });
    }
  }

  const coveredCells = fineOccupied.reduce((s, v) => s + v, 0);
  const whitespaceRatio = Math.round((1 - coveredCells / (fineCols * fineRows)) * 1000) / 1000;

  const headerBox = headerBoxes.length ? unionBounds(headerBoxes.slice(0, 2)) : null;

  let focalBox: Bounds | null = null;
  if (focalCandidates.length > 0) {
    const sorted = [...focalCandidates].sort((a, b) => b.weight - a.weight);
    const top = sorted[0];
    // Cluster nearby visual primitives (such as `graphic` orbit/flow/network elements) into a unified focal stage box
    const cluster = [top.box];
    const topCx = top.box.x + top.box.width / 2;
    const topCy = top.box.y + top.box.height / 2;
    for (let i = 1; i < sorted.length; i++) {
      const b = sorted[i].box;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      if (Math.hypot(cx - topCx, cy - topCy) <= 290) {
        cluster.push(b);
      }
    }
    focalBox = unionBounds(cluster);
  }

  const totalLR = Math.max(1, leftArea + rightArea);
  const totalTB = Math.max(1, topArea + bottomArea);
  const leftAreaShare = Math.round((leftArea / totalLR) * 1000) / 1000;
  const rightAreaShare = Math.round((rightArea / totalLR) * 1000) / 1000;
  const topAreaShare = Math.round((topArea / totalTB) * 1000) / 1000;
  const bottomAreaShare = Math.round((bottomArea / totalTB) * 1000) / 1000;

  let focalZone: SlideLayoutSkeleton['focalZone'] = 'balanced';
  if (focalBox) {
    const fcx = focalBox.x + focalBox.width / 2;
    const fcy = focalBox.y + focalBox.height / 2;
    if (focalBox.width <= 760 && fcx < 540) focalZone = 'left';
    else if (focalBox.width <= 760 && fcx > 740) focalZone = 'right';
    else if (focalBox.height <= 420 && fcy < 290) focalZone = 'top';
    else if (focalBox.width >= 780 && fcy >= 340) focalZone = 'bottom';
    else focalZone = 'center';
  } else if (leftAreaShare >= 0.66) {
    focalZone = 'left';
  } else if (rightAreaShare >= 0.66) {
    focalZone = 'right';
  }

  const primaryDataKind: SlideLayoutSkeleton['primaryDataKind'] = hasChart
    ? 'chart'
    : hasTable
      ? 'table'
      : lineCount >= 2 && (cardBoxes.length >= 2 || vectorPrimitiveCount >= 3)
        ? 'diagram'
        : vectorPrimitiveCount >= 2 && cardBoxes.length <= 1
          ? 'vector-graphic'
          : hasRealImage
            ? 'image'
            : cardBoxes.length >= 2
              ? 'cards'
              : 'typography';

  const layoutType = resolved.layout?.type;
  const isCoverLike =
    layoutType === 'title' ||
    layoutType === 'section' ||
    layoutType === 'closing' ||
    (!hasChart && !hasTable && cardBoxes.length <= 1 && headingMaxPt >= 36 && textChars <= 135 && whitespaceRatio >= 0.44);

  const isFullBleedVisual =
    maxSingleVisualShare >= 0.56 ||
    (hasRealImage && focalBox !== null && focalBox.width * focalBox.height >= 1280 * 720 * 0.55);

  return {
    visibleCount: visible.length,
    whitespaceRatio,
    textChars,
    isCoverLike,
    isFullBleedVisual,
    primaryDataKind,
    focalZone,
    headerBox,
    focalBox,
    headingMaxPt,
    headingAlign,
    leftAreaShare,
    rightAreaShare,
    topAreaShare,
    bottomAreaShare,
    gridOccupancy: gridOccupancy.map(v => Math.round(Math.min(1.5, v) * 1000) / 1000),
    cardBoxes,
    cardElementIds,
  };
}

export function computeSkeletonSimilarity(a: SlideLayoutSkeleton, b: SlideLayoutSkeleton): number {
  if (a.visibleCount === 0 || b.visibleCount === 0) return 0;
  const gridSim = cosineSimilarity(a.gridOccupancy, b.gridOccupancy);
  const lrSim = 1 - Math.min(1, Math.abs(a.leftAreaShare - b.leftAreaShare) * 1.6);
  const tbSim = 1 - Math.min(1, Math.abs(a.topAreaShare - b.topAreaShare) * 1.6);

  let focalSim: number;
  if (a.focalBox && b.focalBox) {
    const iou = boxIoU(a.focalBox, b.focalBox);
    const acx = a.focalBox.x + a.focalBox.width / 2;
    const acy = a.focalBox.y + a.focalBox.height / 2;
    const bcx = b.focalBox.x + b.focalBox.width / 2;
    const bcy = b.focalBox.y + b.focalBox.height / 2;
    const centerDistNorm = Math.min(1, Math.hypot(acx - bcx, acy - bcy) / 620);
    focalSim = iou * 0.55 + (1 - centerDistNorm) * 0.45;
  } else if (!a.focalBox && !b.focalBox) {
    focalSim = 0.85;
  } else {
    focalSim = 0.2;
  }

  let headerSim = 0.5;
  if (a.headerBox && b.headerBox) {
    const hcyDiff = Math.min(1, Math.abs(a.headerBox.y - b.headerBox.y) / 260);
    const hcxDiff = Math.min(1, Math.abs(a.headerBox.x - b.headerBox.x) / 480);
    const alignBonus = a.headingAlign === b.headingAlign ? 0.2 : 0;
    headerSim = (1 - hcyDiff) * 0.45 + (1 - hcxDiff) * 0.35 + alignBonus;
  }

  const wsSim = 1 - Math.min(1, Math.abs(a.whitespaceRatio - b.whitespaceRatio) * 2.2);
  const score = gridSim * 0.38 + focalSim * 0.26 + lrSim * 0.12 + tbSim * 0.08 + headerSim * 0.1 + wsSim * 0.06;
  return Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
}

function classifyActualRhythm(skel: SlideLayoutSkeleton): SlideRhythm | 'blank' {
  if (skel.visibleCount === 0) return 'blank';
  if (skel.whitespaceRatio >= 0.56 && skel.textChars <= 150 && skel.primaryDataKind !== 'chart' && skel.primaryDataKind !== 'table') {
    return 'whitespace';
  }
  if (
    skel.primaryDataKind === 'chart' ||
    skel.primaryDataKind === 'table' ||
    skel.textChars >= 210 ||
    skel.cardBoxes.length >= 3 ||
    skel.whitespaceRatio < 0.38
  ) {
    return 'information';
  }
  return 'focus';
}

function buildPaletteReferenceColors(spec: DeckDesignSpec): Rgb[] {
  const rawHexes = [
    spec.palette.background,
    spec.palette.heading,
    spec.palette.text,
    spec.palette.accent,
    spec.palette.softAccent,
  ];
  const parsed = rawHexes.map(parseHexRgb).filter((c): c is Rgb => Boolean(c));
  const bg = parseHexRgb(spec.palette.background);
  const accent = parseHexRgb(spec.palette.accent);
  const soft = parseHexRgb(spec.palette.softAccent);
  if (bg && accent) {
    parsed.push(mixRgb(bg, accent, 0.2));
    parsed.push(mixRgb(bg, accent, 0.45));
    parsed.push(mixRgb(bg, accent, 0.72));
  }
  if (bg && soft) {
    parsed.push(mixRgb(bg, soft, 0.5));
  }
  return parsed;
}

/**
 * Evaluate a single slide's actual geometric & style fidelity against the resolved `DeckDesignSpec`.
 * Returns non-blocking advisory warnings with concrete fix suggestions.
 */
export function evaluateSlideDesignSpec(
  slide: Slide,
  spec: DeckDesignSpec,
  slideSpec: SlideDesignSpec | undefined,
): { check: SlideSpecCheckResult; skeleton: SlideLayoutSkeleton } {
  const skel = extractSlideLayoutSkeleton(slide);
  const effectiveSlideSpec: SlideDesignSpec = slideSpec ?? {
    planIndex: 0,
    slideId: slide.id,
    title: slide.name,
    rhythm: 'focus',
    rhythmSource: 'inferred',
    compositionType: 'editorial-narrative',
    compositionSource: 'inferred',
    primaryMessage: slide.name,
    visualRole: '清晰焦点与层级',
    targetWhitespace: { min: 0.3, max: 0.8 },
    targetTextChars: { min: 10, max: 320 },
  };
  const planIndex = effectiveSlideSpec.planIndex;
  const actualRhythm = classifyActualRhythm(skel);
  const actualArchetype = classifySlideArchetype(slide);

  if (skel.visibleCount === 0) {
    return {
      skeleton: skel,
      check: {
        planIndex,
        slideId: slide.id,
        drafted: false,
        plannedRhythm: effectiveSlideSpec.rhythm,
        actualRhythm: 'blank',
        plannedCompositionType: effectiveSlideSpec.compositionType,
        actualArchetype,
        whitespaceRatio: 1,
        targetWhitespace: effectiveSlideSpec.targetWhitespace,
        whitespaceDelta: 0,
        textChars: 0,
        cardCount: 0,
        findings: [],
      },
    };
  }

  const findings: DesignSpecFinding[] = [];
  const resolved = resolvedSlide(slide);
  const visible = resolved.elements.filter(e => !e.hidden);

  // 1. Palette drift check (perceptual RGB distance on chromatic surfaces/headings, ignoring neutral tints)
  const refColors = buildPaletteReferenceColors(spec);
  const driftedColorIds: string[] = [];
  const driftedHexes = new Set<string>();

  const slideBgRgb = parseHexRgb(resolved.background);
  const isSpecialInvertedOpener =
    skel.isCoverLike ||
    effectiveSlideSpec.compositionType === 'cover-hero' ||
    effectiveSlideSpec.compositionType === 'section-opener' ||
    effectiveSlideSpec.compositionType === 'closing-anchor';
  if (slideBgRgb && !isSpecialInvertedOpener && refColors.length > 0) {
    const minBgDist = Math.min(...refColors.map(rc => rgbDistance(slideBgRgb, rc)));
    if (minBgDist > 185 && rgbSaturation(slideBgRgb) > 0.2) {
      driftedHexes.add(resolved.background.toUpperCase());
    }
  }

  for (const el of visible) {
    const b = geometryBounds(resolveGeometry(resolved, el));
    const area = b.width * b.height;
    const candidateHexes: string[] = [];
    if (el.type === 'text' || el.text.trim().length > 0) {
      candidateHexes.push(el.style.color.toUpperCase());
    }
    if (
      ['rect', 'roundRect', 'ellipse', 'triangle', 'path'].includes(el.type) &&
      (el.style.fillOpacity ?? 1) > 0.2 &&
      el.style.opacity > 0.2 &&
      area >= 4800
    ) {
      candidateHexes.push(el.style.fill.toUpperCase());
    }
    for (const hex of candidateHexes) {
      const rgb = parseHexRgb(hex);
      if (!rgb || rgbSaturation(rgb) <= 0.22 || refColors.length === 0) continue;
      const minDist = Math.min(...refColors.map(rc => rgbDistance(rgb, rc)));
      if (minDist > 175) {
        driftedColorIds.push(el.id);
        driftedHexes.add(hex);
        break;
      }
    }
  }

  if (driftedHexes.size > 0 && (driftedColorIds.length >= 1 || !isSpecialInvertedOpener)) {
    const uniqueIds = [...new Set(driftedColorIds)];
    findings.push({
      code: 'STYLE_PALETTE_DRIFT',
      severity: 'warning',
      slideIds: [slide.id],
      planIndices: [planIndex],
      objectIds: uniqueIds,
      title: '配色偏离整稿设计规范',
      message: `第 ${planIndex + 1} 页使用了偏离整稿色板「${spec.palette.name}」的高饱和杂色 (${[...driftedHexes].slice(0, 3).join('、')})`,
      suggestion: `请将突兀色块与强调文字收敛至规范主色 ${spec.palette.accent}、辅色 ${spec.palette.softAccent}、标题色 ${spec.palette.heading} 与底色 ${spec.palette.background}。`,
    });
  }

  // 2. Typography family & scale hierarchy drift check
  const textEls = visible.filter(e => e.type === 'text' || e.text.trim().length > 0);
  if (textEls.length > 0) {
    const allowedCategories = new Set([
      classifyFontCategory(spec.typography.headingFont),
      classifyFontCategory(spec.typography.bodyFont),
    ]);
    const allowedTokens = new Set([
      normalizeFontToken(spec.typography.headingFont),
      normalizeFontToken(spec.typography.bodyFont),
    ]);
    const mismatchedFontIds: string[] = [];
    const observedFamilies = new Set<string>();
    const fontPts: number[] = [];

    for (const el of textEls) {
      const fam = el.style.fontFamily.trim();
      observedFamilies.add(normalizeFontToken(fam));
      fontPts.push(el.style.fontSizePt);
      const cat = classifyFontCategory(fam);
      const tok = normalizeFontToken(fam);
      if (!allowedTokens.has(tok) && !allowedCategories.has(cat)) {
        mismatchedFontIds.push(el.id);
      }
    }

    const sortedPts = [...fontPts].sort((a, b) => b - a);
    const maxPt = sortedPts[0] ?? 0;
    const bodyMedianPt = sortedPts[Math.min(sortedPts.length - 1, Math.floor(sortedPts.length * 0.65))] ?? maxPt;
    const flatHierarchy =
      !skel.isCoverLike &&
      textEls.length >= 2 &&
      (maxPt < bodyMedianPt * 1.18 || maxPt < Math.max(20, spec.typography.slideTitlePt - 10));

    if (mismatchedFontIds.length > 0 || observedFamilies.size >= 4 || flatHierarchy) {
      const reasons: string[] = [];
      if (mismatchedFontIds.length > 0 || observedFamilies.size >= 4) {
        reasons.push(`字体族混杂或偏离规范 (${spec.typography.headingFont} / ${spec.typography.bodyFont})`);
      }
      if (flatHierarchy) {
        reasons.push(`主标题 (${maxPt}pt) 与正文 (${bodyMedianPt}pt) 字号层级拉不开差距`);
      }
      findings.push({
        code: 'STYLE_TYPOGRAPHY_DRIFT',
        severity: 'warning',
        slideIds: [slide.id],
        planIndices: [planIndex],
        objectIds: mismatchedFontIds.length > 0 ? mismatchedFontIds : textEls.slice(0, 2).map(e => e.id),
        title: '字体或字号层级偏离规范',
        message: `第 ${planIndex + 1} 页${reasons.join('，')}`,
        suggestion: `请统一使用规范标题字体「${spec.typography.headingFont}」（建议约 ${skel.isCoverLike ? spec.typography.coverTitlePt : spec.typography.slideTitlePt}pt 加粗）与正文字体「${spec.typography.bodyFont}」（约 ${spec.typography.bodyPt}pt），保持标题/正文比 >= ${spec.typography.minHeadingToBodyRatio}:1。`,
      });
    }
  }

  // 3. Content density & whitespace vs planned rhythm check (exempting covers, full-bleed visuals, and clean data charts/tables)
  const { min: minWs, max: maxWs } = effectiveSlideSpec.targetWhitespace;
  const whitespaceDelta =
    skel.whitespaceRatio < minWs
      ? Math.round((skel.whitespaceRatio - minWs) * 1000) / 1000
      : skel.whitespaceRatio > maxWs
        ? Math.round((skel.whitespaceRatio - maxWs) * 1000) / 1000
        : 0;

  const isOvercrowdedForPlannedRhythm =
    (effectiveSlideSpec.rhythm === 'whitespace' || effectiveSlideSpec.rhythm === 'focus') &&
    !skel.isFullBleedVisual &&
    skel.whitespaceRatio < minWs - 0.08 &&
    (skel.textChars > effectiveSlideSpec.targetTextChars.max || skel.cardBoxes.length >= 3);

  const hasStructuredEvidence =
    skel.primaryDataKind === 'chart' ||
    skel.primaryDataKind === 'table' ||
    skel.primaryDataKind === 'diagram' ||
    skel.isFullBleedVisual;

  const isTooSparseForInformationSlide =
    effectiveSlideSpec.rhythm === 'information' &&
    !skel.isCoverLike &&
    !hasStructuredEvidence &&
    skel.whitespaceRatio > Math.min(0.88, maxWs + 0.16) &&
    skel.textChars < Math.max(24, effectiveSlideSpec.targetTextChars.min);

  if (isOvercrowdedForPlannedRhythm) {
    findings.push({
      code: 'RHYTHM_DENSITY_MISMATCH',
      severity: 'warning',
      slideIds: [slide.id],
      planIndices: [planIndex],
      objectIds: skel.cardElementIds.slice(0, 4),
      title: '内容密度高于计划节奏',
      message: `第 ${planIndex + 1} 页计划为「${slideRhythmLabels[effectiveSlideSpec.rhythm]}」节奏（目标留白 ${Math.round(minWs * 100)}%–${Math.round(maxWs * 100)}%），但实际留白仅 ${Math.round(skel.whitespaceRatio * 100)}%（约 ${skel.textChars} 字）`,
      suggestion: `请精简次要说明移入演讲备注、减少并列底框，将本页留白恢复至 ${Math.round(minWs * 100)}% 以上以突出「${effectiveSlideSpec.primaryMessage.slice(0, 32)}」。`,
    });
  } else if (isTooSparseForInformationSlide) {
    findings.push({
      code: 'RHYTHM_DENSITY_MISMATCH',
      severity: 'warning',
      slideIds: [slide.id],
      planIndices: [planIndex],
      objectIds: [],
      title: '信息页缺少结构化证据载体',
      message: `第 ${planIndex + 1} 页计划为「信息」实证节奏，但当前留白高达 ${Math.round(skel.whitespaceRatio * 100)}%（仅 ${skel.textChars} 字）且缺少图表、表格或结构化对比`,
      suggestion:
        spec.domainProfile === 'research' || spec.domainProfile === 'data-report'
          ? '建议补充原生定量图表 (chart_create)、对照组数据表 (table_create) 或方法连接图 (diagram_create) 支撑本页实证结论。'
          : '建议补充结构化论据要点、原生图表/表格或逻辑流程图，使信息密度匹配本页叙事职责。',
    });
  }

  return {
    skeleton: skel,
    check: {
      planIndex,
      slideId: slide.id,
      drafted: true,
      plannedRhythm: effectiveSlideSpec.rhythm,
      actualRhythm,
      plannedCompositionType: effectiveSlideSpec.compositionType,
      actualArchetype,
      whitespaceRatio: skel.whitespaceRatio,
      targetWhitespace: effectiveSlideSpec.targetWhitespace,
      whitespaceDelta,
      textChars: skel.textChars,
      cardCount: skel.cardBoxes.length,
      findings,
    },
  };
}

/**
 * Evaluate multi-page and per-slide adherence to `DeckDesignSpec` across authorized planned slides.
 * Detects adjacent isomorphic skeletons, consecutive card grids, palette/typography drift, and rhythm mismatches,
 * while explicitly exempting covers, full-bleed visuals, and legitimate chart/table data series.
 */
export function evaluateDeckDesignSpec(
  deck: Deck,
  spec: DeckDesignSpec,
  orderedSlideIds?: readonly (string | undefined)[],
): DeckSpecEvaluation {
  const slideChecks: SlideSpecCheckResult[] = [];
  const skeletons: (SlideLayoutSkeleton | null)[] = [];
  const resolvedSlides: (Slide | null)[] = [];
  const allFindings: DesignSpecFinding[] = [];

  for (let idx = 0; idx < spec.slides.length; idx++) {
    const slideSpec = spec.slides[idx];
    const targetId = orderedSlideIds?.[idx] ?? slideSpec.slideId;
    const slide =
      (targetId ? deck.slides.find(s => s.id === targetId) : undefined) ??
      (!orderedSlideIds ? deck.slides[idx] : undefined);
    if (!slide) {
      resolvedSlides.push(null);
      skeletons.push(null);
      slideChecks.push({
        planIndex: idx,
        slideId: targetId ?? `planned_${idx + 1}`,
        drafted: false,
        plannedRhythm: slideSpec.rhythm,
        actualRhythm: 'blank',
        plannedCompositionType: slideSpec.compositionType,
        actualArchetype: 'blank',
        whitespaceRatio: 1,
        targetWhitespace: slideSpec.targetWhitespace,
        whitespaceDelta: 0,
        textChars: 0,
        cardCount: 0,
        findings: [],
      });
      continue;
    }

    const { check, skeleton } = evaluateSlideDesignSpec(slide, spec, slideSpec);
    resolvedSlides.push(slide);
    skeletons.push(skeleton);
    slideChecks.push(check);
    allFindings.push(...check.findings);
  }

  // Multi-page cross-slide geometric checks: adjacent isomorphic layout & consecutive multi-card grids
  for (let i = 1; i < spec.slides.length; i++) {
    const prevSkel = skeletons[i - 1];
    const currSkel = skeletons[i];
    const prevSlide = resolvedSlides[i - 1];
    const currSlide = resolvedSlides[i];
    const prevSpec = spec.slides[i - 1];
    const currSpec = spec.slides[i];
    if (!prevSkel || !currSkel || !prevSlide || !currSlide) continue;
    if (prevSkel.visibleCount === 0 || currSkel.visibleCount === 0) continue;

    // 1. Consecutive multi-card grids (both adjacent slides rely on >= 2 card boxes without chart/table dominance)
    const prevIsCardDominated =
      prevSkel.cardBoxes.length >= 2 && prevSkel.primaryDataKind !== 'chart' && prevSkel.primaryDataKind !== 'table';
    const currIsCardDominated =
      currSkel.cardBoxes.length >= 2 && currSkel.primaryDataKind !== 'chart' && currSkel.primaryDataKind !== 'table';
    if (prevIsCardDominated && currIsCardDominated && !prevSkel.isCoverLike && !currSkel.isCoverLike) {
      const finding: DesignSpecFinding = {
        code: 'CONSECUTIVE_CARD_LAYOUTS',
        severity: 'warning',
        slideIds: [prevSlide.id, currSlide.id],
        planIndices: [i - 1, i],
        objectIds: currSkel.cardElementIds.slice(0, 4),
        title: '连续多页方框卡片排布',
        message: `第 ${i} 页与第 ${i + 1} 页连续使用多张带底色/描边卡片容器（分别含 ${prevSkel.cardBoxes.length} 张与 ${currSkel.cardBoxes.length} 张卡片），整稿节奏易显呆板`,
        suggestion: `建议将第 ${i + 1} 页拆去外框卡片：改用 65:35 非对称主舞台 + 无框排版、原生关系连接图 (diagram_create)、可编辑矢量 graphic 或原生对比表 (table_create)。`,
      };
      allFindings.push(finding);
      slideChecks[i].findings.push(finding);
    }

    // 2. Adjacent isomorphic spatial skeleton check (with strict exemptions for covers, full-bleed visuals, and chart/table series)
    const isExemptOpenerOrClosing =
      prevSkel.isCoverLike ||
      currSkel.isCoverLike ||
      ['cover-hero', 'section-opener', 'closing-anchor'].includes(prevSpec.compositionType) ||
      ['cover-hero', 'section-opener', 'closing-anchor'].includes(currSpec.compositionType);
    const isExemptFullBleed = prevSkel.isFullBleedVisual || currSkel.isFullBleedVisual;
    const prevDataFp = nativeDataPayloadFingerprint(prevSlide);
    const currDataFp = nativeDataPayloadFingerprint(currSlide);
    const isExemptDataSeries =
      ((prevSkel.primaryDataKind === 'chart' && currSkel.primaryDataKind === 'chart') ||
        (prevSkel.primaryDataKind === 'table' && currSkel.primaryDataKind === 'table')) &&
      prevDataFp !== null &&
      currDataFp !== null &&
      prevDataFp !== currDataFp;

    if (!isExemptOpenerOrClosing && !isExemptFullBleed && !isExemptDataSeries) {
      const sim = computeSkeletonSimilarity(prevSkel, currSkel);
      if (sim >= 0.78 && prevSkel.focalZone === currSkel.focalZone) {
        const finding: DesignSpecFinding = {
          code: 'ADJACENT_ISOMORPHIC_LAYOUT',
          severity: 'warning',
          slideIds: [prevSlide.id, currSlide.id],
          planIndices: [i - 1, i],
          objectIds: [],
          title: '相邻页面版式骨架同构',
          message: `第 ${i} 页与第 ${i + 1} 页的空间占位骨架高度相近（骨架相似度 ${Math.round(sim * 100)}%，主视觉均偏${focalZoneLabel(currSkel.focalZone)}）`,
          suggestion: `请变换第 ${i + 1} 页的几何构图：例如翻转主视觉象限（左/右舞台互换或改为上下全景布局）、拉开留白率差值 >= 15%，或切换为原生流程图/图表载体以增强跨页韵律。`,
        };
        allFindings.push(finding);
        slideChecks[i].findings.push(finding);
      }
    }
  }

  const uniqueSuggestions: string[] = [];
  for (const f of allFindings) {
    if (!uniqueSuggestions.includes(f.suggestion)) {
      uniqueSuggestions.push(f.suggestion);
    }
  }

  return {
    slideChecks,
    findings: allFindings,
    suggestions: uniqueSuggestions,
  };
}

function focalZoneLabel(zone: SlideLayoutSkeleton['focalZone']): string {
  switch (zone) {
    case 'left':
      return '左侧舞台';
    case 'right':
      return '右侧舞台';
    case 'top':
      return '顶栏区域';
    case 'bottom':
      return '下幅宽景';
    case 'center':
      return '中央聚光';
    default:
      return '均衡分布';
  }
}

const dataKindLabels: Record<SlideLayoutSkeleton['primaryDataKind'], string> = {
  chart: '原生数据图表',
  table: '原生结构表格',
  diagram: '连接关系流程图',
  'vector-graphic': '几何矢量主视觉',
  image: '真实图像舞台',
  cards: '卡片分组容器',
  typography: '纯排版层级',
  blank: '空白画布',
};

function geometryTextSignatureWithoutColors(slide: Slide): string {
  const resolved = resolvedSlide(slide);
  return resolved.elements
    .filter(e => !isDecorativeBackdropOrInvisibleElement(resolved, e))
    .map(el => {
      const b = geometryBounds(resolveGeometry(resolved, el));
      return `${el.type}:${Math.round(b.x / 16)},${Math.round(b.y / 16)},${Math.round(b.width / 16)}x${Math.round(b.height / 16)}:pt${Math.round(el.style.fontSizePt / 2)}`;
    })
    .sort()
    .join('|');
}

/**
 * Compare 2–4 studio candidate variants on the same slide for true geometric layout skeleton differentiation.
 * Detects "color-swap-only" or "same-position skeleton" variants even when they pass byte/fingerprint uniqueness,
 * and returns concrete layout, hierarchy, whitespace, and research/data visual suggestions.
 */
export function compareVariantSkeletons(
  slideId: string,
  variants: readonly { variantId: string; label: string; slide: Slide }[],
  options?: { domainProfile?: DesignSpecDomain; isCoverSlide?: boolean },
): VariantSkeletonComparison {
  const skels = variants.map(v => ({
    ...v,
    skel: extractSlideLayoutSkeleton(v.slide),
    geomSig: geometryTextSignatureWithoutColors(v.slide),
  }));

  if (skels.length < 2) {
    return {
      slideId,
      variantIds: variants.map(v => v.variantId),
      status: 'distinct',
      maxSkeletonSimilarity: 0,
      colorOnlySwap: false,
      sameFocalZone: false,
      whitespaceSpread: 0,
      summary: '当前仅 1 套候选方案，待补齐第二套差异化候选后对比构图骨架。',
      dimensionDiffs: {
        focalPosition: '待生成第二候选对比',
        titleHierarchy: '待生成第二候选对比',
        whitespaceAndDensity: '待生成第二候选对比',
        visualSemantics: '待生成第二候选对比',
      },
      suggestions: [],
    };
  }

  let maxSim = 0;
  let pairA = skels[0];
  let pairB = skels[1];
  let anyColorOnlySwap = false;

  for (let i = 0; i < skels.length; i++) {
    for (let j = i + 1; j < skels.length; j++) {
      const sim = computeSkeletonSimilarity(skels[i].skel, skels[j].skel);
      if (skels[i].geomSig.length > 0 && skels[i].geomSig === skels[j].geomSig) {
        anyColorOnlySwap = true;
      }
      if (sim >= maxSim) {
        maxSim = sim;
        pairA = skels[i];
        pairB = skels[j];
      }
    }
  }

  const wsValues = skels.map(s => s.skel.whitespaceRatio);
  const whitespaceSpread = Math.round((Math.max(...wsValues) - Math.min(...wsValues)) * 1000) / 1000;
  const distinctZones = new Set(skels.map(s => s.skel.focalZone));
  const sameFocalZone = distinctZones.size === 1;
  const distinctKinds = new Set(skels.map(s => s.skel.primaryDataKind));
  const sameKind = distinctKinds.size === 1;

  const isSkeletonSimilar =
    anyColorOnlySwap ||
    maxSim >= 0.8 ||
    (maxSim >= 0.74 && sameFocalZone && whitespaceSpread < 0.1 && pairA.skel.headingAlign === pairB.skel.headingAlign);

  const focalPosition = sameFocalZone
    ? `主视觉位置接近（均位于${focalZoneLabel(pairA.skel.focalZone)}）`
    : skels.map(s => `${s.label}：${focalZoneLabel(s.skel.focalZone)}`).join(' vs ');

  const titleHierarchy =
    Math.abs(pairA.skel.headingMaxPt - pairB.skel.headingMaxPt) <= 3 &&
    pairA.skel.headingAlign === pairB.skel.headingAlign
      ? `标题层级接近（约 ${pairA.skel.headingMaxPt}pt · ${pairA.skel.headingAlign} 对齐）`
      : skels.map(s => `${s.label}：${s.skel.headingMaxPt}pt/${s.skel.headingAlign}`).join(' vs ');

  const whitespaceAndDensity = `${skels
    .map(s => `${s.label} 留白 ${Math.round(s.skel.whitespaceRatio * 100)}%`)
    .join(' vs ')}（差值 ${Math.round(whitespaceSpread * 100)}%）`;

  const visualSemantics = sameKind
    ? `视觉载体同为${dataKindLabels[pairA.skel.primaryDataKind]}`
    : skels.map(s => `${s.label}：${dataKindLabels[s.skel.primaryDataKind]}`).join(' vs ');

  const suggestions: string[] = [];
  if (isSkeletonSimilar) {
    if (anyColorOnlySwap) {
      suggestions.push(
        '检测到两套候选几乎仅更换了配色或同坐标微调文案（几何骨架重合）：请实质重构其中一套的空间分区，禁止用“仅换色同位排版”充当双方案。',
      );
    }
    suggestions.push(
      sameFocalZone
        ? `迁移主视觉舞台位置：当前均在${focalZoneLabel(pairA.skel.focalZone)}，建议将其中一套改为${
            pairA.skel.focalZone === 'right' ? '顶栏标题 + 下幅全景舞台 (y:290..630)' : '左文右景 65:35 非对称主舞台 (x:720..1192)'
          }。`
        : '进一步拉开主视觉包围盒比例与重心坐标，避免左右或上下占位比例雷同。',
    );
    suggestions.push(
      `重构标题层级与呼吸留白：一套采用大字号多行锚点标题 + 高留白聚光（>=58%），另一套采用精炼顶栏结论标题 + 结构化展开，使两方案留白率差值 >= 15%。`,
    );
    if (options?.domainProfile === 'research') {
      suggestions.push(
        '科研报告语义视觉差异化建议：关键页两套候选可分别采用「机理路径/算法拓扑图 (diagram_create / graphic:network)」与「实验对照组定量图表/消融矩阵 (chart_create / table_create)」，从视觉表达维度而非外框颜色提供真正选择。',
      );
    } else if (options?.domainProfile === 'data-report') {
      suggestions.push(
        '数据汇报语义视觉差异化建议：关键页两套候选可分别采用「核心指标大字结论聚光 + 趋势组合图 (chart_create)」与「多维结构拆解对比表 (table_create)」，呈现不同汇报侧重。',
      );
    } else if (sameKind) {
      suggestions.push(
        '丰富语义视觉形态：两方案可分别尝试不同 graphic 几何形态（如纵向 orbit/network 对比横向 flow/contour）或连接流程图 vs 核心数据图表对比。',
      );
    }
  }

  const summary = isSkeletonSimilar
    ? `版式骨架相近（最高相似度 ${Math.round(maxSim * 100)}%${anyColorOnlySwap ? '，疑似仅换色/同位排版' : ''}）：建议调整主视觉象限、标题字号对齐与留白比例`
    : `候选构图差异显著（骨架相似度 ${Math.round(maxSim * 100)}%，留白差 ${Math.round(whitespaceSpread * 100)}%）`;

  return {
    slideId,
    variantIds: variants.map(v => v.variantId),
    status: isSkeletonSimilar ? 'similar_skeleton' : 'distinct',
    maxSkeletonSimilarity: maxSim,
    colorOnlySwap: anyColorOnlySwap,
    sameFocalZone,
    whitespaceSpread,
    summary,
    dimensionDiffs: {
      focalPosition,
      titleHierarchy,
      whitespaceAndDensity,
      visualSemantics,
    },
    suggestions,
  };
}
