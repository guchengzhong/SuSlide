import { resolvedSlide, type Deck, type Element, type Slide } from '@suslide/document';

export type SemanticSource = 'human' | 'agent' | 'native' | 'inferred';
export type SemanticStatus = 'valid' | 'stale' | 'invalid';

export type SemanticRole = {
  objectId: string;
  role: string;
};

export type SemanticRelation = {
  from: string;
  to: string;
  meaning: string;
  connectorId?: string;
};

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
};

export type SemanticSlideEntry = {
  slideId: string;
  title: string;
  intent?: string;
  blocks: SemanticBlock[];
};

export type DeckSemanticsResponse = {
  revision: number;
  deck: {
    title: string;
    intent?: string;
    audience?: string;
  };
  slides: SemanticSlideEntry[];
};

export type SemanticUpsertBody = {
  slideId: string;
  blockId: string;
  objectIds: string[];
  title: string;
  intent: string;
  kind: string;
  expectedRevision: number;
  idempotencyKey: string;
};

export const semanticKindOptions = [
  { value: 'title', label: '标题主旨' },
  { value: 'hero', label: '核心主视觉' },
  { value: 'content', label: '论点正文' },
  { value: 'comparison', label: '对照结构' },
  { value: 'diagram', label: '机制拓扑图' },
  { value: 'chart', label: '数据图表' },
  { value: 'table', label: '数据表格' },
  { value: 'metrics', label: '指标摘要' },
  { value: 'callout', label: '结论强调' },
  { value: 'footer', label: '来源与页脚' },
] as const;

const kindLabelMap: Record<string, string> = Object.fromEntries(
  semanticKindOptions.map(item => [item.value, item.label]),
);

export function formatSemanticKind(kind: string): string {
  return kindLabelMap[kind] ?? (kind.trim() || '内容分组');
}

export const semanticSourceLabels: Record<SemanticSource, string> = {
  human: '人工确认',
  agent: 'Agent 标注',
  native: '原生结构',
  inferred: '自动推断',
};

export const semanticStatusLabels: Record<SemanticStatus, string> = {
  valid: '有效',
  stale: '待确认更新',
  invalid: '已失效',
};

export function needsSemanticConfirmation(block: Pick<SemanticBlock, 'source' | 'status'>): boolean {
  return block.status === 'stale' || block.status === 'invalid' || block.source === 'inferred';
}

export function buildSemanticsGetUrl(
  deckId: string,
  options: { slideId?: string; query?: string } = {},
): string {
  const params = new URLSearchParams();
  const q = (options.query ?? '').trim().slice(0, 120);
  if (options.slideId && !q) {
    params.set('slideId', options.slideId);
  } else if (options.slideId && q) {
    // Allow explicit slide filter only when caller specifies both; cross-slide search omits slideId.
    params.set('slideId', options.slideId);
  }
  if (q) {
    params.set('q', q);
  }
  const qs = params.toString();
  return `/api/decks/${encodeURIComponent(deckId)}/semantics${qs ? `?${qs}` : ''}`;
}

export type SemanticsFetchGuardInput = {
  requestSeq: number;
  latestAppliedSeq: number;
  requestKey: string;
  activeKey: string;
};

export function shouldAcceptSemanticsResponse(input: SemanticsFetchGuardInput): boolean {
  if (input.requestSeq <= input.latestAppliedSeq) return false;
  return input.requestKey === input.activeKey;
}

export function validateSemanticUpsertInput(
  raw: {
    slideId: string;
    blockId: string;
    objectIds: readonly string[];
    title: string;
    intent: string;
    kind: string;
    expectedRevision: number;
    idempotencyKey: string;
  },
  formalSlide: Slide | undefined,
): { ok: true; payload: SemanticUpsertBody } | { ok: false; error: string } {
  if (!formalSlide || formalSlide.id !== raw.slideId) {
    return { ok: false, error: '目标页面不存在或已切换，请刷新后重试。' };
  }
  const blockId = raw.blockId.trim();
  if (!blockId || blockId.length > 100 || !/^[a-zA-Z0-9_-]+$/.test(blockId)) {
    return { ok: false, error: '语义块标识格式无效。' };
  }
  const trimmedIds = raw.objectIds.map(id => id.trim());
  if (trimmedIds.length === 0 || trimmedIds.some(id => !id)) {
    return { ok: false, error: '请先在正式稿画布选中至少 1 个有效对象。' };
  }
  const existingIds = new Set(formalSlide.elements.map(e => e.id));
  const uniqueIds = [...new Set(trimmedIds)];
  const missingIds = uniqueIds.filter(id => !existingIds.has(id));
  if (missingIds.length === uniqueIds.length) {
    return { ok: false, error: '关联对象已不存在，请先在正式稿画布选中至少 1 个有效对象。' };
  }
  if (missingIds.length > 0) {
    return {
      ok: false,
      error: `原选区中有 ${missingIds.length} 个对象已删除或失效，不能悄悄缩减为子集提交；请重新核对并显式选择当前有效对象。`,
    };
  }
  if (uniqueIds.length > 100) {
    return { ok: false, error: '单个语义块最多关联 100 个对象。' };
  }
  const title = raw.title.trim();
  if (!title || title.length > 120) {
    return { ok: false, error: '语义标题需为 1~120 个字符。' };
  }
  const intent = raw.intent.trim();
  if (!intent || intent.length > 600) {
    return { ok: false, error: '语义意图说明需为 1~600 个字符。' };
  }
  const kind = raw.kind.trim();
  if (!kind || kind.length > 40 || !/^[a-zA-Z0-9_-]+$/.test(kind)) {
    return { ok: false, error: '语义类型标识需为 1~40 位字母、数字、下划线或连字符。' };
  }
  if (!Number.isInteger(raw.expectedRevision) || raw.expectedRevision <= 0) {
    return { ok: false, error: '缺少有效的文稿版本号，请重新读取语义结构。' };
  }
  return {
    ok: true,
    payload: {
      slideId: formalSlide.id,
      blockId,
      objectIds: uniqueIds,
      title,
      intent,
      kind,
      expectedRevision: raw.expectedRevision,
      idempotencyKey: raw.idempotencyKey,
    },
  };
}

export function resolveLocateTargetsOnDeck(
  deck: Deck,
  slideId: string,
  objectIds: readonly string[],
): { slideId: string; validObjectIds: string[] } | null {
  const slide = deck.slides.find(s => s.id === slideId);
  if (!slide) return null;
  const present = new Set(slide.elements.map(e => e.id));
  return {
    slideId: slide.id,
    validObjectIds: [...new Set(objectIds.filter(id => present.has(id)))],
  };
}

/**
 * Compute a deterministic fingerprint of the active formal selection.
 * Changes whenever deck, slide, selected object set, or any selected element's version changes (e.g. undo/edit).
 */
export function buildSelectionContextSignature(
  deckId: string | undefined,
  slide: Slide | undefined,
  selectedIds: readonly string[],
): string {
  if (!deckId || !slide || !selectedIds.length) return '';
  const selectedSet = new Set(selectedIds);
  const items = slide.elements
    .filter(e => selectedSet.has(e.id))
    .map(e => `${e.id}@${e.version}:${e.locked ? 'L' : 'U'}`)
    .sort();
  if (!items.length) return '';
  return `${deckId}:${slide.id}:${items.join(',')}`;
}

export function evaluateSelectionRestructureEligibility(
  slide: Slide | undefined,
  selectedIds: readonly string[],
): { allowed: boolean; reason?: string } {
  if (!slide || !selectedIds.length) {
    return { allowed: false, reason: '请先在正式稿画布中选择对象' };
  }
  const selectedSet = new Set(selectedIds);
  const elements = slide.elements.filter(e => selectedSet.has(e.id));
  if (!elements.length) {
    return { allowed: false, reason: '所选对象不在当前正式稿页面中' };
  }
  const locked = elements.find(e => e.locked);
  if (locked) {
    return {
      allowed: false,
      reason: `所选对象包含已锁定项「${locked.name}」，解锁或取消选中锁定项后才可开启选区内重构`,
    };
  }
  for (const g of slide.groups ?? []) {
    const hasSelected = g.objectIds.some(id => selectedSet.has(id));
    const hasExternal = g.objectIds.some(id => !selectedSet.has(id));
    if (hasSelected && hasExternal) {
      return {
        allowed: false,
        reason: `仅选中了组合「${g.name}」的部分成员，请选中完整组合或先取消组合后再开启选区内重构`,
      };
    }
  }
  return { allowed: true };
}

const sourcePriority: Record<SemanticSource, number> = {
  human: 4,
  agent: 3,
  native: 2,
  inferred: 1,
};

export type SelectionSemanticSummary = {
  objectCount: number;
  matchedBlocks: SemanticBlock[];
  primaryBlock?: SemanticBlock;
  headline: string;
  intentHint?: string;
  needsConfirm: boolean;
  hasInvalid: boolean;
};

export function summarizeSelectionSemantics(
  slide: Slide | undefined,
  selectedIds: readonly string[],
  blocks: readonly SemanticBlock[] | undefined,
): SelectionSemanticSummary {
  if (!slide) {
    return { objectCount: 0, matchedBlocks: [], headline: '', needsConfirm: false, hasInvalid: false };
  }
  const selectedSet = new Set(selectedIds);
  const selectedElements = slide.elements.filter(e => selectedSet.has(e.id));
  const count = selectedElements.length;
  if (count === 0) {
    return { objectCount: 0, matchedBlocks: [], headline: '', needsConfirm: false, hasInvalid: false };
  }

  const candidates = (blocks ?? [])
    .filter(b => b.slideId === slide.id && b.objectIds.some(id => selectedSet.has(id)))
    .map(block => {
      const overlap = block.objectIds.filter(id => selectedSet.has(id)).length;
      const exact = overlap === count && overlap === block.objectIds.length;
      return { block, overlap, exact };
    })
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        sourcePriority[b.block.source] - sourcePriority[a.block.source] ||
        b.overlap - a.overlap ||
        a.block.id.localeCompare(b.block.id),
    );

  if (candidates.length > 0) {
    const primary = candidates[0].block;
    const matchedBlocks = candidates.map(c => c.block);
    const hasInvalid = matchedBlocks.some(b => b.status === 'invalid');
    const needsConfirm = matchedBlocks.some(needsSemanticConfirmation);
    const suffix =
      matchedBlocks.length > 1
        ? ` 等 ${matchedBlocks.length} 个语义块`
        : primary.status === 'invalid'
          ? ' · 已失效'
          : primary.status === 'stale' || primary.source === 'inferred'
            ? ' · 待确认'
            : '';
    return {
      objectCount: count,
      matchedBlocks,
      primaryBlock: primary,
      headline: `${primary.title}${suffix}`,
      intentHint: primary.intent,
      needsConfirm,
      hasInvalid,
    };
  }

  const fullGroup = (slide.groups ?? []).find(
    g => g.objectIds.length === count && g.objectIds.every(id => selectedSet.has(id)),
  );
  if (fullGroup) {
    return {
      objectCount: count,
      matchedBlocks: [],
      headline: fullGroup.name,
      needsConfirm: false,
      hasInvalid: false,
    };
  }
  if (count === 1) {
    return {
      objectCount: 1,
      matchedBlocks: [],
      headline: selectedElements[0].name,
      needsConfirm: false,
      hasInvalid: false,
    };
  }
  return {
    objectCount: count,
    matchedBlocks: [],
    headline: `${count} 个画布对象`,
    needsConfirm: false,
    hasInvalid: false,
  };
}

function elementBoundsOnSlide(el: Pick<Element, 'geometry'>): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  const g = el.geometry;
  const cx = g.x + g.width / 2;
  const cy = g.y + g.height / 2;
  const rad = ((g.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const hw = (g.width / 2) * cos + (g.height / 2) * sin;
  const hh = (g.width / 2) * sin + (g.height / 2) * cos;
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
}

export type FloatingBarPlacement = {
  visible: boolean;
  placement: 'above' | 'below' | 'dock-top';
  leftPx: number;
  topPx: number;
  selectionBounds: { x: number; y: number; width: number; height: number };
};

export function computeFloatingSelectionBarPlacement(input: {
  slide: Slide | undefined;
  selectedIds: readonly string[];
  canvasWidth: number;
  readOnly: boolean;
  inPreview: boolean;
  showingCandidateStage: boolean;
  editingText: boolean;
  presenting: boolean;
}): FloatingBarPlacement {
  const empty: FloatingBarPlacement = {
    visible: false,
    placement: 'above',
    leftPx: 0,
    topPx: 0,
    selectionBounds: { x: 0, y: 0, width: 0, height: 0 },
  };
  if (
    !input.slide ||
    input.readOnly ||
    input.inPreview ||
    input.showingCandidateStage ||
    input.editingText ||
    input.presenting ||
    !input.selectedIds.length ||
    input.canvasWidth <= 0
  ) {
    return empty;
  }

  const resolved = resolvedSlide(input.slide);
  const selectedSet = new Set(input.selectedIds);
  const targets = resolved.elements.filter(e => selectedSet.has(e.id));
  if (!targets.length) return empty;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of targets) {
    const b = elementBoundsOnSlide(el);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }

  const scale = input.canvasWidth / 1280;
  const canvasHeight = (input.canvasWidth * 9) / 16;
  const topScaled = minY * scale;
  const bottomScaled = maxY * scale;
  const centerXScaled = ((minX + maxX) / 2) * scale;
  const marginX = Math.min(180, input.canvasWidth * 0.25);
  const leftPx = Math.round(
    Math.max(marginX, Math.min(input.canvasWidth - marginX, centerXScaled)),
  );

  let placement: FloatingBarPlacement['placement'] = 'above';
  let topPx = Math.round(topScaled - 12);
  if (topScaled >= 56) {
    placement = 'above';
    topPx = Math.round(topScaled - 10);
  } else if (canvasHeight - bottomScaled >= 56) {
    placement = 'below';
    topPx = Math.round(bottomScaled + 10);
  } else {
    placement = 'dock-top';
    topPx = -10;
  }

  return {
    visible: true,
    placement,
    leftPx,
    topPx,
    selectionBounds: {
      x: Math.max(0, Math.round(minX)),
      y: Math.max(0, Math.round(minY)),
      width: Math.max(4, Math.round(maxX - minX)),
      height: Math.max(4, Math.round(maxY - minY)),
    },
  };
}

export const quickSelectionPresets = {
  modify: '',
  beautify: '优化所选对象的视觉层次、配色对比、字号比例与细节质感，保留原有核心文字与数据事实不变。',
  rearrange: '重排所选对象的对齐分布、留白间距与版面秩序，使结构清晰均衡且不遮挡周围内容。',
} as const;

export type FrozenSemanticFormContext = {
  mode: 'create' | 'edit';
  frozenDeckId: string;
  frozenSlideId: string;
  frozenObjectIds: string[];
  frozenExpectedRevision: number;
  frozenSelectionKey: string;
  selectionDriftAcknowledged: boolean;
  idempotencyKey: string;
};

export type FrozenSemanticFormEvaluation = {
  deckChanged: boolean;
  revisionStale: boolean;
  latestKnownRevision: number;
  objectsMissing: boolean;
  missingObjectIds: string[];
  selectionChanged: boolean;
  canKeepFrozenObjects: boolean;
  canAdoptCurrentSelection: boolean;
  canSubmit: boolean;
};

export function normalizeSelectionKey(slideId: string, objectIds: readonly string[]): string {
  return `${slideId}:${[...new Set(objectIds)].sort().join(',')}`;
}

export function evaluateFrozenSemanticFormStatus(
  form: FrozenSemanticFormContext,
  live: {
    activeDeckId: string;
    activeSlideId: string;
    activeSelectedIdsOnSlide: readonly string[];
    liveRevision: number;
    serverConflictRevision?: number | null;
    presentObjectIdsOnFrozenSlide?: readonly string[];
  },
): FrozenSemanticFormEvaluation {
  const deckChanged = live.activeDeckId !== form.frozenDeckId;
  const latestKnownRevision = Math.max(
    live.liveRevision,
    live.serverConflictRevision ?? 0,
    form.frozenExpectedRevision,
  );
  const revisionStale =
    live.liveRevision !== form.frozenExpectedRevision ||
    (live.serverConflictRevision !== null &&
      live.serverConflictRevision !== undefined &&
      live.serverConflictRevision >= form.frozenExpectedRevision);
  const presentSet = live.presentObjectIdsOnFrozenSlide
    ? new Set(live.presentObjectIdsOnFrozenSlide)
    : null;
  const missingObjectIds = presentSet
    ? form.frozenObjectIds.filter(id => !presentSet.has(id))
    : [];
  const objectsMissing = form.frozenObjectIds.length === 0 || missingObjectIds.length > 0;
  const liveSelectionKey = normalizeSelectionKey(live.activeSlideId, live.activeSelectedIdsOnSlide);
  const selectionChanged =
    objectsMissing || (!form.selectionDriftAcknowledged && liveSelectionKey !== form.frozenSelectionKey);
  const canKeepFrozenObjects = !deckChanged && !objectsMissing;
  const canAdoptCurrentSelection =
    !deckChanged &&
    live.activeSlideId === form.frozenSlideId &&
    live.activeSelectedIdsOnSlide.length > 0 &&
    (!presentSet || live.activeSelectedIdsOnSlide.every(id => presentSet.has(id)));
  return {
    deckChanged,
    revisionStale,
    latestKnownRevision,
    objectsMissing,
    missingObjectIds,
    selectionChanged,
    canKeepFrozenObjects,
    canAdoptCurrentSelection,
    canSubmit: !deckChanged && !revisionStale && !selectionChanged && !objectsMissing,
  };
}

export type FrozenFloatingTaskContext = {
  frozenDeckId: string;
  frozenSlideId: string;
  frozenObjectIds: string[];
  frozenSignature: string;
};

export type FrozenFloatingTaskEvaluation = {
  authorized: boolean;
  objectsMissing: boolean;
  missingObjectIds: string[];
  targetDrifted: boolean;
  hasLockedObject: boolean;
  canRebindToCurrentSelection: boolean;
  canSubmit: boolean;
  driftReason?: string;
  lockedReason?: string;
};

export function evaluateFrozenFloatingTaskStatus(
  frozen: FrozenFloatingTaskContext,
  live: {
    canRun: boolean;
    readOnly: boolean;
    inPreview: boolean;
    activeDeckId: string;
    activeSlide: Slide | undefined;
    rawSelectedIds: readonly string[];
    scopeMode: 'objects' | 'current';
  },
): FrozenFloatingTaskEvaluation {
  const authorized = Boolean(
    live.canRun &&
      !live.readOnly &&
      !live.inPreview &&
      live.activeSlide &&
      live.activeDeckId === frozen.frozenDeckId &&
      live.activeSlide.id === frozen.frozenSlideId,
  );
  if (!authorized || !live.activeSlide) {
    return {
      authorized: false,
      objectsMissing: false,
      missingObjectIds: [],
      targetDrifted: true,
      hasLockedObject: false,
      canRebindToCurrentSelection: false,
      canSubmit: false,
      driftReason: '当前编辑授权或页面上下文已变化，已阻止切换目标提交。',
    };
  }

  const presentMap = new Map(live.activeSlide.elements.map(e => [e.id, e]));
  const missingFrozen = frozen.frozenObjectIds.filter(id => !presentMap.has(id));
  const rawUnique = [...new Set(live.rawSelectedIds)];
  const missingRaw = rawUnique.filter(id => !presentMap.has(id));
  const missingObjectIds = [...new Set([...missingFrozen, ...missingRaw])];
  const objectsMissing = frozen.frozenObjectIds.length === 0 || missingObjectIds.length > 0;

  const validLiveIds = rawUnique.filter(id => presentMap.has(id));
  const liveSignature = buildSelectionContextSignature(live.activeDeckId, live.activeSlide, validLiveIds);
  const selectionSetChanged =
    normalizeSelectionKey(live.activeSlide.id, validLiveIds) !==
    normalizeSelectionKey(frozen.frozenSlideId, frozen.frozenObjectIds);
  const targetDrifted = objectsMissing || selectionSetChanged || liveSignature !== frozen.frozenSignature;

  const frozenHasLocked = frozen.frozenObjectIds.some(id => Boolean(presentMap.get(id)?.locked));
  const liveHasLocked = validLiveIds.some(id => Boolean(presentMap.get(id)?.locked));
  const hasLockedObject =
    live.scopeMode === 'objects' ? (targetDrifted ? liveHasLocked : frozenHasLocked) : false;

  const canRebindToCurrentSelection =
    authorized && validLiveIds.length > 0 && !(live.scopeMode === 'objects' && liveHasLocked);

  let driftReason: string | undefined;
  if (missingFrozen.length > 0) {
    driftReason =
      missingFrozen.length < frozen.frozenObjectIds.length
        ? `原授权选区中有 ${missingFrozen.length} 个对象已删除或失效，不能自动缩减对象范围提交；请核对后重新确认当前选区。`
        : '原授权选区对象已不存在，请重新选择有效对象。';
  } else if (targetDrifted) {
    driftReason = '画布选区或对象版本已变更，禁止在原授权范围外静默切换目标；请核对后确认当前选区或取消。';
  }

  const lockedReason =
    frozenHasLocked || liveHasLocked
      ? '所选对象包含已锁定项，请先解锁或取消选中锁定项后再执行修改。'
      : undefined;

  return {
    authorized: true,
    objectsMissing,
    missingObjectIds,
    targetDrifted,
    hasLockedObject,
    canRebindToCurrentSelection,
    canSubmit:
      !targetDrifted &&
      !(live.scopeMode === 'objects' && (frozen.frozenObjectIds.length === 0 || frozenHasLocked)),
    ...(driftReason ? { driftReason } : {}),
    ...(lockedReason ? { lockedReason } : {}),
  };
}

