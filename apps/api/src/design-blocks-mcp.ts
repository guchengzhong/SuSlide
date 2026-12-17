import { z } from 'zod';
import {
  applyBatch,
  blockBoundsSchema,
  blockGraphicSpecSchema,
  blockPlanItemInputSchema,
  checkDependencies,
  cloneBlockElementsWithFreshIds,
  compileBlockGraphic,
  compileBlockItemsToElements,
  compileNativeIllustration,
  computeBlockBounds,
  conciseBlockItemSchema,
  dependenciesFor,
  dependencySchema,
  designBlockStatusSchema,
  detectStackedCards,
  DocumentError,
  elementInputSchema,
  evaluateBlockLocalHints,
  evaluateDeckDesignSpec,
  evaluateSlideDesignSpec,
  evaluateSlideHardCheck,
  hasVisibleBlockContent,
  idSchema,
  isAbusiveWholeSlideSingleBlock,
  nativeIllustrationSpecSchema,
  notesSchema,
  operationSchema,
  type Deck,
  type Dependency,
  type DesignBlockStatus,
  type ElementInput,
  type GroupInput,
  type Operation,
  type Slide,
} from '@suslide/document';
import { assertAgentReadSet, assertSlide, scopedDeck, type Access } from './auth.ts';
import * as drafts from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { pool, transaction, type Proposal } from './store.ts';
import { renderSlideRegionPng, renderVerifiedSlidePng } from './visual-render.ts';
import {
  assertAgentWorkflowActive,
  checkIdempotentWorkflowRequest,
  ensureWorkflowRowForDraft,
  pushStageEvent,
  readWorkflowRow,
  recordIdempotentWorkflowRequest,
  resolveWorkflowDesignSpec,
  saveWorkflowRow,
  type VisualWorkflowRecord,
} from './visual-workflow.ts';
import {
  applyOpsToVariantSnapshot,
  assertPostApplyDraftLockedInvariants,
  assertSlideOpsRespectLockedBlocks,
  assertUniqueVariantIdAcrossSlides,
  buildBlockElementReplacementOps,
  collectLockedObjectFootprint,
  collectPendingFeedback,
  ensureBlockState,
  ensureVariantRecord,
  findPlan,
  historyKeyOf,
  manualGuardActionLabels,
  mergeBlockPlanItems,
  pickNextActiveBlockId,
  planGuardKeyOf,
  readBlockStorage,
  recordPreMutationSnapshot,
  resolveSlideAdoptedState,
  resolveTargetSlideAndShell,
  saveBlockStorage,
  scopedBlockStateForViewer,
  sha256Block,
} from './design-blocks-core.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const variantBlockPlanInputSchema = z.object({
  variantId: idSchema.optional(),
  variantLabel: z.string().trim().min(1).max(120),
  rationale: z.string().trim().max(400).optional(),
  blocks: z.array(blockPlanItemInputSchema).min(1).max(16),
});

export const slideBlockPlanMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  idempotencyKey: idSchema,
  expectedVersion: z.number().int().positive().optional(),
  expectedBlockVersion: z.number().int().positive().optional(),
  slideId: idSchema.optional(),
  planIndex: z.number().int().min(0).max(99).optional(),
  variantId: idSchema.optional(),
  variantLabel: z.string().trim().min(1).max(120).optional(),
  rationale: z.string().trim().max(400).optional(),
  blocks: z.array(blockPlanItemInputSchema).min(1).max(16).optional(),
  variants: z.array(variantBlockPlanInputSchema).min(1).max(4).optional(),
  inheritShared: z.boolean().default(true).optional(),
};

const slideBlockPlanRequestSchema = z
  .object(slideBlockPlanMcpSchema)
  .refine(
    v => Boolean(v.blocks?.length) !== Boolean(v.variants?.length),
    'slide_block_plan 请提供单套 blocks，或提供多套候选分支 variants 之一',
  );

/**
 * Permission-scoped recovery metadata attached to version-conflict and branch-selection errors.
 * Allows the Agent to recover in a single call on the authorized slide without an extra `block_get` roundtrip,
 * while strictly omitting visual challenge secrets and any user/actor identity fields.
 */
function buildConflictRecoveryDetails(
  proposal: Proposal,
  wf: VisualWorkflowRecord | undefined,
  access: Access,
  requestedSlideId?: string,
  requestedVariantId?: string,
): Record<string, unknown> {
  const scopedBlocks = scopedBlockStateForViewer(proposal.stream?.blocks, access);
  const allowedSlide = (id?: string) =>
    Boolean(id && (!access.agent?.slideIds || access.agent.slideIds.includes(id)));

  let safeSlideId: string | undefined;
  if (allowedSlide(requestedSlideId)) {
    safeSlideId = requestedSlideId;
  } else if (allowedSlide(scopedBlocks?.activeSlideId)) {
    safeSlideId = scopedBlocks?.activeSlideId;
  } else if (wf) {
    const activeBound = wf.slides[wf.activeSlideIndex]?.boundSlideId;
    if (allowedSlide(activeBound)) safeSlideId = activeBound;
  }

  const latestDraftVersion = proposal.version ?? 1;
  const latestBlockVersion = scopedBlocks?.version ?? 0;
  if (!safeSlideId || !scopedBlocks) {
    return {
      latestDraftVersion,
      latestBlockVersion,
      recoveryHint: `请勿重放旧变更；直接使用最新 expectedVersion=${latestDraftVersion} 与 expectedBlockVersion=${latestBlockVersion} 提交当前授权范围内的未锁定修改`,
    };
  }

  const slideState = wf?.slides.find(s => s.boundSlideId === safeSlideId || s.planned.slideId === safeSlideId);
  const adoptedInfo = resolveSlideAdoptedState(scopedBlocks, slideState, safeSlideId);
  const retiredVariantIds = scopedBlocks.plans
    .filter(p => p.slideId === safeSlideId && Boolean(p.variantId) && p.retired)
    .map(p => p.variantId!);
  const mainPlan = findPlan(scopedBlocks, safeSlideId, undefined);
  const writableBlocks = (mainPlan?.blocks ?? [])
    .filter(b => !b.locked)
    .map(b => ({
      id: b.id,
      title: b.title,
      status: b.status,
      hasContent: b.objectIds.length > 0,
    }));
  const remainingWritableBlockIds = (mainPlan?.blocks ?? [])
    .filter(b => !b.locked && (b.status !== 'done' || b.objectIds.length === 0))
    .map(b => b.id);
  const lockedBlockIds = (mainPlan?.blocks ?? []).filter(b => b.locked).map(b => b.id);
  const blockFeedback = (mainPlan?.blocks ?? [])
    .filter(b => (b.feedback?.length ?? 0) > 0)
    .map(b => ({
      blockId: b.id,
      status: b.status,
      locked: Boolean(b.locked),
      feedback: b.feedback!,
    }));

  const reqVarPlan =
    requestedVariantId && !adoptedInfo.adopted ? findPlan(scopedBlocks, safeSlideId, requestedVariantId) : undefined;

  const recoveryHint = adoptedInfo.adopted
    ? remainingWritableBlockIds.length > 0
      ? `用户已选定方案${adoptedInfo.adoptedVariantId ? ' ' + adoptedInfo.adoptedVariantId : ''}并转入主草稿：无需调用 block_get，请勿重放旧分支变更，直接省略 variantId 并携带 expectedVersion=${latestDraftVersion}、expectedBlockVersion=${latestBlockVersion} 在主草稿更新未锁定待完成块 [${remainingWritableBlockIds.join(', ')}]（严禁触碰锁定块 [${lockedBlockIds.join(', ')}]）`
      : `用户已选定方案${adoptedInfo.adoptedVariantId ? ' ' + adoptedInfo.adoptedVariantId : ''}且主草稿全部未锁定块已完成：无需再写候选或调 block_get，请直接对 slideId="${safeSlideId}" 调用 slide_render 进行看图审查`
    : `版本已更新且旧变更未写入：请勿自动重放旧操作，无需额外调用 block_get，直接使用最新 expectedVersion=${latestDraftVersion}、expectedBlockVersion=${latestBlockVersion}（避开锁定块 [${lockedBlockIds.join(', ')}]）提交当前未锁定块`;

  return {
    latestDraftVersion,
    latestBlockVersion,
    slideId: safeSlideId,
    adoption: {
      adopted: adoptedInfo.adopted,
      adoptedVariantId: adoptedInfo.adoptedVariantId ?? null,
      retiredVariantIds,
      targetMainDraft: adoptedInfo.adopted,
    },
    mainPlan: mainPlan
      ? {
          writableBlocks,
          remainingWritableBlockIds,
          lockedBlockIds,
        }
      : null,
    ...(reqVarPlan
      ? {
          variantPlan: {
            variantId: requestedVariantId,
            retired: Boolean(reqVarPlan.retired),
            remainingWritableBlockIds: reqVarPlan.blocks
              .filter(b => !b.locked && (b.status !== 'done' || b.objectIds.length === 0))
              .map(b => b.id),
            lockedBlockIds: reqVarPlan.blocks.filter(b => b.locked).map(b => b.id),
          },
        }
      : {}),
    ...(blockFeedback.length ? { blockFeedback } : {}),
    recoveryHint,
  };
}

export async function slideBlockPlanTool(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'slide_block_plan 由 Agent 调用');
  if (access.agent.objectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部编辑任务不支持整页内容块规划');
  }
  const input = slideBlockPlanRequestSchema.parse(rawInput);
  if (input.slideId) assertSlide(access, input.slideId);
  const requestHash = sha256Block({ tool: 'slide_block_plan', input });

  return transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };
    if (proposal.status !== 'building') {
      throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已停止或关闭，不能修改内容块计划');
    }
    if (input.expectedVersion !== undefined && proposal.version !== input.expectedVersion) {
      const wfRow = await readWorkflowRow(db, input.draftId, false);
      throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿版本已变化，请按返回的最新版本与主稿可写块提示直接恢复', {
        ...buildConflictRecoveryDetails(proposal, wfRow?.record, access, input.slideId, input.variantId),
        expectedVersion: input.expectedVersion,
        actualVersion: proposal.version,
      });
    }
    if (
      input.expectedBlockVersion !== undefined &&
      (proposal.stream?.blocks?.version ?? 0) !== input.expectedBlockVersion
    ) {
      const wfRow = await readWorkflowRow(db, input.draftId, false);
      throw new DocumentError(409, 'BLOCK_VERSION_CONFLICT', '内容块版本已变化，可直接按返回 details 中的最新版本与可写块提示一步恢复（勿重放旧操作；必要时可回退调用 block_get）', {
        ...buildConflictRecoveryDetails(proposal, wfRow?.record, access, input.slideId, input.variantId),
        expectedBlockVersion: input.expectedBlockVersion,
        actualBlockVersion: proposal.stream?.blocks?.version ?? 0,
      });
    }

    const storage = await readBlockStorage(db, input.draftId);
    let storageMutated = false;

    const initialRow = await ensureWorkflowRowForDraft(db, proposal, access);
    const resolved = await resolveTargetSlideAndShell(
      db,
      input.deckId,
      input.draftId,
      proposal,
      initialRow,
      input.slideId,
      input.planIndex,
      access,
      input.idempotencyKey,
      { allowFastFirstSlideBeforeDesignPlan: !input.variants?.length && !input.variantId },
    );
    const { slideId, activeRow, slideState } = resolved;
    const now = new Date().toISOString();
    const blocks = ensureBlockState(proposal, now);
    const adoptedState = resolveSlideAdoptedState(blocks, slideState, slideId);

    if (input.variants?.length) {
      if (!activeRow) {
        throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '多候选分支需在精细或专业视觉工作流中使用');
      }
      if (adoptedState.adopted) {
        throw new DocumentError(
          409,
          'VARIANT_RETIRED',
          '该页已采用选定候选方案并停止候选分支，禁止继续创建或变更候选分支；可直接按返回的主草稿可写块提示在不传 variantId 的主草稿上继续（必要时可回退调用 block_get）',
          {
            ...buildConflictRecoveryDetails(proposal, activeRow.record, access, slideId),
            slideId,
            ...(adoptedState.adoptedVariantId ? { adoptedVariantId: adoptedState.adoptedVariantId } : {}),
          },
        );
      }
      const wf = activeRow.record;
      const mainPlan = findPlan(blocks, slideId, undefined);
      const mainPlanGuard = mainPlan ? storage.manualPlanGuards?.[planGuardKeyOf(slideId, undefined)] : undefined;
      if (mainPlanGuard && input.expectedBlockVersion === undefined && input.expectedVersion === undefined) {
        throw new DocumentError(
          409,
          'BLOCK_VERSION_CONFLICT',
          `当前页面内容块计划刚经过用户人工操作（${manualGuardActionLabels[mainPlanGuard.action]}），禁止未携带版本号重写或派生候选计划；可直接使用返回的 expectedBlockVersion（${blocks.version}）按主稿可写块提示继续（必要时可回退调用 block_get）`,
          {
            ...buildConflictRecoveryDetails(proposal, wf, access, slideId),
            slideId,
            requiredExpectedBlockVersion: blocks.version,
            requiredExpectedVersion: proposal.version,
            guardedByAction: mainPlanGuard.action,
          },
        );
      }
      const mainSlide = proposal.draft.slides.find(s => s.id === slideId);
      const sharedSourceBlocks =
        input.inheritShared !== false && mainPlan && mainSlide
          ? mainPlan.blocks.filter(b => b.objectIds.length > 0)
          : [];

      const seenBatchVariantIds = new Set<string>();
      const createdVariantIds: string[] = [];
      for (let i = 0; i < input.variants.length; i++) {
        const vSpec = input.variants[i];
        const vId =
          vSpec.variantId ??
          `var_${sha256Block(`${input.draftId}:${slideId}:${input.idempotencyKey}:${i}`).slice(0, 14)}`;
        if (seenBatchVariantIds.has(vId)) {
          throw new DocumentError(422, 'DUPLICATE_VARIANT_ID', `同一请求中存在重复的 variantId: ${vId}`);
        }
        seenBatchVariantIds.add(vId);
        assertUniqueVariantIdAcrossSlides(blocks, wf, slideId, vId);
        createdVariantIds.push(vId);

        const existingVPlan = findPlan(blocks, slideId, vId);
        const isBrandNewVariant = !existingVPlan;
        const merged = mergeBlockPlanItems(
          existingVPlan,
          vSpec.blocks,
          slideId,
          { variantId: vId, variantLabel: vSpec.variantLabel, rationale: vSpec.rationale },
          now,
        );
        if (!existingVPlan) {
          blocks.plans.push(merged);
        }
        const vRecord = await ensureVariantRecord(
          db,
          proposal,
          wf,
          slideState,
          slideId,
          vId,
          vSpec.variantLabel,
          vSpec.rationale,
        );

        // Inherit shared foundation blocks already built on main slide into brand-new variant branch independently
        if (isBrandNewVariant && sharedSourceBlocks.length > 0 && mainSlide && vRecord.slideSnapshot.elements.length === 0) {
          const allSharedIds = sharedSourceBlocks.flatMap(b => b.objectIds);
          const cloned = cloneBlockElementsWithFreshIds(
            mainSlide,
            allSharedIds,
            `sh_${sha256Block(`${vId}:${input.idempotencyKey}`).slice(0, 10)}`,
          );
          const initOps = buildBlockElementReplacementOps(
            vRecord.slideSnapshot,
            [],
            cloned.elements,
            cloned.groups,
            { background: mainSlide.background, ...(mainSlide.notes ? { notes: mainSlide.notes } : {}) },
          );
          await applyOpsToVariantSnapshot(
            db,
            input.deckId,
            proposal,
            storage,
            slideState,
            slideId,
            vRecord,
            initOps,
            undefined,
            access,
            `sh_init_${sha256Block(`${vId}:${input.idempotencyKey}`).slice(0, 16)}`,
          );
          storageMutated = true;
          for (const srcBlk of sharedSourceBlocks) {
            const mappedIds = srcBlk.objectIds
              .map(id => cloned.idMap.get(id))
              .filter((id): id is string => Boolean(id));
            if (!mappedIds.length) continue;
            let dstBlk = merged.blocks.find(b => b.id === srcBlk.id);
            if (!dstBlk) {
              dstBlk = {
                id: srcBlk.id,
                title: srcBlk.title,
                intent: srcBlk.intent,
                status: 'done',
                objectIds: mappedIds,
                bounds: computeBlockBounds(vRecord.slideSnapshot, mappedIds, srcBlk.bounds),
                shared: true,
                updatedAt: now,
              };
              merged.blocks.unshift(dstBlk);
            } else {
              dstBlk.objectIds = mappedIds;
              dstBlk.status = 'done';
              dstBlk.bounds = computeBlockBounds(vRecord.slideSnapshot, mappedIds, dstBlk.bounds);
              dstBlk.shared = true;
              dstBlk.updatedAt = now;
            }
          }
        }
      }

      const firstVPlan = findPlan(blocks, slideId, createdVariantIds[0]);
      blocks.activeSlideId = slideId;
      blocks.activeVariantId = createdVariantIds[0];
      blocks.activeBlockId = firstVPlan ? pickNextActiveBlockId(firstVPlan.blocks) : undefined;
    } else {
      const existingPlan = findPlan(blocks, slideId, input.variantId);
      const hadExistingPlan = Boolean(existingPlan);
      if (input.variantId) {
        assertUniqueVariantIdAcrossSlides(blocks, activeRow?.record, slideId, input.variantId);
        if (existingPlan?.retired || (adoptedState.adopted && adoptedState.adoptedVariantId !== input.variantId)) {
          throw new DocumentError(
            409,
            'VARIANT_RETIRED',
            '该页已采用选定候选并停止其他候选方向，不能继续创建或修改未采用分支的计划；可直接按返回的主草稿可写块在不传 variantId 的主草稿继续（必要时可回退调用 block_get）',
            {
              ...buildConflictRecoveryDetails(proposal, activeRow?.record, access, slideId, input.variantId),
              slideId,
              variantId: input.variantId,
            },
          );
        }
        if (adoptedState.adopted || existingPlan?.adopted) {
          throw new DocumentError(
            409,
            'VARIANT_ALREADY_ADOPTED',
            `候选方案 ${input.variantId} 已采用并同步至主草稿（无 variantId），禁止继续修改原候选分支计划；可直接携带 expectedBlockVersion=${blocks.version} 对主草稿未锁定块提交（必要时也可调用 block_get 回退读取主草稿状态）`,
            {
              ...buildConflictRecoveryDetails(proposal, activeRow?.record, access, slideId, input.variantId),
              slideId,
              variantId: input.variantId,
              redirectToMainPlan: true,
              currentBlockVersion: blocks.version,
              currentDraftVersion: proposal.version,
            },
          );
        }
      }
      const merged = mergeBlockPlanItems(
        existingPlan,
        input.blocks!,
        slideId,
        { variantId: input.variantId, variantLabel: input.variantLabel, rationale: input.rationale },
        now,
      );
      const planGuard = hadExistingPlan ? storage.manualPlanGuards?.[planGuardKeyOf(slideId, input.variantId)] : undefined;
      if (planGuard && input.expectedBlockVersion === undefined && input.expectedVersion === undefined) {
        throw new DocumentError(
          409,
          'BLOCK_VERSION_CONFLICT',
          `当前页面内容块计划刚经过用户人工操作（${manualGuardActionLabels[planGuard.action]}），禁止未携带版本号重写计划；可直接使用返回的 expectedBlockVersion（${blocks.version}）对未锁定可写块恢复提交（必要时可回退调用 block_get）`,
          {
            ...buildConflictRecoveryDetails(proposal, activeRow?.record, access, slideId, input.variantId),
            slideId,
            ...(input.variantId ? { variantId: input.variantId } : {}),
            requiredExpectedBlockVersion: blocks.version,
            requiredExpectedVersion: proposal.version,
            guardedByAction: planGuard.action,
          },
        );
      }
      if (!existingPlan) {
        blocks.plans.push(merged);
      }
      if (input.variantId && activeRow) {
        await ensureVariantRecord(
          db,
          proposal,
          activeRow.record,
          slideState,
          slideId,
          input.variantId,
          input.variantLabel,
          input.rationale,
        );
      }
      blocks.activeSlideId = slideId;
      blocks.activeVariantId = input.variantId;
      blocks.activeBlockId = pickNextActiveBlockId(merged.blocks);
    }

    blocks.version += 1;
    blocks.updatedAt = now;
    proposal.stream!.phase = 'planning';
    proposal.stream!.label = input.variants?.length
      ? `已规划 ${input.variants.length} 套平行候选内容块方案`
      : `已规划页面内容块（共 ${(input.blocks ?? []).length} 块）`;

    if (storageMutated) {
      await saveBlockStorage(db, input.draftId, storage);
    }
    await drafts.saveDraftProposal(db, proposal, 'proposal.progress', slideId);
    if (activeRow) {
      pushStageEvent(
        activeRow.record,
        'art_direction',
        proposal.stream!.label,
        resolved.planIndex,
        slideId,
      );
      await saveWorkflowRow(db, activeRow, access.actor);
    }

    const response = {
      deckId: input.deckId,
      draftId: input.draftId,
      draftVersion: proposal.version,
      blockVersion: blocks.version,
      slideId,
      blocks,
      pendingFeedback: collectPendingFeedback(blocks, activeRow?.record, slideId),
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export const blockUpdateMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  idempotencyKey: idSchema,
  expectedVersion: z.number().int().positive().optional(),
  expectedBlockVersion: z.number().int().positive().optional(),
  slideId: idSchema.optional(),
  planIndex: z.number().int().min(0).max(99).optional(),
  variantId: idSchema.optional(),
  variantLabel: z.string().trim().min(1).max(120).optional(),
  rationale: z.string().trim().max(400).optional(),
  plan: z.array(blockPlanItemInputSchema).min(1).max(16).optional(),
  blockId: idSchema,
  title: z.string().trim().min(1).max(120).optional(),
  intent: z.string().trim().min(1).max(500).optional(),
  bounds: blockBoundsSchema.optional(),
  action: z.enum(['begin', 'update', 'finish', 'redesign', 'review']).optional(),
  status: designBlockStatusSchema.optional(),
  mode: z.enum(['replace', 'append']).optional(),
  background: hexColorSchema.optional(),
  notes: notesSchema.optional(),
  items: z.array(conciseBlockItemSchema).max(60).optional(),
  elements: z.array(z.union([elementInputSchema, conciseBlockItemSchema])).max(60).optional(),
  ops: z.array(operationSchema).max(60).optional(),
  graphic: blockGraphicSpecSchema.optional(),
  illustration: nativeIllustrationSpecSchema.optional(),
  readSet: z.array(dependencySchema).max(1000).optional(),
  copyFrom: z
    .object({
      variantId: idSchema.optional(),
      blockId: idSchema.optional(),
    })
    .optional(),
  review: z.string().trim().max(1200).optional(),
  label: z.string().trim().min(1).max(160).optional(),
};

const blockUpdateRequestSchema = z.object(blockUpdateMcpSchema);

export async function blockUpdateTool(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'block_update 由 Agent 调用');
  if (access.agent.objectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部编辑任务不支持整页内容块操作');
  }
  const input = blockUpdateRequestSchema.parse(rawInput);
  if (
    input.illustration &&
    (input.graphic !== undefined ||
      input.items !== undefined ||
      input.elements !== undefined ||
      input.ops !== undefined ||
      input.copyFrom !== undefined)
  ) {
    throw new DocumentError(
      422,
      'ILLUSTRATION_INPUT_CONFLICT',
      'block_update 的 illustration 参数不能与 graphic、items、elements、ops 或 copyFrom 同时传入，请单独提交原生设计资源块',
    );
  }
  if (
    input.graphic &&
    (input.items !== undefined ||
      input.elements !== undefined ||
      input.ops !== undefined ||
      input.copyFrom !== undefined)
  ) {
    throw new DocumentError(
      422,
      'GRAPHIC_INPUT_CONFLICT',
      'block_update 的 graphic 参数不能与 items、elements、ops 或 copyFrom 同时传入，请单独提交矢量图形块',
    );
  }
  const declaredOperationCount =
    (input.items?.length ?? 0) + (input.elements?.length ?? 0) + (input.ops?.length ?? 0);
  if (declaredOperationCount > 60) {
    throw new DocumentError(
      422,
      'BLOCK_OP_LIMIT_EXCEEDED',
      `单次 block_update 提交的元素与操作总数 (${declaredOperationCount}) 超过 60 项限制`,
    );
  }
  if (input.slideId) assertSlide(access, input.slideId);
  const requestHash = sha256Block({ tool: 'block_update', input });

  return transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };
    if (proposal.status !== 'building') {
      throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已停止或关闭，禁止继续提交内容块增量');
    }
    if (input.expectedVersion !== undefined && proposal.version !== input.expectedVersion) {
      const wfRow = await readWorkflowRow(db, input.draftId, false);
      throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿版本已变化，请按返回的最新版本与主稿可写块提示直接恢复', {
        ...buildConflictRecoveryDetails(proposal, wfRow?.record, access, input.slideId, input.variantId),
        expectedVersion: input.expectedVersion,
        actualVersion: proposal.version,
      });
    }
    if (
      input.expectedBlockVersion !== undefined &&
      (proposal.stream?.blocks?.version ?? 0) !== input.expectedBlockVersion
    ) {
      const wfRow = await readWorkflowRow(db, input.draftId, false);
      throw new DocumentError(409, 'BLOCK_VERSION_CONFLICT', '内容块版本已变化，可直接按返回 details 中的最新版本与可写块提示一步恢复（勿重放旧操作；必要时可回退调用 block_get）', {
        ...buildConflictRecoveryDetails(proposal, wfRow?.record, access, input.slideId, input.variantId),
        expectedBlockVersion: input.expectedBlockVersion,
        actualBlockVersion: proposal.stream?.blocks?.version ?? 0,
      });
    }

    const storage = await readBlockStorage(db, input.draftId);
    let storageMutated = false;

    const initialRow = await ensureWorkflowRowForDraft(db, proposal, access);
    const resolved = await resolveTargetSlideAndShell(
      db,
      input.deckId,
      input.draftId,
      proposal,
      initialRow,
      input.slideId,
      input.planIndex,
      access,
      input.idempotencyKey,
      { allowFastFirstSlideBeforeDesignPlan: !input.variantId },
    );
    const { slideId, activeRow, slideState } = resolved;
    const now = new Date().toISOString();
    const blocks = ensureBlockState(proposal, now);
    const adoptedState = resolveSlideAdoptedState(blocks, slideState, slideId);

    let targetPlan = findPlan(blocks, slideId, input.variantId);
    const hadExistingTargetPlan = Boolean(targetPlan);
    const hadExistingTargetBlock = Boolean(targetPlan?.blocks.some(b => b.id === input.blockId));

    if (input.variantId) {
      if (!activeRow) {
        throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '平行候选内容块需在精细或专业视觉工作流中使用');
      }
      assertUniqueVariantIdAcrossSlides(blocks, activeRow.record, slideId, input.variantId);
      if (targetPlan?.retired || (adoptedState.adopted && adoptedState.adoptedVariantId !== input.variantId)) {
        throw new DocumentError(
          409,
          'VARIANT_RETIRED',
          '该候选方案分支已停用，禁止向已停用或未采用分支继续提交增量；可直接按返回的主草稿可写块提示在不传 variantId 的主草稿上继续（必要时可回退调用 block_get）',
          {
            ...buildConflictRecoveryDetails(proposal, activeRow.record, access, slideId, input.variantId),
            slideId,
            variantId: input.variantId,
          },
        );
      }
      if (adoptedState.adopted || targetPlan?.adopted) {
        throw new DocumentError(
          409,
          'VARIANT_ALREADY_ADOPTED',
          `候选方案 ${input.variantId} 已采用并同步至主草稿（无 variantId），禁止继续向原候选分支写入；可直接不传 variantId 并携带 expectedBlockVersion=${blocks.version} 对主草稿未锁定待完成块提交（必要时也可调用 block_get 回退读取主草稿状态）`,
          {
            ...buildConflictRecoveryDetails(proposal, activeRow.record, access, slideId, input.variantId),
            slideId,
            variantId: input.variantId,
            redirectToMainPlan: true,
            currentBlockVersion: blocks.version,
            currentDraftVersion: proposal.version,
          },
        );
      }
    }

    if (targetPlan?.retired) {
      throw new DocumentError(
        409,
        'VARIANT_RETIRED',
        '该候选方案分支已被放弃停用，可直接按返回的主草稿可写块提示在不传 variantId 的主草稿继续完成剩余块（必要时可回退调用 block_get）',
        {
          ...buildConflictRecoveryDetails(proposal, activeRow?.record, access, slideId, input.variantId),
          slideId,
          variantId: input.variantId,
        },
      );
    }
    if (input.plan?.length) {
      targetPlan = mergeBlockPlanItems(
        targetPlan,
        input.plan,
        slideId,
        { variantId: input.variantId, variantLabel: input.variantLabel, rationale: input.rationale },
        now,
      );
      if (!findPlan(blocks, slideId, input.variantId)) {
        blocks.plans.push(targetPlan);
      }
    } else if (!targetPlan) {
      targetPlan = {
        slideId,
        ...(input.variantId ? { variantId: input.variantId } : {}),
        ...(input.variantLabel?.trim() ? { variantLabel: input.variantLabel.trim() } : {}),
        ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {}),
        blocks: [
          {
            id: input.blockId,
            title: input.title?.trim() || input.blockId,
            intent: input.intent?.trim() || '构建当前语义区域视觉内容',
            status: 'planned',
            ...(input.bounds ? { bounds: input.bounds } : {}),
            objectIds: [],
            updatedAt: now,
          },
        ],
      };
      blocks.plans.push(targetPlan);
    }

    let block = targetPlan.blocks.find(b => b.id === input.blockId);
    if (!block) {
      if (!input.title && !input.intent) {
        throw new DocumentError(
          404,
          'BLOCK_NOT_FOUND',
          `当前计划中不存在内容块 ${input.blockId}，请先在 plan 中声明或提供 title/intent`,
          { slideId, variantId: input.variantId, blockId: input.blockId },
        );
      }
      block = {
        id: input.blockId,
        title: input.title?.trim() || input.blockId,
        intent: input.intent?.trim() || '补充语义内容块',
        status: 'planned',
        ...(input.bounds ? { bounds: input.bounds } : {}),
        objectIds: [],
        updatedAt: now,
      };
      targetPlan.blocks.push(block);
    }

    if (block.locked) {
      throw new DocumentError(
        409,
        'BLOCK_LOCKED',
        `内容块《${block.title}》已被用户锁定，禁止修改、删除或重设计`,
        { slideId, variantId: input.variantId, blockId: block.id },
      );
    }

    if (input.title?.trim()) block.title = input.title.trim();
    if (input.intent?.trim()) block.intent = input.intent.trim();
    if (input.bounds && block.objectIds.length === 0) block.bounds = input.bounds;

    const variantRecord =
      input.variantId && activeRow
        ? await ensureVariantRecord(
            db,
            proposal,
            activeRow.record,
            slideState,
            slideId,
            input.variantId,
            input.variantLabel ?? targetPlan.variantLabel,
            input.rationale ?? targetPlan.rationale,
          )
        : undefined;

    const currentSlide: Slide | undefined = variantRecord
      ? variantRecord.slideSnapshot
      : proposal.draft.slides.find(s => s.id === slideId);
    if (!currentSlide) {
      throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');
    }

    const otherBlocksOnPlan = targetPlan.blocks.filter(b => b.id !== block!.id);
    const otherOwnedObjectIds = new Set(otherBlocksOnPlan.flatMap(b => b.objectIds));
    const lockedBlocksOnPlan = otherBlocksOnPlan.filter(b => b.locked);
    const hasAnyLockedInDraft = Boolean(blocks.plans.some(p => !p.retired && p.blocks.some(b => b.locked)));
    const { allProtectedIds: lockedIdsOnPlan, connectorAnchorTargetIds: lockedConnectorTargets } =
      collectLockedObjectFootprint(currentSlide, lockedBlocksOnPlan);

    const rawItems = [...(input.items ?? []), ...(input.elements ?? [])];
    for (const raw of rawItems) {
      if (raw.id && otherOwnedObjectIds.has(raw.id)) {
        if (lockedIdsOnPlan.has(raw.id)) {
          throw new DocumentError(409, 'BLOCK_LOCKED', `禁止认领或覆盖已锁定内容块的对象 (${raw.id})`, {
            slideId,
            objectId: raw.id,
          });
        }
        throw new DocumentError(
          409,
          'CROSS_BLOCK_CLAIM_DENIED',
          `禁止跨块认领或覆盖其他内容块已有的对象 ID (${raw.id})`,
          { slideId, objectId: raw.id },
        );
      }
    }

    if (input.ops?.length) {
      for (const op of input.ops) {
        if (op.type === 'deleteSlide' || op.type === 'reorderSlides' || op.type === 'addSlide') {
          throw new DocumentError(
            422,
            'INVALID_BLOCK_OP',
            `block_update 仅处理单个内容块，不支持页面增删重排操作 (${op.type})`,
          );
        }
        if ('slideId' in op && op.slideId !== slideId) {
          throw new DocumentError(422, 'SINGLE_BLOCK_SLIDE_MISMATCH', 'block_update 的 ops 只能操作当前目标 slideId');
        }
        if ('objectId' in op && lockedIdsOnPlan.has(op.objectId)) {
          throw new DocumentError(409, 'BLOCK_LOCKED', '操作引用了其他已锁定内容块中的对象');
        }
        if (
          'objectId' in op &&
          lockedConnectorTargets.has(op.objectId) &&
          (op.type === 'setGeometry' || op.type === 'deleteElement')
        ) {
          throw new DocumentError(409, 'BLOCK_LOCKED', '移动或删除该对象会间接改变已锁定内容块中连接线的几何形态');
        }
        if ('groupId' in op && lockedIdsOnPlan.has(op.groupId)) {
          throw new DocumentError(409, 'BLOCK_LOCKED', '操作引用了已锁定内容块的组合');
        }
        if ('objectId' in op && otherOwnedObjectIds.has(op.objectId)) {
          throw new DocumentError(
            409,
            'CROSS_BLOCK_MUTATION',
            `block_update 每次提交只允许修改当前块 (${block.id})，不能直接修改或删除其他内容块的对象 (${op.objectId})`,
          );
        }
        if (op.type === 'addElement' && otherOwnedObjectIds.has(op.element.id)) {
          throw new DocumentError(409, 'CROSS_BLOCK_CLAIM_DENIED', `对象 ID (${op.element.id}) 已被其他内容块占用`);
        }
        if (op.type === 'groupElements' && op.objectIds.some(id => otherOwnedObjectIds.has(id))) {
          const touchesLocked = op.objectIds.some(id => lockedIdsOnPlan.has(id));
          throw new DocumentError(
            409,
            touchesLocked ? 'BLOCK_LOCKED' : 'CROSS_BLOCK_MUTATION',
            touchesLocked ? '禁止将已锁定内容块对象重新编组' : '禁止跨内容块编组其他块的对象',
          );
        }
      }
      assertSlideOpsRespectLockedBlocks(currentSlide, lockedBlocksOnPlan, input.ops, hasAnyLockedInDraft);
    }
    if (
      input.background &&
      lockedBlocksOnPlan.length > 0 &&
      currentSlide.background.toLowerCase() !== input.background.toLowerCase()
    ) {
      throw new DocumentError(409, 'BLOCK_LOCKED', '当前页存在已锁定内容块，禁止修改页面底色');
    }

    if (input.expectedBlockVersion === undefined && input.expectedVersion === undefined) {
      const planGuard =
        Boolean(input.plan?.length) && hadExistingTargetPlan
          ? storage.manualPlanGuards?.[planGuardKeyOf(slideId, input.variantId)]
          : undefined;
      const blockGuard = hadExistingTargetBlock
        ? storage.manualBlockGuards?.[historyKeyOf(slideId, input.variantId, block.id)]
        : undefined;
      const hitGuard = blockGuard ?? planGuard;
      if (hitGuard) {
        throw new DocumentError(
          409,
          'BLOCK_VERSION_CONFLICT',
          `内容块《${block.title}》或当前页计划刚经过用户人工操作（${manualGuardActionLabels[hitGuard.action]}），未携带版本号的修改已被拦截以防覆盖人为选择；可直接使用返回的 expectedBlockVersion（${blocks.version}）按可写块提示恢复提交（必要时可回退调用 block_get）`,
          {
            ...buildConflictRecoveryDetails(proposal, activeRow?.record, access, slideId, input.variantId),
            slideId,
            ...(input.variantId ? { variantId: input.variantId } : {}),
            blockId: block.id,
            requiredExpectedBlockVersion: blocks.version,
            requiredExpectedVersion: proposal.version,
            guardedByAction: hitGuard.action,
          },
        );
      }
    }

    const idPrefix = `blk_${sha256Block(`${input.draftId}:${input.idempotencyKey}:${block.id}`).slice(0, 12)}`;

    let copiedElements: ElementInput[] = [];
    let copiedGroups: GroupInput[] = [];
    if (input.copyFrom) {
      const srcVarId = input.copyFrom.variantId;
      const srcBlkId = input.copyFrom.blockId ?? block.id;
      if ((srcVarId ?? null) === (input.variantId ?? null) && srcBlkId === block.id) {
        throw new DocumentError(422, 'INVALID_VARIANT_COPY', 'copyFrom 必须引用不同候选分支或不同源内容块');
      }
      if (
        srcVarId &&
        (blocks.plans.some(p => p.variantId === srcVarId && p.slideId !== slideId) ||
          (activeRow &&
            Object.entries(activeRow.record.variantsBySlide).some(
              ([sid, list]) => sid !== slideId && list.some(v => v.variantId === srcVarId),
            )))
      ) {
        throw new DocumentError(
          422,
          'CROSS_SLIDE_VARIANT_COPY_DENIED',
          'copyFrom 仅限同一页不同候选方案之间的内容块复用，禁止跨页复制',
        );
      }
      const srcPlan = findPlan(blocks, slideId, srcVarId);
      const srcBlk = srcPlan?.blocks.find(b => b.id === srcBlkId);
      if (!srcPlan || !srcBlk || srcBlk.objectIds.length === 0) {
        throw new DocumentError(404, 'SOURCE_BLOCK_NOT_FOUND', '找不到可复用的源内容块或源内容块为空');
      }
      const srcSlide = srcVarId
        ? activeRow?.record.variantsBySlide[slideId]?.find(v => v.variantId === srcVarId)?.slideSnapshot
        : proposal.draft.slides.find(s => s.id === slideId);
      if (!srcSlide) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到源候选快照');
      const cloned = cloneBlockElementsWithFreshIds(srcSlide, srcBlk.objectIds, `${idPrefix}_cp`);
      copiedElements = cloned.elements;
      copiedGroups = cloned.groups;
    }

    const compiledItems = rawItems.length
      ? compileBlockItemsToElements(rawItems, {
          idPrefix,
          slideBackground: input.background ?? currentSlide.background,
          theme: proposal.draft.theme,
          defaultBounds: input.bounds ?? block.bounds,
        })
      : [];
    const compiledGraphic = input.graphic
      ? compileBlockGraphic(input.graphic, {
          idPrefix: `${idPrefix}_gfx`,
          theme: proposal.draft.theme,
        })
      : [];
    const compiledIllustration = input.illustration
      ? compileNativeIllustration(input.illustration, {
          idPrefix: `${idPrefix}_ill`,
          theme: proposal.draft.theme,
          slideBackground: input.background ?? currentSlide.background,
        })
      : null;

    const allNewElements = [
      ...copiedElements,
      ...compiledItems,
      ...compiledGraphic,
      ...(compiledIllustration?.elements ?? []),
    ];
    const allNewGroups = [...copiedGroups, ...(compiledIllustration?.groups ?? [])];
    const effectiveMode: 'replace' | 'append' =
      input.mode ??
      (input.action === 'redesign' || (allNewElements.length > 0 && !input.ops?.length) ? 'replace' : 'append');

    const builtOps: Operation[] = [];
    if (allNewElements.length > 0 || input.background !== undefined || input.notes !== undefined) {
      builtOps.push(
        ...buildBlockElementReplacementOps(
          currentSlide,
          effectiveMode === 'replace' && allNewElements.length > 0 ? block.objectIds : [],
          allNewElements,
          allNewGroups,
          { background: input.background, notes: input.notes },
        ),
      );
    }
    if (input.ops?.length) {
      builtOps.push(...input.ops);
    }
    if ((input.graphic || input.illustration) && builtOps.length > 60) {
      throw new DocumentError(
        422,
        'BLOCK_OP_LIMIT_EXCEEDED',
        `图形或设计资源块替换生成的操作数 (${builtOps.length}) 超过单次 block_update 60 项限制`,
      );
    }

    const hasContentOps = builtOps.length > 0;
    const hasVisibleElementOps =
      allNewElements.length > 0 || Boolean(input.ops?.some(op => op.type !== 'setNotes'));

    if (hasVisibleElementOps && block.objectIds.length > 0) {
      recordPreMutationSnapshot(
        storage,
        currentSlide,
        slideId,
        input.variantId,
        block,
        access.actor,
        input.action === 'redesign' ? '内容块重设计前快照' : '内容块更新前快照',
      );
      storageMutated = true;
    }

    const computeNextBlockObjectIds = (afterSlide: Slide): string[] => {
      const keptPrevious =
        effectiveMode === 'replace' && allNewElements.length > 0
          ? []
          : block!.objectIds.filter(id => afterSlide.elements.some(e => e.id === id));
      const addedFromItems = allNewElements
        .map(e => e.id)
        .filter(id => !otherOwnedObjectIds.has(id) && afterSlide.elements.some(e => e.id === id));
      const addedFromOps = (input.ops ?? [])
        .flatMap(op => (op.type === 'addElement' ? [op.element.id] : []))
        .filter(id => !otherOwnedObjectIds.has(id) && afterSlide.elements.some(e => e.id === id));
      return [...new Set([...keptPrevious, ...addedFromItems, ...addedFromOps])];
    };

    const resolveBlockStatus = (afterSlide: Slide, nextIds: readonly string[]): DesignBlockStatus => {
      const hasVisibleAfter = hasVisibleBlockContent(afterSlide, nextIds);
      const wantsFinishOrDone =
        input.status === 'done' ||
        input.status === 'review' ||
        input.action === 'finish' ||
        input.action === 'review';

      if (wantsFinishOrDone && !hasVisibleAfter) {
        throw new DocumentError(
          422,
          'EMPTY_BLOCK_CANNOT_FINISH',
          `内容块《${block!.title}》尚无任何可见视觉元素，禁止将空内容块标记为已完成 (${input.status ?? input.action})`,
          { slideId, ...(input.variantId ? { variantId: input.variantId } : {}), blockId: block!.id },
        );
      }

      if (input.status) return input.status;
      if (input.action === 'begin' || input.action === 'update') return 'building';
      if (input.action === 'redesign') return hasVisibleAfter && hasVisibleElementOps ? 'done' : 'rework';
      if (input.action === 'finish' || input.action === 'review') return 'done';
      if (hasVisibleAfter && (hasVisibleElementOps || input.review !== undefined)) return 'done';
      return 'building';
    };

    let updatedSlide: Slide = currentSlide;
    let resolvedStatus: DesignBlockStatus = block.status;

    if (variantRecord && activeRow) {
      updatedSlide = await applyOpsToVariantSnapshot(
        db,
        input.deckId,
        proposal,
        storage,
        slideState,
        slideId,
        variantRecord,
        builtOps,
        input.readSet,
        access,
        `var_blk_${sha256Block(input.idempotencyKey).slice(0, 20)}`,
      );
      storageMutated = storageMutated || builtOps.length > 0;
      const nextIds = computeNextBlockObjectIds(updatedSlide);
      const dumpCheck = isAbusiveWholeSlideSingleBlock(targetPlan.blocks.length, block.title, updatedSlide, nextIds);
      if (dumpCheck.rejected) {
        throw new DocumentError(422, 'WHOLE_SLIDE_SINGLE_BLOCK_REJECTED', dumpCheck.reason!);
      }
      resolvedStatus = resolveBlockStatus(updatedSlide, nextIds);

      const stepLabel =
        input.label?.trim() ||
        `[${variantRecord.label}] ${
          resolvedStatus === 'done' ? '完成' : resolvedStatus === 'rework' ? '返工' : '构建'
        }候选内容块：${block.title}`;

      block.objectIds = nextIds;
      block.bounds = computeBlockBounds(updatedSlide, nextIds, input.bounds ?? block.bounds);
      block.status = resolvedStatus;
      if (input.review !== undefined) block.review = input.review;
      block.updatedAt = now;

      blocks.version += 1;
      blocks.updatedAt = now;
      blocks.activeSlideId = slideId;
      blocks.activeVariantId = input.variantId;
      blocks.activeBlockId = block.id;

      // Candidate branch updates are preview-only and MUST NOT inflate `groups` or claim `firstChangeAt` on the draft!
      proposal.stream!.phase = 'editing';
      proposal.stream!.label = stepLabel;
      if (storageMutated) {
        await saveBlockStorage(db, input.draftId, storage);
      }
      await drafts.saveDraftProposal(db, proposal, 'proposal.progress', slideId);
      pushStageEvent(activeRow.record, 'art_direction', stepLabel, resolved.planIndex, slideId);
      await saveWorkflowRow(db, activeRow, access.actor, stepLabel);
    } else if (hasContentOps) {
      if (input.readSet?.length) {
        assertAgentReadSet(proposal.draft, access, input.readSet);
        checkDependencies(proposal.draft, input.readSet, builtOps);
      }
      const computedReads = dependenciesFor(proposal.draft, builtOps);
      const mergedReadsMap = new Map<string, Dependency>();
      for (const d of [...(input.readSet ?? []), ...computedReads]) {
        mergedReadsMap.set(`${d.targetId}:${d.field}`, d);
      }
      const effectiveReadSet = [...mergedReadsMap.values()];

      const simDeck = applyBatch(
        proposal.draft,
        { idempotencyKey: `sim_${idPrefix}`, ops: builtOps, readSet: effectiveReadSet },
        { actorRole: 'agent' },
      ).deck;
      assertPostApplyDraftLockedInvariants(proposal, proposal.draft, simDeck, builtOps);
      const simSlide = simDeck.slides.find(s => s.id === slideId)!;
      const stacked = detectStackedCards(simSlide);
      if (stacked.count > 0 && stacked.reason?.includes('遮挡')) {
        throw new DocumentError(422, 'STACKED_CARDS_REJECTED', `内容块存在互相遮挡堆叠卡片：${stacked.reason}`);
      }
      const simIds = computeNextBlockObjectIds(simSlide);
      const dumpCheck = isAbusiveWholeSlideSingleBlock(targetPlan.blocks.length, block.title, simSlide, simIds);
      if (dumpCheck.rejected) {
        throw new DocumentError(422, 'WHOLE_SLIDE_SINGLE_BLOCK_REJECTED', dumpCheck.reason!);
      }
      resolvedStatus = resolveBlockStatus(simSlide, simIds);

      const stepLabel =
        input.label?.trim() ||
        `${resolvedStatus === 'done' ? '完成' : resolvedStatus === 'rework' ? '返工' : '构建'}内容块：${block.title}`;

      if (storageMutated) {
        await saveBlockStorage(db, input.draftId, storage);
      }

      await drafts.applyDraftUpdate(
        db,
        input.deckId,
        input.draftId,
        {
          expectedVersion: proposal.version!,
          idempotencyKey: `blk_upd_${sha256Block(input.idempotencyKey).slice(0, 20)}`,
          label: stepLabel,
          phase: 'editing',
          readSet: effectiveReadSet,
          ops: builtOps,
        },
        access,
        proposal,
        {
          viaBlockProtocol: true,
          countGroup: hasVisibleElementOps,
          beforeSave: p => {
            const afterSlide = p.draft.slides.find(s => s.id === slideId)!;
            updatedSlide = afterSlide;
            const nextIds = computeNextBlockObjectIds(afterSlide);
            block!.objectIds = nextIds;
            block!.bounds = computeBlockBounds(afterSlide, nextIds, input.bounds ?? block!.bounds);
            block!.status = resolvedStatus;
            if (input.review !== undefined) block!.review = input.review;
            block!.updatedAt = now;

            const bs = ensureBlockState(p, now);
            bs.version += 1;
            bs.updatedAt = now;
            bs.activeSlideId = slideId;
            bs.activeVariantId = undefined;
            bs.activeBlockId = block!.id;
          },
        },
      );
    } else {
      if (input.readSet?.length) {
        assertAgentReadSet(proposal.draft, access, input.readSet);
        checkDependencies(proposal.draft, input.readSet, []);
      }
      const keptIds = block.objectIds.filter(id => currentSlide.elements.some(e => e.id === id));
      resolvedStatus = resolveBlockStatus(currentSlide, keptIds);

      const stepLabel =
        input.label?.trim() ||
        `${resolvedStatus === 'done' ? '完成' : resolvedStatus === 'rework' ? '返工' : '构建'}内容块：${block.title}`;

      block.objectIds = keptIds;
      block.status = resolvedStatus;
      if (input.review !== undefined) block.review = input.review;
      block.updatedAt = now;

      blocks.version += 1;
      blocks.updatedAt = now;
      blocks.activeSlideId = slideId;
      blocks.activeVariantId = input.variantId;
      blocks.activeBlockId = block.id;

      proposal.stream!.phase = input.action === 'review' ? 'checking' : 'editing';
      proposal.stream!.label = stepLabel;
      if (storageMutated) {
        await saveBlockStorage(db, input.draftId, storage);
      }
      await drafts.saveDraftProposal(db, proposal, 'proposal.progress', slideId);
      if (activeRow) {
        await saveWorkflowRow(db, activeRow, access.actor);
      }
    }

    const latestRow = activeRow ? await readWorkflowRow(db, input.draftId, false) : null;
    const hardCheck = evaluateSlideHardCheck(proposal.draft, updatedSlide, slideState?.planned, measurePreviewText);
    const blockHints = evaluateBlockLocalHints(updatedSlide, block.objectIds, hardCheck, measurePreviewText);
    const wfRecord = latestRow?.record ?? activeRow?.record;
    const resolvedSpec = wfRecord ? resolveWorkflowDesignSpec(wfRecord, scopedDeck(proposal.draft, access)) : null;
    const allPlanBlocksDone = targetPlan.blocks.every(b => b.status === 'done');
    let specHints: { code: string; message: string; suggestion: string }[] = [];
    if (resolvedSpec && resolved.planIndex !== undefined && resolvedSpec.slides[resolved.planIndex]) {
      const idx = resolved.planIndex;
      if (allPlanBlocksDone && !input.variantId && wfRecord) {
        const prefixEval = evaluateDeckDesignSpec(
          scopedDeck(proposal.draft, access),
          { ...resolvedSpec, slides: resolvedSpec.slides.slice(0, idx + 1) },
          wfRecord.slides.slice(0, idx + 1).map(s => (s.planIndex === idx ? slideId : s.boundSlideId)),
        );
        specHints = (prefixEval.slideChecks[idx]?.findings ?? []).map(f => ({
          code: f.code,
          message: f.message,
          suggestion: f.suggestion,
        }));
      } else {
        const localSpec = evaluateSlideDesignSpec(updatedSlide, resolvedSpec, resolvedSpec.slides[idx]).check;
        specHints = localSpec.findings
          .filter(f => allPlanBlocksDone || f.code !== 'RHYTHM_DENSITY_MISMATCH' || localSpec.whitespaceDelta < 0)
          .map(f => ({
            code: f.code,
            message: f.message,
            suggestion: f.suggestion,
          }));
      }
    }
    const response = {
      deckId: input.deckId,
      draftId: input.draftId,
      draftVersion: proposal.version,
      blockVersion: blocks.version,
      groups: proposal.stream!.groups,
      slideId,
      variantId: input.variantId ?? null,
      block: structuredClone(block),
      blocks: scopedBlockStateForViewer(blocks, access),
      slideMetrics: {
        elementCount: updatedSlide.elements.length,
        whitespaceRatio: hardCheck.metrics.whitespaceRatio,
        hardScoreCap: hardCheck.hardScoreCap,
        findings: hardCheck.findings,
        blockHints,
        ...(specHints.length ? { specHints } : {}),
      },
      pendingFeedback: collectPendingFeedback(blocks, wfRecord, slideId),
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export const blockPreviewMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema.optional(),
  variantId: idSchema.optional(),
  blockId: idSchema.optional(),
  padding: z.number().min(0).max(240).default(36).optional(),
  fullSlide: z.boolean().default(false).optional(),
  outputWidth: z.number().int().min(320).max(1920).default(1280).optional(),
};

const blockPreviewRequestSchema = z.object(blockPreviewMcpSchema);

export async function blockPreviewTool(rawInput: unknown, access: Access) {
  const input = blockPreviewRequestSchema.parse(rawInput);
  const proposal = await drafts.readDraft(input.deckId, input.draftId, access);
  const row = await readWorkflowRow(pool, input.draftId, false);
  if (row && access.agent) {
    assertAgentWorkflowActive(proposal, row.record, access);
  }

  const blocks = proposal.stream?.blocks;
  const slideId =
    input.slideId ??
    blocks?.activeSlideId ??
    row?.record.slides[row.record.activeSlideIndex]?.boundSlideId ??
    scopedDeck(proposal.draft, access).slides[0]?.id;
  if (!slideId) throw new DocumentError(422, 'SLIDE_REQUIRED', '请指定要预览的 slideId');
  assertSlide(access, slideId);

  const variantId = input.variantId;
  let targetSlide: Slide | undefined;
  let renderDeck: Deck = proposal.draft;

  if (variantId) {
    const variant = row?.record.variantsBySlide[slideId]?.find(v => v.variantId === variantId);
    if (!variant) throw new DocumentError(404, 'VARIANT_NOT_FOUND', `找不到候选方案 ${variantId}`);
    targetSlide = variant.slideSnapshot;
    renderDeck = {
      ...proposal.draft,
      slides: proposal.draft.slides.some(s => s.id === slideId)
        ? proposal.draft.slides.map(s => (s.id === slideId ? variant.slideSnapshot : s))
        : [...proposal.draft.slides, variant.slideSnapshot],
    };
  } else {
    targetSlide = proposal.draft.slides.find(s => s.id === slideId);
  }
  if (!targetSlide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');

  const plan = blocks ? findPlan(blocks, slideId, variantId) : undefined;
  const blockId = input.blockId ?? (blocks?.activeSlideId === slideId ? blocks.activeBlockId : undefined);
  const block = blockId ? plan?.blocks.find(b => b.id === blockId) : undefined;
  if (input.blockId && !block) {
    throw new DocumentError(404, 'BLOCK_NOT_FOUND', `找不到内容块 ${input.blockId}`);
  }

  const computedBounds = block ? computeBlockBounds(targetSlide, block.objectIds, block.bounds) : undefined;
  const pad = input.padding ?? 36;
  const outWidth = input.outputWidth ?? 1280;

  if (!input.fullSlide && computedBounds) {
    const x = Math.max(0, Math.floor(computedBounds.x - pad));
    const y = Math.max(0, Math.floor(computedBounds.y - pad));
    const right = Math.min(1280, Math.ceil(computedBounds.x + computedBounds.width + pad));
    const bottom = Math.min(720, Math.ceil(computedBounds.y + computedBounds.height + pad));
    const w = Math.max(32, right - x);
    const h = Math.max(32, bottom - y);
    const rendered = await renderSlideRegionPng(renderDeck, targetSlide, { x, y, width: w, height: h }, outWidth);
    return {
      png: rendered.png,
      meta: {
        deckId: input.deckId,
        draftId: input.draftId,
        draftVersion: proposal.version,
        blockVersion: blocks?.version ?? null,
        slideId,
        variantId: variantId ?? null,
        blockId: block?.id ?? null,
        bounds: computedBounds,
        region: rendered.region,
        width: rendered.width,
        height: rendered.height,
        ...(block ? { block } : {}),
        pendingFeedback: collectPendingFeedback(blocks, row?.record, slideId),
      },
    };
  }

  const rendered = await renderVerifiedSlidePng(renderDeck, targetSlide, { width: outWidth });
  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      draftId: input.draftId,
      draftVersion: proposal.version,
      blockVersion: blocks?.version ?? null,
      slideId,
      variantId: variantId ?? null,
      blockId: block?.id ?? null,
      bounds: computedBounds ?? { x: 0, y: 0, width: 1280, height: 720 },
      width: rendered.width,
      height: rendered.height,
      ...(block ? { block } : {}),
      pendingFeedback: collectPendingFeedback(blocks, row?.record, slideId),
    },
  };
}

export const blockGetMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema.optional(),
  variantId: idSchema.optional(),
  blockId: idSchema.optional(),
};

const blockGetRequestSchema = z.object(blockGetMcpSchema);

export async function blockGetTool(rawInput: unknown, access: Access) {
  const input = blockGetRequestSchema.parse(rawInput);
  if (input.slideId) assertSlide(access, input.slideId);
  const proposal = await drafts.readDraft(input.deckId, input.draftId, access);
  const row = await readWorkflowRow(pool, input.draftId, false);
  const scopedBlocks = scopedBlockStateForViewer(proposal.stream?.blocks, access);
  const slideId = input.slideId ?? scopedBlocks?.activeSlideId;
  const plan = scopedBlocks && slideId ? findPlan(scopedBlocks, slideId, input.variantId) : undefined;
  const block = plan && input.blockId ? plan.blocks.find(b => b.id === input.blockId) : undefined;
  if (input.blockId && plan && !block) {
    throw new DocumentError(404, 'BLOCK_NOT_FOUND', `找不到内容块 ${input.blockId}`);
  }

  const targetSlide =
    slideId && input.variantId
      ? row?.record.variantsBySlide[slideId]?.find(v => v.variantId === input.variantId)?.slideSnapshot
      : slideId
        ? proposal.draft.slides.find(s => s.id === slideId)
        : undefined;

  const elementsSummary =
    targetSlide && (block ? block.objectIds : plan?.blocks.flatMap(b => b.objectIds))
      ? (() => {
          const idSet = new Set(block ? block.objectIds : plan!.blocks.flatMap(b => b.objectIds));
          return targetSlide.elements
            .filter(e => idSet.has(e.id))
            .map(e => ({
              id: e.id,
              type: e.type,
              name: e.name,
              textPreview: e.text.slice(0, 120),
              geometry: e.geometry,
            }));
        })()
      : undefined;

  return {
    deckId: input.deckId,
    draftId: input.draftId,
    draftStatus: proposal.status,
    draftVersion: proposal.version,
    blocks: scopedBlocks,
    ...(plan ? { plan } : {}),
    ...(block ? { block } : {}),
    ...(elementsSummary ? { elements: elementsSummary } : {}),
    pendingFeedback: collectPendingFeedback(scopedBlocks ?? undefined, row?.record, slideId),
  };
}
