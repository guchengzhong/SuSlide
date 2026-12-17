import { createHash, randomUUID } from 'node:crypto';
import {
  applyBatch,
  checkDependencies,
  cloneBlockElementsWithFreshIds,
  computeBlockBounds,
  dependenciesFor,
  detectStackedCards,
  DocumentError,
  evaluateSlideHardCheck,
  geometryBounds,
  hasVisibleBlockContent,
  layoutChangedObjectIds,
  parseDeck,
  resolveGeometry,
  slideVisualContentFingerprint,
  tableIds,
  type BlockBounds,
  type BlockPlan,
  type BlockPlanItemInput,
  type BlockState,
  type Deck,
  type Dependency,
  type DesignBlock,
  type DesignBlockStatus,
  type Element,
  type ElementInput,
  type Endpoint,
  type GroupInput,
  type Operation,
  type Slide,
} from '@suslide/document';
import {
  assertAgentOps,
  assertAgentReadSet,
  assertSlide,
  scopedDeck,
  type Access,
  type DB,
} from './auth.ts';
import * as drafts from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { checkAssets, type Actor, type Proposal } from './store.ts';
import {
  assertAgentWorkflowActive,
  computeActiveSlideIndex,
  readWorkflowRow,
  type SlideVariantRecord,
  type VisualSlideState,
  type VisualWorkflowRecord,
  type WorkflowRow,
} from './visual-workflow.ts';

export function stableBlockJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableBlockJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter(k => rec[k] !== undefined)
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableBlockJson(rec[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export const sha256Block = (value: unknown) => createHash('sha256').update(stableBlockJson(value)).digest('hex');
export const uidBlock = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 18)}`;

export type BlockHistorySnapshot = {
  at: string;
  actor: Actor;
  reason: string;
  status: DesignBlockStatus;
  bounds?: BlockBounds;
  elements: ElementInput[];
  groups: GroupInput[];
};

export type BlockHistoryEntry = {
  past: BlockHistorySnapshot[];
  redo: BlockHistorySnapshot[];
};

export type ManualVersionGuardAction = 'restore' | 'copyFromVariant' | 'adoptVariant' | 'lock';

export type ManualVersionGuard = {
  blockVersion: number;
  draftVersion: number;
  action: ManualVersionGuardAction;
  at: string;
};

export type BlockWorkflowStorage = {
  histories: Record<string, BlockHistoryEntry>;
  variantDeletedIds: Record<string, Record<string, number>>;
  manualBlockGuards?: Record<string, ManualVersionGuard>;
  manualPlanGuards?: Record<string, ManualVersionGuard>;
};

export function emptyBlockStorage(): BlockWorkflowStorage {
  return { histories: {}, variantDeletedIds: {}, manualBlockGuards: {}, manualPlanGuards: {} };
}

export async function readBlockStorage(db: DB, draftId: string): Promise<BlockWorkflowStorage> {
  const row = (
    await db.query<{ block_storage: BlockWorkflowStorage | null }>(
      'SELECT block_storage FROM proposal_streams WHERE proposal_id=$1',
      [draftId],
    )
  ).rows[0];
  const raw = row?.block_storage;
  return {
    histories: raw?.histories ?? {},
    variantDeletedIds: raw?.variantDeletedIds ?? {},
    manualBlockGuards: raw?.manualBlockGuards ?? {},
    manualPlanGuards: raw?.manualPlanGuards ?? {},
  };
}

export async function saveBlockStorage(db: DB, draftId: string, storage: BlockWorkflowStorage): Promise<void> {
  await db.query('UPDATE proposal_streams SET block_storage=$2::jsonb WHERE proposal_id=$1', [draftId, storage]);
}

export function createEmptyBlockState(now = new Date().toISOString()): BlockState {
  return {
    version: 1,
    plans: [],
    updatedAt: now,
  };
}

export function ensureBlockState(proposal: Proposal, now = new Date().toISOString()): BlockState {
  if (!proposal.stream) {
    throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到增量草稿流状态');
  }
  if (!proposal.stream.blocks) {
    proposal.stream.blocks = createEmptyBlockState(now);
  }
  return proposal.stream.blocks;
}

export const historyKeyOf = (slideId: string, variantId: string | undefined, blockId: string) =>
  `${slideId}::${variantId ?? ''}::${blockId}`;

export const variantSandboxKeyOf = (slideId: string, variantId: string) => `${slideId}::${variantId}`;

export const planGuardKeyOf = (slideId: string, variantId?: string) => `${slideId}::${variantId ?? ''}`;

export const manualGuardActionLabels: Record<ManualVersionGuardAction, string> = {
  restore: '恢复历史',
  copyFromVariant: '跨候选复制',
  adoptVariant: '采用候选方案',
  lock: '锁定内容块',
};

export function recordManualBlockGuard(
  storage: BlockWorkflowStorage,
  slideId: string,
  variantId: string | undefined,
  blockIds: readonly string[],
  guard: ManualVersionGuard,
) {
  storage.manualPlanGuards ??= {};
  storage.manualBlockGuards ??= {};
  storage.manualPlanGuards[planGuardKeyOf(slideId, variantId)] = guard;
  for (const blockId of blockIds) {
    storage.manualBlockGuards[historyKeyOf(slideId, variantId, blockId)] = guard;
  }
}

export function findPlan(blocks: BlockState, slideId: string, variantId?: string): BlockPlan | undefined {
  return blocks.plans.find(p => p.slideId === slideId && (p.variantId ?? undefined) === (variantId ?? undefined));
}

export function resolveSlideAdoptedState(
  blocks: BlockState | undefined,
  slideState: Pick<VisualSlideState, 'selectedVariantId' | 'earlyAdoptedVariantId'> | undefined,
  slideId: string,
): { adopted: boolean; adoptedVariantId?: string } {
  const planAdoptedVariantId = blocks?.plans.find(
    p => p.slideId === slideId && Boolean(p.variantId) && p.adopted,
  )?.variantId;
  const adoptedVariantId =
    slideState?.earlyAdoptedVariantId ?? slideState?.selectedVariantId ?? planAdoptedVariantId;
  const mainAdopted = Boolean(blocks && findPlan(blocks, slideId, undefined)?.adopted);
  return {
    adopted: Boolean(adoptedVariantId || mainAdopted),
    ...(adoptedVariantId ? { adoptedVariantId } : {}),
  };
}

export function pickNextActiveBlockId(planBlocks: readonly DesignBlock[]): string | undefined {
  return (
    planBlocks.find(b => !b.locked && (b.status === 'building' || b.status === 'rework'))?.id ??
    planBlocks.find(b => !b.locked && b.status === 'planned')?.id ??
    planBlocks.find(b => b.status !== 'done')?.id ??
    planBlocks[planBlocks.length - 1]?.id
  );
}

export function assertUniqueVariantIdAcrossSlides(
  blocks: BlockState | undefined,
  wf: VisualWorkflowRecord | undefined,
  slideId: string,
  variantId: string,
) {
  const usedInOtherPlan = Boolean(blocks?.plans.some(p => p.variantId === variantId && p.slideId !== slideId));
  const usedInOtherWfSlide = Boolean(
    wf &&
      Object.entries(wf.variantsBySlide).some(
        ([sid, list]) => sid !== slideId && list.some(v => v.variantId === variantId),
      ),
  );
  if (usedInOtherPlan || usedInOtherWfSlide) {
    throw new DocumentError(
      409,
      'VARIANT_ID_CONFLICT',
      `候选方案编号 ${variantId} 已在同一草稿的其他页面使用，不同页面的候选方案必须使用独立 variantId`,
      { slideId, variantId },
    );
  }
}

export function assertVariantHasVisibleContent(variant: SlideVariantRecord, blocks?: BlockState) {
  const allIds = variant.slideSnapshot.elements.map(e => e.id);
  if (!hasVisibleBlockContent(variant.slideSnapshot, allIds)) {
    throw new DocumentError(
      422,
      'EMPTY_VARIANT_REJECTED',
      `候选方案《${variant.label}》尚无任何可见视觉内容，禁止用空白、隐藏或仅含计划的候选覆盖页面`,
      { slideId: variant.slideId, variantId: variant.variantId },
    );
  }
  const vPlan = blocks ? findPlan(blocks, variant.slideId, variant.variantId) : undefined;
  if (vPlan && !vPlan.blocks.some(b => hasVisibleBlockContent(variant.slideSnapshot, b.objectIds))) {
    throw new DocumentError(
      422,
      'EMPTY_VARIANT_REJECTED',
      `候选方案《${variant.label}》的分块计划尚无任何可见元素，禁止提前采用空计划覆盖页面`,
      { slideId: variant.slideId, variantId: variant.variantId },
    );
  }
}

export async function captureFormalSlideBaselineDeps(
  db: DB,
  deckId: string,
  slideId: string,
): Promise<Dependency[] | undefined> {
  const row = (await db.query<{ state: Deck }>('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0];
  if (!row) return undefined;
  const formalDeck = parseDeck(row.state);
  const formalSlide = formalDeck.slides.find(s => s.id === slideId);
  if (!formalSlide) return undefined;
  return [{ targetId: slideId, field: 'all', version: formalSlide.version }];
}

export async function assertVariantFormalBaselineFresh(
  db: DB,
  deckId: string,
  variant: SlideVariantRecord,
): Promise<void> {
  if (!variant.formalBaseReadSet?.length) return;
  const row = (await db.query<{ state: Deck }>('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0];
  if (!row) return;
  const formalDeck = parseDeck(row.state);
  try {
    checkDependencies(formalDeck, variant.formalBaseReadSet, []);
  } catch (err) {
    if (err instanceof DocumentError && (err.status === 409 || err.status === 410)) {
      throw new DocumentError(
        409,
        'VERSION_CONFLICT',
        `候选生成期间正式稿目标页面已被协作者修改，禁止用旧候选方案覆盖最新页面内容（${err.message}）`,
        { slideId: variant.slideId, variantId: variant.variantId },
      );
    }
    throw err;
  }
}

export function collectPendingFeedback(
  blocks: BlockState | undefined,
  wf: VisualWorkflowRecord | undefined,
  slideId?: string,
) {
  const blockFeedback: {
    slideId: string;
    variantId?: string;
    blockId: string;
    title: string;
    status: DesignBlockStatus;
    locked: boolean;
    feedback: string[];
  }[] = [];
  for (const plan of blocks?.plans ?? []) {
    if (plan.retired) continue;
    if (slideId && plan.slideId !== slideId) continue;
    for (const blk of plan.blocks) {
      if ((blk.feedback && blk.feedback.length > 0) || blk.status === 'rework') {
        blockFeedback.push({
          slideId: plan.slideId,
          ...(plan.variantId ? { variantId: plan.variantId } : {}),
          blockId: blk.id,
          title: blk.title,
          status: blk.status,
          locked: Boolean(blk.locked),
          feedback: blk.feedback ?? [],
        });
      }
    }
  }
  const workflowFeedback = (wf?.feedback ?? [])
    .filter(f => !slideId || !f.slideId || f.slideId === slideId)
    .slice(-10)
    .map(f => ({
      id: f.id,
      ...(f.slideId ? { slideId: f.slideId } : {}),
      comment: f.comment,
      requestRework: f.requestRework,
      createdAt: f.createdAt,
    }));
  return { blockFeedback, workflowFeedback };
}

export function scopedBlockStateForViewer(blocks: BlockState | undefined, access: Access): BlockState | null {
  if (!blocks) return null;
  if (!access.agent?.slideIds) return blocks;
  const allowed = new Set(access.agent.slideIds);
  return {
    ...blocks,
    ...(blocks.activeSlideId && !allowed.has(blocks.activeSlideId)
      ? { activeSlideId: undefined, activeBlockId: undefined, activeVariantId: undefined }
      : {}),
    plans: blocks.plans.filter(p => allowed.has(p.slideId)),
  };
}

/**
 * Collect all locked element IDs, sub-IDs (table rows/cols/cells, chart series), group IDs,
 * and external connector anchor target IDs on a slide.
 */
export function collectLockedObjectFootprint(
  slide: Slide | undefined,
  lockedBlocks: readonly DesignBlock[],
): {
  elementIds: Set<string>;
  allProtectedIds: Set<string>;
  connectorAnchorTargetIds: Set<string>;
} {
  const elementIds = new Set<string>();
  const allProtectedIds = new Set<string>();
  const connectorAnchorTargetIds = new Set<string>();
  for (const blk of lockedBlocks) {
    for (const id of blk.objectIds) {
      elementIds.add(id);
      allProtectedIds.add(id);
    }
  }
  if (slide) {
    for (const el of slide.elements) {
      if (!elementIds.has(el.id)) continue;
      if (el.table) {
        for (const item of tableIds(el.table)) allProtectedIds.add(item.id);
      }
      if (el.chart) {
        for (const ser of el.chart.series) allProtectedIds.add(ser.id);
      }
      if (el.connector) {
        if ('objectId' in el.connector.start && !elementIds.has(el.connector.start.objectId)) {
          connectorAnchorTargetIds.add(el.connector.start.objectId);
        }
        if ('objectId' in el.connector.end && !elementIds.has(el.connector.end.objectId)) {
          connectorAnchorTargetIds.add(el.connector.end.objectId);
        }
      }
    }
    for (const grp of slide.groups ?? []) {
      if (grp.objectIds.some(id => elementIds.has(id))) {
        allProtectedIds.add(grp.id);
      }
    }
  }
  return { elementIds, allProtectedIds, connectorAnchorTargetIds };
}

function effectiveOccluderOpacity(el: Element): number {
  if (el.hidden) return 0;
  const baseOpacity = el.style.opacity ?? 1;
  if (baseOpacity <= 0.05) return 0;
  if (el.type === 'line') return 0;
  if (el.type === 'text') {
    return baseOpacity * (el.style.fillOpacity ?? 0);
  }
  if (el.type === 'path') {
    const hasFilledSubpath = Boolean(el.path?.some(p => p.fill));
    return hasFilledSubpath ? baseOpacity * (el.style.fillOpacity ?? 1) : 0;
  }
  if (el.type === 'image') {
    return el.assetId ? baseOpacity : 0;
  }
  if (el.type === 'table' || el.type === 'chart') {
    return baseOpacity;
  }
  return baseOpacity * (el.style.fillOpacity ?? 1);
}

function intersectionArea(a: BlockBounds, b: BlockBounds): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ix * iy;
}

export function assertSlideOpsRespectLockedBlocks(
  slide: Slide | undefined,
  lockedBlocks: readonly DesignBlock[],
  ops: readonly Operation[],
  hasAnyLockedBlockInDraft: boolean,
) {
  if (!ops.length) return;
  for (const op of ops) {
    if (op.type === 'setTheme' && (hasAnyLockedBlockInDraft || lockedBlocks.length > 0)) {
      throw new DocumentError(
        409,
        'BLOCK_LOCKED',
        '草稿中存在用户锁定的内容块，禁止切换整稿主题覆盖已锁定内容块样式',
      );
    }
    if (!lockedBlocks.length || !('slideId' in op) || (slide && op.slideId !== slide.id)) continue;

    const { elementIds, allProtectedIds, connectorAnchorTargetIds } = collectLockedObjectFootprint(slide, lockedBlocks);

    if (op.type === 'deleteSlide') {
      throw new DocumentError(409, 'BLOCK_LOCKED', '该页面包含已锁定的内容块，禁止删除页面', {
        slideId: op.slideId,
      });
    }
    if (op.type === 'applyLayout') {
      throw new DocumentError(409, 'BLOCK_LOCKED', '该页面包含已锁定的内容块，禁止套用整页版式覆盖锁定块', {
        slideId: op.slideId,
      });
    }
    if (op.type === 'setLayout') {
      const changed = layoutChangedObjectIds(slide?.layout, op.layout);
      if (changed.some(id => elementIds.has(id))) {
        throw new DocumentError(409, 'BLOCK_LOCKED', '已锁定内容块中的对象不能修改版式占位符绑定', {
          slideId: op.slideId,
        });
      }
    }
    if (op.type === 'setBackground') {
      const sameBg =
        slide &&
        slide.background.toLowerCase() === op.background.toLowerCase() &&
        (op.followTheme === undefined || (slide.themeBackground ?? null) === (op.followTheme ?? null));
      if (!sameBg) {
        throw new DocumentError(409, 'BLOCK_LOCKED', '该页面存在已锁定内容块，禁止更改页面背景色破坏锁定块对比度', {
          slideId: op.slideId,
        });
      }
    }
    if (op.type === 'reorderElements' && slide && elementIds.size > 0) {
      const oldIndex = new Map(slide.elements.map((e, i) => [e.id, i]));
      const newIndex = new Map(op.objectIds.map((id, i) => [id, i]));
      for (const lockedId of elementIds) {
        const oldL = oldIndex.get(lockedId);
        const newL = newIndex.get(lockedId);
        if (oldL === undefined || newL === undefined) continue;
        for (const [otherId, oldO] of oldIndex.entries()) {
          if (otherId === lockedId) continue;
          const newO = newIndex.get(otherId);
          if (newO === undefined) continue;
          if (oldL < oldO !== newL < newO) {
            throw new DocumentError(409, 'BLOCK_LOCKED', '禁止调整已锁定内容块对象的图层顺序', {
              slideId: op.slideId,
              objectId: lockedId,
            });
          }
        }
      }
    }
    if ('objectId' in op && allProtectedIds.has(op.objectId)) {
      throw new DocumentError(409, 'BLOCK_LOCKED', '目标对象属于已锁定的内容块，禁止移动、修改或删除', {
        slideId: op.slideId,
        objectId: op.objectId,
      });
    }
    if (
      'objectId' in op &&
      connectorAnchorTargetIds.has(op.objectId) &&
      (op.type === 'setGeometry' || op.type === 'deleteElement')
    ) {
      throw new DocumentError(
        409,
        'BLOCK_LOCKED',
        '目标对象的移动或删除会间接改变已锁定内容块中连接线的几何形态',
        { slideId: op.slideId, objectId: op.objectId },
      );
    }
    if ('groupId' in op && allProtectedIds.has(op.groupId)) {
      throw new DocumentError(409, 'BLOCK_LOCKED', '目标组合包含已锁定的内容块对象，禁止解组或修改', {
        slideId: op.slideId,
        groupId: op.groupId,
      });
    }
    if (op.type === 'groupElements' && op.objectIds.some(id => elementIds.has(id))) {
      throw new DocumentError(409, 'BLOCK_LOCKED', '禁止将已锁定内容块的对象重新编组', {
        slideId: op.slideId,
      });
    }
  }
}

/**
 * Post-mutation invariant check on a slide (works identically for BOTH main draft slides AND candidate variant snapshots!):
 * 1) Verifies no locked object was deleted or had its resolved geometry indirectly altered (e.g. via connector anchor or table growth).
 * 2) Verifies no newly added/moved/restyled/reordered opaque element visually covers a locked block at a higher z-layer.
 */
export function assertPostSlideMutationLockedInvariants(
  beforeSlide: Slide | undefined,
  afterSlide: Slide | undefined,
  lockedBlocks: readonly DesignBlock[],
) {
  if (!beforeSlide || !afterSlide || !lockedBlocks.length) return;
  const allLockedIds = new Set(lockedBlocks.flatMap(b => b.objectIds));
  if (!allLockedIds.size) return;

  const beforeIdxMap = new Map(beforeSlide.elements.map((e, i) => [e.id, i]));
  const afterIdxMap = new Map(afterSlide.elements.map((e, i) => [e.id, i]));

  for (const lb of lockedBlocks) {
    for (const objId of lb.objectIds) {
      const beforeEl = beforeSlide.elements.find(e => e.id === objId);
      if (!beforeEl) continue;
      const afterEl = afterSlide.elements.find(e => e.id === objId);
      if (!afterEl) {
        throw new DocumentError(409, 'BLOCK_LOCKED', `禁止删除已锁定内容块《${lb.title}》中的对象`, {
          slideId: afterSlide.id,
          objectId: objId,
        });
      }
      const gBefore = resolveGeometry(beforeSlide, beforeEl);
      const gAfter = resolveGeometry(afterSlide, afterEl);
      if (
        Math.abs(gBefore.x - gAfter.x) > 0.05 ||
        Math.abs(gBefore.y - gAfter.y) > 0.05 ||
        Math.abs(gBefore.width - gAfter.width) > 0.05 ||
        Math.abs(gBefore.height - gAfter.height) > 0.05 ||
        Math.abs(gBefore.rotation - gAfter.rotation) > 0.05
      ) {
        throw new DocumentError(
          409,
          'BLOCK_LOCKED',
          `操作直接或间接改变了已锁定内容块《${lb.title}》对象的几何位置或连接端点`,
          { slideId: afterSlide.id, blockId: lb.id, objectId: objId },
        );
      }

      if (afterEl.hidden) continue;
      const lockedBox = geometryBounds(gAfter);
      const lockedArea = Math.max(1, lockedBox.width * lockedBox.height);
      const lockedAfterIdx = afterIdxMap.get(objId) ?? 0;
      const lockedBeforeIdx = beforeIdxMap.get(objId) ?? 0;

      let cumulativeNewCoverArea = 0;
      for (let i = lockedAfterIdx + 1; i < afterSlide.elements.length; i++) {
        const topEl = afterSlide.elements[i];
        if (allLockedIds.has(topEl.id)) continue;
        const opacity = effectiveOccluderOpacity(topEl);
        if (opacity < 0.45) continue;

        const topBox = geometryBounds(resolveGeometry(afterSlide, topEl));
        const inter = intersectionArea(lockedBox, topBox);
        if (inter <= 0) continue;

        // Ignore pre-existing unlocked element that was already above `objId` with the exact same covering area & opacity
        const prevTopIdx = beforeIdxMap.get(topEl.id);
        const prevTopEl = prevTopIdx !== undefined ? beforeSlide.elements[prevTopIdx] : undefined;
        if (prevTopEl && prevTopIdx !== undefined && prevTopIdx > lockedBeforeIdx) {
          const prevInter = intersectionArea(lockedBox, geometryBounds(resolveGeometry(beforeSlide, prevTopEl)));
          if (inter <= prevInter + 1 && opacity <= effectiveOccluderOpacity(prevTopEl) + 0.02) {
            continue;
          }
        }

        cumulativeNewCoverArea += inter;
        if (inter / lockedArea >= 0.18 || cumulativeNewCoverArea / lockedArea >= 0.22) {
          throw new DocumentError(
            409,
            'BLOCK_LOCKED',
            `不透明新元素《${topEl.name}》遮挡覆盖了已锁定内容块《${lb.title}》，禁止用上层色块遮盖锁定内容`,
            { slideId: afterSlide.id, lockedBlockId: lb.id, occludingObjectId: topEl.id },
          );
        }
      }
    }
  }
}

/**
 * Enforce server-side block locking against ALL draft write operations (`draft_update`, `slide_create`,
 * `slide_redesign`, `slide_layout`, `slide_repair`, `setTheme`, `deleteElement`, `block_update`, etc.).
 */
export function assertOpsRespectLockedBlocks(proposal: Proposal, ops: readonly Operation[]) {
  const blocks = proposal.stream?.blocks;
  if (!blocks || !ops.length) return;

  const hasAnyLockedBlockInDraft = blocks.plans.some(p => !p.retired && p.blocks.some(b => b.locked));
  if (!hasAnyLockedBlockInDraft) return;

  const lockedBySlide = new Map<string, DesignBlock[]>();
  for (const plan of blocks.plans) {
    if (plan.variantId || plan.retired) continue;
    const locked = plan.blocks.filter(b => b.locked);
    if (locked.length) {
      lockedBySlide.set(plan.slideId, [...(lockedBySlide.get(plan.slideId) ?? []), ...locked]);
    }
  }

  for (const op of ops) {
    if (op.type === 'setTheme') {
      throw new DocumentError(
        409,
        'BLOCK_LOCKED',
        '草稿中存在用户锁定的内容块，禁止切换整稿主题覆盖已锁定内容块样式',
      );
    }
    if (!('slideId' in op)) continue;
    const slideLocked = lockedBySlide.get(op.slideId) ?? [];
    if (!slideLocked.length) continue;
    const slide = proposal.draft.slides.find(s => s.id === op.slideId);
    assertSlideOpsRespectLockedBlocks(slide, slideLocked, [op], hasAnyLockedBlockInDraft);
  }
}

export function assertPostApplyDraftLockedInvariants(
  proposalBefore: Proposal,
  beforeDeck: Deck,
  afterDeck: Deck,
  ops: readonly Operation[],
) {
  const blocks = proposalBefore.stream?.blocks;
  if (!blocks || !ops.length) return;
  const touchedSlideIds = new Set(ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])));
  if (ops.some(op => !('slideId' in op))) {
    for (const s of beforeDeck.slides) touchedSlideIds.add(s.id);
  }
  for (const slideId of touchedSlideIds) {
    const mainPlan = findPlan(blocks, slideId, undefined);
    const locked = mainPlan?.blocks.filter(b => b.locked) ?? [];
    if (!locked.length) continue;
    assertPostSlideMutationLockedInvariants(
      beforeDeck.slides.find(s => s.id === slideId),
      afterDeck.slides.find(s => s.id === slideId),
      locked,
    );
  }
}

export function assertSlideHasNoLockedBlocksForReplacement(
  proposal: Proposal,
  slideId: string,
  variantId?: string,
) {
  const blocks = proposal.stream?.blocks;
  if (!blocks) return;
  const plan = findPlan(blocks, slideId, variantId);
  const locked = plan?.blocks.filter(b => b.locked) ?? [];
  if (locked.length > 0) {
    throw new DocumentError(
      409,
      'BLOCK_LOCKED',
      `当前${variantId ? '候选分支' : '页面'}存在已锁定内容块（${locked.map(b => b.title).join('、')}），禁止整页替换或覆盖锁定内容块`,
      { slideId, ...(variantId ? { variantId } : {}), lockedBlockIds: locked.map(b => b.id) },
    );
  }
}

export function assertVariantBlocksComplete(
  proposal: Proposal,
  slideId: string,
  variantId: string,
  variantSlideSnapshot?: Slide,
) {
  const blocks = proposal.stream?.blocks;
  if (!blocks) return;
  const vPlan = findPlan(blocks, slideId, variantId);
  if (!vPlan) return;
  if (vPlan.retired) {
    throw new DocumentError(409, 'VARIANT_RETIRED', '该候选分支已停用，不能选用');
  }
  const unfinished = vPlan.blocks.filter(
    b =>
      b.status === 'planned' ||
      b.status === 'building' ||
      b.status === 'rework' ||
      (variantSlideSnapshot ? !hasVisibleBlockContent(variantSlideSnapshot, b.objectIds) : b.objectIds.length === 0),
  );
  if (unfinished.length > 0) {
    throw new DocumentError(
      409,
      'BLOCKS_INCOMPLETE',
      `候选方案《${vPlan.variantLabel ?? variantId}》仍有未完成或无可见内容的内容块（${unfinished.map(b => b.title).join('、')}），请完成后再选用`,
      { slideId, variantId, unfinishedBlockIds: unfinished.map(b => b.id) },
    );
  }
}

export function assertSlideBlocksReadyForReview(
  proposal: Proposal,
  wf: VisualWorkflowRecord,
  slideId: string,
  options: { requireComplete: boolean },
) {
  const blocks = proposal.stream?.blocks;
  const mainPlan = blocks ? findPlan(blocks, slideId, undefined) : undefined;
  if (wf.blockMode && !mainPlan) {
    const hasVariantPlans = Boolean(
      blocks?.plans.some(p => p.slideId === slideId && Boolean(p.variantId) && !p.retired),
    );
    throw new DocumentError(
      409,
      hasVariantPlans ? 'KEY_SLIDE_VARIANTS_REQUIRED' : 'BLOCKS_INCOMPLETE',
      hasVariantPlans
        ? '当前页候选分支尚未选定落入草稿，请先完成比较并选用候选方案（或由用户采用候选）后再提交单页审查'
        : '分块创作模式下当前页尚未通过 slide_block_plan / block_update 提交任何内容块，不能直接审查通过',
      { slideId },
    );
  }
  if (!mainPlan || !options.requireComplete) return;
  const slide = proposal.draft.slides.find(s => s.id === slideId);
  const unfinished = mainPlan.blocks.filter(
    b =>
      b.status === 'planned' ||
      b.status === 'building' ||
      b.status === 'rework' ||
      (slide ? !hasVisibleBlockContent(slide, b.objectIds) : b.objectIds.length === 0),
  );
  if (unfinished.length > 0) {
    throw new DocumentError(
      409,
      'BLOCKS_INCOMPLETE',
      `当前页仍有未完成或空置的内容块（${unfinished.map(b => b.title).join('、')}），请先用 block_update 补齐可见内容或用 slide_block_plan 移除多余空块`,
      { slideId, unfinishedBlockIds: unfinished.map(b => b.id) },
    );
  }
  if (!slide || !mainPlan.blocks.some(b => hasVisibleBlockContent(slide, b.objectIds))) {
    throw new DocumentError(
      409,
      'BLOCKS_INCOMPLETE',
      '当前页分块计划尚无任何可见元素内容，请先使用 block_update 提交真实可见内容',
      { slideId },
    );
  }
}

function selectTargetBlockForComponent(blocks: BlockState, mainPlan: BlockPlan): DesignBlock | undefined {
  // Priority 1: Active block if it is explicitly in 'building' or 'rework'
  if (blocks.activeSlideId === mainPlan.slideId && !blocks.activeVariantId && blocks.activeBlockId) {
    const activeInProgress = mainPlan.blocks.find(
      b => b.id === blocks.activeBlockId && !b.locked && (b.status === 'building' || b.status === 'rework'),
    );
    if (activeInProgress) return activeInProgress;
  }
  // Priority 2: Any unlocked block explicitly marked 'building' or 'rework' (even if plan was reordered!)
  const inProgress = mainPlan.blocks.find(b => !b.locked && (b.status === 'building' || b.status === 'rework'));
  if (inProgress) return inProgress;

  // Priority 3: Active block if it is 'planned' and unlocked
  if (blocks.activeSlideId === mainPlan.slideId && !blocks.activeVariantId && blocks.activeBlockId) {
    const activePlanned = mainPlan.blocks.find(
      b => b.id === blocks.activeBlockId && !b.locked && b.status === 'planned',
    );
    if (activePlanned) return activePlanned;
  }
  return mainPlan.blocks.find(b => !b.locked && b.status === 'planned') ?? mainPlan.blocks.find(b => !b.locked);
}

/**
 * Guard component creation tools (`diagram_create`, `chart_create`, `table_create`, `vector_create`) in `blockMode`
 * so a page block plan exists and has an unlocked target block before appending component elements.
 */
export function guardComponentToolInBlockMode(
  proposal: Proposal,
  wf: VisualWorkflowRecord,
  ops: readonly Operation[],
  toolName?: string,
) {
  if (!wf.blockMode || !toolName) return;
  const createComponentTools = new Set(['diagram_create', 'chart_create', 'table_create', 'vector_create']);
  if (!createComponentTools.has(toolName)) return;

  const slideIds = [...new Set(ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])))];
  if (slideIds.length !== 1) return;
  const slideId = slideIds[0];
  const blocks = proposal.stream?.blocks;
  const mainPlan = blocks ? findPlan(blocks, slideId, undefined) : undefined;
  if (!mainPlan || mainPlan.blocks.length === 0) {
    throw new DocumentError(
      409,
      'BLOCK_PLAN_REQUIRED',
      `分块创作模式下调用 ${toolName} 前，请先用 slide_block_plan 或 block_update 提交本页分块计划与首个标题块`,
      { slideId, tool: toolName },
    );
  }
  const targetBlk = selectTargetBlockForComponent(blocks!, mainPlan);
  if (!targetBlk) {
    throw new DocumentError(
      409,
      'BLOCK_LOCKED',
      '当前页所有内容块均已锁定，无法写入新组件元素',
      { slideId, tool: toolName },
    );
  }
}

export function recordPreMutationSnapshot(
  storage: BlockWorkflowStorage,
  currentSlide: Slide,
  slideId: string,
  variantId: string | undefined,
  block: DesignBlock,
  actor: Actor,
  reason: string,
) {
  if (!block.objectIds.length) return;
  const idSet = new Set(block.objectIds);
  const existingEls = currentSlide.elements.filter(e => idSet.has(e.id));
  if (!existingEls.length) return;

  const cloned = cloneBlockElementsWithFreshIds(currentSlide, block.objectIds, 'hist', {
    preserveExternalObjectRefs: new Set(currentSlide.elements.filter(e => !idSet.has(e.id)).map(e => e.id)),
  });
  const key = historyKeyOf(slideId, variantId, block.id);
  const entry = storage.histories[key] ?? { past: [], redo: [] };
  entry.past.push({
    at: new Date().toISOString(),
    actor,
    reason,
    status: block.status,
    ...(block.bounds ? { bounds: structuredClone(block.bounds) } : {}),
    elements: cloned.elements,
    groups: cloned.groups,
  });
  if (entry.past.length > 12) {
    entry.past = entry.past.slice(-12);
  }
  entry.redo = [];
  storage.histories[key] = entry;
  block.historyCount = entry.past.length;
  delete block.redoCount;
}

export function syncBlocksBeforeComponentSave(
  proposal: Proposal,
  storage: BlockWorkflowStorage,
  beforeSlidesBySlideId: ReadonlyMap<string, Slide>,
  toolName?: string,
): boolean {
  const blocks = proposal.stream?.blocks;
  if (!blocks) return false;
  const now = new Date().toISOString();
  const createComponentTools = new Set(['diagram_create', 'chart_create', 'table_create', 'vector_create']);
  let touched = false;
  let storageMutated = false;

  for (const [slideId, beforeSlide] of beforeSlidesBySlideId.entries()) {
    const beforeIds = new Set(beforeSlide.elements.map(e => e.id));
    const slide = proposal.draft.slides.find(s => s.id === slideId);
    const mainPlan = findPlan(blocks, slideId, undefined);
    if (!slide || !mainPlan) continue;

    if (toolName && createComponentTools.has(toolName)) {
      const ownedElsewhere = new Set(mainPlan.blocks.flatMap(b => b.objectIds));
      const addedIds = slide.elements
        .map(e => e.id)
        .filter(id => !beforeIds.has(id) && !ownedElsewhere.has(id));
      const targetBlk = selectTargetBlockForComponent(blocks, mainPlan);
      if (targetBlk && addedIds.length > 0) {
        if (targetBlk.objectIds.length > 0) {
          recordPreMutationSnapshot(
            storage,
            beforeSlide,
            slideId,
            undefined,
            targetBlk,
            proposal.actor,
            `${toolName} 增量更新前快照`,
          );
          storageMutated = true;
        }
        targetBlk.objectIds = [...targetBlk.objectIds, ...addedIds];
        targetBlk.bounds = computeBlockBounds(slide, targetBlk.objectIds, targetBlk.bounds);
        targetBlk.status = 'done';
        targetBlk.updatedAt = now;
        blocks.activeSlideId = slideId;
        blocks.activeVariantId = undefined;
        blocks.activeBlockId = pickNextActiveBlockId(mainPlan.blocks) ?? targetBlk.id;
        touched = true;
      }
    }

    for (const blk of mainPlan.blocks) {
      const stillPresent = blk.objectIds.filter(id => slide.elements.some(e => e.id === id));
      if (stillPresent.length !== blk.objectIds.length) {
        blk.objectIds = stillPresent;
        touched = true;
      }
      if (blk.objectIds.length > 0) {
        blk.bounds = computeBlockBounds(slide, blk.objectIds, blk.bounds);
        touched = true;
      }
    }
  }

  if (touched) {
    blocks.version += 1;
    blocks.updatedAt = now;
  }
  return storageMutated;
}

/**
 * Synchronize `BlockState` and strictly isolate per-branch block history stacks when a variant is materialized onto `proposal.draft`
 * (via `adoptVariant` or `slide_variant_select`). Never leaks another branch's history into the materialized main plan!
 */
export function syncBlocksOnVariantMaterialized(
  proposal: Proposal,
  storage: BlockWorkflowStorage,
  slideId: string,
  variantId: string,
  variantSlideSnapshot: Slide,
  createdElementIds: readonly string[],
  options: { retireOthers: boolean },
) {
  const blocks = proposal.stream?.blocks;
  if (!blocks) return;

  const idMap = new Map<string, string>();
  for (let i = 0; i < variantSlideSnapshot.elements.length && i < createdElementIds.length; i++) {
    idMap.set(variantSlideSnapshot.elements[i].id, createdElementIds[i]);
  }

  const now = new Date().toISOString();
  const draftSlide = proposal.draft.slides.find(s => s.id === slideId);
  const variantPlan = findPlan(blocks, slideId, variantId);

  // Purge any prior main-slide histories for `slideId` so history NEVER cross-contaminates across branches!
  const mainPrefix = `${slideId}::::`;
  for (const key of Object.keys(storage.histories)) {
    if (key.startsWith(mainPrefix)) {
      delete storage.histories[key];
    }
  }

  if (variantPlan) {
    variantPlan.adopted = true;
    const mappedBlocks: DesignBlock[] = variantPlan.blocks.map(blk => {
      const nextObjectIds = blk.objectIds
        .map(oldId => idMap.get(oldId))
        .filter((id): id is string => Boolean(id && (!draftSlide || draftSlide.elements.some(e => e.id === id))));
      const varHist = storage.histories[historyKeyOf(slideId, variantId, blk.id)];
      if (varHist && (varHist.past.length > 0 || varHist.redo.length > 0)) {
        storage.histories[historyKeyOf(slideId, undefined, blk.id)] = structuredClone(varHist);
      }
      const nextHist = storage.histories[historyKeyOf(slideId, undefined, blk.id)];
      const pastCount = nextHist?.past.length ?? 0;
      const redoCount = nextHist?.redo.length ?? 0;
      const clonedBlk = structuredClone(blk);
      delete clonedBlk.historyCount;
      delete clonedBlk.redoCount;
      return {
        ...clonedBlk,
        objectIds: nextObjectIds,
        ...(draftSlide && nextObjectIds.length
          ? { bounds: computeBlockBounds(draftSlide, nextObjectIds, blk.bounds) }
          : {}),
        ...(pastCount > 0 ? { historyCount: pastCount } : {}),
        ...(redoCount > 0 ? { redoCount } : {}),
        updatedAt: now,
      };
    });

    const existingMain = findPlan(blocks, slideId, undefined);
    if (existingMain) {
      existingMain.blocks = mappedBlocks;
      existingMain.adopted = true;
      delete existingMain.retired;
    } else {
      blocks.plans.push({
        slideId,
        blocks: mappedBlocks,
        adopted: true,
      });
    }
    blocks.activeBlockId = pickNextActiveBlockId(mappedBlocks);
  }

  if (options.retireOthers) {
    for (const p of blocks.plans) {
      if (p.slideId === slideId && p.variantId && p.variantId !== variantId) {
        p.retired = true;
      }
    }
  }

  blocks.activeSlideId = slideId;
  blocks.activeVariantId = undefined;
  blocks.version += 1;
  blocks.updatedAt = now;

  if (options.retireOthers) {
    const mainPlanAfter = findPlan(blocks, slideId, undefined);
    recordManualBlockGuard(
      storage,
      slideId,
      undefined,
      (mainPlanAfter?.blocks ?? []).map(b => b.id),
      {
        blockVersion: blocks.version,
        draftVersion: proposal.version ?? 1,
        action: 'adoptVariant',
        at: now,
      },
    );
  }
}

function variantSandboxDeck(baseDeck: Deck, slideSnapshot: Slide, deletedIds: Record<string, number>): Deck {
  return {
    id: 'variant_sandbox_deck',
    schemaVersion: 1,
    title: baseDeck.title,
    revision: 1,
    pageSize: { width: 1280, height: 720 },
    slides: [structuredClone(slideSnapshot)],
    ...(baseDeck.theme ? { theme: structuredClone(baseDeck.theme) } : {}),
    ...(baseDeck.footer ? { footer: structuredClone(baseDeck.footer) } : {}),
    ...(baseDeck.logo ? { logo: structuredClone(baseDeck.logo) } : {}),
    fieldVersions: {
      title: 1,
      slides: 1,
      ...(baseDeck.theme ? { theme: 1 } : {}),
      ...(baseDeck.footer ? { footer: 1 } : {}),
      ...(baseDeck.logo ? { logo: 1 } : {}),
    },
    deletedIds: structuredClone(deletedIds),
  };
}

function createBlankSlideSnapshot(baseDeck: Deck, slideId: string, slideName: string): Slide {
  const existing = baseDeck.slides.find(s => s.id === slideId);
  const bg = existing?.background ?? baseDeck.theme?.colors.background ?? '#FFFFFF';
  return {
    id: slideId,
    name: slideName.slice(0, 100) || '候选页面',
    background: bg,
    ...(baseDeck.theme ? { themeBackground: true } : {}),
    elements: [],
    version: 1,
    fieldVersions: { name: 1, background: 1, elements: 1, layout: 1, notes: 1 },
  };
}

export async function ensureVariantRecord(
  db: DB,
  proposal: Proposal,
  wf: VisualWorkflowRecord,
  slideState: VisualSlideState | undefined,
  slideId: string,
  variantId: string,
  variantLabel?: string,
  rationale?: string,
): Promise<SlideVariantRecord> {
  assertUniqueVariantIdAcrossSlides(proposal.stream?.blocks, wf, slideId, variantId);
  const list = wf.variantsBySlide[slideId] ?? [];
  let record = list.find(v => v.variantId === variantId);
  if (!record) {
    const slideName =
      slideState?.planned.title ??
      proposal.draft.slides.find(s => s.id === slideId)?.name ??
      '候选方案页';
    const blank = createBlankSlideSnapshot(proposal.draft, slideId, slideName);
    const hardCheck = evaluateSlideHardCheck(proposal.draft, blank, slideState?.planned, measurePreviewText);
    const formalBaseReadSet = await captureFormalSlideBaselineDeps(db, proposal.deckId, slideId);
    record = {
      variantId,
      slideId,
      label: variantLabel?.trim() || `候选方案 ${list.length + 1}`,
      rationale: rationale?.trim() || '逐块构建的平行候选构图方案',
      sourceKind: 'freeform',
      contentFingerprint: slideVisualContentFingerprint(blank),
      slideSnapshot: blank,
      hardCheck,
      ...(formalBaseReadSet ? { formalBaseReadSet } : {}),
      createdAt: new Date().toISOString(),
    };
    list.push(record);
    wf.variantsBySlide[slideId] = list;
  } else {
    if (variantLabel?.trim()) record.label = variantLabel.trim();
    if (rationale?.trim()) record.rationale = rationale.trim();
  }
  return record;
}

export async function applyOpsToVariantSnapshot(
  db: DB,
  deckId: string,
  proposal: Proposal,
  storage: BlockWorkflowStorage,
  slideState: VisualSlideState | undefined,
  slideId: string,
  variantRecord: SlideVariantRecord,
  ops: Operation[],
  suppliedReadSet: Dependency[] | undefined,
  access: Access,
  batchKey: string,
): Promise<Slide> {
  const sbKey = variantSandboxKeyOf(slideId, variantRecord.variantId);
  const beforeSlide = variantRecord.slideSnapshot;
  const sandbox = variantSandboxDeck(
    proposal.draft,
    beforeSlide,
    storage.variantDeletedIds[sbKey] ?? {},
  );

  if (suppliedReadSet?.length) {
    assertAgentReadSet(sandbox, access, suppliedReadSet);
    checkDependencies(sandbox, suppliedReadSet, ops);
  }
  if (!ops.length) return beforeSlide;

  const blocks = proposal.stream?.blocks;
  const vPlan = blocks ? findPlan(blocks, slideId, variantRecord.variantId) : undefined;
  const lockedOnVariant = vPlan?.blocks.filter(b => b.locked) ?? [];
  const hasAnyLocked = Boolean(blocks?.plans.some(p => !p.retired && p.blocks.some(b => b.locked)));
  assertSlideOpsRespectLockedBlocks(beforeSlide, lockedOnVariant, ops, hasAnyLocked);

  await assertAgentOps(db, deckId, access, ops, sandbox);
  await checkAssets(db, ops, access);

  const readSet = dependenciesFor(sandbox, ops);
  const applied = applyBatch(sandbox, { idempotencyKey: batchKey, ops, readSet }, { actorRole: 'agent' });
  const nextSlide = applied.deck.slides[0];

  assertPostSlideMutationLockedInvariants(beforeSlide, nextSlide, lockedOnVariant);

  const stacked = detectStackedCards(nextSlide);
  if (stacked.count > 0 && stacked.reason?.includes('遮挡')) {
    throw new DocumentError(
      422,
      'STACKED_CARDS_REJECTED',
      `候选方案《${variantRecord.label}》存在互相遮挡堆叠卡片：${stacked.reason}`,
    );
  }

  storage.variantDeletedIds[sbKey] = applied.deck.deletedIds;
  variantRecord.slideSnapshot = nextSlide;
  variantRecord.contentFingerprint = slideVisualContentFingerprint(nextSlide);
  variantRecord.hardCheck = evaluateSlideHardCheck(proposal.draft, nextSlide, slideState?.planned, measurePreviewText);

  if (slideState?.comparedVariantIds?.includes(variantRecord.variantId)) {
    slideState.comparedVariantIds = slideState.comparedVariantIds.filter(id => id !== variantRecord.variantId);
  }
  return nextSlide;
}

/**
 * Build safe operations on `currentSlide` to remove `oldObjectIds` (detaching layout slots, groups, and external connectors)
 * and insert `newElements` + `newGroups`.
 */
export function buildBlockElementReplacementOps(
  currentSlide: Slide,
  oldObjectIds: readonly string[],
  newElements: readonly ElementInput[],
  newGroups: readonly GroupInput[] = [],
  extras: { background?: string; notes?: string; anchorRemap?: ReadonlyMap<string, string> } = {},
): Operation[] {
  const slideId = currentSlide.id;
  const ops: Operation[] = [];
  const oldSet = new Set(oldObjectIds.filter(id => currentSlide.elements.some(e => e.id === id)));

  if (extras.background && currentSlide.background.toLowerCase() !== extras.background.toLowerCase()) {
    ops.push({ type: 'setBackground', slideId, background: extras.background, followTheme: false });
  }
  if (extras.notes !== undefined && (currentSlide.notes ?? '') !== extras.notes) {
    ops.push({ type: 'setNotes', slideId, notes: extras.notes });
  }

  const addNonLines = newElements.filter(e => e.type !== 'line');
  const addLines = newElements.filter(e => e.type === 'line');
  let addedNonLinesEarly = false;

  if (oldSet.size > 0) {
    if (currentSlide.layout) {
      const nextSlots: Record<string, string | undefined> = {};
      let slotChanged = false;
      for (const [role, objId] of Object.entries(currentSlide.layout.slots)) {
        if (objId && oldSet.has(objId)) {
          slotChanged = true;
        } else if (objId) {
          nextSlots[role] = objId;
        }
      }
      if (slotChanged) {
        const hasRemainingSlot = Object.values(nextSlots).some(Boolean);
        ops.push({
          type: 'setLayout',
          slideId,
          layout: hasRemainingSlot
            ? { type: currentSlide.layout.type, slots: nextSlots as NonNullable<Slide['layout']>['slots'] }
            : null,
        });
      }
    }

    for (const grp of currentSlide.groups ?? []) {
      if (grp.objectIds.some(id => oldSet.has(id))) {
        ops.push({ type: 'ungroupElements', slideId, groupId: grp.id });
        const survivors = grp.objectIds.filter(id => !oldSet.has(id));
        if (survivors.length >= 2) {
          ops.push({
            type: 'groupElements',
            slideId,
            groupId: uidBlock('grp'),
            name: grp.name,
            objectIds: survivors,
          });
        }
      }
    }

    const externalConnectingLines = currentSlide.elements.filter(
      e =>
        !oldSet.has(e.id) &&
        Boolean(
          e.connector &&
            (('objectId' in e.connector.start && oldSet.has(e.connector.start.objectId)) ||
              ('objectId' in e.connector.end && oldSet.has(e.connector.end.objectId))),
        ),
    );
    if (externalConnectingLines.length > 0) {
      const newNonLineIds = new Set(addNonLines.map(e => e.id));
      const remap = extras.anchorRemap;
      const canSafelyRemapAll =
        Boolean(remap) &&
        externalConnectingLines.every(ext => {
          if (ext.locked) return false;
          const c = ext.connector!;
          const startOk =
            !('objectId' in c.start && oldSet.has(c.start.objectId)) ||
            Boolean(remap!.get(c.start.objectId) && newNonLineIds.has(remap!.get(c.start.objectId)!));
          const endOk =
            !('objectId' in c.end && oldSet.has(c.end.objectId)) ||
            Boolean(remap!.get(c.end.objectId) && newNonLineIds.has(remap!.get(c.end.objectId)!));
          return startOk && endOk;
        });

      if (!canSafelyRemapAll) {
        const externalConnectorIds = externalConnectingLines.map(e => e.id);
        const referencedObjectIds = [
          ...new Set(
            externalConnectingLines.flatMap(e => {
              const c = e.connector!;
              return [
                ...('objectId' in c.start && oldSet.has(c.start.objectId) ? [c.start.objectId] : []),
                ...('objectId' in c.end && oldSet.has(c.end.objectId) ? [c.end.objectId] : []),
              ];
            }),
          ),
        ];
        throw new DocumentError(
          409,
          'BLOCK_RESTORE_CONFLICT',
          `其他内容块的连接线（${externalConnectorIds.join(', ')}）锚定在当前块对象（${referencedObjectIds.join(', ')}）上，无法在替换或恢复时安全映射锚点；为防止连接箭头静默断开为固定坐标，已拒绝本次操作（请通过 ops 原地修改目标对象或先调整连接线块）`,
          { slideId, referencedObjectIds, externalConnectorIds },
        );
      }

      for (const element of addNonLines) {
        ops.push({ type: 'addElement', slideId, element });
      }
      addedNonLinesEarly = true;
      const mapEp = (ep: Endpoint): Endpoint =>
        'objectId' in ep && oldSet.has(ep.objectId) ? { ...ep, objectId: remap!.get(ep.objectId)! } : ep;
      for (const ext of externalConnectingLines) {
        const c = ext.connector!;
        ops.push({
          type: 'setConnector',
          slideId,
          objectId: ext.id,
          connector: { ...c, start: mapEp(c.start), end: mapEp(c.end) },
        });
      }
    }

    const oldEls = currentSlide.elements.filter(e => oldSet.has(e.id));
    const lines = oldEls.filter(e => e.type === 'line');
    const nonLines = oldEls.filter(e => e.type !== 'line');
    for (const line of lines) ops.push({ type: 'deleteElement', slideId, objectId: line.id });
    for (const el of nonLines) ops.push({ type: 'deleteElement', slideId, objectId: el.id });
  }

  for (const element of [...(addedNonLinesEarly ? [] : addNonLines), ...addLines]) {
    ops.push({ type: 'addElement', slideId, element });
  }
  for (const grp of newGroups) {
    if (grp.objectIds.length >= 2) {
      ops.push({
        type: 'groupElements',
        slideId,
        groupId: grp.id,
        name: grp.name,
        objectIds: grp.objectIds,
      });
    }
  }
  return ops;
}

export function mergeBlockPlanItems(
  existingPlan: BlockPlan | undefined,
  items: readonly BlockPlanItemInput[],
  slideId: string,
  meta: { variantId?: string; variantLabel?: string; rationale?: string },
  now: string,
): BlockPlan {
  const seenIds = new Set<string>();
  for (const item of items) {
    if (seenIds.has(item.id)) {
      throw new DocumentError(422, 'DUPLICATE_BLOCK_ID', `同一内容块计划中存在重复的 blockId: ${item.id}`);
    }
    seenIds.add(item.id);
  }

  if (existingPlan) {
    if (existingPlan.retired) {
      throw new DocumentError(409, 'VARIANT_RETIRED', '该候选分支已停止，不能继续修改计划');
    }
    if (existingPlan.variantId && existingPlan.adopted) {
      throw new DocumentError(
        409,
        'VARIANT_ALREADY_ADOPTED',
        '该候选方案已采用并同步至主草稿（无 variantId），禁止继续修改原候选分支计划；请先调用 block_get（不传 variantId）读取主草稿最新状态并对主稿提交',
        { slideId, variantId: existingPlan.variantId },
      );
    }
    for (const prev of existingPlan.blocks) {
      if (prev.locked && !seenIds.has(prev.id)) {
        throw new DocumentError(
          409,
          'BLOCK_LOCKED',
          `重排内容块计划时禁止移除已锁定的内容块《${prev.title}》(${prev.id})`,
          { blockId: prev.id },
        );
      }
      if (prev.objectIds.length > 0 && !seenIds.has(prev.id)) {
        throw new DocumentError(
          409,
          'CANNOT_DROP_WRITTEN_BLOCK',
          `内容块《${prev.title}》(${prev.id}) 已写入可见元素，重排后续计划时请保留其 blockId`,
          { blockId: prev.id },
        );
      }
    }
  }

  const prevById = new Map((existingPlan?.blocks ?? []).map(b => [b.id, b]));
  const nextBlocks: DesignBlock[] = items.map(item => {
    const prev = prevById.get(item.id);
    if (prev) {
      if (prev.locked) {
        return structuredClone(prev);
      }
      return {
        ...structuredClone(prev),
        title: item.title,
        intent: item.intent,
        ...(item.bounds && prev.objectIds.length === 0 ? { bounds: item.bounds } : {}),
        updatedAt: now,
      };
    }
    return {
      id: item.id,
      title: item.title,
      intent: item.intent,
      status: 'planned',
      ...(item.bounds ? { bounds: item.bounds } : {}),
      objectIds: [],
      updatedAt: now,
    };
  });

  if (existingPlan) {
    existingPlan.blocks = nextBlocks;
    if (meta.variantLabel?.trim()) existingPlan.variantLabel = meta.variantLabel.trim();
    if (meta.rationale?.trim()) existingPlan.rationale = meta.rationale.trim();
    return existingPlan;
  }

  return {
    slideId,
    ...(meta.variantId ? { variantId: meta.variantId } : {}),
    ...(meta.variantLabel?.trim() ? { variantLabel: meta.variantLabel.trim() } : {}),
    ...(meta.rationale?.trim() ? { rationale: meta.rationale.trim() } : {}),
    blocks: nextBlocks,
  };
}

export async function resolveTargetSlideAndShell(
  db: DB,
  deckId: string,
  draftId: string,
  proposal: Proposal,
  row: WorkflowRow | null,
  requestedSlideId: string | undefined,
  requestedPlanIndex: number | undefined,
  access: Access,
  idempotencySeed: string,
  options: { allowFastFirstSlideBeforeDesignPlan?: boolean } = {},
): Promise<{
  slideId: string;
  planIndex: number;
  activeRow: WorkflowRow | null;
  slideState: VisualSlideState | undefined;
}> {
  if (!row || !row.record.plan || !row.record.slides.length) {
    if (row) {
      assertAgentWorkflowActive(proposal, row.record, access);
      // Fast first-screen path: allow drawing Slide 1's initial block(s) immediately before full design_plan is submitted!
      if (
        options.allowFastFirstSlideBeforeDesignPlan &&
        row.record.blockMode &&
        (requestedPlanIndex === undefined || requestedPlanIndex === 0)
      ) {
        const firstAuthorized = scopedDeck(proposal.draft, access).slides[0]?.id;
        const fastSlideId = requestedSlideId ?? firstAuthorized ?? `slide_${sha256Block(`${draftId}:fast_s0`).slice(0, 16)}`;
        assertSlide(access, fastSlideId);
        if (firstAuthorized && fastSlideId !== firstAuthorized) {
          throw new DocumentError(
            409,
            'DESIGN_PLAN_REQUIRED',
            '首屏快速出题仅限第 1 页；绘制第 2 页及后续页面前请先提交简短 design_plan',
          );
        }
        if (!proposal.draft.slides.some(s => s.id === fastSlideId)) {
          await drafts.applyDraftUpdate(
            db,
            deckId,
            draftId,
            {
              expectedVersion: proposal.version!,
              idempotencyKey: `blk_fsh_${sha256Block(idempotencySeed).slice(0, 20)}`,
              label: '初始化首屏页面画布',
              phase: 'planning',
              readSet: [{ targetId: proposal.draft.id, field: 'slides', version: proposal.draft.fieldVersions.slides }],
              ops: [{ type: 'addSlide', slideId: fastSlideId, name: '第 1 页' }],
            },
            access,
            proposal,
            { viaBlockProtocol: true, countGroup: false },
          );
        }
        const latestRow = await readWorkflowRow(db, draftId, true);
        return { slideId: fastSlideId, planIndex: 0, activeRow: latestRow, slideState: undefined };
      }

      throw new DocumentError(
        409,
        'DESIGN_PLAN_REQUIRED',
        '精细/专业视觉设计模式下，请先调用简短 design_plan 保存整稿设计意图（或在首屏先用 block_update 提交第 1 页标题块后补交 design_plan）',
      );
    }
    const fallbackId = requestedSlideId ?? scopedDeck(proposal.draft, access).slides[0]?.id;
    if (!fallbackId) throw new DocumentError(422, 'SLIDE_REQUIRED', '请指定目标 slideId');
    assertSlide(access, fallbackId);
    if (!proposal.draft.slides.some(s => s.id === fallbackId)) {
      await drafts.applyDraftUpdate(
        db,
        deckId,
        draftId,
        {
          expectedVersion: proposal.version!,
          idempotencyKey: `blk_sh_${sha256Block(idempotencySeed).slice(0, 20)}`,
          label: '初始化新页面画布',
          phase: 'planning',
          readSet: [{ targetId: proposal.draft.id, field: 'slides', version: proposal.draft.fieldVersions.slides }],
          ops: [{ type: 'addSlide', slideId: fallbackId, name: '新建页面' }],
        },
        access,
        proposal,
        { viaBlockProtocol: true, countGroup: false },
      );
    }
    return { slideId: fallbackId, planIndex: 0, activeRow: null, slideState: undefined };
  }

  const wf = row.record;
  assertAgentWorkflowActive(proposal, wf, access);
  const firstUnchecked = computeActiveSlideIndex(wf, proposal.draft);
  const idxFromSlide = requestedSlideId
    ? wf.slides.findIndex(s => s.boundSlideId === requestedSlideId || s.planned.slideId === requestedSlideId)
    : -1;
  const resolvedIdx =
    requestedPlanIndex !== undefined
      ? requestedPlanIndex
      : idxFromSlide >= 0
        ? idxFromSlide
        : firstUnchecked;

  if (resolvedIdx < 0 || resolvedIdx >= wf.slides.length) {
    throw new DocumentError(422, 'INVALID_SLIDE_INDEX', '目标页超出 design_plan 规划范围');
  }
  if (resolvedIdx > firstUnchecked) {
    const prev = wf.slides[firstUnchecked];
    throw new DocumentError(
      409,
      'PREVIOUS_SLIDE_REVIEW_REQUIRED',
      `第 ${firstUnchecked + 1} 页《${prev.planned.title}》尚未完成看图审查，禁止提前操作第 ${resolvedIdx + 1} 页`,
      { requiredSlideIndex: firstUnchecked, attemptedSlideIndex: resolvedIdx },
    );
  }

  let activeRow: WorkflowRow = row;
  let slideState = activeRow.record.slides[resolvedIdx];
  if (
    slideState.status === 'needs_human_review' &&
    slideState.reworkCount >= 2 &&
    !slideState.humanApproved &&
    access.agent &&
    !activeRow.record.feedback.some(f => f.slideId === slideState.boundSlideId && f.requestRework) &&
    !(
      proposal.stream?.blocks &&
      findPlan(proposal.stream.blocks, slideState.boundSlideId ?? '', undefined)?.blocks.some(b => b.status === 'rework')
    )
  ) {
    throw new DocumentError(
      409,
      'REWORK_LIMIT_REACHED',
      `第 ${resolvedIdx + 1} 页已达自动返工上限并转交人工复核，禁止未经用户反馈继续自动返工`,
    );
  }

  let targetSlideId = requestedSlideId ?? slideState.boundSlideId ?? slideState.planned.slideId;
  if (!targetSlideId) {
    targetSlideId = `slide_${sha256Block(`${draftId}:plan_slide:${resolvedIdx}`).slice(0, 16)}`;
  }
  assertSlide(access, targetSlideId);

  if (slideState.boundSlideId && slideState.boundSlideId !== targetSlideId) {
    throw new DocumentError(
      409,
      'PREVIOUS_SLIDE_REVIEW_REQUIRED',
      `当前活动页已绑定为 ${slideState.boundSlideId}，尚未完成看图审查前不能写入另一页面 ${targetSlideId}`,
    );
  }

  if (!proposal.draft.slides.some(s => s.id === targetSlideId)) {
    await drafts.applyDraftUpdate(
      db,
      deckId,
      draftId,
      {
        expectedVersion: proposal.version!,
        idempotencyKey: `blk_shell_${sha256Block(`${idempotencySeed}:${targetSlideId}`).slice(0, 20)}`,
        label: `创建第 ${resolvedIdx + 1} 页《${slideState.planned.title.slice(0, 48)}》画布`,
        phase: 'planning',
        readSet: [{ targetId: proposal.draft.id, field: 'slides', version: proposal.draft.fieldVersions.slides }],
        ops: [{ type: 'addSlide', slideId: targetSlideId, name: slideState.planned.title.slice(0, 100) }],
      },
      access,
      proposal,
      { viaBlockProtocol: true, countGroup: false },
    );
    activeRow = (await readWorkflowRow(db, draftId, true))!;
    slideState = activeRow.record.slides[resolvedIdx];
  }
  slideState.boundSlideId = targetSlideId;

  return { slideId: targetSlideId, planIndex: resolvedIdx, activeRow, slideState };
}
