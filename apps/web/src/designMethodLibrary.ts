import type { ReferenceLayoutProfile, VisualWorkflowStage } from '@suslide/document';

export const maxSavedDesignMethods = 24;
export const maxAppliedDesignMethods = 3;
export const maxDesignMethodNameLength = 48;
export const maxDesignMethodSummaryLength = 320;
export const maxDesignMethodInjectionChars = 520;
export const maxTaskPromptLength = 4000;
export const designMethodBrowserNotice = '仅保存在此浏览器 · 按当前账号隔离';

const promptAppendixMarker = '[附加版式参考方法｜';

export type SavedDesignMethod = {
  id: string;
  name: string;
  summary: string;
  tags: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ExtractedDesignMethodDraft = {
  name: string;
  summary: string;
  tags: string[];
};

export type VisionBadgeState = 'unverified' | 'partial' | 'verified' | 'needs_human';

export type VisionBadgeInfo = {
  state: VisionBadgeState;
  shortLabel: '未验证' | '部分' | '已验证' | '需人工';
  label: string;
  detail: string;
  verifiedSlideCount: number;
  totalSlideCount: number;
  overviewVerified: boolean;
};

export type VisionVerificationWorkflowLike = {
  stage: VisualWorkflowStage;
  visionUnavailableDetected: boolean;
  humanReviewRequired: boolean;
  control?: {
    state: 'active' | 'paused' | 'human_takeover';
  };
  slides: readonly {
    status: string;
    visionStatus?: 'verified' | 'unavailable' | 'unverified';
    visualAccepted: boolean;
    humanApproved?: boolean;
  }[];
  overviewReview: {
    completed: boolean;
    visionStatus: 'verified' | 'unavailable' | 'unverified';
    visualAccepted: boolean;
  } | null;
};

const knownArchetypeLabels: Record<string, string> = {
  'cover-minimal': '极简封面',
  'split-visual': '双栏图文',
  'data-chart': '数据图表',
  'data-table': '结构表格',
  'diagram-flow': '流程架构',
  'editorial-balanced': '均衡叙事',
  'stacked-cards': '多块排布',
  'text-dense': '重点文本',
  'visual-stage': '视觉中心',
  'empty-canvas': '留白画布',
  hero: '焦点主视觉',
  split: '分栏对比',
  diagram: '图示结构',
  chart: '图表主叙事',
  table: '表格对账',
  visual: '图像主导',
  minimal: '克制留白',
};

const alignLabels: Record<'left' | 'center' | 'right', string> = {
  left: '左对齐',
  center: '居中对齐',
  right: '右对齐',
};

function cleanInlineText(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function safeHex(value: string | undefined, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback;
}

function clampNum(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function designMethodStorageKey(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) return '';
  return `mappt.designMethods.v1.${encodeURIComponent(trimmed)}`;
}

export function sanitizeDesignMethodName(raw: string): string {
  const cleaned = cleanInlineText(raw).slice(0, maxDesignMethodNameLength).trim();
  return cleaned || '未命名设计方法';
}

export function sanitizeDesignMethodSummary(raw: string): string {
  return cleanInlineText(raw).slice(0, maxDesignMethodSummaryLength).trim();
}

export function sanitizeDesignMethodTags(tags: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const result: string[] = [];
  for (const entry of tags) {
    if (typeof entry !== 'string') continue;
    const cleaned = cleanInlineText(entry).slice(0, 28);
    if (cleaned && !result.includes(cleaned)) {
      result.push(cleaned);
    }
    if (result.length >= 6) break;
  }
  return result;
}

/**
 * Extract an explainable, editable layout & aesthetic method strictly from geometric/statistical
 * fields of `ReferenceLayoutProfile`. Never reads or retains deck titles, slide text, speaker notes,
 * asset IDs, table/chart labels, or raw explanation strings.
 */
export function extractDesignMethodFromProfile(profile: ReferenceLayoutProfile): ExtractedDesignMethodDraft {
  const leftPx = Math.round(clampNum(profile.margins?.leftPx, 16, 420, 88));
  const rightPx = Math.round(clampNum(profile.margins?.rightPx, 16, 420, 88));
  const topPx = Math.round(clampNum(profile.margins?.topPx, 16, 300, 56));
  const bottomPx = Math.round(clampNum(profile.margins?.bottomPx, 16, 300, 54));

  const wsPct = Math.round(clampNum(profile.whitespace?.averageRatio, 0.1, 0.95, 0.55) * 100);
  const headingPt = Math.round(clampNum(profile.typographyScale?.headingPt, 18, 96, 36));
  const subheadingPt = Math.round(clampNum(profile.typographyScale?.subheadingPt, 14, 72, 22));
  const bodyPt = Math.round(clampNum(profile.typographyScale?.bodyPt, 10, 40, 18));
  const ratio =
    Math.round(clampNum(profile.typographyScale?.headingToBodyRatio, 1, 6, headingPt / Math.max(12, bodyPt)) * 10) / 10;
  const alignKey =
    profile.typographyScale?.dominantAlign === 'center' || profile.typographyScale?.dominantAlign === 'right'
      ? profile.typographyScale.dominantAlign
      : 'left';
  const alignLabel = alignLabels[alignKey];

  const isDark = Boolean(profile.paletteRoles?.isDarkCanvas);
  const bg = safeHex(profile.paletteRoles?.dominantBackground, isDark ? '#0F172A' : '#FFFFFF');
  const ink = safeHex(profile.paletteRoles?.primaryInk, isDark ? '#F8FAFC' : '#17213B');
  const accent = safeHex(profile.paletteRoles?.accentColor, '#3B63E6');
  const contrast = Math.round(clampNum(profile.paletteRoles?.inkContrastRatio, 1, 21, 10) * 10) / 10;

  const avgElements = Math.round(clampNum(profile.gridAndRhythm?.averageElementsPerSlide, 1, 30, 5) * 10) / 10;
  const chartShare = Math.round(clampNum(profile.gridAndRhythm?.chartSlideShare, 0, 1, 0) * 100);
  const diagramShare = Math.round(clampNum(profile.gridAndRhythm?.diagramSlideShare, 0, 1, 0) * 100);
  const tableShare = Math.round(clampNum(profile.gridAndRhythm?.tableSlideShare, 0, 1, 0) * 100);

  const safeArchetypes: string[] = [];
  for (const rawArch of profile.gridAndRhythm?.archetypeSequence ?? []) {
    const mapped = typeof rawArch === 'string' ? knownArchetypeLabels[rawArch] : undefined;
    if (mapped && safeArchetypes[safeArchetypes.length - 1] !== mapped) {
      safeArchetypes.push(mapped);
    }
    if (safeArchetypes.length >= 4) break;
  }

  const canvasLabel = isDark ? '深色高对比' : '浅色留白';
  const rhythmParts: string[] = [];
  if (safeArchetypes.length > 0) {
    rhythmParts.push(`构图节奏倾向「${safeArchetypes.join(' → ')}」`);
  }
  const dataFocus: string[] = [];
  if (chartShare >= 20) dataFocus.push(`图表页约${chartShare}%`);
  if (diagramShare >= 20) dataFocus.push(`图示页约${diagramShare}%`);
  if (tableShare >= 20) dataFocus.push(`表格页约${tableShare}%`);
  if (dataFocus.length > 0) {
    rhythmParts.push(dataFocus.join('、'));
  }

  const name = sanitizeDesignMethodName(`${canvasLabel}版式（留白${wsPct}% · 字号比${ratio}:1）`);
  const summary = sanitizeDesignMethodSummary(
    `版心安全边距左${leftPx}/右${rightPx}/上${topPx}/下${bottomPx}px，保持约${wsPct}%呼吸留白（单页约${avgElements}个视觉元素）；` +
      `字号层级主标题${headingPt}pt/副标题${subheadingPt}pt/正文${bodyPt}pt（比值${ratio}:1，主${alignLabel}）；` +
      `采用${canvasLabel}底色${bg}配主字色${ink}（对比度${contrast}:1）与强调色${accent}` +
      (rhythmParts.length > 0 ? `；${rhythmParts.join('，')}。` : '。'),
  );

  const tags = sanitizeDesignMethodTags([
    `留白 ${wsPct}%`,
    `字号比 ${ratio}:1`,
    `${isDark ? '深色' : '浅色'}对比 ${contrast}:1`,
    `单页 ~${avgElements} 元素`,
  ]);

  return { name, summary, tags };
}

function isValidStoredMethod(item: unknown): item is SavedDesignMethod {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    rec.id.trim().length > 0 &&
    typeof rec.name === 'string' &&
    typeof rec.summary === 'string' &&
    sanitizeDesignMethodSummary(rec.summary).length > 0
  );
}

export function loadDesignMethods(storage: Pick<Storage, 'getItem'>, userId: string): SavedDesignMethod[] {
  const key = designMethodStorageKey(userId);
  if (!key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: SavedDesignMethod[] = [];
    for (const entry of parsed) {
      if (!isValidStoredMethod(entry)) continue;
      const id = entry.id.trim().slice(0, 80);
      if (seen.has(id)) continue;
      seen.add(id);
      const summary = sanitizeDesignMethodSummary(entry.summary);
      if (!summary) continue;
      list.push({
        id,
        name: sanitizeDesignMethodName(entry.name),
        summary,
        tags: sanitizeDesignMethodTags(entry.tags),
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date(0).toISOString(),
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString(),
      });
      if (list.length >= maxSavedDesignMethods) break;
    }
    return list;
  } catch {
    return [];
  }
}

export function saveDesignMethods(
  storage: Pick<Storage, 'setItem'>,
  userId: string,
  methods: readonly SavedDesignMethod[],
): SavedDesignMethod[] {
  const key = designMethodStorageKey(userId);
  const normalized = methods.slice(0, maxSavedDesignMethods).map(m => ({
    id: m.id.trim().slice(0, 80),
    name: sanitizeDesignMethodName(m.name),
    summary: sanitizeDesignMethodSummary(m.summary),
    tags: sanitizeDesignMethodTags(m.tags),
    enabled: Boolean(m.enabled),
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  })).filter(m => m.id.length > 0 && m.summary.length > 0);
  if (key) {
    storage.setItem(key, JSON.stringify(normalized));
  }
  return normalized;
}

export function createSavedDesignMethod(
  methods: readonly SavedDesignMethod[],
  input: {
    id: string;
    name: string;
    summary: string;
    tags?: readonly string[];
    enabled?: boolean;
  },
  nowIso = new Date().toISOString(),
): SavedDesignMethod[] {
  const summary = sanitizeDesignMethodSummary(input.summary);
  if (!summary) {
    throw new Error('设计方法版式建议不能为空');
  }
  const id = input.id.trim().slice(0, 80);
  if (!id) {
    throw new Error('设计方法 ID 无效');
  }
  const entry: SavedDesignMethod = {
    id,
    name: sanitizeDesignMethodName(input.name),
    summary,
    tags: sanitizeDesignMethodTags(input.tags),
    enabled: input.enabled ?? true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return [entry, ...methods.filter(m => m.id !== id)].slice(0, maxSavedDesignMethods);
}

export function reviseSavedDesignMethod(
  methods: readonly SavedDesignMethod[],
  id: string,
  patch: {
    name?: string;
    summary?: string;
    tags?: readonly string[];
    enabled?: boolean;
  },
  nowIso = new Date().toISOString(),
): SavedDesignMethod[] {
  return methods.map(item => {
    if (item.id !== id) return item;
    const nextSummary = patch.summary !== undefined ? sanitizeDesignMethodSummary(patch.summary) : item.summary;
    if (!nextSummary) {
      throw new Error('设计方法版式建议不能为空');
    }
    return {
      ...item,
      name: patch.name !== undefined ? sanitizeDesignMethodName(patch.name) : item.name,
      summary: nextSummary,
      tags: patch.tags !== undefined ? sanitizeDesignMethodTags(patch.tags) : item.tags,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : item.enabled,
      updatedAt: nowIso,
    };
  });
}

export function removeSavedDesignMethod(methods: readonly SavedDesignMethod[], id: string): SavedDesignMethod[] {
  return methods.filter(item => item.id !== id);
}

export function normalizeSelectedDesignMethodIds(
  selectedIds: readonly string[] | undefined,
  methods?: readonly SavedDesignMethod[],
): string[] {
  if (!Array.isArray(selectedIds) || selectedIds.length === 0) return [];
  const validSet = methods ? new Set(methods.map(m => m.id)) : null;
  const out: string[] = [];
  for (const rawId of selectedIds) {
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id || out.includes(id)) continue;
    if (validSet && !validSet.has(id)) continue;
    out.push(id);
    if (out.length >= maxAppliedDesignMethods) break;
  }
  return out;
}

export function resolveActiveDesignMethods(
  methods: readonly SavedDesignMethod[],
  selectedIds: readonly string[] | undefined,
  disabled = false,
): SavedDesignMethod[] {
  if (disabled || !selectedIds?.length || !methods.length) return [];
  const byId = new Map(methods.map(m => [m.id, m]));
  const active: SavedDesignMethod[] = [];
  for (const id of selectedIds) {
    const found = byId.get(id);
    if (found && found.enabled && !active.some(m => m.id === found.id)) {
      active.push(found);
      if (active.length >= maxAppliedDesignMethods) break;
    }
  }
  return active;
}

/**
 * Deterministically compose task prompt with explicitly opted-in design methods:
 * - Never injects unless at least 1 enabled method is explicitly selected and not disabled.
 * - Never injects into object-only micro-edit scope (`scopeKind === 'objects'`).
 * - Never truncates or overrides `userPrompt`; frames layout methods as strictly subordinate.
 * - Strictly caps injected block length (`<= maxDesignMethodInjectionChars`) and total prompt (`<= maxTaskPromptLength`).
 * - Idempotent if called on an already-composed prompt.
 */
export function composePromptWithDesignMethods(
  userPrompt: string,
  methods: readonly SavedDesignMethod[],
  selectedIds: readonly string[] | undefined,
  options: {
    disabled?: boolean;
    scopeKind?: 'pages' | 'deck' | 'objects';
  } = {},
): string {
  if (!userPrompt.trim()) return userPrompt;
  if (options.disabled || options.scopeKind === 'objects') return userPrompt;
  if (userPrompt.includes(promptAppendixMarker)) return userPrompt;

  const active = resolveActiveDesignMethods(methods, selectedIds, false);
  if (active.length === 0) return userPrompt;

  const remainingTotalBudget = maxTaskPromptLength - userPrompt.length;
  const maxAppendix = Math.min(maxDesignMethodInjectionChars, remainingTotalBudget);
  const header = `\n\n${promptAppendixMarker}仅作版式与审美辅助，绝不覆盖上方用户本次直接要求；若与用户要求冲突，严格以上方直接要求为准]`;

  if (maxAppendix < header.length + 20) {
    return userPrompt;
  }

  let block = header;
  let appendedCount = 0;
  const perMethodCap = Math.max(48, Math.floor((maxAppendix - header.length) / active.length) - 4);

  for (const method of active) {
    const prefix = `\n- 《${method.name}》：`;
    const budgetLeft = maxAppendix - block.length;
    if (budgetLeft <= prefix.length + 12) break;
    const summaryCap = Math.min(perMethodCap, budgetLeft - prefix.length);
    const body =
      method.summary.length <= summaryCap
        ? method.summary
        : `${method.summary.slice(0, Math.max(10, summaryCap - 1)).trimEnd()}…`;
    block += `${prefix}${body}`;
    appendedCount++;
  }

  return appendedCount > 0 ? `${userPrompt}${block}` : userPrompt;
}

/**
 * Honest 4-state classifier for the Vision Verification Badge (`真实看图校验`):
 * - `unverified` (`未验证`): No slide or overview has completed real pixel challenge verification yet, and no escalation.
 * - `partial` (`部分`): At least one real pixel review verified, no human-review escalation, but full deck + overview verification is incomplete.
 * - `verified` (`已验证`): Every planned slide (>0) AND the contact-sheet overview passed real pixel challenge verification (`visionStatus === 'verified' && visualAccepted`).
 * - `needs_human` (`需人工`): Vision unavailable, rework limit reached / human review required, human takeover active, or overview finished without full automatic visual acceptance.
 */
export function classifyVisionVerificationBadge(wf: VisionVerificationWorkflowLike): VisionBadgeInfo {
  const totalSlideCount = wf.slides.length;
  const verifiedPassedSlides = wf.slides.filter(
    s => s.status === 'passed' && s.visionStatus === 'verified' && s.visualAccepted,
  ).length;
  const anySlidePixelVerified = wf.slides.some(s => s.visionStatus === 'verified');
  const overviewPixelVerified = wf.overviewReview?.visionStatus === 'verified';
  const overviewFullyVerified = Boolean(
    wf.overviewReview &&
      wf.overviewReview.completed &&
      wf.overviewReview.visionStatus === 'verified' &&
      wf.overviewReview.visualAccepted,
  );

  const hasVisionUnavailable =
    wf.visionUnavailableDetected ||
    wf.overviewReview?.visionStatus === 'unavailable' ||
    wf.slides.some(s => s.visionStatus === 'unavailable');

  const hasUnresolvedHumanEscalation =
    wf.humanReviewRequired ||
    wf.stage === 'human_review' ||
    wf.control?.state === 'human_takeover' ||
    wf.slides.some(s => s.status === 'needs_human_review' && !s.humanApproved) ||
    Boolean(wf.overviewReview && wf.overviewReview.completed && !wf.overviewReview.visualAccepted);

  if (hasVisionUnavailable || hasUnresolvedHumanEscalation) {
    const detail = hasVisionUnavailable
      ? '检测到模型未读取或未能通过真实图像校验码，禁止自动放行，需人工视觉确认'
      : wf.control?.state === 'human_takeover'
        ? '当前草稿已由人工接管，需人工核对视觉版面后确认'
        : '存在达到返工上限或未完成自动视觉验收的页面，需人工视觉复核';
    return {
      state: 'needs_human',
      shortLabel: '需人工',
      label: hasVisionUnavailable ? '真实看图校验：需人工（图像不可读）' : '真实看图校验：需人工',
      detail,
      verifiedSlideCount: verifiedPassedSlides,
      totalSlideCount,
      overviewVerified: overviewFullyVerified,
    };
  }

  if (totalSlideCount > 0 && verifiedPassedSlides === totalSlideCount && overviewFullyVerified) {
    return {
      state: 'verified',
      shortLabel: '已验证',
      label: '真实看图校验：已验证',
      detail: `全部 ${totalSlideCount} 页单页渲染及整稿缩略图总览均已通过随机视觉校验码与硬检查`,
      verifiedSlideCount: verifiedPassedSlides,
      totalSlideCount,
      overviewVerified: true,
    };
  }

  if (anySlidePixelVerified || overviewPixelVerified) {
    const progressText =
      totalSlideCount > 0 && verifiedPassedSlides === totalSlideCount
        ? `单页 ${verifiedPassedSlides}/${totalSlideCount}，待总览`
        : totalSlideCount > 0
          ? `${verifiedPassedSlides}/${totalSlideCount} 页`
          : '进行中';
    return {
      state: 'partial',
      shortLabel: '部分',
      label: `真实看图校验：部分（${progressText}）`,
      detail:
        totalSlideCount > 0 && verifiedPassedSlides === totalSlideCount
          ? '单页看图校验已完成，尚待整稿缩略图总览看图校验通过'
          : `已完成 ${verifiedPassedSlides}/${Math.max(1, totalSlideCount)} 页真实看图通过，其余页面或总览待验证`,
      verifiedSlideCount: verifiedPassedSlides,
      totalSlideCount,
      overviewVerified: overviewFullyVerified,
    };
  }

  return {
    state: 'unverified',
    shortLabel: '未验证',
    label: '真实看图校验：未验证',
    detail: '尚未完成任何页面的真实渲染图像校验码审查',
    verifiedSlideCount: 0,
    totalSlideCount,
    overviewVerified: false,
  };
}
