import { z } from 'zod';
import {
  blockPlanItemInputSchema,
  DocumentError,
  idSchema,
  layoutText,
  makeElement,
  notesSchema,
  parseDeck,
  placeholderRole,
  type BlockBounds,
  type BlockPlanItemInput,
  type BlockState,
  type ConciseBlockItem,
  type Deck,
  type DesignPalettePlan,
  type DesignTypographyPlan,
  type PlannedCandidate,
  type PlannedSlideSpec,
  type Slide,
} from '@suslide/document';
import { assertDeck, assertSlide, scopedDeck, type Access } from './auth.ts';
import { blockUpdateTool, slideBlockPlanTool } from './design-blocks-mcp.ts';
import { readBlockStorage, resolveSlideAdoptedState, sha256Block } from './design-blocks-core.ts';
import * as drafts from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { proposalContext } from './learning.ts';
import { pool, transaction, type Proposal } from './store.ts';
import {
  checkIdempotentWorkflowRequest,
  readWorkflowRow,
  recordIdempotentWorkflowRequest,
  saveDesignPlan,
} from './visual-workflow.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const designStartDirectionSchema = z.enum(['left-hero', 'editorial-split', 'center-stage', 'top-band']);
export type DesignStartDirection = z.infer<typeof designStartDirectionSchema>;

const nonCoverSlideLayouts = new Set(['content', 'columns', 'agenda', 'picture', 'closing', 'data']);
const allowedCoverRoles = new Set(['cover', 'title', 'opening']);

export function isBlankCoverOrOpeningSlide(slide: Slide | undefined): boolean {
  if (!slide) return false;
  if (slide.notes && slide.notes.trim().length > 0) return false;
  if (slide.layout && nonCoverSlideLayouts.has(slide.layout.type)) return false;
  if (slide.elements.length === 0) return true;
  return slide.elements.every(
    el => el.type === 'text' && el.text.trim().length === 0 && placeholderRole(slide, el.id) !== null,
  );
}

export function isSingleBlankCoverDeckForAccess(deck: Deck, access: Access): { eligible: boolean; slideId?: string } {
  if (access.agent?.objectIds?.length) return { eligible: false };
  if (deck.pptxSource || deck.slides.length !== 1) return { eligible: false };
  const authorized = scopedDeck(deck, access).slides;
  if (authorized.length !== 1) return { eligible: false };
  const slide = authorized[0];
  if (!isBlankCoverOrOpeningSlide(slide)) return { eligible: false };
  return { eligible: true, slideId: slide.id };
}

function isDarkHex(hex: string): boolean {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.45;
}

function resolveCoverPalette(
  input?: {
    name?: string;
    background?: string;
    heading?: string;
    text?: string;
    accent?: string;
    softAccent?: string;
  },
  deck?: Deck,
): DesignPalettePlan {
  const themeColors = deck?.theme?.colors;
  const background = (input?.background ?? themeColors?.background ?? '#FFFFFF').toUpperCase();
  const dark = isDarkHex(background);
  const heading = (input?.heading ?? (dark ? '#F8FAFC' : themeColors?.heading ?? '#17213B')).toUpperCase();
  const text = (input?.text ?? (dark ? '#CBD5E1' : themeColors?.text ?? '#3E4C63')).toUpperCase();
  const accent = (input?.accent ?? (dark ? '#60A5FA' : themeColors?.accent ?? '#2F5BEA')).toUpperCase();
  const softAccent = (input?.softAccent ?? (dark ? '#1E293B' : themeColors?.softAccent ?? '#EEF3FF')).toUpperCase();
  return {
    name: input?.name?.trim() || (dark ? '深邃高对比封面' : '清透编辑级封面'),
    background,
    heading,
    text,
    accent,
    softAccent,
    rationale: '保持高对比标题可读性与大比例呼吸留白',
  };
}

function extractVersions(
  res: unknown,
  fallbackDraftVersion: number,
  fallbackBlockVersion: number,
): { draftVersion: number; blockVersion: number } {
  const rec = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
  return {
    draftVersion: typeof rec.draftVersion === 'number' ? rec.draftVersion : fallbackDraftVersion,
    blockVersion: typeof rec.blockVersion === 'number' ? rec.blockVersion : fallbackBlockVersion,
  };
}

type DirectionDescriptor = {
  shortName: string;
  rationale: string;
  compositionDesc: string;
  focalType: PlannedCandidate['focalType'];
};

function describeDirection(direction: DesignStartDirection): DirectionDescriptor {
  switch (direction) {
    case 'left-hero':
      return {
        shortName: '非对称左文右景',
        rationale: '左侧标题锚点配右侧纵向主视觉舞台，突出 65:35 非对称主次张力',
        compositionDesc: '左侧标题结论锚点 + 右侧纵向主视觉舞台',
        focalType: 'hero',
      };
    case 'editorial-split':
      return {
        shortName: '编辑级左景右文分栏',
        rationale: '左侧独立视觉画幅配右侧编辑级留白标题栏，形成镜像杂志感分栏',
        compositionDesc: '左侧主视觉焦点画幅 + 右侧编辑级标题留白栏',
        focalType: 'split',
      };
    case 'top-band':
      return {
        shortName: '顶栏宽幅主舞台',
        rationale: '顶栏全宽标题带配中下全景横幅视觉舞台，突出横向空间叙事',
        compositionDesc: '顶栏全宽标题带 + 中下全景横幅主视觉舞台',
        focalType: 'split',
      };
    case 'center-stage':
      return {
        shortName: '居中宣言焦点舞台',
        rationale: '居中对称宣言主标题配中央聚焦视觉舞台，突出开场仪式感与呼吸留白',
        compositionDesc: '居中宣言主标题 + 中央聚焦主视觉舞台',
        focalType: 'minimal',
      };
  }
}

function defaultComplementaryDirection(dirA: DesignStartDirection): DesignStartDirection {
  switch (dirA) {
    case 'left-hero':
      return 'top-band';
    case 'editorial-split':
      return 'center-stage';
    case 'top-band':
      return 'left-hero';
    case 'center-stage':
      return 'left-hero';
  }
}

function measureFittedHeight(opts: {
  text: string;
  x: number;
  y: number;
  width: number;
  fontSizePt: number;
  lineHeight: number;
  bold: boolean;
  align: 'left' | 'center';
  color: string;
  fontFamily: string;
  minHeight: number;
  maxHeight: number;
}): number | null {
  if (opts.maxHeight < opts.minHeight) return null;
  const linePx = opts.fontSizePt * (4 / 3) * opts.lineHeight;
  for (let lines = 1; lines <= 8; lines++) {
    const candidateH = Math.min(opts.maxHeight, Math.max(opts.minHeight, Math.ceil(lines * linePx + 18)));
    const probe = makeElement({
      id: 'fit_probe',
      type: 'text',
      text: opts.text,
      geometry: { x: opts.x, y: opts.y, width: opts.width, height: candidateH, rotation: 0 },
      style: {
        fill: '#FFFFFF',
        fillOpacity: 0,
        stroke: '#FFFFFF',
        strokeWidth: 0,
        color: opts.color,
        fontFamily: opts.fontFamily,
        fontSizePt: opts.fontSizePt,
        bold: opts.bold,
        italic: false,
        underline: false,
        lineHeight: opts.lineHeight,
        align: opts.align,
        opacity: 1,
      },
    });
    if (!layoutText(probe, measurePreviewText).overflow) {
      return candidateH;
    }
    if (candidateH >= opts.maxHeight) break;
  }
  return null;
}

type DirectionLayoutComputed = {
  direction: DesignStartDirection;
  coverTitlePt: number;
  titleItems: ConciseBlockItem[];
  titleBounds: BlockBounds;
  zones: Record<string, BlockBounds>;
};

function buildDirectionTitleAndZones(
  direction: DesignStartDirection,
  content: { title: string; subtitle?: string; eyebrow?: string },
  palette: DesignPalettePlan,
  fontFamily: string,
  plannedBlockIds: ReadonlySet<string>,
): DirectionLayoutComputed {
  const isSideBySide = direction === 'left-hero' || direction === 'editorial-split';
  const align: 'left' | 'center' = direction === 'center-stage' ? 'center' : 'left';
  const needsVisual = plannedBlockIds.has('visual');
  const needsMeta = plannedBlockIds.has('meta');
  const needsIdentity = plannedBlockIds.has('identity');

  // Distinct horizontal coordinates across ALL 4 directions:
  // - left-hero: text left (x=88..680), tall visual right (x=728..1192)
  // - editorial-split: tall visual left (x=88..556), text right (x=604..1192)
  // - top-band: wide left-aligned header & panoramic visual (x=88..1192)
  // - center-stage: centered header (x=136..1144) & centered stage (x=180..1100)
  const titleX =
    direction === 'left-hero'
      ? 88
      : direction === 'editorial-split'
        ? 604
        : direction === 'center-stage'
          ? 136
          : 88;
  const titleW =
    direction === 'left-hero'
      ? 592
      : direction === 'editorial-split'
        ? 588
        : direction === 'center-stage'
          ? 1008
          : 1104;

  const eyebrowText = content.eyebrow?.trim();
  const subtitleText = content.subtitle?.trim();

  // Joint vertical budget across [identity] + header (eyebrow + title + subtitle) + gap + [visual] + gap + [meta]
  const identityZone: BlockBounds = isSideBySide
    ? { x: titleX, y: 54, width: titleW, height: 38 }
    : direction === 'center-stage'
      ? { x: 180, y: 38, width: 920, height: 34 }
      : { x: 88, y: 38, width: 1104, height: 34 };

  const startY = isSideBySide
    ? needsIdentity
      ? identityZone.y + identityZone.height + 20
      : 120
    : needsIdentity
      ? identityZone.y + identityZone.height + 16
      : direction === 'center-stage'
        ? 72
        : 64;

  const metaHeight = isSideBySide ? 52 : 48;
  const metaY = isSideBySide ? 592 : 608;
  const metaGap = 20;
  const headerToVisualGap = 24;
  const minStackedVisualHeight = 168;

  const maxStackBottomBeforeMeta = needsMeta ? metaY - metaGap : 652;
  const maxHeaderBottom = isSideBySide
    ? maxStackBottomBeforeMeta
    : maxStackBottomBeforeMeta - (needsVisual ? headerToVisualGap + minStackedVisualHeight : 0);

  const scaleCandidates: readonly { eyebrowPt: number; titlePt: number; subPt: number }[] = isSideBySide
    ? [
        { eyebrowPt: 14, titlePt: 42, subPt: 20 },
        { eyebrowPt: 13, titlePt: 38, subPt: 18 },
        { eyebrowPt: 13, titlePt: 34, subPt: 17 },
        { eyebrowPt: 12, titlePt: 30, subPt: 16 },
        { eyebrowPt: 12, titlePt: 26, subPt: 15 },
        { eyebrowPt: 11, titlePt: 22, subPt: 14 },
      ]
    : [
        { eyebrowPt: 14, titlePt: 42, subPt: 19 },
        { eyebrowPt: 13, titlePt: 38, subPt: 18 },
        { eyebrowPt: 13, titlePt: 34, subPt: 17 },
        { eyebrowPt: 12, titlePt: 30, subPt: 16 },
        { eyebrowPt: 12, titlePt: 26, subPt: 15 },
        { eyebrowPt: 11, titlePt: 22, subPt: 14 },
      ];

  for (const scale of scaleCandidates) {
    let cursorY = startY;
    const items: ConciseBlockItem[] = [];

    if (eyebrowText) {
      const ebH = measureFittedHeight({
        text: eyebrowText,
        x: titleX,
        y: cursorY,
        width: titleW,
        fontSizePt: scale.eyebrowPt,
        lineHeight: 1.22,
        bold: true,
        align,
        color: palette.accent,
        fontFamily,
        minHeight: 28,
        maxHeight: Math.min(64, maxHeaderBottom - cursorY),
      });
      if (ebH === null) continue;
      items.push({
        type: 'text',
        text: eyebrowText,
        x: titleX,
        y: cursorY,
        width: titleW,
        height: ebH,
        fontSizePt: scale.eyebrowPt,
        bold: true,
        align,
        color: palette.accent,
        fontFamily,
      });
      cursorY += ebH + 10;
    }

    const remainingForTitleAndSub = maxHeaderBottom - cursorY;
    if (remainingForTitleAndSub < 68) continue;

    const minReserveForSub = subtitleText ? 58 : 0;
    const titleH = measureFittedHeight({
      text: content.title,
      x: titleX,
      y: cursorY,
      width: titleW,
      fontSizePt: scale.titlePt,
      lineHeight: 1.2,
      bold: true,
      align,
      color: palette.heading,
      fontFamily,
      minHeight: 68,
      maxHeight: remainingForTitleAndSub - minReserveForSub,
    });
    if (titleH === null) continue;

    items.push({
      type: 'text',
      text: content.title,
      x: titleX,
      y: cursorY,
      width: titleW,
      height: titleH,
      fontSizePt: scale.titlePt,
      bold: true,
      align,
      lineHeight: 1.2,
      color: palette.heading,
      fontFamily,
    });
    cursorY += titleH;

    if (subtitleText) {
      cursorY += 14;
      const subW = isSideBySide ? Math.min(titleW, 576) : direction === 'center-stage' ? 900 : 980;
      const subX = direction === 'center-stage' ? Math.round((1280 - subW) / 2) : titleX;
      const subH = measureFittedHeight({
        text: subtitleText,
        x: subX,
        y: cursorY,
        width: subW,
        fontSizePt: scale.subPt,
        lineHeight: 1.32,
        bold: false,
        align,
        color: palette.text,
        fontFamily,
        minHeight: 42,
        maxHeight: maxHeaderBottom - cursorY,
      });
      if (subH === null) continue;
      items.push({
        type: 'text',
        text: subtitleText,
        x: subX,
        y: cursorY,
        width: subW,
        height: subH,
        fontSizePt: scale.subPt,
        bold: false,
        align,
        lineHeight: 1.32,
        color: palette.text,
        fontFamily,
      });
      cursorY += subH;
    }

    if (cursorY > maxHeaderBottom) continue;

    const titleBounds: BlockBounds = {
      x: titleX,
      y: startY,
      width: titleW,
      height: Math.max(68, cursorY - startY),
    };

    if (isSideBySide) {
      const visualZone: BlockBounds =
        direction === 'left-hero'
          ? { x: 728, y: 88, width: 464, height: 516 }
          : { x: 88, y: 88, width: 468, height: 516 };
      const metaZone: BlockBounds = { x: titleX, y: metaY, width: titleW, height: metaHeight };
      return {
        direction,
        coverTitlePt: scale.titlePt,
        titleItems: items,
        titleBounds,
        zones: {
          visual: visualZone,
          meta: metaZone,
          identity: identityZone,
        },
      };
    }

    const visualTop = cursorY + headerToVisualGap;
    const visualHeight = Math.max(minStackedVisualHeight, maxStackBottomBeforeMeta - visualTop);
    const visualZone: BlockBounds =
      direction === 'center-stage'
        ? { x: 180, y: visualTop, width: 920, height: visualHeight }
        : { x: 88, y: visualTop, width: 1104, height: visualHeight };
    const metaZone: BlockBounds =
      direction === 'center-stage'
        ? { x: 220, y: metaY, width: 840, height: metaHeight }
        : { x: 88, y: metaY, width: 1104, height: metaHeight };

    return {
      direction,
      coverTitlePt: scale.titlePt,
      titleItems: items,
      titleBounds,
      zones: {
        visual: visualZone,
        meta: metaZone,
        identity: identityZone,
      },
    };
  }

  throw new DocumentError(
    422,
    'DESIGN_START_TITLE_OVERFLOW',
    `封面标题或副标题文本过长，无法在 ${direction} 构图下同时保留标题可读性、主视觉区域与安全间距；请精简标题字数，或回退使用 draft_begin → design_plan → block_update 分块自定义排版`,
    { direction },
  );
}

function validateAndNormalizeBlockSpecs(
  customBlocks: readonly BlockPlanItemInput[] | undefined,
  nextBlockIds: readonly ('identity' | 'visual' | 'meta')[] | undefined,
  scopeLabel: string,
): { normalizedIds: Set<string> } {
  if (nextBlockIds?.length) {
    const seenNext = new Set<string>();
    for (const id of nextBlockIds) {
      if (seenNext.has(id)) {
        throw new DocumentError(422, 'DUPLICATE_BLOCK_ID', `${scopeLabel} 的 nextBlocks 存在重复块 ID: ${id}`);
      }
      seenNext.add(id);
    }
  }

  if (customBlocks?.length) {
    const seen = new Set<string>();
    for (const b of customBlocks) {
      if (seen.has(b.id)) {
        throw new DocumentError(422, 'DUPLICATE_BLOCK_ID', `${scopeLabel} 的 blocks 计划存在重复块 ID: ${b.id}`);
      }
      seen.add(b.id);
      if (b.bounds) {
        if (
          b.bounds.x < 0 ||
          b.bounds.y < 0 ||
          b.bounds.x + b.bounds.width > 1280.01 ||
          b.bounds.y + b.bounds.height > 720.01
        ) {
          throw new DocumentError(
            422,
            'INVALID_BLOCK_BOUNDS',
            `${scopeLabel} 中内容块 ${b.id} 的 bounds 超出 1280×720 画布边界`,
            { blockId: b.id, bounds: b.bounds },
          );
        }
      }
    }
    const hasTitle = seen.has('title');
    const totalCount = hasTitle ? customBlocks.length : customBlocks.length + 1;
    if (totalCount < 2 || totalCount > 6) {
      throw new DocumentError(
        422,
        'INVALID_BLOCK_PLAN',
        `${scopeLabel} 合并主标题块后需包含 2~6 个语义内容块（当前为 ${totalCount} 块）`,
      );
    }
    seen.add('title');
    return { normalizedIds: seen };
  }

  const ids = new Set<string>(['title', ...(nextBlockIds?.length ? nextBlockIds : ['visual', 'meta'])]);
  return { normalizedIds: ids };
}

function buildFollowupBlockPlan(
  customBlocks: readonly BlockPlanItemInput[] | undefined,
  nextBlockIds: readonly ('identity' | 'visual' | 'meta')[] | undefined,
  computed: DirectionLayoutComputed,
  intentText: string,
): BlockPlanItemInput[] {
  if (customBlocks?.length) {
    const hasTitle = customBlocks.some(b => b.id === 'title');
    const mapped = customBlocks.map(b => ({
      ...b,
      bounds: b.bounds ?? (b.id === 'title' ? computed.titleBounds : computed.zones[b.id]),
    }));
    return hasTitle
      ? mapped
      : [{ id: 'title', title: '封面主标题区', intent: intentText, bounds: computed.titleBounds }, ...mapped];
  }

  const ids = nextBlockIds?.length ? [...new Set(nextBlockIds)] : (['visual', 'meta'] as const);
  const catalog: Record<'identity' | 'visual' | 'meta', { title: string; intent: string }> = {
    identity: { title: '品牌与场景标识块', intent: '呈现真实机构/场合/眉题标识（仅使用给定真实信息）' },
    visual: { title: '主视觉焦点图形块', intent: '构建与主题呼应的高辨识度可编辑主视觉图形焦点' },
    meta: { title: '落款与导引信息块', intent: '补充汇报语境、章节导引或给定真实署名信息' },
  };
  return [
    { id: 'title', title: '封面主标题区', intent: intentText, bounds: computed.titleBounds },
    ...ids.map(id => ({
      id,
      title: catalog[id].title,
      intent: catalog[id].intent,
      bounds: computed.zones[id],
    })),
  ];
}

const designStartVariantSpecSchema = z.object({
  variantId: idSchema.optional(),
  label: z.string().trim().min(1).max(120),
  direction: designStartDirectionSchema.optional(),
  rationale: z.string().trim().max(300).optional(),
  blocks: z.array(blockPlanItemInputSchema).min(1).max(6).optional(),
});

export const designStartMcpSchema = {
  deckId: idSchema,
  slideId: idSchema.optional(),
  idempotencyKey: idSchema,
  contextId: idSchema.optional(),
  designMode: z.enum(['fine', 'studio']).optional(),
  pageRole: z.string().trim().min(1).max(32).optional(),
  title: z.string().trim().min(1).max(240),
  subtitle: z.string().trim().max(280).optional(),
  eyebrow: z.string().trim().max(80).optional(),
  intent: z.string().trim().min(1).max(300).optional(),
  audience: z.string().trim().min(1).max(160).optional(),
  direction: designStartDirectionSchema.optional(),
  composition: z.string().trim().min(1).max(200).optional(),
  palette: z
    .object({
      name: z.string().trim().min(1).max(80).optional(),
      background: hexColorSchema.optional(),
      heading: hexColorSchema.optional(),
      text: hexColorSchema.optional(),
      accent: hexColorSchema.optional(),
      softAccent: hexColorSchema.optional(),
    })
    .optional(),
  notes: notesSchema.optional(),
  nextBlocks: z.array(z.enum(['identity', 'visual', 'meta'])).min(1).max(3).optional(),
  blocks: z.array(blockPlanItemInputSchema).min(1).max(6).optional(),
  variants: z.array(designStartVariantSpecSchema).length(2).optional(),
};

const designStartRequestSchema = z.object(designStartMcpSchema);

async function readTaskStartPolicy(taskId?: string | null): Promise<{
  designMode?: 'quick' | 'fine' | 'studio';
  blockMode?: boolean;
  hasQuality?: boolean;
} | null> {
  if (!taskId) return null;
  const row = (
    await pool.query<{ record: Record<string, unknown> }>('SELECT record FROM agent_tasks WHERE id=$1', [taskId])
  ).rows[0];
  if (!row) return null;
  const rawMode = row.record.designMode;
  return {
    designMode: rawMode === 'fine' || rawMode === 'studio' || rawMode === 'quick' ? rawMode : 'quick',
    blockMode: typeof row.record.blockMode === 'boolean' ? row.record.blockMode : undefined,
    hasQuality: Boolean(row.record.quality),
  };
}

export async function designStartTool(rawInput: unknown, access: Access) {
  if (!access.agent) {
    throw new DocumentError(403, 'AGENT_REQUIRED', 'design_start 由执行创作的 Agent 调用');
  }
  if (access.agent.objectIds?.length) {
    throw new DocumentError(
      403,
      'AGENT_OBJECT_SCOPE',
      '所选对象局部编辑任务不能调用整页封面启动工具 design_start',
    );
  }

  const input = designStartRequestSchema.parse(rawInput);
  if (input.slideId) {
    assertSlide(access, input.slideId);
  }

  const roleNorm = (input.pageRole ?? 'cover').toLowerCase();
  if (!allowedCoverRoles.has(roleNorm)) {
    throw new DocumentError(
      422,
      'DESIGN_START_COVER_ONLY',
      `design_start 仅适用于空白单页封面/扉页/开场页 (cover/title/opening)，不支持 pageRole="${input.pageRole}"`,
    );
  }

  const taskPolicy = await readTaskStartPolicy(access.agent.taskId);
  if (taskPolicy?.hasQuality) {
    throw new DocumentError(422, 'DESIGN_START_UNSUPPORTED_MODE', '质量修复任务不支持使用 design_start 新建封面');
  }
  if (taskPolicy && taskPolicy.designMode === 'quick' && !input.designMode) {
    throw new DocumentError(
      422,
      'DESIGN_START_UNSUPPORTED_MODE',
      '快速模式 (quick) 不使用逐页视觉工作流 design_start；请用于精细 (fine) 或专业 (studio) 模式',
    );
  }
  if (taskPolicy?.designMode === 'studio' && input.designMode === 'fine') {
    throw new DocumentError(
      409,
      'CANNOT_DOWNGRADE_DESIGN_MODE',
      '当前专业工作室任务 (studio) 不能在 design_start 中降级为精细模式 (fine)',
    );
  }
  if (taskPolicy?.blockMode === false) {
    throw new DocumentError(409, 'BLOCK_MODE_DISABLED', '当前任务已显式关闭语义分块模式，不能使用 design_start');
  }

  const effectiveMode: 'fine' | 'studio' =
    taskPolicy?.designMode === 'studio' || input.designMode === 'studio'
      ? 'studio'
      : taskPolicy?.designMode === 'fine' || input.designMode === 'fine'
        ? 'fine'
        : 'fine';

  if (effectiveMode === 'fine' && input.variants?.length) {
    throw new DocumentError(
      422,
      'VARIANTS_REQUIRE_STUDIO_MODE',
      '精细模式 (fine) 单分支推进不支持传入多套 variants；多套平行候选请使用 studio 模式',
    );
  }

  // Resolve A's actual direction FIRST, then choose a geometrically distinct B direction (and reject explicit duplicates BEFORE beginDraft!)
  const dirA: DesignStartDirection = input.variants?.[0]?.direction ?? input.direction ?? 'left-hero';
  const explicitDirB = input.variants?.[1]?.direction;
  if (effectiveMode === 'studio' && explicitDirB && explicitDirB === dirA) {
    throw new DocumentError(
      422,
      'DUPLICATE_VARIANT_DIRECTION',
      `studio 模式下两套候选方案构图方向不能相同 (${dirA})，请指定具有几何差异的方向或省略由系统自动配对`,
    );
  }
  const dirB: DesignStartDirection = explicitDirB ?? defaultComplementaryDirection(dirA);

  const varAId = input.variants?.[0]?.variantId ?? 'var_a';
  const varBId = input.variants?.[1]?.variantId ?? 'var_b';
  if (effectiveMode === 'studio') {
    if (varAId === varBId) {
      throw new DocumentError(422, 'DUPLICATE_VARIANT_ID', '两套候选分支的 variantId 不能相同');
    }
    if (
      input.variants &&
      input.variants[0].label.trim().toLowerCase() === input.variants[1].label.trim().toLowerCase()
    ) {
      throw new DocumentError(422, 'DUPLICATE_VARIANT_SPEC', '两套候选分支的标题标签不能完全相同');
    }
  }

  // Pre-validate all block plans & duplicate IDs BEFORE touching the database!
  const mainSpecCheck = validateAndNormalizeBlockSpecs(input.blocks, input.nextBlocks, '主计划');
  const varASpecCheck =
    effectiveMode === 'studio'
      ? validateAndNormalizeBlockSpecs(input.variants?.[0]?.blocks ?? input.blocks, input.nextBlocks, `候选 ${varAId}`)
      : mainSpecCheck;
  const varBSpecCheck =
    effectiveMode === 'studio'
      ? validateAndNormalizeBlockSpecs(input.variants?.[1]?.blocks ?? input.blocks, input.nextBlocks, `候选 ${varBId}`)
      : null;

  const seed = sha256Block(`${access.actor.id}:${input.deckId}:${input.idempotencyKey}`).slice(0, 24);
  const beginKey = `ds_beg_${seed}`;
  const metaGuardKey = `ds_meta_${seed}`;
  const titleKey = `ds_ttl_${seed}`;
  const planKey = `ds_pln_${seed}`;
  const varPlanKey = `ds_vpl_${seed}`;
  const varBTitleKey = `ds_vbt_${seed}`;
  const doneKey = `ds_done_${seed}`;
  const requestHash = sha256Block({
    tool: 'design_start',
    effectiveMode,
    input: {
      ...input,
      pageRole: roleNorm,
    },
  });

  // Pre-check permissions, idempotency / safe partial recovery, contextId scope,blankness, AND joint layout fitting BEFORE beginDraft!
  const precheck = await transaction(async db => {
    await assertDeck(db, input.deckId, access, 'edit', true);
    const deckRow = (
      await db.query<{ state: Deck }>('SELECT state FROM decks WHERE id=$1 FOR UPDATE', [input.deckId])
    ).rows[0];
    if (!deckRow) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到目标文稿');
    const formalDeck = parseDeck(deckRow.state);

    if (input.contextId) {
      await proposalContext(db, input.deckId, access, input.contextId);
    }

    const existingProp = (
      await db.query<{ id: string; record: Proposal }>(
        'SELECT id, record FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3 FOR UPDATE',
        [input.deckId, access.actor.id, beginKey],
      )
    ).rows[0];

    if (existingProp) {
      const guardRow = (
        await db.query<{ request_hash: string }>(
          'SELECT request_hash FROM proposal_stream_requests WHERE proposal_id=$1 AND idempotency_key=$2',
          [existingProp.id, metaGuardKey],
        )
      ).rows[0];
      if (guardRow && guardRow.request_hash !== requestHash) {
        throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一 design_start 请求编号携带了不同的参数');
      }
      const completed = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
        db,
        existingProp.id,
        access.actor.id,
        doneKey,
        requestHash,
      );
      if (completed) {
        return { replay: { ...completed, duplicate: true } as Record<string, unknown>, formalDeck, slideId: '' };
      }

      // Safe partial-failure recovery checks: NEVER overwrite closed drafts, colleague formal edits, or human locks/early adoptions!
      const boundSlideId =
        input.slideId ??
        scopedDeck(existingProp.record.draft, access).slides[0]?.id ??
        scopedDeck(formalDeck, access).slides[0]?.id;
      if (!boundSlideId) {
        throw new DocumentError(404, 'SLIDE_NOT_FOUND', '找不到目标封面页面');
      }
      if (existingProp.record.status !== 'building') {
        throw new DocumentError(
          409,
          'DRAFT_CLOSED',
          `草稿 ${existingProp.id} 已停止或关闭，不能继续恢复 design_start`,
          { draftId: existingProp.id, slideId: boundSlideId },
        );
      }
      const formalTargetSlide = formalDeck.slides.find(s => s.id === boundSlideId);
      if (formalDeck.slides.length !== 1 || !isBlankCoverOrOpeningSlide(formalTargetSlide)) {
        throw new DocumentError(
          409,
          'VERSION_CONFLICT',
          '正式稿在草稿初始化后已被他人写入内容，禁止通过重试 design_start 覆盖正式稿新内容',
          {
            draftId: existingProp.id,
            slideId: boundSlideId,
            recoveryNextStep: `请调用 draft_get / presentation_inspect 读取正式稿最新状态，避免覆盖他人内容`,
          },
        );
      }
      const storage = await readBlockStorage(db, existingProp.id);
      const wfRow = await readWorkflowRow(db, existingProp.id, false);
      const blocks = existingProp.record.stream?.blocks;
      const slideState = wfRow?.record.slides.find(s => s.boundSlideId === boundSlideId);
      const adoptedInfo = resolveSlideAdoptedState(blocks, slideState, boundSlideId);
      const hasManualGuards =
        Object.keys(storage.manualBlockGuards ?? {}).length > 0 ||
        Object.keys(storage.manualPlanGuards ?? {}).length > 0 ||
        Boolean(blocks?.plans.some(p => p.blocks.some(b => b.locked)));
      if (adoptedInfo.adopted || hasManualGuards) {
        throw new DocumentError(
          409,
          'BLOCK_VERSION_CONFLICT',
          `草稿 ${existingProp.id} 已包含用户人工锁定、恢复或早选操作，禁止重跑 design_start 覆盖人工操作；请直接使用该 draftId 按最新版本号继续提交剩余块（必要时可回退调用 block_get）`,
          {
            draftId: existingProp.id,
            slideId: boundSlideId,
            latestDraftVersion: existingProp.record.version ?? 1,
            latestBlockVersion: blocks?.version ?? 1,
            recoveryNextStep: `请勿重调 design_start；直接使用 draftId="${existingProp.id}" 与 expectedBlockVersion=${blocks?.version ?? 1} 调用 block_update（必要时调用 block_get）继续`,
          },
        );
      }

      return { replay: null, formalDeck, slideId: boundSlideId };
    }

    const authorizedSlides = scopedDeck(formalDeck, access).slides;
    if (formalDeck.pptxSource || formalDeck.slides.length !== 1 || authorizedSlides.length !== 1) {
      throw new DocumentError(
        422,
        'DESIGN_START_SINGLE_BLANK_COVER_ONLY',
        'design_start 仅限空白单页封面/扉页/开场页首轮启动；多页文稿或导入旧稿请使用 draft_begin → design_plan → block_update',
        { deckSlideCount: formalDeck.slides.length, authorizedSlideCount: authorizedSlides.length },
      );
    }

    const targetSlide = authorizedSlides[0];
    if (input.slideId && input.slideId !== targetSlide.id) {
      throw new DocumentError(404, 'SLIDE_NOT_FOUND', `目标页面 ${input.slideId} 在当前单页文稿中不存在`);
    }
    if (targetSlide.layout && nonCoverSlideLayouts.has(targetSlide.layout.type)) {
      throw new DocumentError(
        422,
        'DESIGN_START_COVER_ONLY',
        `当前页面版式为 ${targetSlide.layout.type}（非封面/扉页/开场页），不能使用 design_start`,
      );
    }
    if (!isBlankCoverOrOpeningSlide(targetSlide)) {
      throw new DocumentError(
        422,
        'DESIGN_START_NOT_BLANK',
        '当前页面已有内容或备注，禁止用 design_start 覆盖已有文稿；请先读取并按需增量修改',
        { slideId: targetSlide.id },
      );
    }

    const activeBuilding = (
      await db.query<{ id: string }>(
        "SELECT id FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND record->>'status'='building' LIMIT 1",
        [input.deckId, access.actor.id],
      )
    ).rows[0];
    if (activeBuilding) {
      throw new DocumentError(
        409,
        'DRAFT_ALREADY_ACTIVE',
        `当前已存在进行中的草稿 ${activeBuilding.id}，请直接在该草稿上继续提交内容块，勿重复调用 design_start`,
        { draftId: activeBuilding.id },
      );
    }

    return { replay: null, formalDeck, slideId: targetSlide.id };
  });

  if (precheck.replay) {
    return precheck.replay;
  }

  // Compute palette, typography, joint text/visual/meta layout, and block plans BEFORE beginDraft so any overflow/plan error leaves 0 ghost proposals!
  const { formalDeck, slideId } = precheck;
  const singleLineTitle = input.title.replace(/\s+/g, ' ').trim();
  const conciseIntent =
    input.intent?.trim() ||
    `围绕《${singleLineTitle.slice(0, 48)}》建立清晰的${roleNorm === 'title' ? '扉页' : roleNorm === 'opening' ? '开场页' : '封面'}主次焦点与视觉锚点`;
  const palette = resolveCoverPalette(input.palette, formalDeck);
  const headingFont = formalDeck.theme?.fonts.heading ?? 'Noto Sans CJK SC';
  const bodyFont = formalDeck.theme?.fonts.body ?? 'Noto Sans CJK SC';

  const layoutA = buildDirectionTitleAndZones(
    dirA,
    { title: input.title, subtitle: input.subtitle, eyebrow: input.eyebrow },
    palette,
    headingFont,
    varASpecCheck.normalizedIds,
  );
  const layoutB =
    effectiveMode === 'studio' && varBSpecCheck
      ? buildDirectionTitleAndZones(
          dirB,
          { title: input.title, subtitle: input.subtitle, eyebrow: input.eyebrow },
          palette,
          headingFont,
          varBSpecCheck.normalizedIds,
        )
      : null;

  const mainPlanBlocks = buildFollowupBlockPlan(input.blocks, input.nextBlocks, layoutA, conciseIntent);
  const blocksA =
    effectiveMode === 'studio'
      ? buildFollowupBlockPlan(input.variants?.[0]?.blocks ?? input.blocks, input.nextBlocks, layoutA, conciseIntent)
      : mainPlanBlocks;
  const blocksB =
    effectiveMode === 'studio' && layoutB
      ? buildFollowupBlockPlan(input.variants?.[1]?.blocks ?? input.blocks, input.nextBlocks, layoutB, conciseIntent)
      : null;

  const descA = describeDirection(dirA);
  const descB = describeDirection(dirB);
  const varALabel = input.variants?.[0]?.label ?? `方案A · ${descA.shortName}`;
  const varBLabel = input.variants?.[1]?.label ?? `方案B · ${descB.shortName}`;

  // Step 1: Begin draft (or reuse existing draft on partial-failure recovery) and verify concurrent formal blankness atomically
  const begun = await drafts.beginDraft(
    input.deckId,
    {
      title: `${singleLineTitle.slice(0, 48)} · ${effectiveMode === 'studio' ? '专业封面' : '精细封面'}`,
      idempotencyKey: beginKey,
      ...(input.contextId ? { contextId: input.contextId } : {}),
      designMode: effectiveMode,
      blockMode: true,
    },
    access,
  );
  const draftId = begun.draftId;

  try {
    await transaction(async db => {
      const latestFormal = parseDeck(
        (await db.query<{ state: Deck }>('SELECT state FROM decks WHERE id=$1 FOR SHARE', [input.deckId])).rows[0].state,
      );
      const latestFormalSlide = latestFormal.slides.find(s => s.id === slideId);
      if (latestFormal.slides.length !== 1 || !isBlankCoverOrOpeningSlide(latestFormalSlide)) {
        throw new DocumentError(
          409,
          'VERSION_CONFLICT',
          '正式稿在创建草稿瞬间已被并发写入内容，已中止覆盖',
        );
      }

      const existingGuard = (
        await db.query<{ request_hash: string }>(
          'SELECT request_hash FROM proposal_stream_requests WHERE proposal_id=$1 AND idempotency_key=$2',
          [draftId, metaGuardKey],
        )
      ).rows[0];
      if (existingGuard) {
        if (existingGuard.request_hash !== requestHash) {
          throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一 design_start 请求编号携带了不同的参数');
        }
      } else {
        await db.query(
          'INSERT INTO proposal_stream_requests(proposal_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)',
          [draftId, metaGuardKey, requestHash, { stage: 'started' }],
        );
      }
    });

    // Step 2: Commit real visible `title` block FIRST (leveraging v0.4 first-block-before-plan fast visibility!)
    const firstBlockRes = await blockUpdateTool(
      {
        deckId: input.deckId,
        draftId,
        slideId,
        idempotencyKey: titleKey,
        plan: mainPlanBlocks,
        blockId: 'title',
        background: palette.background,
        notes: input.notes ?? `开场导引：阐述《${singleLineTitle.slice(0, 60)}》的核心主题背景。`,
        items: layoutA.titleItems,
        label: `提交首块标题：${singleLineTitle.slice(0, 36)}`,
      },
      access,
    );

    let { draftVersion: latestDraftVersion, blockVersion: latestBlockVersion } = extractVersions(
      firstBlockRes,
      begun.version ?? 1,
      2,
    );

    // Step 3: Save concise 1-page design_plan binding `slideId` with direction-accurate descriptions
    const typography: DesignTypographyPlan = {
      headingFont,
      bodyFont,
      coverTitlePt: layoutA.coverTitlePt,
      slideTitlePt: 32,
      bodyPt: 18,
      rationale: '封面大字号主标题建立第一层级，辅以节制副文与留白',
    };

    const plannedSlide: PlannedSlideSpec = {
      slideId,
      title: singleLineTitle.slice(0, 140),
      intent: conciseIntent,
      composition: input.composition?.trim() || descA.compositionDesc,
      evidence: input.subtitle?.trim() || '基于用户给定主题与真实演示语境',
      assets: [],
      notesRequirement: '点明开场主题主旨，不编造外部数据与虚构出处',
      keySlide: effectiveMode === 'studio',
      stageFocus: 'art_direction',
      candidates: [
        {
          id: 'cand_a',
          label: varALabel,
          composition: `${descA.compositionDesc} (visual: ${layoutA.zones.visual.x},${layoutA.zones.visual.y},${layoutA.zones.visual.width}×${layoutA.zones.visual.height})`,
          focalType: descA.focalType,
        },
        {
          id: 'cand_b',
          label: varBLabel,
          composition: layoutB
            ? `${descB.compositionDesc} (visual: ${layoutB.zones.visual.x},${layoutB.zones.visual.y},${layoutB.zones.visual.width}×${layoutB.zones.visual.height})`
            : descB.compositionDesc,
          focalType: descB.focalType,
        },
      ],
      selectedCandidateId: 'cand_a',
    };

      const savedPlan = await saveDesignPlan(
      {
        deckId: input.deckId,
        draftId,
        idempotencyKey: planKey,
        designMode: effectiveMode,
        blockMode: true,
        goal: conciseIntent,
        audience: input.audience?.trim() || '核心听众与评审嘉宾',
        storyline: `以《${singleLineTitle.slice(0, 48)}》开篇立意，用差异化视觉焦点建立第一印象`,
        palette,
        typography,
        slides: [plannedSlide],
      },
      access,
    );
    const coverSlideSpec =
      'activeSlideSpec' in savedPlan && savedPlan.activeSlideSpec
        ? {
            rhythm: savedPlan.activeSlideSpec.rhythm,
            compositionType: savedPlan.activeSlideSpec.compositionType,
            targetWhitespace: savedPlan.activeSlideSpec.targetWhitespace,
          }
        : {
            rhythm: 'whitespace' as const,
            compositionType: 'cover-hero' as const,
            targetWhitespace: { min: 0.46, max: 0.9 },
          };

    // Step 4 (Studio only): Derive 2 distinct candidate branches inheriting the real title without fabricating extra blocks
    if (effectiveMode === 'studio' && layoutB && blocksB) {
      const forked = await slideBlockPlanTool(
        {
          deckId: input.deckId,
          draftId,
          slideId,
          idempotencyKey: varPlanKey,
          inheritShared: true,
          variants: [
            {
              variantId: varAId,
              variantLabel: varALabel,
              rationale: input.variants?.[0]?.rationale ?? descA.rationale,
              blocks: blocksA,
            },
            {
              variantId: varBId,
              variantLabel: varBLabel,
              rationale: input.variants?.[1]?.rationale ?? descB.rationale,
              blocks: blocksB,
            },
          ],
        },
        access,
      );
      ({ draftVersion: latestDraftVersion, blockVersion: latestBlockVersion } = extractVersions(
        forked,
        latestDraftVersion,
        latestBlockVersion + 1,
      ));

      if (dirA !== dirB) {
        const repositionedB = await blockUpdateTool(
          {
            deckId: input.deckId,
            draftId,
            slideId,
            variantId: varBId,
            blockId: 'title',
            idempotencyKey: varBTitleKey,
            background: palette.background,
            items: layoutB.titleItems,
            label: `[${varBLabel}] 调整标题至 ${dirB} 差异化构图位`,
          },
          access,
        );
        ({ draftVersion: latestDraftVersion, blockVersion: latestBlockVersion } = extractVersions(
          repositionedB,
          latestDraftVersion,
          latestBlockVersion + 1,
        ));
      }

      const remA = blocksA.filter(b => b.id !== 'title').map(b => b.id);
      const remB = blocksB.filter(b => b.id !== 'title').map(b => b.id);

      const studioPayload = {
        deckId: input.deckId,
        draftId,
        slideId,
        designMode: effectiveMode,
        draftVersion: latestDraftVersion,
        blockVersion: latestBlockVersion,
        committedBlockId: 'title',
        slideSpec: coverSlideSpec,
        layout: {
          direction: dirA,
          titleBounds: layoutA.titleBounds,
          palette: {
            background: palette.background,
            heading: palette.heading,
            text: palette.text,
            accent: palette.accent,
            softAccent: palette.softAccent,
          },
        },
        variants: [
          {
            variantId: varAId,
            label: varALabel,
            direction: dirA,
            titleBounds: layoutA.titleBounds,
            remainingBlocks: remA,
            zones: layoutA.zones,
          },
          {
            variantId: varBId,
            label: varBLabel,
            direction: dirB,
            titleBounds: layoutB.titleBounds,
            remainingBlocks: remB,
            zones: layoutB.zones,
          },
        ],
        nextStep: `首块标题已上屏并派生 ${varAId}(${dirA})/${varBId}(${dirB}) 两套差异化候选。下一步请无需读取状态，直接用 block_update（可传 compact:true 及 graphic 或简洁 items）依次为 ${varAId} 构建 [${remA.join(', ')}]、为 ${varBId} 构建 [${remB.join(', ')}]，完成后 slide_variant_compare → slide_variant_select → slide_render → slide_design_review。`,
      };

      await transaction(async db => {
        const existingDone = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
          db,
          draftId,
          access.actor.id,
          doneKey,
          requestHash,
        );
        if (!existingDone) {
          await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, doneKey, requestHash, studioPayload);
        }
      });
      return { ...studioPayload, duplicate: false };
    }

    const remFine = mainPlanBlocks.filter(b => b.id !== 'title').map(b => b.id);
    const finePayload = {
      deckId: input.deckId,
      draftId,
      slideId,
      designMode: effectiveMode,
      draftVersion: latestDraftVersion,
      blockVersion: latestBlockVersion,
      committedBlockId: 'title',
      slideSpec: coverSlideSpec,
      layout: {
        direction: dirA,
        titleBounds: layoutA.titleBounds,
        palette: {
          background: palette.background,
          heading: palette.heading,
          text: palette.text,
          accent: palette.accent,
          softAccent: palette.softAccent,
        },
        availableZones: layoutA.zones,
      },
      remainingBlocks: remFine,
      nextStep: `首块标题已上屏。下一步请无需读取状态，直接调用 block_update（可传 compact:true 及 graphic 或简洁 items）在 availableZones 内逐块完成 [${remFine.join(', ')}]，随后调用 slide_render → slide_design_review → slides_contact_sheet → presentation_visual_review → draft_finish。`,
    };

    await transaction(async db => {
      const existingDone = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
        db,
        draftId,
        access.actor.id,
        doneKey,
        requestHash,
      );
      if (!existingDone) {
        await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, doneKey, requestHash, finePayload);
      }
    });
    return { ...finePayload, duplicate: false };
  } catch (error) {
    const recoveryMeta = {
      draftId,
      slideId,
      recoveryNextStep: `草稿 ${draftId} 已创建，请勿重复新建新草稿：若参数无误可用相同 idempotencyKey 重试 design_start 续跑，或直接围绕 draftId="${draftId}" 调用 block_get / design_plan / block_update 安全继续`,
    };
    if (error instanceof DocumentError) {
      const existingDetails =
        error.details && typeof error.details === 'object' && !Array.isArray(error.details)
          ? (error.details as Record<string, unknown>)
          : {};
      throw new DocumentError(error.status, error.code, error.message, {
        ...recoveryMeta,
        ...existingDetails,
      });
    }
    throw new DocumentError(
      500,
      'DESIGN_START_PARTIAL_FAILURE',
      error instanceof Error ? error.message : 'design_start 组合初始化未完成',
      recoveryMeta,
    );
  }
}

/**
 * Output-layer compact projection for `block_update({ compact: true })` in `mcp.ts`.
 * Avoids modifying `blockUpdateTool`'s internal return shape while cutting ~85% of repeated JSON echo.
 */
export function compactBlockUpdateResponse(res: Record<string, any>) {
  const block = res.block as
    | { id: string; status: string; bounds?: BlockBounds; objectIds?: string[]; locked?: boolean }
    | undefined;
  const blocksState = res.blocks as BlockState | null | undefined;
  const slideId = res.slideId as string | undefined;
  const planSummary = (blocksState?.plans ?? [])
    .filter(p => !slideId || p.slideId === slideId)
    .map(p => ({
      variantId: p.variantId ?? null,
      ...(p.retired ? { retired: true } : {}),
      ...(p.adopted ? { adopted: true } : {}),
      remainingBlocks: p.blocks.filter(b => b.status !== 'done').map(b => b.id),
      ...(p.blocks.some(b => b.locked) ? { lockedBlocks: p.blocks.filter(b => b.locked).map(b => b.id) } : {}),
    }));
  const pf = res.pendingFeedback as { blockFeedback?: unknown[]; workflowFeedback?: unknown[] } | undefined;
  const hasFeedback = Boolean((pf?.blockFeedback?.length ?? 0) > 0 || (pf?.workflowFeedback?.length ?? 0) > 0);

  return {
    deckId: res.deckId,
    draftId: res.draftId,
    draftVersion: res.draftVersion,
    blockVersion: res.blockVersion,
    groups: res.groups,
    slideId: res.slideId,
    variantId: res.variantId ?? null,
    block: block
      ? {
          id: block.id,
          status: block.status,
          ...(block.bounds ? { bounds: block.bounds } : {}),
          objectCount: block.objectIds?.length ?? 0,
          ...(block.locked ? { locked: true } : {}),
        }
      : undefined,
    plans: planSummary,
    ...(res.slideMetrics ? { slideMetrics: res.slideMetrics } : {}),
    ...(hasFeedback ? { pendingFeedback: pf } : {}),
    ...(res.duplicate ? { duplicate: true } : {}),
  };
}
