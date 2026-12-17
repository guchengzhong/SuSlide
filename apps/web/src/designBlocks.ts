import { resolveGeometry, type Deck, type ObjectChange, type OperationDetail, type Slide } from '@suslide/document';
import type { EventRecord, Proposal, ProposalSummary } from '../../api/src/store.ts';
import { compareProposalVersions, isProposalNeedsReview, isProposalPreviewStale, proposalEffectiveBaseRevision } from './proposalState.ts';
import type { VisualWorkflowSummary } from './VisualDesignPanel.tsx';

/**
 * v0.4 Frontend independent mirror of `packages/document/src/designBlocks.ts`
 * Must strictly adhere to the agreed frontend-backend contract while staying
 * backward-compatible via intersection types with v0.3 Proposals lacking `blocks`.
 */
export type DesignBlockStatus = 'planned' | 'building' | 'review' | 'done' | 'rework';

export type DesignBlockBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DesignBlock = {
  id: string;
  title: string;
  intent: string;
  status: DesignBlockStatus;
  bounds?: DesignBlockBounds;
  objectIds: string[];
  locked?: boolean;
  feedback?: string[];
  historyCount?: number;
  review?: string;
};

export type BlockPlan = {
  slideId: string;
  variantId?: string;
  variantLabel?: string;
  blocks: DesignBlock[];
  retired?: boolean;
  adopted?: boolean;
  selected?: boolean;
};

export type BlockState = {
  version: number;
  activeSlideId?: string;
  activeBlockId?: string;
  activeVariantId?: string;
  selectedVariantId?: string;
  adoptedVariantId?: string;
  selectedVariantsBySlide?: Record<string, string>;
  adoptedVariantsBySlide?: Record<string, string>;
  plans: BlockPlan[];
  updatedAt: string;
};

export type BlockUserAction =
  | 'lock'
  | 'unlock'
  | 'feedback'
  | 'redesign'
  | 'restore'
  | 'adoptVariant'
  | 'copyFromVariant';

export type BlockActionRequest = {
  slideId: string;
  variantId?: string;
  blockId: string;
  expectedVersion: number;
  idempotencyKey: string;
  action: BlockUserAction;
  comment?: string;
  sourceVariantId?: string;
  sourceBlockId?: string;
};

export type BlockActionResponse = {
  blocks: BlockState;
};

export type DraftStreamBase = NonNullable<ProposalSummary['stream']>;
export type DraftStreamWithBlocks = DraftStreamBase & { blocks?: BlockState };
export type ProposalSummaryWithBlocks = Omit<ProposalSummary, 'stream'> & { stream?: DraftStreamWithBlocks };
export type ProposalWithBlocks = Omit<Proposal, 'stream'> & { stream?: DraftStreamWithBlocks };

export type ReviewViewMode = 'clean' | 'follow' | 'detailed';

export const HIGHLIGHT_FADE_MS = 3200;

export const reviewModeLabels: Record<ReviewViewMode, string> = {
  clean: '纯净预览',
  follow: '创作跟随',
  detailed: '详细审阅',
};

export const blockStatusLabels: Record<DesignBlockStatus, string> = {
  planned: '计划中',
  building: '制作中',
  review: '待检验',
  done: '已完成',
  rework: '重做中',
};

const phaseLabels: Record<DraftStreamBase['phase'], string> = {
  planning: '分析与规划',
  editing: '逐步制作',
  checking: '预览检查',
  ready: '生成完成',
  stopped: '已停止',
  conflict: '需要重新生成',
};

const progressToolNames: Record<string, string> = {
  presentation_plan: '建议整稿版式框架',
  slide_create: '创建幻灯片页面',
  diagram_create: '绘制原生架构流程图',
  chart_create: '创建原生图表',
  table_create: '创建原生表格',
  slide_layout: '调整页面版式',
  slide_repair: '修复版面问题',
  presentation_review: '审查整稿内容与数据',
  design_plan: '保存整稿视觉设计计划',
  design_workflow_get: '读取视觉工作流进度',
  reference_layout_analyze: '提取参考稿版式特征',
  slide_render: '渲染单页真实图像',
  slide_render_region: '局部高清放大渲染',
  slides_contact_sheet: '生成真实缩略图总览',
  slide_compare: '渲染页面并排对比图',
  slide_variant_create: '生成页面多候选方案',
  slide_variant_compare: '并排渲染对比候选方案',
  slide_variant_select: '选定页面候选方案',
  slide_redesign: '整页视觉重设计',
  slide_design_review: '提交单页看图审查',
  presentation_visual_review: '提交整稿视觉总览审查',
  draft_begin: '开始增量草稿',
  draft_get: '读取草稿进度',
  draft_update: '同步草稿步骤',
  draft_finish: '完成整份草稿',
  draft_stop: '停止草稿生成',
  presentation_inspect: '读取页面结构',
  task_context: '加载技能与风格经验',
};

export function extractStreamBlocks(
  proposal?: ProposalSummary | Proposal | ProposalSummaryWithBlocks | ProposalWithBlocks | null,
): BlockState | undefined {
  const stream = proposal?.stream as DraftStreamWithBlocks | undefined;
  if (!stream?.blocks || typeof stream.blocks.version !== 'number' || !Array.isArray(stream.blocks.plans)) {
    return undefined;
  }
  return stream.blocks;
}

export function pickLatestBlockState(
  ...candidates: (BlockState | null | undefined)[]
): BlockState | undefined {
  let best: BlockState | undefined;
  for (const cand of candidates) {
    if (!cand || typeof cand.version !== 'number' || !Array.isArray(cand.plans)) continue;
    if (!best) {
      best = cand;
      continue;
    }
    if (cand.version > best.version) {
      best = cand;
    } else if (cand.version === best.version && (cand.updatedAt ?? '') >= (best.updatedAt ?? '')) {
      best = cand;
    }
  }
  return best;
}

/**
 * Picks the highest-version `BlockState` across `summary`, `detail`, and HTTP action `overrideBlocks`
 * strictly for the SAME proposal ID so retained older `detail` frames never mask newer WS `summary` blocks
 * and refreshed `detail` / `override` blocks immediately take effect.
 */
export function resolveEffectiveBlocks(
  proposal?: ProposalSummary | Proposal | null,
  overrideBlocks?: BlockState | null,
  detailProposal?: Proposal | ProposalSummary | null,
): BlockState | undefined {
  const targetId = proposal?.id ?? detailProposal?.id;
  if (!targetId) return overrideBlocks ?? undefined;
  const fromProposal =
    proposal && proposal.id === targetId ? extractStreamBlocks(proposal) : undefined;
  const fromDetail =
    detailProposal && detailProposal.id === targetId ? extractStreamBlocks(detailProposal) : undefined;
  return pickLatestBlockState(fromProposal, fromDetail, overrideBlocks);
}

export function isBlockMaterialized(block: DesignBlock): boolean {
  return (
    block.objectIds.length > 0 ||
    block.status === 'done' ||
    block.status === 'review' ||
    block.status === 'rework'
  );
}

export function hasPlanArrived(plan: BlockPlan): boolean {
  return plan.blocks.some(isBlockMaterialized);
}

export type ExplicitSlideAdoption = {
  adopted: boolean;
  adoptedVariantId?: string;
  adoptedPlan?: BlockPlan;
  reason?: 'plan_flag' | 'state_selected' | 'retired_survivor' | 'legacy_workflow';
};

/**
 * Strictly determines whether a candidate branch has been EXPLICITLY adopted on `slideId`.
 * NEVER infers adoption from a non-variant main plan having content (`!p.variantId && hasPlanArrived(p)`),
 * because an agent may write a shared public title (1/4) in the main plan BEFORE creating parallel candidates!
 */
export function resolveExplicitSlideAdoption(input: {
  slideId: string;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
}): ExplicitSlideAdoption {
  const { slideId, blocks, workflow } = input;
  const slidePlans = blocks ? blocks.plans.filter(p => p.slideId === slideId) : [];
  const variantPlans = slidePlans.filter(p => Boolean(p.variantId));

  // 1. Explicit backend plan flag (`adopted: true` or `selected: true`)
  const flaggedPlan = slidePlans.find(p => !p.retired && Boolean(p.adopted || p.selected));
  if (flaggedPlan) {
    return {
      adopted: true,
      adoptedVariantId: flaggedPlan.variantId,
      adoptedPlan: flaggedPlan,
      reason: 'plan_flag',
    };
  }

  // 2. Explicit selected/adopted variant field in new `BlockState` version
  const stateSelectedId =
    blocks?.adoptedVariantsBySlide?.[slideId] ??
    blocks?.selectedVariantsBySlide?.[slideId] ??
    (!blocks?.activeSlideId || blocks.activeSlideId === slideId
      ? (blocks?.adoptedVariantId ?? blocks?.selectedVariantId)
      : undefined);
  if (stateSelectedId) {
    const matched = slidePlans.find(p => p.variantId === stateSelectedId && !p.retired);
    if (matched || variantPlans.length === 0) {
      return {
        adopted: true,
        adoptedVariantId: stateSelectedId,
        adoptedPlan: matched,
        reason: 'state_selected',
      };
    }
  }

  // 3. Explicit retirement of competing candidate branches
  if (variantPlans.length >= 2 && variantPlans.some(p => Boolean(p.retired))) {
    const liveVariants = variantPlans.filter(p => !p.retired);
    if (liveVariants.length === 1) {
      return {
        adopted: true,
        adoptedVariantId: liveVariants[0].variantId,
        adoptedPlan: liveVariants[0],
        reason: 'retired_survivor',
      };
    }
    if (liveVariants.length === 0) {
      return {
        adopted: true,
        adoptedPlan: slidePlans.find(p => !p.variantId && !p.retired),
        reason: 'retired_survivor',
      };
    }
  } else if (variantPlans.length === 1 && Boolean(variantPlans[0].retired)) {
    return {
      adopted: true,
      adoptedPlan: slidePlans.find(p => !p.variantId && !p.retired),
      reason: 'retired_survivor',
    };
  }

  // 4. Explicit legacy `wfSelectedId` from `VisualWorkflowSummary`
  const wfSlideState = workflow?.slides.find(s => s.boundSlideId === slideId);
  const wfSelectedId = wfSlideState?.selectedVariantId ?? null;
  if (wfSelectedId) {
    if (variantPlans.length === 0) {
      return {
        adopted: true,
        adoptedVariantId: wfSelectedId,
        reason: 'legacy_workflow',
      };
    }
    const wfMatchesLivePlan = variantPlans.find(p => p.variantId === wfSelectedId && !p.retired);
    const wfIsAtLeastAsFreshAsBlocks = Boolean(
      workflow?.updatedAt && blocks?.updatedAt && workflow.updatedAt >= blocks.updatedAt,
    );
    if (wfMatchesLivePlan && wfIsAtLeastAsFreshAsBlocks) {
      return {
        adopted: true,
        adoptedVariantId: wfSelectedId,
        adoptedPlan: wfMatchesLivePlan,
        reason: 'legacy_workflow',
      };
    }
  }

  return { adopted: false };
}

export function resolveActivePlanAndBlock(
  blocks: BlockState | undefined,
  preferredSlideId?: string | null,
  preferredVariantId?: string | null,
): { plan?: BlockPlan; block?: DesignBlock } {
  if (!blocks || !blocks.plans.length) return {};
  const livePlans = blocks.plans.filter(p => !p.retired);
  const candidates = livePlans.length ? livePlans : blocks.plans;

  const targetSlideId =
    preferredSlideId && candidates.some(p => p.slideId === preferredSlideId)
      ? preferredSlideId
      : (blocks.activeSlideId ?? candidates[0]?.slideId);
  const slidePlans = targetSlideId ? candidates.filter(p => p.slideId === targetSlideId) : candidates;
  const pool = slidePlans.length ? slidePlans : candidates;

  // Treat BOTH `null` and `undefined` (and `''`) on `preferredVariantId` as "no manual override -> fall back to activeVariantId"!
  const manualVariantId = preferredVariantId ? preferredVariantId : undefined;
  const explicitAdoption = targetSlideId
    ? resolveExplicitSlideAdoption({ slideId: targetSlideId, blocks })
    : { adopted: false };

  let plan: BlockPlan | undefined;

  // 1. Explicit manual variant lock on this slide
  if (manualVariantId) {
    plan = pool.find(p => p.variantId === manualVariantId);
  }

  // 2. Explicitly adopted plan on this slide
  if (!plan && explicitAdoption.adopted) {
    plan =
      (explicitAdoption.adoptedPlan && !explicitAdoption.adoptedPlan.retired
        ? explicitAdoption.adoptedPlan
        : undefined) ??
      (explicitAdoption.adoptedVariantId
        ? pool.find(p => p.variantId === explicitAdoption.adoptedVariantId)
        : undefined) ??
      pool.find(p => !p.variantId);
  }

  // 3. Backend `activeVariantId` MUST take priority over shared block names in non-variant main plan!
  if (!plan && blocks.activeVariantId) {
    plan =
      pool.find(p => p.variantId === blocks.activeVariantId) ??
      candidates.find(
        p =>
          (!targetSlideId || p.slideId === targetSlideId) &&
          p.variantId === blocks.activeVariantId,
      );
  }

  // 4. If unretired candidate branches exist on this slide and at least one has materialized content,
  // prefer the materialized candidate branch over a shared main plan that reuses the same block IDs.
  if (!plan && pool.some(p => Boolean(p.variantId) && hasPlanArrived(p))) {
    if (blocks.activeBlockId) {
      plan = pool.find(
        p =>
          Boolean(p.variantId) &&
          hasPlanArrived(p) &&
          p.blocks.some(
            b => b.id === blocks.activeBlockId && (isBlockMaterialized(b) || b.status === 'building'),
          ),
      );
    }
    plan ??= pool.find(p => Boolean(p.variantId) && hasPlanArrived(p));
  }

  // 5. Fallback by `activeBlockId` (preferring a plan where that block is actively building or materialized)
  if (!plan && blocks.activeBlockId) {
    plan =
      pool.find(p =>
        p.blocks.some(
          b => b.id === blocks.activeBlockId && (isBlockMaterialized(b) || b.status === 'building'),
        ),
      ) ?? pool.find(p => p.blocks.some(b => b.id === blocks.activeBlockId));
  }

  // 6. Final fallback on the target slide
  plan ??= pool.find(p => !p.variantId) ?? pool[0] ?? candidates[0];
  if (!plan) return {};

  const block =
    (blocks.activeBlockId ? plan.blocks.find(b => b.id === blocks.activeBlockId) : undefined) ??
    plan.blocks.find(b => b.status === 'building' || b.status === 'rework') ??
    plan.blocks.find(b => b.status === 'review') ??
    [...plan.blocks].reverse().find(b => b.status === 'done') ??
    plan.blocks[0];

  return { plan, block };
}

export type RecentEventInsight = {
  kind: 'tool_running' | 'tool_completed' | 'tool_failed' | 'workflow' | 'empty_progress' | 'group_progress';
  label: string;
  atMs: number;
};

/**
 * Distinguishes real recent tool calls (`agent.tool.*`), workflow transitions (`visual.workflow.changed`),
 * empty status-only `draft_update` (`proposal.progress` without slide/object changes), and actual group updates.
 */
export function resolveRecentAgentEventInsight(
  events: EventRecord[] | undefined,
  proposalId: string,
  actorId: string,
): RecentEventInsight | undefined {
  if (!events?.length) return undefined;
  const terminalCallIds = new Map<string, 'completed' | 'failed'>();
  for (const ev of events) {
    const callId = typeof ev.data?.callId === 'string' ? ev.data.callId : '';
    if (!callId || terminalCallIds.has(callId)) continue;
    if (ev.kind === 'agent.tool.completed') terminalCallIds.set(callId, 'completed');
    else if (ev.kind === 'agent.tool.failed') terminalCallIds.set(callId, 'failed');
  }

  for (const ev of events) {
    const matchesProposal = ev.data?.proposalId === proposalId || ev.data?.draftId === proposalId;
    const matchesActor = ev.actor.id === actorId;
    if (!matchesProposal && !matchesActor) continue;
    const atMs = Number.isFinite(Date.parse(ev.at)) ? Date.parse(ev.at) : 0;

    if (ev.kind === 'agent.tool.started' || ev.kind === 'agent.tool.completed' || ev.kind === 'agent.tool.failed') {
      const rawTool = typeof ev.data?.tool === 'string' ? ev.data.tool : '';
      const friendly = progressToolNames[rawTool] ?? (rawTool || 'Agent 工具');
      const callId = typeof ev.data?.callId === 'string' ? ev.data.callId : '';
      const terminal = callId ? terminalCallIds.get(callId) : undefined;
      // `draft_update` completion is accompanied by `proposal.progress` & `stream.label`;
      // skip `agent.tool.completed` for `draft_update` so a 0-op status sync is never reported as a completed group write!
      if (rawTool === 'draft_update' && (ev.kind === 'agent.tool.completed' || terminal === 'completed')) {
        continue;
      }
      if (ev.kind === 'agent.tool.failed' || terminal === 'failed') {
        return { kind: 'tool_failed', label: `${friendly} · 执行失败`, atMs };
      }
      if (ev.kind === 'agent.tool.completed' || terminal === 'completed') {
        return { kind: 'tool_completed', label: `已完成：${friendly}`, atMs };
      }
      return { kind: 'tool_running', label: `正在执行：${friendly}`, atMs };
    }

    if (ev.kind === 'visual.workflow.changed') {
      const wfLabel =
        typeof ev.data?.label === 'string' && ev.data.label.trim()
          ? ev.data.label.trim()
          : `视觉设计阶段：${String(ev.data?.stage ?? '更新')}`;
      return { kind: 'workflow', label: wfLabel, atMs };
    }

    if (ev.kind === 'proposal.progress' && matchesProposal) {
      const rawLabel = typeof ev.data?.label === 'string' ? ev.data.label.trim() : '';
      const hasSlide = typeof ev.data?.slideId === 'string' && ev.data.slideId.length > 0;
      return {
        kind: hasSlide ? 'group_progress' : 'empty_progress',
        label: rawLabel || (hasSlide ? '已写入一组草稿修改' : '状态同步（无画布改动）'),
        atMs,
      };
    }
  }
  return undefined;
}

export type UnifiedDraftProgress = {
  phaseLabel: string;
  headline: string;
  detailLabel: string;
  activeSlideId?: string;
  activeVariantId?: string;
  activeBlock?: DesignBlock;
  activePlan?: BlockPlan;
  activeBlockTitle?: string;
  activeBlockIntent?: string;
  totalBlocks: number;
  doneBlocks: number;
  buildingBlocks: number;
  variantCount: number;
  hasBlocks: boolean;
  hasPlanWithoutContent: boolean;
  isEmptyDraftUpdate: boolean;
  lastStepHadChanges: boolean;
  recentEventKind?: RecentEventInsight['kind'];
  followKey: string;
};

function operationCountOf(proposal: ProposalSummary | Proposal): number {
  if ('operationCount' in proposal && typeof proposal.operationCount === 'number') {
    return proposal.operationCount;
  }
  if ('ops' in proposal && Array.isArray(proposal.ops)) {
    return proposal.ops.length;
  }
  return proposal.details.length;
}

/**
 * Single unified real-time progress model shared across:
 * App.tsx (external top bar), GhostOverlay, DraftProgress, Canvas overlays, and Right Workbench.
 * - Never outputs "已更新 0 组"
 * - Correctly distinguishes empty `draft_update` (`ops: []`, `lastDetails: []`) from real group writes and recent tool events
 * - Never fabricates "thinking" text
 */
export function deriveUnifiedDraftProgress(input: {
  proposal?: ProposalSummary | Proposal | null;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
  events?: EventRecord[];
  currentSlideId?: string | null;
  selectedVariantId?: string | null;
}): UnifiedDraftProgress {
  const { proposal, workflow, events, currentSlideId, selectedVariantId } = input;
  const blocks = input.blocks ?? extractStreamBlocks(proposal);

  if (!proposal) {
    return {
      phaseLabel: '就绪',
      headline: '正式文稿',
      detailLabel: '',
      totalBlocks: 0,
      doneBlocks: 0,
      buildingBlocks: 0,
      variantCount: 0,
      hasBlocks: false,
      hasPlanWithoutContent: false,
      isEmptyDraftUpdate: false,
      lastStepHadChanges: false,
      followKey: 'idle',
    };
  }

  const stream = proposal.stream;
  const opCount = operationCountOf(proposal);
  const groups = stream?.groups ?? 0;
  const lastDetailsCount = stream?.lastDetails?.length ?? 0;
  const lastStepHadChanges = lastDetailsCount > 0;
  const isEmptyDraftUpdate =
    proposal.status === 'building' &&
    Boolean(stream) &&
    (opCount === 0 || !lastStepHadChanges);

  const eventInsight = resolveRecentAgentEventInsight(events, proposal.id, proposal.actor.id);
  const proposalUpdatedMs = Number.isFinite(Date.parse(proposal.updatedAt)) ? Date.parse(proposal.updatedAt) : 0;
  const preferRecentToolEvent = Boolean(
    eventInsight &&
      (eventInsight.kind === 'tool_running' ||
        eventInsight.kind === 'tool_completed' ||
        eventInsight.kind === 'tool_failed' ||
        eventInsight.kind === 'workflow') &&
      (eventInsight.atMs >= proposalUpdatedMs || !stream?.label?.trim()),
  );

  const phaseLabel =
    proposal.status === 'stopped'
      ? '已停止'
      : proposal.status === 'pending'
        ? '待审阅'
        : proposal.status === 'conflict'
          ? '内容冲突'
          : stream
            ? phaseLabels[stream.phase]
            : '待审阅';

  if (blocks && blocks.plans.length > 0) {
    const livePlans = blocks.plans.filter(p => !p.retired);
    const effectivePlans = livePlans.length ? livePlans : blocks.plans;
    const focusSlideId =
      currentSlideId && effectivePlans.some(p => p.slideId === currentSlideId)
        ? currentSlideId
        : (blocks.activeSlideId ?? effectivePlans[0]?.slideId);
    const slidePlans = focusSlideId
      ? effectivePlans.filter(p => p.slideId === focusSlideId)
      : effectivePlans;
    const variantPlans = slidePlans.filter(p => Boolean(p.variantId));
    const variantCount = variantPlans.length;

    const { plan: activePlan, block: activeBlock } = resolveActivePlanAndBlock(
      blocks,
      focusSlideId,
      selectedVariantId,
    );

    const countedBlocks = activePlan ? activePlan.blocks : slidePlans.flatMap(p => p.blocks);
    const totalBlocks = countedBlocks.length;
    const doneBlocks = countedBlocks.filter(b => b.status === 'done').length;
    const materializedBlocks = countedBlocks.filter(isBlockMaterialized).length;
    const buildingBlocks = countedBlocks.filter(
      b => b.status === 'building' || b.status === 'review' || b.status === 'rework',
    ).length;

    const hasPlanWithoutContent =
      totalBlocks > 0 &&
      countedBlocks.some(b => Boolean(b.bounds) && b.objectIds.length === 0) &&
      materializedBlocks < totalBlocks;

    const variantSuffix = variantCount > 0 ? ` · ${variantCount} 套候选` : '';
    let headline: string;
    if (proposal.status === 'stopped') {
      headline = `已停止 · 保留 ${doneBlocks}/${totalBlocks} 块${variantSuffix}`;
    } else if (doneBlocks === 0 && materializedBlocks === 0) {
      headline =
        buildingBlocks > 0
          ? `已规划 ${totalBlocks} 块 · 正在制作第 1 块${variantSuffix}`
          : `已规划 ${totalBlocks} 个内容块${variantSuffix}`;
    } else if (doneBlocks < totalBlocks) {
      headline = `已完成 ${doneBlocks}/${totalBlocks} 块${buildingBlocks > 0 ? ` · ${buildingBlocks} 块推进中` : ''}${variantSuffix}`;
    } else {
      headline = `已完成全部 ${totalBlocks} 块${variantSuffix}`;
    }

    const detailLabel = activeBlock
      ? `${activeBlock.title}（${blockStatusLabels[activeBlock.status]}）：${activeBlock.intent}`
      : preferRecentToolEvent && eventInsight
        ? eventInsight.label
        : (stream?.label?.trim() || eventInsight?.label || proposal.title);

    return {
      phaseLabel,
      headline,
      detailLabel,
      activeSlideId: blocks.activeSlideId ?? activePlan?.slideId,
      activeVariantId: blocks.activeVariantId ?? activePlan?.variantId,
      activeBlock,
      activePlan,
      activeBlockTitle: activeBlock?.title,
      activeBlockIntent: activeBlock?.intent,
      totalBlocks,
      doneBlocks,
      buildingBlocks,
      variantCount,
      hasBlocks: true,
      hasPlanWithoutContent,
      isEmptyDraftUpdate: false,
      lastStepHadChanges,
      recentEventKind: eventInsight?.kind,
      followKey: `${proposal.id}:b${blocks.version}:${blocks.activeSlideId ?? ''}:${blocks.activeVariantId ?? ''}:${blocks.activeBlockId ?? ''}:g${groups}`,
    };
  }

  // Fallback for v0.3 workflows / legacy proposals without `BlockState`
  const wfPlannedSlides = workflow?.slides ?? [];
  const activeWfSlide =
    (currentSlideId ? wfPlannedSlides.find(s => s.boundSlideId === currentSlideId) : undefined) ??
    wfPlannedSlides[workflow?.activeSlideIndex ?? 0];
  const wfVariantSlideKeys = Object.keys(workflow?.variantsBySlide ?? {}).filter(
    k => (workflow?.variantsBySlide?.[k]?.length ?? 0) > 0,
  );
  const wfSlideId =
    (currentSlideId && workflow?.variantsBySlide?.[currentSlideId]?.length
      ? currentSlideId
      : undefined) ??
    activeWfSlide?.boundSlideId ??
    wfVariantSlideKeys[0];
  const wfVariants =
    wfSlideId && workflow?.variantsBySlide?.[wfSlideId]
      ? workflow.variantsBySlide[wfSlideId]
      : Object.values(workflow?.variantsBySlide ?? {}).flat();
  const wfVariantCount = wfVariants.length;

  const realStatusText =
    preferRecentToolEvent && eventInsight
      ? eventInsight.label
      : stream?.label?.trim() || eventInsight?.label || proposal.title;

  let headline: string;
  if (wfVariantCount > 0 && groups === 0 && opCount === 0) {
    headline = `已生成 ${wfVariantCount} 套候选方案 · 可即时预览对比`;
  } else if (wfVariantCount > 0 && !activeWfSlide?.selectedVariantId && proposal.status === 'building') {
    headline = `已生成 ${wfVariantCount} 套候选方案${groups > 0 ? ` · 草稿已准备页面` : ''}`;
  } else if (wfPlannedSlides.length > 0 && groups === 0 && opCount === 0) {
    headline = `已规划 ${wfPlannedSlides.length} 页设计方案${wfVariantCount > 0 ? ` · ${wfVariantCount} 套候选` : ''}`;
  } else if (groups > 0 && opCount > 0) {
    const emptyStepSuffix = isEmptyDraftUpdate ? ' · 当前步无新增改动' : '';
    headline = `已写入 ${groups} 组（${opCount} 项修改）${wfVariantCount > 0 ? ` · ${wfVariantCount} 套候选` : ''}${emptyStepSuffix}`;
  } else if (opCount > 0) {
    headline = `包含 ${opCount} 项待审修改${wfVariantCount > 0 ? ` · ${wfVariantCount} 套候选` : ''}`;
  } else if (proposal.status === 'stopped') {
    headline = '已停止 · 尚未写入画布修改';
  } else {
    headline = `${phaseLabel} · 尚无画布对象写入`;
  }

  const detailLabel =
    preferRecentToolEvent && eventInsight
      ? eventInsight.label
      : activeWfSlide && !isEmptyDraftUpdate
        ? `${activeWfSlide.planned.title}：${activeWfSlide.planned.intent}`
        : realStatusText;

  return {
    phaseLabel,
    headline,
    detailLabel,
    activeSlideId: wfSlideId ?? stream?.lastDetails?.find(d => d.slideId)?.slideId,
    activeBlockTitle: activeWfSlide?.planned.title,
    activeBlockIntent: activeWfSlide?.planned.intent,
    totalBlocks: 0,
    doneBlocks: 0,
    buildingBlocks: 0,
    variantCount: wfVariantCount,
    hasBlocks: false,
    hasPlanWithoutContent: Boolean(activeWfSlide && opCount === 0 && wfVariantCount === 0),
    isEmptyDraftUpdate,
    lastStepHadChanges,
    recentEventKind: eventInsight?.kind,
    followKey: `${proposal.id}:v${proposal.version ?? 0}:g${groups}:wf${workflow?.version ?? 0}:${wfSlideId ?? ''}`,
  };
}

export type CanvasHighlightBox = {
  id: string;
  name: string;
  badgeLabel: string;
  status: 'added' | 'changed' | 'removed';
  fields?: string[];
  geometry: { x: number; y: number; width: number; height: number; rotation: number };
  isSingleFollow?: boolean;
};

export type PlannedCanvasRegion = {
  id: string;
  title: string;
  intent: string;
  status: DesignBlockStatus;
  bounds: DesignBlockBounds;
  isActive: boolean;
};

export type CanvasOverlayComputation = {
  mode: ReviewViewMode;
  konvaAgentTargetIds: string[];
  konvaSelectedIdsAllowed: boolean;
  showGuidesAndGrid: boolean;
  showBottomCapsule: boolean;
  plannedRegions: PlannedCanvasRegion[];
  highlights: CanvasHighlightBox[];
  highlightSignature: string;
};

function clampSlideBounds(bounds: DesignBlockBounds): DesignBlockBounds {
  const x = Math.max(0, Math.min(1260, bounds.x));
  const y = Math.max(0, Math.min(700, bounds.y));
  const width = Math.max(20, Math.min(1280 - x, bounds.width));
  const height = Math.max(20, Math.min(720 - y, bounds.height));
  return { x, y, width, height };
}

export function unionRects(
  rects: { x: number; y: number; width: number; height: number }[],
): { x: number; y: number; width: number; height: number; rotation: number } | null {
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(12, maxX - minX),
    height: Math.max(12, maxY - minY),
    rotation: 0,
  };
}

function shortenBadgeText(text: string, maxChars = 16): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1) + '…';
}

export function buildDetailedDiffHighlights(
  diffObjects: ObjectChange[],
  slide: Slide,
  draftSlide: Slide | undefined,
  inPreview: boolean,
): CanvasHighlightBox[] {
  const list: CanvasHighlightBox[] = [];
  for (const obj of diffObjects) {
    if (obj.status === 'added' && draftSlide) {
      const el = draftSlide.elements.find(e => e.id === obj.id);
      if (el) {
        const g = resolveGeometry(draftSlide, el);
        list.push({
          id: obj.id,
          name: el.name || obj.name,
          badgeLabel: '待审新增',
          status: 'added',
          geometry: g,
        });
      }
    } else if (obj.status === 'changed') {
      const targetSlide = inPreview && draftSlide ? draftSlide : slide;
      const el = targetSlide.elements.find(e => e.id === obj.id) ?? slide.elements.find(e => e.id === obj.id);
      if (el) {
        const g = resolveGeometry(targetSlide, el);
        list.push({
          id: obj.id,
          name: el.name || obj.name,
          badgeLabel: '待审修改',
          status: 'changed',
          fields: obj.fields,
          geometry: g,
        });
      }
    } else if (obj.status === 'removed') {
      const el = slide.elements.find(e => e.id === obj.id);
      if (el) {
        const g = resolveGeometry(slide, el);
        list.push({
          id: obj.id,
          name: el.name || obj.name,
          badgeLabel: '待审删除',
          status: 'removed',
          geometry: g,
        });
      }
    }
  }
  return list;
}

/**
 * Computes canvas overlays for all 3 modes:
 * - `clean`: 0 purple outlines, 0 Konva selection boxes in preview, 0 badges, 0 planned boxes, 0 guides/grid, 0 bottom capsule
 * - `follow` (DEFAULT): 0 Konva purple/selection outlines in preview, at most 1 highlight outline + 1 short badge,
 *   lightweight dashed planned regions for planned-without-content blocks, 0 bottom capsule covering the slide
 * - `detailed`: item-by-item diff boxes + bottom review capsule + Konva target/selection outlines
 */
export function computeCanvasBlockOverlay(input: {
  mode: ReviewViewMode;
  proposalId?: string;
  proposalVersion?: number;
  proposalStatus?: ProposalSummary['status'];
  hasStream?: boolean;
  slide: Slide;
  draftSlide?: Slide;
  inPreview: boolean;
  diffObjects: ObjectChange[];
  activeObjectIds?: string[];
  rawKonvaTargetIds?: string[];
  blocks?: BlockState;
  selectedVariantId?: string | null;
  dismissedToFormal?: boolean;
}): CanvasOverlayComputation {
  const {
    mode,
    proposalId = '',
    proposalVersion = 0,
    proposalStatus,
    hasStream = false,
    slide,
    draftSlide,
    inPreview,
    diffObjects,
    activeObjectIds = [],
    rawKonvaTargetIds = [],
    blocks,
    selectedVariantId,
    dismissedToFormal = false,
  } = input;

  if (dismissedToFormal) {
    return {
      mode,
      konvaAgentTargetIds: [],
      konvaSelectedIdsAllowed: true,
      showGuidesAndGrid: true,
      showBottomCapsule: false,
      plannedRegions: [],
      highlights: [],
      highlightSignature: 'formal_dismissed',
    };
  }

  if (mode === 'clean') {
    return {
      mode,
      konvaAgentTargetIds: [],
      konvaSelectedIdsAllowed: !inPreview,
      showGuidesAndGrid: false,
      showBottomCapsule: false,
      plannedRegions: [],
      highlights: [],
      highlightSignature: 'clean',
    };
  }

  const allDetailed = buildDetailedDiffHighlights(diffObjects, slide, draftSlide, inPreview);

  const plannedRegions: PlannedCanvasRegion[] = [];
  let slidePlan: BlockPlan | undefined;
  let activeBlockOnSlide: DesignBlock | undefined;

  if (blocks && blocks.plans.some(p => p.slideId === slide.id)) {
    const resolved = resolveActivePlanAndBlock(blocks, slide.id, selectedVariantId);
    if (resolved.plan && resolved.plan.slideId === slide.id) {
      slidePlan = resolved.plan;
      activeBlockOnSlide = resolved.block;
    }

    if (slidePlan) {
      const inspectSlide = draftSlide ?? slide;
      for (const b of slidePlan.blocks) {
        if (!b.bounds) continue;
        const hasPresentElement = b.objectIds.some(id => inspectSlide.elements.some(el => el.id === id));
        if (!hasPresentElement && b.objectIds.length === 0) {
          plannedRegions.push({
            id: b.id,
            title: b.title,
            intent: b.intent,
            status: b.status,
            bounds: clampSlideBounds(b.bounds),
            isActive: activeBlockOnSlide?.id === b.id,
          });
        }
      }
    }
  }

  if (mode === 'detailed') {
    return {
      mode,
      konvaAgentTargetIds: rawKonvaTargetIds,
      konvaSelectedIdsAllowed: true,
      showGuidesAndGrid: true,
      showBottomCapsule: true,
      plannedRegions,
      highlights: allDetailed,
      highlightSignature: `${proposalId}:detailed:${blocks?.version ?? proposalVersion}:${allDetailed.length}`,
    };
  }

  // `mode === 'follow'`: STRICTLY at most 1 highlight outline & 1 short badge, 0 Konva selection/purple boxes in preview
  const targetSlideForGeom = draftSlide ?? slide;
  let singleHighlight: CanvasHighlightBox | null = null;
  let signatureParts = `${proposalId}:follow`;

  if (slidePlan && activeBlockOnSlide) {
    const matchingElements = targetSlideForGeom.elements.filter(el =>
      activeBlockOnSlide!.objectIds.includes(el.id),
    );
    const elementRects = matchingElements.map(el => resolveGeometry(targetSlideForGeom, el));
    const mergedGeom =
      unionRects(elementRects) ??
      (activeBlockOnSlide.bounds
        ? { ...clampSlideBounds(activeBlockOnSlide.bounds), rotation: 0 }
        : null);

    const shouldHighlightBlock =
      mergedGeom &&
      (matchingElements.length > 0 ||
        activeBlockOnSlide.status === 'building' ||
        activeBlockOnSlide.status === 'review' ||
        activeBlockOnSlide.status === 'rework' ||
        activeBlockOnSlide.status === 'done');

    if (shouldHighlightBlock && mergedGeom) {
      singleHighlight = {
        id: `block_${activeBlockOnSlide.id}`,
        name: activeBlockOnSlide.title,
        badgeLabel: shortenBadgeText(activeBlockOnSlide.title, 16),
        status: activeBlockOnSlide.status === 'rework' ? 'changed' : 'added',
        geometry: mergedGeom,
        isSingleFollow: true,
      };
      // Signature depends on actual block changes (NOT empty status-only proposalVersion bumps)
      signatureParts += `:blk_${activeBlockOnSlide.id}_${activeBlockOnSlide.status}_${activeBlockOnSlide.objectIds.join(',')}`;
      const dupIdx = plannedRegions.findIndex(r => r.id === activeBlockOnSlide!.id);
      if (dupIdx >= 0) plannedRegions.splice(dupIdx, 1);
    }
  } else if (allDetailed.length > 0) {
    // If this is a live building stream and the latest step was an empty `draft_update` (`activeObjectIds.length === 0`),
    // do NOT re-trigger a new highlight signature or claim an update happened on this empty step.
    const isBuildingEmptyStep = proposalStatus === 'building' && hasStream && activeObjectIds.length === 0;
    if (!isBuildingEmptyStep) {
      const activeSet = new Set(activeObjectIds);
      const activeMatches = activeSet.size > 0 ? allDetailed.filter(item => activeSet.has(item.id)) : [];
      const pool = activeMatches.length > 0 ? activeMatches : allDetailed;
      const union = unionRects(pool.map(item => item.geometry));
      if (union) {
        const count = pool.length;
        const dominantStatus = pool.every(p => p.status === 'removed')
          ? 'removed'
          : pool.some(p => p.status === 'added')
            ? 'added'
            : 'changed';
        const shortTag =
          count === 1
            ? shortenBadgeText(pool[0].name || '本处更新', 14)
            : `更新 ${count} 项`;
        singleHighlight = {
          id: count === 1 ? pool[0].id : `follow_batch_${count}`,
          name: shortTag,
          badgeLabel: shortTag,
          status: dominantStatus,
          geometry: union,
          isSingleFollow: true,
        };
        signatureParts += `:legacy_${pool.map(p => p.id).join(',')}`;
      }
    }
  }

  return {
    mode,
    konvaAgentTargetIds: [],
    konvaSelectedIdsAllowed: !inPreview,
    showGuidesAndGrid: true,
    showBottomCapsule: false,
    plannedRegions,
    highlights: singleHighlight ? [singleHighlight] : [],
    highlightSignature: signatureParts,
  };
}

export type ResolvedSlideCandidate = {
  variantId: string;
  slideId: string;
  label: string;
  rationale?: string;
  retired: boolean;
  readyForPreview: boolean;
  previewUrl: string;
  canvasPreviewUrl: string;
  version: number;
  blocks: DesignBlock[];
  doneBlocks: number;
  totalBlocks: number;
  isSelected: boolean;
  source: 'blocks' | 'workflow';
  defaultBlockId: string;
};

export type AdoptedVariantHandoff = {
  draftId: string;
  slideId: string;
  variantId: string;
  preAdoptProposalVersion: number;
};

export type ManualVariantLock = {
  draftId?: string;
  variantId: string;
  seenSelectedVariantId?: string | null;
};

export type SlideCandidatesState = {
  candidates: ResolvedSlideCandidate[];
  readyCandidates: ResolvedSlideCandidate[];
  retiredVariantIds: string[];
  activeCandidate?: ResolvedSlideCandidate;
  activeIndex: number;
  showMainCanvasCandidatePreview: boolean;
  adoptedAndConnected: boolean;
  manualVariantEvicted: boolean;
};

export function buildVariantPreviewUrl(
  deckId: string,
  draftId: string,
  variantId: string,
  version: number,
  options?: { width?: number },
): string {
  const base = `/api/decks/${encodeURIComponent(deckId)}/visual-workflows/${encodeURIComponent(draftId)}/variants/${encodeURIComponent(variantId)}/preview.png?v=${version}`;
  return options?.width ? `${base}&width=${options.width}` : base;
}

/**
 * Resolves parallel candidates for a slide from BOTH:
 * 1. v0.4 `BlockState` (`plan.variantId` present) — preview PNG cache-busted by `BlockState.version`
 * 2. v0.3 `VisualWorkflowSummary.variantsBySlide` (when `blocks` is absent) — visible as soon as 1st candidate is created!
 *
 * Strict invariants:
 * - NEVER infers adoption from a non-variant main plan having content (e.g., shared public title 1/4 done before candidates are built).
 *   Adoption is determined ONLY by explicit evidence (`resolveExplicitSlideAdoption` or `adoptedHandoff`).
 * - NEVER treats a blank `BlockPlan` (all blocks still `planned` / 0 objects) as drawable merely because `wfMeta` exists.
 * - Pins `activeCandidate` to `manualVariantId` or `blocks.activeVariantId` across in-progress multi-candidate generation (unless user explicitly exited).
 * - Main canvas requests `canvasPreviewUrl` (`&width=1280`) while small thumbnails keep `previewUrl` compact.
 */
export function resolveSlideCandidates(input: {
  deckId: string;
  draftId: string;
  slideId: string;
  proposalStatus: ProposalSummary['status'];
  proposalSummaryVersion?: number;
  proposalDetailVersion?: number;
  draftSlideElementCount: number;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
  manualVariantId?: string | null;
  manualLock?: ManualVariantLock | null;
  adoptedHandoff?: AdoptedVariantHandoff | null;
  bypassCanvasPreview?: boolean;
  dismissedToFormal?: boolean;
}): SlideCandidatesState {
  const {
    deckId,
    draftId,
    slideId,
    proposalStatus,
    proposalSummaryVersion,
    proposalDetailVersion = 0,
    draftSlideElementCount,
    blocks,
    workflow,
    manualVariantId,
    manualLock,
    adoptedHandoff,
    bypassCanvasPreview = false,
    dismissedToFormal = false,
  } = input;

  if (dismissedToFormal) {
    return {
      candidates: [],
      readyCandidates: [],
      retiredVariantIds: [],
      activeCandidate: undefined,
      activeIndex: -1,
      showMainCanvasCandidatePreview: false,
      adoptedAndConnected: false,
      manualVariantEvicted: false,
    };
  }

  const wfVariants = workflow?.variantsBySlide?.[slideId] ?? [];
  const wfByVariantId = new Map(wfVariants.map(v => [v.variantId, v]));
  const explicitAdoption = resolveExplicitSlideAdoption({ slideId, blocks, workflow });

  const candidates: ResolvedSlideCandidate[] = [];
  const seen = new Set<string>();

  if (blocks) {
    const variantPlans = blocks.plans.filter(p => p.slideId === slideId && Boolean(p.variantId));

    for (const plan of variantPlans) {
      const variantId = plan.variantId!;
      seen.add(variantId);
      const wfMeta = wfByVariantId.get(variantId);
      // Do NOT mark a blank BlockPlan drawable just because `wfMeta` exists!
      const arrived =
        plan.blocks.length > 0
          ? hasPlanArrived(plan)
          : Boolean(
              plan.adopted ||
                (wfMeta && (typeof wfMeta.elementCount === 'number' ? wfMeta.elementCount > 0 : false)),
            );
      const retiredByExplicitAdopt = Boolean(
        explicitAdoption.adopted &&
          explicitAdoption.adoptedVariantId &&
          explicitAdoption.adoptedVariantId !== variantId,
      );
      const isRetired = Boolean(plan.retired) || retiredByExplicitAdopt;
      const doneBlocks = plan.blocks.filter(b => b.status === 'done').length;
      const activeOrFirstBlock =
        (blocks.activeBlockId ? plan.blocks.find(b => b.id === blocks.activeBlockId) : undefined) ??
        plan.blocks[0];
      candidates.push({
        variantId,
        slideId,
        label: plan.variantLabel || wfMeta?.label || `候选 ${candidates.length + 1}`,
        rationale: wfMeta?.rationale,
        retired: isRetired,
        readyForPreview: arrived,
        previewUrl: buildVariantPreviewUrl(deckId, draftId, variantId, blocks.version),
        canvasPreviewUrl: buildVariantPreviewUrl(deckId, draftId, variantId, blocks.version, { width: 1280 }),
        version: blocks.version,
        blocks: plan.blocks,
        doneBlocks,
        totalBlocks: plan.blocks.length,
        isSelected:
          !isRetired &&
          Boolean(plan.adopted || plan.selected || explicitAdoption.adoptedVariantId === variantId),
        source: 'blocks',
        defaultBlockId: activeOrFirstBlock?.id ?? variantId,
      });
    }
  }

  for (const wfVar of wfVariants) {
    if (seen.has(wfVar.variantId)) continue;
    seen.add(wfVar.variantId);
    const cacheVersion = blocks?.version ?? workflow?.version ?? 1;
    const retiredByAdoption = Boolean(
      explicitAdoption.adopted &&
        explicitAdoption.adoptedVariantId &&
        explicitAdoption.adoptedVariantId !== wfVar.variantId,
    );
    const wfHasDrawableElements =
      typeof wfVar.elementCount === 'number' ? wfVar.elementCount > 0 : true;
    candidates.push({
      variantId: wfVar.variantId,
      slideId,
      label: wfVar.label || `候选 ${candidates.length + 1}`,
      rationale: wfVar.rationale,
      retired: retiredByAdoption,
      readyForPreview: wfHasDrawableElements,
      previewUrl: buildVariantPreviewUrl(deckId, draftId, wfVar.variantId, cacheVersion),
      canvasPreviewUrl: buildVariantPreviewUrl(deckId, draftId, wfVar.variantId, cacheVersion, { width: 1280 }),
      version: cacheVersion,
      blocks: [],
      doneBlocks: 0,
      totalBlocks: 0,
      isSelected: !retiredByAdoption && explicitAdoption.adoptedVariantId === wfVar.variantId,
      source: 'workflow',
      defaultBlockId: wfVar.variantId,
    });
  }

  const retiredVariantIds = candidates.filter(c => c.retired).map(c => c.variantId);
  // Retired / abandoned candidates are strictly excluded from `readyCandidates`
  const readyCandidates = candidates.filter(c => !c.retired && c.readyForPreview);

  const scopedManualLock =
    manualLock && (!manualLock.draftId || manualLock.draftId === draftId) ? manualLock : null;
  const requestedManualId = scopedManualLock?.variantId ?? manualVariantId ?? null;
  let effectiveManualId: string | null = requestedManualId;
  let manualVariantEvicted = false;

  if (requestedManualId) {
    const manualCand = candidates.find(c => c.variantId === requestedManualId);
    const agentAdoptedAnother = Boolean(
      explicitAdoption.adopted &&
        explicitAdoption.adoptedVariantId &&
        explicitAdoption.adoptedVariantId !== requestedManualId &&
        (!scopedManualLock || scopedManualLock.seenSelectedVariantId !== explicitAdoption.adoptedVariantId),
    );
    const allBranchesRetiredToMain = Boolean(
      explicitAdoption.adopted && !explicitAdoption.adoptedVariantId && candidates.every(c => c.retired),
    );
    if (
      !manualCand ||
      manualCand.retired ||
      !manualCand.readyForPreview ||
      agentAdoptedAnother ||
      allBranchesRetiredToMain
    ) {
      effectiveManualId = null;
      manualVariantEvicted = true;
    }
  }

  let activeCandidate: ResolvedSlideCandidate | undefined;
  if (effectiveManualId) {
    activeCandidate = readyCandidates.find(c => c.variantId === effectiveManualId);
  }
  // During active multi-candidate generation (not yet adopted), pin to `blocks.activeVariantId` whenever ready!
  if (!activeCandidate && !explicitAdoption.adopted && blocks?.activeVariantId) {
    activeCandidate = readyCandidates.find(c => c.variantId === blocks.activeVariantId);
  }
  if (!activeCandidate && adoptedHandoff && adoptedHandoff.draftId === draftId && adoptedHandoff.slideId === slideId) {
    activeCandidate = readyCandidates.find(c => c.variantId === adoptedHandoff.variantId);
  }
  if (!activeCandidate && explicitAdoption.adoptedVariantId) {
    activeCandidate = readyCandidates.find(c => c.variantId === explicitAdoption.adoptedVariantId);
  }
  if (!activeCandidate && blocks?.activeVariantId) {
    activeCandidate = readyCandidates.find(c => c.variantId === blocks.activeVariantId);
  }
  activeCandidate ??= readyCandidates[0];

  const activeIndex = activeCandidate
    ? Math.max(0, readyCandidates.findIndex(c => c.variantId === activeCandidate!.variantId))
    : -1;

  const handoffMatches = Boolean(
    adoptedHandoff && adoptedHandoff.draftId === draftId && adoptedHandoff.slideId === slideId,
  );
  const detailCaughtUpToSummary =
    proposalSummaryVersion === undefined ||
    proposalDetailVersion === 0 ||
    proposalDetailVersion >= proposalSummaryVersion;

  const draftCaughtUpAfterAdopt = handoffMatches
    ? proposalDetailVersion > adoptedHandoff!.preAdoptProposalVersion && draftSlideElementCount > 0
    : explicitAdoption.adopted && detailCaughtUpToSummary && draftSlideElementCount > 0;

  const isClosedProposal = ['applied', 'rejected', 'conflict'].includes(proposalStatus);

  const showMainCanvasCandidatePreview =
    !isClosedProposal &&
    !bypassCanvasPreview &&
    Boolean(activeCandidate) &&
    (Boolean(effectiveManualId) || !draftCaughtUpAfterAdopt);

  return {
    candidates,
    readyCandidates,
    retiredVariantIds,
    activeCandidate,
    activeIndex,
    showMainCanvasCandidatePreview,
    adoptedAndConnected: draftCaughtUpAfterAdopt,
    manualVariantEvicted,
  };
}

export function stepCandidateId(
  readyCandidates: Pick<ResolvedSlideCandidate, 'variantId'>[],
  currentVariantId: string | undefined,
  delta: -1 | 1,
): string | null {
  if (readyCandidates.length === 0) return null;
  if (readyCandidates.length === 1) return readyCandidates[0].variantId;
  const idx = readyCandidates.findIndex(c => c.variantId === currentVariantId);
  const base = idx >= 0 ? idx : 0;
  const next = (base + delta + readyCandidates.length) % readyCandidates.length;
  return readyCandidates[next].variantId;
}

export type VariantImageSizeTier = 'canvas_1280' | 'thumb';

export function buildVariantImageCacheKey(input: {
  deckId: string;
  draftId: string;
  slideId: string;
  variantId: string;
  size: VariantImageSizeTier | string | number;
}): string {
  return `${input.deckId}::${input.draftId}::${input.slideId}::${input.variantId}::${input.size}`;
}

export type VariantImageSlotState = {
  slotId: string;
  cacheKey: string;
  deckId: string;
  draftId: string;
  slideId: string;
  size: VariantImageSizeTier;
  targetVariantId: string;
  targetVersion: number;
  displayedVariantId?: string;
  displayedVersion?: number;
  loading: boolean;
  failed: boolean;
};

export function isVariantSlotReadyForCandidate(
  slot: VariantImageSlotState | undefined,
  expected: {
    deckId: string;
    draftId: string;
    slideId: string;
    variantId: string;
    version: number;
  },
): boolean {
  return Boolean(
    slot &&
      !slot.failed &&
      !slot.loading &&
      slot.deckId === expected.deckId &&
      slot.draftId === expected.draftId &&
      slot.slideId === expected.slideId &&
      slot.targetVariantId === expected.variantId &&
      slot.displayedVariantId === expected.variantId &&
      slot.displayedVersion === expected.version,
  );
}

/**
 * Ensures NO adopt button (main canvas toolbar, side-by-side compare card, or right workbench)
 * is ever enabled while displaying another branch's pixels (e.g. `cand_alpha` v4 while `cand_beta` v5 is delayed)
 * or an older/failed version of the target branch!
 */
export function canAdoptCandidateFromSlots(input: {
  canAdopt: boolean;
  adoptingVariantId: string | null;
  busy?: boolean;
  deckId: string;
  draftId: string;
  candidate:
    | Pick<ResolvedSlideCandidate, 'slideId' | 'variantId' | 'version' | 'retired' | 'readyForPreview'>
    | undefined;
  requiredSlots: (VariantImageSlotState | undefined)[];
}): boolean {
  const { canAdopt, adoptingVariantId, busy = false, deckId, draftId, candidate, requiredSlots } = input;
  if (
    !canAdopt ||
    Boolean(adoptingVariantId) ||
    busy ||
    !candidate ||
    candidate.retired ||
    !candidate.readyForPreview ||
    requiredSlots.length === 0
  ) {
    return false;
  }
  return requiredSlots.every(slot =>
    isVariantSlotReadyForCandidate(slot, {
      deckId,
      draftId,
      slideId: candidate.slideId,
      variantId: candidate.variantId,
      version: candidate.version,
    }),
  );
}

export function buildBlockWorkbenchScopeKey(input: {
  proposalId: string;
  slideId: string;
  variantId?: string | null;
  blockId?: string;
}): string {
  const planScope = `${input.proposalId}::${input.slideId}::${input.variantId ?? '__main__'}`;
  return input.blockId ? `${planScope}::${input.blockId}` : planScope;
}

/**
 * Monotonic, out-of-order-safe reconciliation for `/api/decks/:id/visual-workflows`:
 * - Rejects responses from older request sequence numbers or mismatched deck IDs
 * - Prevents an older per-draft workflow version from overwriting a newer cached workflow version on the same deck
 */
export function reconcileVisualWorkflowsResponse(input: {
  requestSeq: number;
  latestAppliedSeq: number;
  activeDeckId: string | null | undefined;
  responseDeckId: string;
  previous: VisualWorkflowSummary[];
  incoming: VisualWorkflowSummary[];
}): {
  accepted: boolean;
  nextAppliedSeq: number;
  workflows: VisualWorkflowSummary[];
} {
  const { requestSeq, latestAppliedSeq, activeDeckId, responseDeckId, previous, incoming } = input;
  if (!activeDeckId || activeDeckId !== responseDeckId || requestSeq < latestAppliedSeq) {
    return {
      accepted: false,
      nextAppliedSeq: latestAppliedSeq,
      workflows: previous,
    };
  }
  const prevByDraftId = new Map(
    previous.filter(w => w.deckId === responseDeckId).map(w => [w.draftId, w]),
  );
  const merged = incoming.map(wf => {
    const prev = prevByDraftId.get(wf.draftId);
    if (prev && typeof prev.version === 'number' && typeof wf.version === 'number') {
      if (prev.version > wf.version) return prev;
      if (
        prev.version === wf.version &&
        typeof prev.draftVersion === 'number' &&
        typeof wf.draftVersion === 'number' &&
        prev.draftVersion > wf.draftVersion
      ) {
        return prev;
      }
    }
    return wf;
  });
  return {
    accepted: true,
    nextAppliedSeq: requestSeq,
    workflows: merged,
  };
}

function isVariantInCollection(
  variantId: string | undefined,
  collection?: ReadonlySet<string> | readonly string[],
): boolean {
  if (!variantId || !collection) return false;
  return Array.isArray(collection)
    ? collection.includes(variantId)
    : (collection as ReadonlySet<string>).has(variantId);
}

/**
 * Determines whether the previous decoded candidate PNG frame can stay visible while the next candidate's image loads:
 * - Retained smoothly within the SAME `(deckId, draftId, slideId, size)` across `A -> B` (with an explicit loading mask!) or `A v4 -> A v5`
 * - NEVER retained across different decks/drafts/slides/sizes, when the displayed frame belongs to an abandoned/retired branch, or when dismissed to formal deck!
 */
export function shouldRetainPreviousDecodedVariantFrame(input: {
  displayedVariantId?: string;
  displayedDeckId?: string;
  displayedDraftId?: string;
  displayedSlideId?: string;
  displayedSize?: string;
  targetDeckId?: string;
  targetDraftId?: string;
  targetSlideId?: string;
  targetSize?: string;
  retiredVariantIds?: ReadonlySet<string> | readonly string[];
  dismissedToFormal?: boolean;
}): boolean {
  if (input.dismissedToFormal) return false;
  if (!input.displayedVariantId) return false;
  if (isVariantInCollection(input.displayedVariantId, input.retiredVariantIds)) return false;
  if (input.targetDeckId !== undefined && input.displayedDeckId !== input.targetDeckId) return false;
  if (input.targetDraftId !== undefined && input.displayedDraftId !== input.targetDraftId) return false;
  if (input.targetSlideId !== undefined && input.displayedSlideId !== input.targetSlideId) return false;
  if (input.targetSize !== undefined && input.displayedSize !== input.targetSize) return false;
  return true;
}

/**
 * Pure guard for double-buffered candidate PNG loading:
 * Protects against stale version loads (`loadedVersion < currentVersion`),
 * out-of-order loads from another deck/draft/slide/size/variant (`loadedCacheKey !== targetCacheKey`),
 * and late loads from abandoned/retired branches or after returning to formal deck.
 */
export function shouldCommitVariantImageLoad(input: {
  targetVariantId: string;
  targetVersion: number;
  targetCacheKey?: string;
  displayedVariantId?: string;
  displayedVersion?: number;
  displayedCacheKey?: string;
  loadedVariantId: string;
  loadedVersion: number;
  loadedCacheKey?: string;
  retiredVariantIds?: ReadonlySet<string> | readonly string[];
  dismissedToFormal?: boolean;
}): boolean {
  if (input.dismissedToFormal) return false;
  if (isVariantInCollection(input.loadedVariantId, input.retiredVariantIds)) return false;
  if (
    input.targetCacheKey !== undefined &&
    input.loadedCacheKey !== undefined &&
    input.loadedCacheKey !== input.targetCacheKey
  ) {
    return false;
  }
  if (input.loadedVariantId !== input.targetVariantId) return false;
  if (input.loadedVersion < input.targetVersion) return false;
  const sameDisplayedSlot =
    input.displayedCacheKey !== undefined && input.loadedCacheKey !== undefined
      ? input.displayedCacheKey === input.loadedCacheKey
      : input.displayedVariantId === input.loadedVariantId;
  if (
    sameDisplayedSlot &&
    typeof input.displayedVersion === 'number' &&
    input.loadedVersion < input.displayedVersion
  ) {
    return false;
  }
  return true;
}

export type ProposalApprovalGateResult = {
  canApprove: boolean;
  needsExplicitReviewConfirm: boolean;
  reviewConfirmKey: string;
  reviewedRevisionToSubmit: number | undefined;
  reason?: string;
};

/**
 * Unified approval consistency gate across ALL entry points (top bar, bottom capsule, proposal panel, auto-approve):
 * 1. User must have edit permission and proposal must be `pending` or `stopped` with `operationCount > 0`.
 * 2. User must be actively viewing THIS proposal's real draft (`previewId === proposal.id` and `!dismissedToFormal`), NOT formal deck or another proposal.
 * 3. Full `exactDetail` must be loaded at the latest `proposal.version`, not currently updating/refreshing, and not preview-stale against `deckRevision`.
 * 4. Must NOT be viewing a candidate PNG overlay, comparing candidates, adopting a candidate, or holding any un-adopted manual candidate view ("不能看着 B 批了 A").
 * 5. When `reviewRequired` / `isProposalNeedsReview` is true, `reviewedRevision` is NEVER auto-filled to skip review; user must explicitly confirm review on the exact `(proposal.id, version, deckRevision)` first!
 */
export function evaluateProposalApprovalGate(input: {
  proposal: ProposalSummary;
  exactDetail?: Proposal | null;
  previewId: string | null;
  dismissedToFormal: boolean;
  deckRevision?: number;
  canEdit: boolean;
  loading: boolean;
  processingId: string | null;
  proposalDetailUpdating: boolean;
  isRefreshingThisProposal: boolean;
  showingCandidateOverlay: boolean;
  comparingCandidates: boolean;
  adoptingCandidate: boolean;
  hasActiveUnadoptedVariants: boolean;
  confirmedReviewKey?: string | null;
}): ProposalApprovalGateResult {
  const {
    proposal,
    exactDetail,
    previewId,
    dismissedToFormal,
    deckRevision,
    canEdit,
    loading,
    processingId,
    proposalDetailUpdating,
    isRefreshingThisProposal,
    showingCandidateOverlay,
    comparingCandidates,
    adoptingCandidate,
    hasActiveUnadoptedVariants,
    confirmedReviewKey,
  } = input;

  const version = exactDetail?.version ?? proposal.version ?? 1;
  const reviewConfirmKey = `${proposal.id}:v${version}:r${deckRevision ?? 0}`;

  if (!canEdit) {
    return { canApprove: false, needsExplicitReviewConfirm: false, reviewConfirmKey, reviewedRevisionToSubmit: undefined, reason: '当前无编辑权限' };
  }
  if (!['pending', 'stopped'].includes(proposal.status) || !proposal.operationCount) {
    return { canApprove: false, needsExplicitReviewConfirm: false, reviewConfirmKey, reviewedRevisionToSubmit: undefined, reason: '提案尚在生成或无可应用修改' };
  }
  if (loading || processingId === proposal.id) {
    return { canApprove: false, needsExplicitReviewConfirm: false, reviewConfirmKey, reviewedRevisionToSubmit: undefined, reason: '正在处理中' };
  }
  if (dismissedToFormal || previewId !== proposal.id) {
    return {
      canApprove: false,
      needsExplicitReviewConfirm: false,
      reviewConfirmKey,
      reviewedRevisionToSubmit: undefined,
      reason: '请先在主画布打开并确认该草稿的最新预览后再批准应用',
    };
  }
  const summaryBlockVersion = extractStreamBlocks(proposal)?.version ?? 0;
  const detailBlockVersion = exactDetail ? (extractStreamBlocks(exactDetail)?.version ?? 0) : 0;
  if (
    !exactDetail ||
    exactDetail.id !== proposal.id ||
    exactDetail.deckId !== proposal.deckId ||
    compareProposalVersions(exactDetail, proposal) < 0 ||
    (proposal.version !== undefined && exactDetail.version !== proposal.version) ||
    detailBlockVersion < summaryBlockVersion ||
    proposalDetailUpdating ||
    isRefreshingThisProposal
  ) {
    return {
      canApprove: false,
      needsExplicitReviewConfirm: false,
      reviewConfirmKey,
      reviewedRevisionToSubmit: undefined,
      reason: '正在同步草稿最新版本，待新稿就绪后方可批准',
    };
  }
  if (isProposalPreviewStale(exactDetail, deckRevision) || isProposalPreviewStale(proposal, deckRevision)) {
    return {
      canApprove: false,
      needsExplicitReviewConfirm: false,
      reviewConfirmKey,
      reviewedRevisionToSubmit: undefined,
      reason: '正式稿已更新，请先刷新合并预览后再确认',
    };
  }
  if (adoptingCandidate || comparingCandidates || showingCandidateOverlay || hasActiveUnadoptedVariants) {
    return {
      canApprove: false,
      needsExplicitReviewConfirm: false,
      reviewConfirmKey,
      reviewedRevisionToSubmit: undefined,
      reason: '当前处于候选预览或对比状态，请先选定采用目标候选并回到一致的草稿画布后再批准',
    };
  }

  const needsReview = isProposalNeedsReview(exactDetail, deckRevision) || isProposalNeedsReview(proposal, deckRevision);
  if (needsReview) {
    const confirmed = confirmedReviewKey === reviewConfirmKey;
    if (!confirmed) {
      return {
        canApprove: false,
        needsExplicitReviewConfirm: true,
        reviewConfirmKey,
        reviewedRevisionToSubmit: undefined,
        reason: '此草稿需要人工复核，请先勾选确认复核最新预览后再应用',
      };
    }
    return {
      canApprove: true,
      needsExplicitReviewConfirm: true,
      reviewConfirmKey,
      reviewedRevisionToSubmit: proposalEffectiveBaseRevision(exactDetail),
    };
  }

  return {
    canApprove: true,
    needsExplicitReviewConfirm: false,
    reviewConfirmKey,
    // Do NOT auto-fill reviewedRevision when not in confirmed reviewRequired flow
    reviewedRevisionToSubmit: undefined,
  };
}

export type BlockTaskScopeResolution =
  | { ok: true; slideId: string; objectIds: string[]; mode: 'objects' }
  | { ok: false; reason: string };

/**
 * Prevents silent privilege/scope escalation from a draft/candidate block to whole-slide (`'current'`) task scope
 * when the block's objects are not yet committed to the formal deck!
 */
export function resolveBlockTaskScopeOnFormalDeck(
  formalDeck: Deck | null | undefined,
  targetSlideId: string,
  blockObjectIds: string[],
): BlockTaskScopeResolution {
  if (!formalDeck) {
    return { ok: false, reason: '正式文稿尚未就绪，请稍后重试。' };
  }
  const formalSlide = formalDeck.slides.find(s => s.id === targetSlideId);
  if (!formalSlide || blockObjectIds.length === 0) {
    return {
      ok: false,
      reason: '该内容块尚在候选或未应用草稿中（正式稿无对应对象），不能自动扩大为整页任务权限；请直接使用该块的「意见」或「重做」进行反馈。',
    };
  }
  const presentIds = blockObjectIds.filter(id => formalSlide.elements.some(el => el.id === id));
  if (presentIds.length === 0 || presentIds.length < blockObjectIds.length) {
    return {
      ok: false,
      reason: '该内容块包含尚未写入正式稿的候选或草稿对象，已阻止静默扩大为整页修改范围；请直接在该内容块提交「意见」或「重做」。',
    };
  }
  return {
    ok: true,
    slideId: targetSlideId,
    objectIds: presentIds,
    mode: 'objects',
  };
}

export type CopyableVariantBlockOption = {
  slideId: string;
  sourceVariantId: string;
  sourceVariantLabel: string;
  sourceBlockId: string;
  sourceBlockTitle: string;
  status: DesignBlockStatus;
};

/**
 * Contract rule: `copyFromVariant` is strictly restricted to blocks from DIFFERENT variants on the SAME slide!
 */
export function getCopyableVariantSources(
  blocks: BlockState | undefined,
  targetSlideId: string,
  targetVariantId?: string,
): CopyableVariantBlockOption[] {
  if (!blocks) return [];
  const options: CopyableVariantBlockOption[] = [];
  for (const plan of blocks.plans) {
    if (plan.retired) continue;
    if (plan.slideId !== targetSlideId) continue;
    if (!plan.variantId) continue;
    if (plan.variantId === targetVariantId) continue;
    const variantLabel = plan.variantLabel || plan.variantId;
    for (const b of plan.blocks) {
      if (!isBlockMaterialized(b)) continue;
      options.push({
        slideId: plan.slideId,
        sourceVariantId: plan.variantId,
        sourceVariantLabel: variantLabel,
        sourceBlockId: b.id,
        sourceBlockTitle: b.title,
        status: b.status,
      });
    }
  }
  return options;
}

export type BlockActionPayloadCore = Omit<BlockActionRequest, 'idempotencyKey'>;

export type RetainedActionAttempt = {
  idempotencyKey: string;
  signature: string;
  payload: BlockActionRequest;
};

export function blockActionPayloadSignature(core: BlockActionPayloadCore): string {
  return JSON.stringify([
    core.slideId,
    core.variantId ?? '',
    core.blockId,
    core.expectedVersion,
    core.action,
    core.comment ?? '',
    core.sourceVariantId ?? '',
    core.sourceBlockId ?? '',
  ]);
}

export function prepareIdempotentBlockRequest(
  core: BlockActionPayloadCore,
  retained: RetainedActionAttempt | null | undefined,
  makeKey: (prefix: string) => string,
): RetainedActionAttempt {
  const sig = blockActionPayloadSignature(core);
  if (retained && retained.signature === sig) {
    return retained;
  }
  const idempotencyKey = makeKey(`blk_${core.action}`);
  return {
    idempotencyKey,
    signature: sig,
    payload: {
      ...core,
      idempotencyKey,
    },
  };
}

export type ClassifiedBlockError = {
  kind: 'stale_version' | 'forbidden' | 'stopped' | 'network' | 'validation';
  message: string;
  latestBlocks?: BlockState;
  canRetrySameKey: boolean;
};

export function classifyBlockActionError(error: unknown): ClassifiedBlockError {
  const status = typeof (error as any)?.status === 'number' ? ((error as any).status as number) : undefined;
  const payload = (error as any)?.payload;
  const code = typeof payload?.code === 'string' ? payload.code : '';
  const rawMessage = error instanceof Error && error.message ? error.message : '操作未成功，请重试';
  const latestBlocks: BlockState | undefined =
    payload?.blocks && typeof payload.blocks.version === 'number'
      ? payload.blocks
      : payload?.details?.blocks && typeof payload.details.blocks.version === 'number'
        ? payload.details.blocks
        : undefined;

  if (status === 401 || status === 403 || code === 'FORBIDDEN' || code === 'UNAUTHORIZED' || code === 'DRAFT_SCOPE') {
    return {
      kind: 'forbidden',
      message: rawMessage || '当前账号无权修改此草稿内容块',
      latestBlocks,
      canRetrySameKey: false,
    };
  }

  if (
    status === 409 &&
    (code.includes('STOP') ||
      code.includes('CLOSED') ||
      code.includes('PAUSED') ||
      code.includes('TAKEOVER') ||
      /已停止|已结束|已暂停|人工接管/.test(rawMessage))
  ) {
    return {
      kind: 'stopped',
      message: rawMessage,
      latestBlocks,
      canRetrySameKey: false,
    };
  }

  if (status === 409) {
    return {
      kind: 'stale_version',
      message: rawMessage || '内容块版本已过期，已获取最新状态，请确认后重新执行',
      latestBlocks,
      canRetrySameKey: false,
    };
  }

  if (status === undefined || status >= 500) {
    return {
      kind: 'network',
      message: status ? `${rawMessage}（服务暂不可用，可幂等重试）` : '网络连接中断，操作编号已保留，恢复连接后可安全幂等重试',
      latestBlocks,
      canRetrySameKey: true,
    };
  }

  return {
    kind: 'validation',
    message: rawMessage,
    latestBlocks,
    canRetrySameKey: false,
  };
}

export type BlockPermissionSummary = {
  canFeedback: boolean;
  canMutateBlocks: boolean;
  reason?: string;
};

export function evaluateBlockPermissions(input: {
  canEdit: boolean;
  canManage: boolean;
  userId: string;
  ownerId?: string;
  proposalStatus?: ProposalSummary['status'];
}): BlockPermissionSummary {
  const { canEdit, canManage, userId, ownerId, proposalStatus } = input;
  if (proposalStatus && ['applied', 'rejected', 'conflict'].includes(proposalStatus)) {
    return {
      canFeedback: false,
      canMutateBlocks: false,
      reason: '当前草稿已结束审阅，内容块记录仅供只读查看。',
    };
  }
  if (!canEdit) {
    return {
      canFeedback: false,
      canMutateBlocks: false,
      reason: '当前为只读或评论权限，可查看内容块进度与候选预览，无权更改草稿块。',
    };
  }
  if (!canManage && ownerId && ownerId !== userId) {
    return {
      canFeedback: true,
      canMutateBlocks: false,
      reason: '此草稿由协作同伴发起：您可提交内容块意见，锁定、重做与采用候选需发起人或管理者操作。',
    };
  }
  return {
    canFeedback: true,
    canMutateBlocks: true,
  };
}

export function shouldAutoFollowDraft(input: {
  follow: boolean;
  proposalId: string;
  followKey: string;
  lastFollowedKey: string | null;
  userExitedFollowDraftId: string | null;
  hasActiveUserObstruction: boolean;
}): 'skip' | 'pause_for_obstruction' | 'advance' {
  if (!input.follow) return 'skip';
  if (input.userExitedFollowDraftId === input.proposalId) return 'skip';
  if (input.lastFollowedKey === input.followKey) return 'skip';
  if (input.hasActiveUserObstruction) return 'pause_for_obstruction';
  return 'advance';
}

export function formatProposalProgressEventLabel(event: EventRecord): string {
  const rawLabel = typeof event.data?.label === 'string' ? event.data.label.trim() : '';
  const hasSlide = typeof event.data?.slideId === 'string' && event.data.slideId.length > 0;
  if (!hasSlide) {
    return rawLabel ? `进度说明 · ${rawLabel}` : '草稿状态同步（无画布改动）';
  }
  return rawLabel || '一组修改已进入草稿';
}

export function locateDetailForBlock(slideId: string, block: DesignBlock): OperationDetail {
  return {
    type: 'setGeometry',
    slideId,
    ...(block.objectIds[0] ? { objectId: block.objectIds[0] } : {}),
    ...(block.objectIds.length ? { objectIds: block.objectIds } : {}),
    label: block.title,
  };
}
