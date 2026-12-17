import { randomUUID } from 'node:crypto';
import {
  applyBatch,
  blockUserControlInputSchema,
  cloneBlockElementsWithFreshIds,
  computeBlockBounds,
  dependenciesFor,
  DocumentError,
  hasVisibleBlockContent,
  layoutWarnings,
  parseDeck,
  replaceSlideContentOps,
  slideContentSignature,
  type BlockState,
  type Deck,
  type Dependency,
  type Operation,
  type Slide,
} from '@suslide/document';
import {
  assertAgentOps,
  assertAgentReadSet,
  assertDeck,
  assertSlide,
  proposalAgentAccess,
  type Access,
  type DB,
} from './auth.ts';
import * as drafts from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { guardQualityTask } from './quality.ts';
import { appendEvent, checkAssets, transaction, type Proposal } from './store.ts';
import {
  checkIdempotentWorkflowRequest,
  computeActiveSlideIndex,
  deckContentSignatureForWorkflow,
  pushStageEvent,
  readWorkflowRow,
  recordIdempotentWorkflowRequest,
  saveWorkflowRow,
  type VisualWorkflowRecord,
  type WorkflowRow,
} from './visual-workflow.ts';
import {
  applyOpsToVariantSnapshot,
  assertPostApplyDraftLockedInvariants,
  assertPostSlideMutationLockedInvariants,
  assertSlideHasNoLockedBlocksForReplacement,
  assertOpsRespectLockedBlocks,
  assertVariantFormalBaselineFresh,
  assertVariantHasVisibleContent,
  buildBlockElementReplacementOps,
  ensureBlockState,
  findPlan,
  historyKeyOf,
  readBlockStorage,
  recordManualBlockGuard,
  recordPreMutationSnapshot,
  resolveSlideAdoptedState,
  saveBlockStorage,
  sha256Block,
  syncBlocksOnVariantMaterialized,
  uidBlock,
  type BlockHistorySnapshot,
} from './design-blocks-core.ts';

export * from './design-blocks-core.ts';
export * from './design-blocks-mcp.ts';

function invalidateWorkflowReviewsOnManualDraftEdit(
  wf: VisualWorkflowRecord,
  slideId: string,
  now: string,
) {
  const slideState = wf.slides.find(s => s.boundSlideId === slideId);
  if (slideState) {
    slideState.status = 'drafted';
    slideState.visualAccepted = false;
    slideState.humanApproved = false;
    delete slideState.humanApprovedSignature;
    delete slideState.reviewedSignature;
    slideState.updatedAt = now;
  }
  wf.overviewReview = null;
  wf.humanReviewRequired = true;
  wf.stage = 'human_review';
}

async function assertDraftHasActiveRunningAgent(
  db: DB,
  proposal: Proposal,
  row: WorkflowRow | null,
) {
  if (proposal.status !== 'building') {
    throw new DocumentError(
      409,
      'AGENT_INACTIVE',
      '当前草稿已停止或已生成完毕，无活动中的 Agent 可执行自动重设计；请恢复历史版本、切换候选或发起续写任务',
    );
  }
  if (row?.record.control.state === 'human_takeover') {
    throw new DocumentError(
      409,
      'WORKFLOW_HUMAN_TAKEOVER',
      '当前草稿已由人工接管，自动 Agent 已停用，不能发起自动重设计返工',
    );
  }
  if (proposal.actor.id === 'codex') return;

  const cred = (
    await db.query<{ execution_active: boolean; revoked: boolean; task_id: string | null }>(
      'SELECT execution_active, revoked, task_id FROM agent_credentials WHERE id=$1',
      [proposal.actor.id],
    )
  ).rows[0];
  if (!cred || cred.revoked || !cred.execution_active) {
    throw new DocumentError(
      409,
      'AGENT_INACTIVE',
      '原 Agent 执行凭证已结束或已撤销，无活动 Agent 可响应重设计返工',
    );
  }
  if (cred.task_id) {
    const taskRow = (
      await db.query<{ status: string | null }>(
        "SELECT record->>'status' AS status FROM agent_tasks WHERE id=$1",
        [cred.task_id],
      )
    ).rows[0];
    if (!taskRow || !['queued', 'running'].includes(taskRow.status ?? '')) {
      throw new DocumentError(
        409,
        'AGENT_INACTIVE',
        '原网页任务已结束，当前无活动中的 Agent 执行自动重设计返工',
      );
    }
  }
}

async function applyUserSlideOpsToDraft(
  db: DB,
  deckId: string,
  proposal: Proposal,
  originAgentAccess: Access,
  userAccess: Access,
  slideId: string,
  ops: Operation[],
  readSet: Dependency[],
  label: string,
  beforeSave: (p: Proposal) => void,
  options: { countIfFirstDraftChange?: boolean } = {},
) {
  if (!ops.length) {
    beforeSave(proposal);
    await drafts.saveDraftProposal(db, proposal, 'proposal.progress', slideId);
    return;
  }

  if (proposal.status === 'building') {
    const shouldCountGroup = Boolean(options.countIfFirstDraftChange && (proposal.stream?.groups ?? 0) === 0);
    await drafts.applyDraftUpdate(
      db,
      deckId,
      proposal.id,
      {
        expectedVersion: proposal.version!,
        idempotencyKey: `usr_blk_${randomUUID().replaceAll('-', '').slice(0, 22)}`,
        label,
        phase: 'editing',
        readSet,
        ops,
      },
      originAgentAccess,
      proposal,
      {
        allowControlOverride: true,
        viaBlockProtocol: true,
        countGroup: shouldCountGroup,
        beforeSave,
      },
    );
    return;
  }

  if (proposal.status === 'pending' || proposal.status === 'stopped') {
    const formalDeck: Deck = parseDeck((await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state);
    const currentEvaluated = proposal.ops.length
      ? applyBatch(
          formalDeck,
          { idempotencyKey: `${proposal.id}_pre_ublk`, ops: proposal.ops, readSet: proposal.readSet },
          { actorRole: 'agent' },
        ).deck
      : formalDeck;
    const prePropSnapshot: Proposal = { ...proposal, draft: currentEvaluated };
    assertOpsRespectLockedBlocks(prePropSnapshot, ops);

    const combinedOps = [...proposal.ops, ...ops];
    const nextReadSet = drafts.canonicalReads(formalDeck, proposal.readSet, readSet, combinedOps);
    await assertAgentOps(db, deckId, originAgentAccess, combinedOps, formalDeck);
    assertAgentReadSet(formalDeck, originAgentAccess, nextReadSet);
    await checkAssets(db, combinedOps, originAgentAccess);
    const reapplied = combinedOps.length
      ? applyBatch(
          formalDeck,
          { idempotencyKey: `${proposal.id}_ublk`, ops: combinedOps, readSet: nextReadSet },
          { actorRole: 'agent' },
        )
      : { deck: formalDeck, details: [] };
    assertPostApplyDraftLockedInvariants(prePropSnapshot, currentEvaluated, reapplied.deck, ops);
    await guardQualityTask(db, proposal.actor.id, formalDeck, reapplied.deck);

    const now = new Date().toISOString();
    proposal.ops = combinedOps;
    proposal.readSet = nextReadSet;
    proposal.draft = reapplied.deck;
    proposal.details = reapplied.details;
    proposal.warnings = layoutWarnings(reapplied.deck, measurePreviewText);
    proposal.reviewRequired = true;
    proposal.baseRevision = formalDeck.revision;
    if (proposal.stream) {
      proposal.stream.baseRevision = formalDeck.revision;
      proposal.stream.label = label;
      if (options.countIfFirstDraftChange && proposal.stream.groups === 0) {
        proposal.stream.groups = 1;
        proposal.stream.firstChangeAt ??= now;
      }
    }
    beforeSave(proposal);
    proposal.version = (proposal.version ?? 1) + 1;
    proposal.updatedAt = now;
    await db.query('UPDATE proposals SET record=$2::jsonb WHERE id=$1', [proposal.id, proposal]);
    await appendEvent(db, deckId, 'proposal.progress', userAccess.actor, {
      proposalId: proposal.id,
      status: proposal.status,
      version: proposal.version,
      label: proposal.stream?.label,
      slideId,
      proposal,
    });
    return;
  }

  throw new DocumentError(409, 'PROPOSAL_CLOSED', '该草稿已合入、拒绝或冲突，不能继续操作内容块');
}

export async function controlDesignBlocks(
  deckId: string,
  draftId: string,
  rawInput: unknown,
  access: Access,
): Promise<{ blocks: BlockState }> {
  if (access.agent) {
    throw new DocumentError(403, 'FORBIDDEN', '内容块人工控制动作仅限网页编辑者调用');
  }
  const input = blockUserControlInputSchema.parse(rawInput);
  const requestHash = sha256Block({ endpoint: 'blocks_user_control', input });

  return transaction(async db => {
    await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    const perm = await assertDeck(db, deckId, access, 'edit', true);

    const propRow = (
      await db.query<{ record: Proposal }>(
        'SELECT p.record FROM proposals p JOIN proposal_streams s ON s.proposal_id=p.id WHERE p.id=$1 AND p.deck_id=$2 FOR UPDATE OF p,s',
        [draftId, deckId],
      )
    ).rows[0];
    if (!propRow) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到对应增量草稿');
    const proposal = propRow.record;
    if (!proposal.stream) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到增量草稿流状态');

    // Never allow closed proposals (applied / rejected / conflict) to be mutated or bypassed
    if (!['building', 'pending', 'stopped'].includes(proposal.status)) {
      throw new DocumentError(409, 'PROPOSAL_CLOSED', '该草稿已关闭，不能继续操作内容块');
    }

    let row = await readWorkflowRow(db, draftId, true);
    const draftOwnerId = row?.user_id ?? proposal.stream.ownerId;
    if (input.action !== 'feedback' && draftOwnerId && !perm.canManage && draftOwnerId !== access.user.id) {
      throw new DocumentError(
        403,
        'FORBIDDEN',
        '只能控制自己发起的任务草稿内容块，文稿管理者可管理全部草稿',
      );
    }

    const dup = await checkIdempotentWorkflowRequest<{ blocks: BlockState }>(
      db,
      draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { blocks: dup.blocks };

    const blocks = proposal.stream.blocks;
    if (!blocks) {
      throw new DocumentError(404, 'BLOCKS_NOT_FOUND', '当前草稿尚未生成内容块状态');
    }
    if (blocks.version !== input.expectedVersion) {
      throw new DocumentError(
        409,
        'BLOCK_VERSION_CONFLICT',
        '内容块状态已更新，请刷新获取最新内容块版本后重试',
        { expectedVersion: input.expectedVersion, actualVersion: blocks.version },
      );
    }

    const storage = await readBlockStorage(db, draftId);
    const now = new Date().toISOString();
    const initialSlideState = row?.record.slides.find(s => s.boundSlideId === input.slideId);
    const adoptedState = resolveSlideAdoptedState(blocks, initialSlideState, input.slideId);

    const requireOriginAgentAccess = async (): Promise<Access> => {
      const origin = await proposalAgentAccess(db, proposal.actor);
      if (!origin?.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '草稿缺少有效的原 Agent 授权记录');
      assertSlide(origin, input.slideId);
      if (origin.agent.objectIds?.length) {
        throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '原任务仅授权局部对象编辑，不能执行整页内容块控制');
      }
      return origin;
    };
    const precheckedOriginAccess = input.action !== 'feedback' ? await requireOriginAgentAccess() : undefined;

    if (input.action === 'adoptVariant') {
      const variantId = input.variantId!;
      if (!row) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉设计工作流记录');
      const wf = row.record;
      const variant = wf.variantsBySlide[input.slideId]?.find(v => v.variantId === variantId);
      if (!variant) {
        const existsOnOtherSlide = Object.entries(wf.variantsBySlide).some(
          ([sid, list]) => sid !== input.slideId && list.some(v => v.variantId === variantId),
        );
        if (existsOnOtherSlide) {
          throw new DocumentError(422, 'CROSS_SLIDE_VARIANT_COPY_DENIED', '不能跨页面采用其他页面的候选方案');
        }
        throw new DocumentError(404, 'VARIANT_NOT_FOUND', `找不到候选方案 ${variantId}`);
      }
      const variantPlan = findPlan(blocks, input.slideId, variantId);
      if (variantPlan?.retired) {
        throw new DocumentError(409, 'VARIANT_RETIRED', '该候选方案已停用，无法再次采用');
      }
      if (adoptedState.adopted || variantPlan?.adopted) {
        if (adoptedState.adoptedVariantId && adoptedState.adoptedVariantId !== variantId) {
          throw new DocumentError(
            409,
            'VARIANT_RETIRED',
            '该页已采用其他候选方案并停止其余候选方向，不能再切换采用旧候选分支',
            { slideId: input.slideId, variantId },
          );
        }
        throw new DocumentError(
          409,
          'VARIANT_ALREADY_ADOPTED',
          '该候选方案已采用并同步至主草稿，不能重复采用或变更候选，请直接在主草稿（不传 variantId）上继续操作',
          { slideId: input.slideId, variantId },
        );
      }

      assertVariantHasVisibleContent(variant, blocks);
      await assertVariantFormalBaselineFresh(db, deckId, variant);
      assertSlideHasNoLockedBlocksForReplacement(proposal, input.slideId);
      const originAccess = precheckedOriginAccess!;

      let baseDraftForReplace = proposal.draft;
      if (proposal.status === 'pending' || proposal.status === 'stopped') {
        const formalDeck: Deck = parseDeck((await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state);
        baseDraftForReplace = proposal.ops.length
          ? applyBatch(
              formalDeck,
              { idempotencyKey: `${proposal.id}_eval`, ops: proposal.ops, readSet: proposal.readSet },
              { actorRole: 'agent' },
            ).deck
          : formalDeck;
      }

      const prefix = `adp_${sha256Block(`${input.idempotencyKey}:${variantId}`).slice(0, 12)}`;
      const replacement = replaceSlideContentOps(baseDraftForReplace, input.slideId, variant.slideSnapshot, prefix);
      const isPendingOrStopped = proposal.status === 'pending' || proposal.status === 'stopped';

      await applyUserSlideOpsToDraft(
        db,
        deckId,
        proposal,
        originAccess,
        access,
        input.slideId,
        replacement.ops,
        replacement.readSet,
        `用户采用候选方案：${variant.label}（停止其他候选方向）`,
        p => {
          syncBlocksOnVariantMaterialized(
            p,
            storage,
            input.slideId,
            variantId,
            variant.slideSnapshot,
            replacement.createdElementIds,
            { retireOthers: true },
          );
        },
        { countIfFirstDraftChange: true },
      );
      const adoptedMainPlan = findPlan(proposal.stream.blocks!, input.slideId, undefined);
      recordManualBlockGuard(
        storage,
        input.slideId,
        undefined,
        (adoptedMainPlan?.blocks ?? []).map(b => b.id),
        {
          blockVersion: proposal.stream.blocks!.version,
          draftVersion: proposal.version ?? 1,
          action: 'adoptVariant',
          at: now,
        },
      );
      await saveBlockStorage(db, draftId, storage);

      row = (await readWorkflowRow(db, draftId, true)) ?? row;
      const slideState = row.record.slides.find(s => s.boundSlideId === input.slideId);
      if (isPendingOrStopped) {
        invalidateWorkflowReviewsOnManualDraftEdit(row.record, input.slideId, now);
      }
      if (slideState) {
        slideState.selectedVariantId = variantId;
        slideState.earlyAdoptedVariantId = variantId;
        // Early adoption ONLY retires other branches and updates draft; visual render/review and final approval remain required!
        const updatedSlide = proposal.draft.slides.find(s => s.id === input.slideId);
        const currentSig = updatedSlide ? slideContentSignature(updatedSlide, proposal.draft) : undefined;
        if (slideState.reviewedSignature && currentSig && slideState.reviewedSignature !== currentSig) {
          slideState.status = 'drafted';
          slideState.visualAccepted = false;
          slideState.humanApproved = false;
          delete slideState.humanApprovedSignature;
          delete slideState.reviewedSignature;
        } else if (slideState.status === 'planned') {
          slideState.status = 'drafted';
        }
        slideState.updatedAt = now;
        if (row.record.overviewReview) {
          const deckSig = deckContentSignatureForWorkflow(proposal.draft, row.record);
          if (row.record.overviewReview.draftSignature !== deckSig) {
            row.record.overviewReview = null;
          }
        }
        pushStageEvent(
          row.record,
          isPendingOrStopped ? 'human_review' : 'art_direction',
          `用户已显式采用候选方案《${variant.label}》，其他候选分支已停止，仍需看图与最终审核`,
          slideState.planIndex,
          input.slideId,
        );
      }
      await saveWorkflowRow(db, row, access.actor);

      const response = { blocks: proposal.stream.blocks! };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    if (input.action === 'copyFromVariant') {
      const checkCrossSlideVar = (vid?: string) =>
        Boolean(
          vid &&
            (blocks.plans.some(p => p.variantId === vid && p.slideId !== input.slideId) ||
              (row &&
                Object.entries(row.record.variantsBySlide).some(
                  ([sid, list]) => sid !== input.slideId && list.some(v => v.variantId === vid),
                ))),
        );
      if (checkCrossSlideVar(input.sourceVariantId) || checkCrossSlideVar(input.variantId)) {
        throw new DocumentError(
          422,
          'CROSS_SLIDE_VARIANT_COPY_DENIED',
          'copyFromVariant 仅限同一页不同候选方案的内容块复用，禁止跨页复制',
        );
      }
    }

    const plan = findPlan(blocks, input.slideId, input.variantId);
    if (!plan) {
      throw new DocumentError(404, 'BLOCK_PLAN_NOT_FOUND', '找不到指定页面或候选分支的内容块计划', {
        slideId: input.slideId,
        variantId: input.variantId,
      });
    }
    const block = plan.blocks.find(b => b.id === input.blockId);
    if (!block) {
      throw new DocumentError(404, 'BLOCK_NOT_FOUND', `找不到内容块 ${input.blockId}`, {
        slideId: input.slideId,
        variantId: input.variantId,
        blockId: input.blockId,
      });
    }

    if (plan.retired) {
      throw new DocumentError(
        409,
        'VARIANT_RETIRED',
        '该候选分支已停用，禁止对旧候选分支执行控制操作，请在主草稿（不传 variantId）上操作',
        { slideId: input.slideId, variantId: input.variantId },
      );
    }
    if (input.variantId && (adoptedState.adopted || plan.adopted)) {
      if (adoptedState.adoptedVariantId && adoptedState.adoptedVariantId !== input.variantId) {
        throw new DocumentError(
          409,
          'VARIANT_RETIRED',
          '该页已采用其他候选方案并停止其余分支，禁止对未选中的旧候选分支执行控制操作',
          { slideId: input.slideId, variantId: input.variantId },
        );
      }
      throw new DocumentError(
        409,
        'VARIANT_ALREADY_ADOPTED',
        `候选方案 ${input.variantId} 已采用并合并至主草稿，禁止继续对原候选分支执行控制操作，请不传 variantId 直接在主草稿上操作`,
        { slideId: input.slideId, variantId: input.variantId },
      );
    }

    if (input.action === 'lock' || input.action === 'unlock') {
      await requireOriginAgentAccess();
      block.locked = input.action === 'lock';
      if (input.comment?.trim()) {
        block.feedback = [...(block.feedback ?? []), input.comment.trim()];
      }
      block.updatedAt = now;
      blocks.version += 1;
      blocks.updatedAt = now;
      proposal.stream.label = `${input.action === 'lock' ? '已锁定' : '已解锁'}内容块：${block.title}`;
      if (input.action === 'lock') {
        recordManualBlockGuard(storage, input.slideId, input.variantId, [block.id], {
          blockVersion: blocks.version,
          draftVersion: proposal.version ?? 1,
          action: 'lock',
          at: now,
        });
        await saveBlockStorage(db, draftId, storage);
      }
      await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);
      if (row) await saveWorkflowRow(db, row, access.actor);
      const response = { blocks };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    if (input.action === 'feedback') {
      const comment = input.comment!.trim();
      block.feedback = [...(block.feedback ?? []), comment];
      block.updatedAt = now;
      blocks.version += 1;
      blocks.updatedAt = now;
      proposal.stream.label = `用户对内容块《${block.title}》提交反馈`;
      await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);
      if (row) {
        row.record.feedback.push({
          id: uidBlock('vfb'),
          slideId: input.slideId,
          comment: `[内容块:${block.title}] ${comment}`,
          requestRework: false,
          actor: access.actor,
          createdAt: now,
        });
        await saveWorkflowRow(db, row, access.actor);
      }
      const response = { blocks };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    if (plan.retired) {
      throw new DocumentError(409, 'VARIANT_RETIRED', '该候选分支已停用，不能继续重设计、恢复或复制写入');
    }
    if (block.locked) {
      throw new DocumentError(409, 'BLOCK_LOCKED', `内容块《${block.title}》已锁定，请先解锁后再操作`, {
        slideId: input.slideId,
        variantId: input.variantId,
        blockId: block.id,
      });
    }

    if (input.action === 'redesign') {
      await requireOriginAgentAccess();
      await assertDraftHasActiveRunningAgent(db, proposal, row);

      block.status = 'rework';
      if (input.comment?.trim()) {
        block.feedback = [...(block.feedback ?? []), input.comment.trim()];
      }
      block.updatedAt = now;
      blocks.activeSlideId = input.slideId;
      blocks.activeVariantId = input.variantId;
      blocks.activeBlockId = block.id;
      blocks.version += 1;
      blocks.updatedAt = now;
      proposal.stream.label = `请求重设计内容块：${block.title}`;
      await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);

      if (row) {
        if (input.comment?.trim()) {
          row.record.feedback.push({
            id: uidBlock('vfb'),
            slideId: input.slideId,
            comment: `[重设计:${block.title}] ${input.comment.trim()}`,
            requestRework: !input.variantId,
            actor: access.actor,
            createdAt: now,
          });
        }
        if (!input.variantId) {
          const slideState = row.record.slides.find(s => s.boundSlideId === input.slideId);
          if (slideState) {
            slideState.status = 'rework_required';
            slideState.humanApproved = false;
            delete slideState.humanApprovedSignature;
            if (slideState.reworkCount >= 2) slideState.reworkCount = 1;
            row.record.overviewReview = null;
            row.record.activeSlideIndex = computeActiveSlideIndex(row.record, proposal.draft);
          }
        }
        await saveWorkflowRow(db, row, access.actor);
      }

      const response = { blocks };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    if (input.action === 'restore') {
      const hKey = historyKeyOf(input.slideId, input.variantId, block.id);
      const entry = storage.histories[hKey];
      const wantRedo = Boolean(input.redo);
      if (!entry || (wantRedo ? entry.redo.length === 0 : entry.past.length === 0)) {
        throw new DocumentError(
          409,
          wantRedo ? 'BLOCK_REDO_EMPTY' : 'BLOCK_HISTORY_EMPTY',
          wantRedo
            ? `内容块《${block.title}》没有可重做恢复的下一版记录`
            : `内容块《${block.title}》没有可恢复的上一版历史记录`,
        );
      }

      const targetSnap = wantRedo ? entry.redo[entry.redo.length - 1] : entry.past[entry.past.length - 1];
      const originAccess = await requireOriginAgentAccess();

      let currentSlide: Slide | undefined;
      let baseDraftForReplace = proposal.draft;
      if (input.variantId) {
        if (!row) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉设计工作流记录');
        const variant = row.record.variantsBySlide[input.slideId]?.find(v => v.variantId === input.variantId);
        if (!variant) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到目标候选快照');
        currentSlide = variant.slideSnapshot;
      } else {
        if (proposal.status === 'pending' || proposal.status === 'stopped') {
          const formalDeck: Deck = parseDeck((await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state);
          baseDraftForReplace = proposal.ops.length
            ? applyBatch(
                formalDeck,
                { idempotencyKey: `${proposal.id}_eval_rst`, ops: proposal.ops, readSet: proposal.readSet },
                { actorRole: 'agent' },
              ).deck
            : formalDeck;
        }
        currentSlide = baseDraftForReplace.slides.find(s => s.id === input.slideId);
      }
      if (!currentSlide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');

      // Spatial conflict check against other locked blocks on the same plan
      const otherLocked = plan.blocks.filter(b => b.id !== block.id && b.locked);
      if (otherLocked.length > 0 && targetSnap.bounds) {
        for (const lb of otherLocked) {
          const lbBounds = computeBlockBounds(currentSlide, lb.objectIds, lb.bounds);
          if (!lbBounds) continue;
          const ix = Math.max(
            0,
            Math.min(targetSnap.bounds.x + targetSnap.bounds.width, lbBounds.x + lbBounds.width) -
              Math.max(targetSnap.bounds.x, lbBounds.x),
          );
          const iy = Math.max(
            0,
            Math.min(targetSnap.bounds.y + targetSnap.bounds.height, lbBounds.y + lbBounds.height) -
              Math.max(targetSnap.bounds.y, lbBounds.y),
          );
          const minArea = Math.min(
            targetSnap.bounds.width * targetSnap.bounds.height,
            lbBounds.width * lbBounds.height,
          );
          if (minArea > 0 && (ix * iy) / minArea > 0.6) {
            throw new DocumentError(
              409,
              'BLOCK_RESTORE_CONFLICT',
              `恢复《${block.title}》历史版本会与已锁定内容块《${lb.title}》区域严重冲突，请先解锁或调整`,
              { blockId: block.id, conflictingLockedBlockId: lb.id },
            );
          }
        }
      }

      const displacedClone = block.objectIds.length
        ? cloneBlockElementsWithFreshIds(currentSlide, block.objectIds, 'disp', {
            preserveExternalObjectRefs: new Set(
              currentSlide.elements.filter(e => !block.objectIds.includes(e.id)).map(e => e.id),
            ),
          })
        : { elements: [], groups: [] };
      const displacedSnapshot: BlockHistorySnapshot = {
        at: now,
        actor: access.actor,
        reason: wantRedo ? '重做前版本' : '恢复前版本（支持重做恢复）',
        status: block.status,
        ...(block.bounds ? { bounds: structuredClone(block.bounds) } : {}),
        elements: displacedClone.elements,
        groups: displacedClone.groups,
      };

      const pseudoSourceSlide: Slide = {
        ...currentSlide,
        elements: targetSnap.elements.map(e => ({
          ...structuredClone(e),
          version: 1,
          fieldVersions: { text: 1, geometry: 1, style: 1, state: 1 },
        })),
        groups: targetSnap.groups.map(g => ({ ...structuredClone(g), version: 1 })),
      };
      const remapped = cloneBlockElementsWithFreshIds(
        pseudoSourceSlide,
        targetSnap.elements.map(e => e.id),
        `rst_${sha256Block(input.idempotencyKey).slice(0, 12)}`,
        {
          preserveExternalObjectRefs: new Set(
            currentSlide.elements.filter(e => !block.objectIds.includes(e.id)).map(e => e.id),
          ),
        },
      );

      const ops = buildBlockElementReplacementOps(currentSlide, block.objectIds, remapped.elements, remapped.groups);
      const nextIds = remapped.elements.map(e => e.id);

      if (wantRedo) {
        entry.redo.pop();
        if (displacedSnapshot.elements.length > 0) entry.past.push(displacedSnapshot);
      } else {
        entry.past.pop();
        if (displacedSnapshot.elements.length > 0) entry.redo.push(displacedSnapshot);
      }
      const nextHistoryCount = entry.past.length;
      const nextRedoCount = entry.redo.length;
      const isPendingOrStopped = proposal.status === 'pending' || proposal.status === 'stopped';

      if (input.variantId && row) {
        const wf = row.record;
        const variant = wf.variantsBySlide[input.slideId]!.find(v => v.variantId === input.variantId)!;
        const slideState = wf.slides.find(s => s.boundSlideId === input.slideId);
        const afterSlide = await applyOpsToVariantSnapshot(
          db,
          deckId,
          proposal,
          storage,
          slideState,
          input.slideId,
          variant,
          ops,
          undefined,
          originAccess,
          `rst_var_${sha256Block(input.idempotencyKey).slice(0, 18)}`,
        );
        block.objectIds = nextIds.filter(id => afterSlide.elements.some(e => e.id === id));
        block.bounds = computeBlockBounds(afterSlide, block.objectIds, targetSnap.bounds);
        block.status = targetSnap.status === 'planned' ? 'done' : targetSnap.status;
        block.historyCount = nextHistoryCount;
        if (nextRedoCount > 0) block.redoCount = nextRedoCount;
        else delete block.redoCount;
        block.updatedAt = now;
        blocks.version += 1;
        blocks.updatedAt = now;
        recordManualBlockGuard(storage, input.slideId, input.variantId, [block.id], {
          blockVersion: blocks.version,
          draftVersion: proposal.version ?? 1,
          action: 'restore',
          at: now,
        });
        await saveBlockStorage(db, draftId, storage);
        proposal.stream.label = `${wantRedo ? '重做恢复' : '恢复'}候选内容块：${block.title}`;
        await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);
        await saveWorkflowRow(db, row, access.actor);
      } else {
        const readSet = ops.length ? dependenciesFor(baseDraftForReplace, ops) : [];
        await applyUserSlideOpsToDraft(
          db,
          deckId,
          proposal,
          originAccess,
          access,
          input.slideId,
          ops,
          readSet,
          `${wantRedo ? '重做恢复' : '恢复'}内容块：${block.title}`,
          p => {
            const afterSlide = p.draft.slides.find(s => s.id === input.slideId)!;
            block.objectIds = nextIds.filter(id => afterSlide.elements.some(e => e.id === id));
            block.bounds = computeBlockBounds(afterSlide, block.objectIds, targetSnap.bounds);
            block.status = targetSnap.status === 'planned' ? 'done' : targetSnap.status;
            block.historyCount = nextHistoryCount;
            if (nextRedoCount > 0) block.redoCount = nextRedoCount;
            else delete block.redoCount;
            block.updatedAt = now;
            const bs = ensureBlockState(p, now);
            bs.version += 1;
            bs.updatedAt = now;
          },
        );
        recordManualBlockGuard(storage, input.slideId, undefined, [block.id], {
          blockVersion: proposal.stream.blocks!.version,
          draftVersion: proposal.version ?? 1,
          action: 'restore',
          at: now,
        });
        await saveBlockStorage(db, draftId, storage);
        if (isPendingOrStopped && row) {
          row = (await readWorkflowRow(db, draftId, true)) ?? row;
          invalidateWorkflowReviewsOnManualDraftEdit(row.record, input.slideId, now);
          await saveWorkflowRow(db, row, access.actor);
        }
      }

      const response = { blocks: proposal.stream.blocks! };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    if (input.action === 'copyFromVariant') {
      if (!row) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉设计工作流记录');
      const wf = row.record;
      const srcVarId = input.sourceVariantId;
      const dstVarId = input.variantId;
      if ((srcVarId ?? null) === (dstVarId ?? null)) {
        throw new DocumentError(422, 'INVALID_VARIANT_COPY', 'copyFromVariant 仅限同一页不同候选分支之间的内容块复用');
      }
      const srcPlan = findPlan(blocks, input.slideId, srcVarId);
      if (!srcPlan) {
        throw new DocumentError(404, 'SOURCE_VARIANT_NOT_FOUND', '当前页找不到指定的源候选内容块计划');
      }
      if (srcPlan.retired || (adoptedState.adopted && adoptedState.adoptedVariantId && srcVarId && adoptedState.adoptedVariantId !== srcVarId)) {
        throw new DocumentError(
          409,
          'VARIANT_RETIRED',
          '该页已采用选定候选方案并停止其他分支，禁止从已停用旧候选分支复制内容块',
          { slideId: input.slideId, sourceVariantId: srcVarId },
        );
      }
      if (adoptedState.adopted || srcPlan.adopted) {
        throw new DocumentError(
          409,
          'VARIANT_ALREADY_ADOPTED',
          '该页候选方案已采用并合并至主草稿，禁止继续基于旧候选分支复制变更候选',
          { slideId: input.slideId, sourceVariantId: srcVarId },
        );
      }
      const srcBlockId = input.sourceBlockId ?? block.id;
      const srcBlock = srcPlan.blocks.find(b => b.id === srcBlockId);
      if (!srcBlock) {
        throw new DocumentError(404, 'SOURCE_BLOCK_NOT_FOUND', `源候选中找不到内容块 ${srcBlockId}`);
      }

      const originAccess = await requireOriginAgentAccess();
      let baseDraftForReplace = proposal.draft;
      if (!dstVarId && (proposal.status === 'pending' || proposal.status === 'stopped')) {
        const formalDeck: Deck = parseDeck((await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state);
        baseDraftForReplace = proposal.ops.length
          ? applyBatch(
              formalDeck,
              { idempotencyKey: `${proposal.id}_eval_cp`, ops: proposal.ops, readSet: proposal.readSet },
              { actorRole: 'agent' },
            ).deck
          : formalDeck;
      }

      const srcSlide = srcVarId
        ? wf.variantsBySlide[input.slideId]?.find(v => v.variantId === srcVarId)?.slideSnapshot
        : baseDraftForReplace.slides.find(s => s.id === input.slideId);
      if (!srcSlide) throw new DocumentError(404, 'SOURCE_VARIANT_NOT_FOUND', '找不到源候选快照');
      if (!srcBlock.objectIds.length || !hasVisibleBlockContent(srcSlide, srcBlock.objectIds)) {
        throw new DocumentError(422, 'EMPTY_SOURCE_BLOCK', '源候选内容块尚无可见元素可复制');
      }

      const dstSlide = dstVarId
        ? wf.variantsBySlide[input.slideId]?.find(v => v.variantId === dstVarId)?.slideSnapshot
        : baseDraftForReplace.slides.find(s => s.id === input.slideId);
      if (!dstSlide) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到目标候选或页面快照');

      if (!dstVarId && srcVarId) {
        const srcVariantRecord = wf.variantsBySlide[input.slideId]?.find(v => v.variantId === srcVarId);
        if (srcVariantRecord) {
          await assertVariantFormalBaselineFresh(db, deckId, srcVariantRecord);
        }
      }

      if (block.objectIds.length > 0) {
        recordPreMutationSnapshot(storage, dstSlide, input.slideId, dstVarId, block, access.actor, '跨候选复用覆盖前快照');
      }

      const cloned = cloneBlockElementsWithFreshIds(
        srcSlide,
        srcBlock.objectIds,
        `vcp_${sha256Block(input.idempotencyKey).slice(0, 12)}`,
      );
      const ops = buildBlockElementReplacementOps(dstSlide, block.objectIds, cloned.elements, cloned.groups);
      const nextIds = cloned.elements.map(e => e.id);
      const isPendingOrStopped = proposal.status === 'pending' || proposal.status === 'stopped';

      if (dstVarId) {
        const dstVariant = wf.variantsBySlide[input.slideId]!.find(v => v.variantId === dstVarId)!;
        const slideState = wf.slides.find(s => s.boundSlideId === input.slideId);
        const oldBefore = structuredClone(dstSlide);
        const lockedOnVariant = plan.blocks.filter(b => b.id !== block.id && b.locked);
        const afterSlide = await applyOpsToVariantSnapshot(
          db,
          deckId,
          proposal,
          storage,
          slideState,
          input.slideId,
          dstVariant,
          ops,
          undefined,
          originAccess,
          `vcp_var_${sha256Block(input.idempotencyKey).slice(0, 18)}`,
        );
        assertPostSlideMutationLockedInvariants(oldBefore, afterSlide, lockedOnVariant);
        block.objectIds = nextIds.filter(id => afterSlide.elements.some(e => e.id === id));
        block.bounds = computeBlockBounds(afterSlide, block.objectIds, srcBlock.bounds);
        block.status = 'done';
        block.updatedAt = now;
        blocks.version += 1;
        blocks.updatedAt = now;
        recordManualBlockGuard(storage, input.slideId, dstVarId, [block.id], {
          blockVersion: blocks.version,
          draftVersion: proposal.version ?? 1,
          action: 'copyFromVariant',
          at: now,
        });
        await saveBlockStorage(db, draftId, storage);
        proposal.stream.label = `从其他候选复用内容块：${block.title}`;
        await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);
        await saveWorkflowRow(db, row, access.actor);
      } else {
        const readSet = ops.length ? dependenciesFor(baseDraftForReplace, ops) : [];
        await applyUserSlideOpsToDraft(
          db,
          deckId,
          proposal,
          originAccess,
          access,
          input.slideId,
          ops,
          readSet,
          `从候选方案复用内容块：${block.title}`,
          p => {
            const afterSlide = p.draft.slides.find(s => s.id === input.slideId)!;
            block.objectIds = nextIds.filter(id => afterSlide.elements.some(e => e.id === id));
            block.bounds = computeBlockBounds(afterSlide, block.objectIds, srcBlock.bounds);
            block.status = 'done';
            block.updatedAt = now;
            const bs = ensureBlockState(p, now);
            bs.version += 1;
            bs.updatedAt = now;
          },
          { countIfFirstDraftChange: true },
        );
        recordManualBlockGuard(storage, input.slideId, undefined, [block.id], {
          blockVersion: proposal.stream.blocks!.version,
          draftVersion: proposal.version ?? 1,
          action: 'copyFromVariant',
          at: now,
        });
        await saveBlockStorage(db, draftId, storage);
        if (isPendingOrStopped) {
          row = (await readWorkflowRow(db, draftId, true)) ?? row;
          invalidateWorkflowReviewsOnManualDraftEdit(row.record, input.slideId, now);
          await saveWorkflowRow(db, row, access.actor);
        }
      }

      const response = { blocks: proposal.stream.blocks! };
      await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
      return response;
    }

    throw new DocumentError(422, 'UNSUPPORTED_BLOCK_ACTION', '不支持的内容块操作');
  });
}
