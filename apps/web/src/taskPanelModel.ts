import type { Deck } from '@suslide/document';
import type {
  AgentTask,
  DesignMode,
  ReviewPolicy,
  TaskBudgetMinutes,
  TaskProposalBrief,
  TaskRole,
  TaskScope,
} from '../../api/src/tasks.ts';
import {
  designModeAllowedBudgets,
  designModeLabels,
  maxParallelPageTasks,
  recommendBudgetMinutes,
  scopesConflict,
  taskRoleLabels,
} from '../../api/src/task-governance.ts';
import {
  composePromptWithDesignMethods,
  normalizeSelectedDesignMethodIds,
  type SavedDesignMethod,
} from './designMethodLibrary.ts';

export { designModeAllowedBudgets, designModeLabels, maxParallelPageTasks, recommendBudgetMinutes, taskRoleLabels, type DesignMode };

export type Mode = 'current' | 'objects' | 'pages' | 'deck';
export type ComposeTab = 'single' | 'multi';

export type PendingSubmission = {
  key: string;
  prompt: string;
  scope: TaskScope;
  quality?: AgentTask['quality'];
  designMode?: DesignMode;
  referenceDeckId?: string;
  citedExperienceIds?: string[];
  budgetMinutes?: TaskBudgetMinutes;
  parallel?: boolean;
  coordination?: {
    groupId: string;
    groupTitle?: string;
    parallel: boolean;
    role: TaskRole;
    reviewPolicy: ReviewPolicy;
    sharedStyle?: string;
    dependsOnTaskIds?: string[];
    stepOrder?: number;
  };
};

export type ContinuationDraftState = {
  taskId: string;
  proposalId: string;
  proposalVersion: number;
  expectedDeckRevision: number;
  note: string;
  budgetMinutes: TaskBudgetMinutes;
  confirmed: boolean;
  idempotencyKey: string;
};

export type DivisionItemDraft = {
  id: string;
  role: TaskRole;
  slideIds: string[];
  prompt: string;
  budgetMinutes?: TaskBudgetMinutes;
  dependsOnIndices: number[];
};

export type MultiPlanDraft = {
  title: string;
  reviewPolicy: ReviewPolicy;
  sharedStyle: string;
  budgetMinutes: TaskBudgetMinutes;
  items: DivisionItemDraft[];
  submissionKey?: string;
};

export type PanelDraft = {
  composeTab: ComposeTab;
  text: string;
  mode: Mode;
  pages: string[];
  restructure?: boolean;
  designMode?: DesignMode;
  referenceDeckId?: string;
  citedExperienceIds?: string[];
  selectedDesignMethodIds?: string[];
  designMethodsDisabled?: boolean;
  budgetMinutes?: TaskBudgetMinutes;
  budgetCustom?: boolean;
  parallel?: boolean;
  submission?: PendingSubmission;
  continuation?: ContinuationDraftState | null;
  multiPlan?: MultiPlanDraft;
};

export const sharedStylePresets = [
  { label: '商务精炼', value: '商务汇报风格：结论先行，标题精炼有力，版面留白充足，高对比度数据呈现。' },
  { label: '学术严谨', value: '学术与技术风格：术语准确，层级编号清晰，保留完整数据口径与图表注释。' },
  { label: '路演大气', value: '产品路演风格：每页聚焦单一核心卖点，大字号视觉中心，图形与图表重点突出。' },
] as const;

const defaultRolePrompt: Record<TaskRole, string> = {
  content: '提炼本页核心标题、论点层级与演讲备注，语句精炼清晰。',
  design: '优化本页版式布局、对齐留白与视觉层次，保留原有事实和数据。',
  data: '整理并强化本页图表或表格的数据表达、系列配色与可读性。',
  general: '完善本页内容表达与版式质量。',
};

export function createDefaultMultiPlan(deck: Deck): MultiPlanDraft {
  const roles: TaskRole[] = ['content', 'design', 'data'];
  const initialSlides = deck.slides.slice(0, 3);
  const items: DivisionItemDraft[] = (initialSlides.length ? initialSlides : [{ id: '', name: '第 1 页' }]).map((s, idx) => {
    const role = roles[idx % roles.length];
    return {
      id: `slot_${idx + 1}`,
      role,
      slideIds: s.id ? [s.id] : [],
      prompt: defaultRolePrompt[role],
      dependsOnIndices: [],
    };
  });
  return {
    title: '多页协同分工',
    reviewPolicy: 'unified',
    sharedStyle: sharedStylePresets[0].value,
    budgetMinutes: 5,
    items,
  };
}

export function defaultRoleInstruction(role: TaskRole): string {
  return defaultRolePrompt[role];
}

function isBudget(v: unknown): v is TaskBudgetMinutes {
  return v === 5 || v === 12 || v === 20 || v === 30 || v === 60 || v === 120;
}

function isDesignMode(v: unknown): v is DesignMode {
  return v === 'quick' || v === 'fine' || v === 'studio';
}

export function readStoredPanelDraft(
  storage: Pick<Storage, 'getItem'>,
  key: string,
  slideId: string,
  deck: Deck,
): PanelDraft {
  try {
    const d = JSON.parse(storage.getItem(key) ?? 'null');
    if (d && typeof d.text === 'string' && ['current', 'objects', 'pages', 'deck'].includes(d.mode) && Array.isArray(d.pages)) {
      const submission =
        d.submission &&
        typeof d.submission.key === 'string' &&
        typeof d.submission.prompt === 'string' &&
        ['pages', 'deck', 'objects'].includes(d.submission.scope?.kind)
          ? (d.submission as PendingSubmission)
          : undefined;
      const continuation =
        d.continuation &&
        typeof d.continuation.taskId === 'string' &&
        typeof d.continuation.proposalId === 'string' &&
        typeof d.continuation.proposalVersion === 'number' &&
        typeof d.continuation.expectedDeckRevision === 'number' &&
        typeof d.continuation.idempotencyKey === 'string'
          ? {
              taskId: d.continuation.taskId,
              proposalId: d.continuation.proposalId,
              proposalVersion: d.continuation.proposalVersion,
              expectedDeckRevision: d.continuation.expectedDeckRevision,
              note: typeof d.continuation.note === 'string' ? d.continuation.note : '',
              budgetMinutes: isBudget(d.continuation.budgetMinutes) ? d.continuation.budgetMinutes : 5,
              confirmed: Boolean(d.continuation.confirmed),
              idempotencyKey: d.continuation.idempotencyKey,
            }
          : null;
      const multiPlan =
        d.multiPlan && Array.isArray(d.multiPlan.items) && d.multiPlan.items.length > 0
          ? {
              title: typeof d.multiPlan.title === 'string' ? d.multiPlan.title : '多页协同分工',
              reviewPolicy: (d.multiPlan.reviewPolicy === 'per_task' ? 'per_task' : 'unified') as ReviewPolicy,
              sharedStyle: typeof d.multiPlan.sharedStyle === 'string' ? d.multiPlan.sharedStyle : '',
              budgetMinutes: isBudget(d.multiPlan.budgetMinutes) ? d.multiPlan.budgetMinutes : (5 as TaskBudgetMinutes),
              items: d.multiPlan.items.slice(0, 8).map((item: any, idx: number) => ({
                id: typeof item?.id === 'string' ? item.id : `slot_${idx + 1}`,
                role: (['content', 'design', 'data', 'general'].includes(item?.role) ? item.role : 'general') as TaskRole,
                slideIds: Array.isArray(item?.slideIds) ? item.slideIds.filter((s: unknown) => typeof s === 'string') : [],
                prompt: typeof item?.prompt === 'string' ? item.prompt : '',
                ...(isBudget(item?.budgetMinutes) ? { budgetMinutes: item.budgetMinutes } : {}),
                dependsOnIndices: Array.isArray(item?.dependsOnIndices)
                  ? item.dependsOnIndices.filter((n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < idx)
                  : [],
              })),
              ...(typeof d.multiPlan.submissionKey === 'string' ? { submissionKey: d.multiPlan.submissionKey } : {}),
            }
          : createDefaultMultiPlan(deck);
      return {
        composeTab: d.composeTab === 'multi' ? 'multi' : 'single',
        text: d.text,
        mode: d.mode,
        pages: d.pages.filter((v: unknown) => typeof v === 'string'),
        ...(typeof d.restructure === 'boolean' ? { restructure: d.restructure } : {}),
        designMode: isDesignMode(d.designMode) ? d.designMode : d.mode === 'objects' ? 'quick' : 'fine',
        ...(typeof d.referenceDeckId === 'string' && d.referenceDeckId ? { referenceDeckId: d.referenceDeckId } : {}),
        ...(Array.isArray(d.citedExperienceIds)
          ? { citedExperienceIds: d.citedExperienceIds.filter((v: unknown): v is string => typeof v === 'string') }
          : {}),
        ...(Array.isArray(d.selectedDesignMethodIds)
          ? { selectedDesignMethodIds: normalizeSelectedDesignMethodIds(d.selectedDesignMethodIds) }
          : {}),
        ...(typeof d.designMethodsDisabled === 'boolean' ? { designMethodsDisabled: d.designMethodsDisabled } : {}),
        ...(isBudget(d.budgetMinutes) ? { budgetMinutes: d.budgetMinutes } : {}),
        ...(typeof d.budgetCustom === 'boolean' ? { budgetCustom: d.budgetCustom } : {}),
        ...(typeof d.parallel === 'boolean' ? { parallel: d.parallel } : {}),
        ...(submission ? { submission } : {}),
        continuation,
        multiPlan,
      };
    }
  } catch {}
  return {
    composeTab: 'single',
    text: '',
    mode: 'current',
    pages: [slideId],
    designMode: 'fine',
    continuation: null,
    multiPlan: createDefaultMultiPlan(deck),
  };
}

export function resolveComposeScope(
  draft: Pick<PanelDraft, 'mode' | 'pages' | 'restructure'>,
  slideId: string,
  selectedObjectIds: string[],
): TaskScope {
  if (draft.mode === 'deck') return { kind: 'deck' };
  if (draft.mode === 'objects') {
    return {
      kind: 'objects',
      slideId,
      objectIds: selectedObjectIds,
      ...(draft.restructure ? { restructure: true } : {}),
    };
  }
  return { kind: 'pages', slideIds: draft.mode === 'pages' ? draft.pages : [slideId] };
}

export function effectiveDesignModeOf(draft: Pick<PanelDraft, 'mode' | 'designMode'>): DesignMode {
  if (draft.mode === 'objects') return 'quick';
  return draft.designMode ?? 'quick';
}

export function budgetOptionsForDesignMode(designMode: DesignMode): readonly TaskBudgetMinutes[] {
  return designModeAllowedBudgets[designMode];
}

export function effectiveComposeBudget(
  draft: Pick<PanelDraft, 'text' | 'mode' | 'pages' | 'budgetMinutes' | 'budgetCustom' | 'designMode'>,
  slideId: string,
  selectedObjectIds: string[],
  deckSlideCount: number,
): { budgetMinutes: TaskBudgetMinutes; recommended: TaskBudgetMinutes; isAutoUpgraded: boolean; designMode: DesignMode } {
  const scope = resolveComposeScope(draft, slideId, selectedObjectIds);
  const designMode = effectiveDesignModeOf(draft);
  const allowed = budgetOptionsForDesignMode(designMode);
  const recommended = recommendBudgetMinutes(draft.text, scope, deckSlideCount, designMode);
  const manualValid =
    draft.budgetCustom &&
    draft.budgetMinutes !== undefined &&
    (designMode !== 'quick' || draft.budgetMinutes <= 20);
  const budgetMinutes = manualValid ? draft.budgetMinutes! : recommended;
  const baselineMin = allowed[0];
  return {
    budgetMinutes,
    recommended,
    isAutoUpgraded: !manualValid && recommended > baselineMin,
    designMode,
  };
}

export function prepareSingleTaskSubmission(
  draft: PanelDraft,
  slideId: string,
  selectedObjectIds: string[],
  deckSlideCount: number,
  designMethods: readonly SavedDesignMethod[],
  makeKey: () => string,
): PendingSubmission {
  if (draft.submission) return draft.submission;
  const scope = resolveComposeScope(draft, slideId, selectedObjectIds);
  const { budgetMinutes, designMode } = effectiveComposeBudget(draft, slideId, selectedObjectIds, deckSlideCount);
  const prompt = composePromptWithDesignMethods(draft.text, designMethods, draft.selectedDesignMethodIds, {
    disabled: Boolean(draft.designMethodsDisabled),
    scopeKind: scope.kind,
  });
  return {
    key: makeKey(),
    prompt,
    scope,
    designMode,
    ...(designMode !== 'quick' && draft.referenceDeckId ? { referenceDeckId: draft.referenceDeckId } : {}),
    ...(designMode !== 'quick' && draft.citedExperienceIds?.length ? { citedExperienceIds: draft.citedExperienceIds } : {}),
    budgetMinutes,
    ...(draft.parallel && scope.kind !== 'deck' ? { parallel: true } : {}),
  };
}

/**
 * Locate a saved stopped/pending draft on a non-active task that can be explicitly adopted & continued.
 */
export function findContinuableDraft(task: AgentTask): TaskProposalBrief | null {
  if (['queued', 'running', 'completed'].includes(task.status)) return null;
  const summaries = task.proposalSummaries ?? [];
  for (let i = summaries.length - 1; i >= 0; i--) {
    const p = summaries[i];
    if ((p.status === 'stopped' || p.status === 'pending') && p.operationCount > 0) {
      return p;
    }
  }
  return null;
}

export function analyzeDivisionPlan(plan: MultiPlanDraft, deck: Deck) {
  const validSlides = new Set(deck.slides.map(s => s.id));
  const itemScopes = plan.items.map(item => ({
    kind: 'pages' as const,
    slideIds: item.slideIds.filter(id => validSlides.has(id)),
  }));
  const invalidItems = plan.items
    .map((item, index) => ({
      index,
      missingSlides: item.slideIds.length === 0 || item.slideIds.some(id => !validSlides.has(id)),
      missingPrompt: !item.prompt.trim(),
      badDeps: item.dependsOnIndices.some(dep => dep < 0 || dep >= index),
    }))
    .filter(v => v.missingSlides || v.missingPrompt || v.badDeps);

  const overlappingPairs: [number, number][] = [];
  for (let i = 0; i < itemScopes.length; i++) {
    for (let j = i + 1; j < itemScopes.length; j++) {
      if (!itemScopes[i].slideIds.length || !itemScopes[j].slideIds.length) continue;
      const dependent = plan.items[j].dependsOnIndices.includes(i);
      if (!dependent && scopesConflict(itemScopes[i], itemScopes[j])) {
        overlappingPairs.push([i, j]);
      }
    }
  }
  const wave1ParallelCount = Math.min(
    maxParallelPageTasks,
    plan.items.filter(item => item.dependsOnIndices.length === 0).length - overlappingPairs.length,
  );
  return {
    valid: plan.items.length >= 1 && plan.items.length <= 8 && invalidItems.length === 0,
    invalidItems,
    overlappingPairs,
    estimatedParallelism: Math.max(1, wave1ParallelCount),
  };
}

export type TaskGroupView = {
  groupId: string;
  title: string;
  reviewPolicy: ReviewPolicy;
  sharedStyle?: string;
  tasks: AgentTask[];
  activeWaveBusy: boolean;
  readyProposals: { taskId: string; proposal: TaskProposalBrief }[];
  counts: { total: number; running: number; waitingApproval: number; completed: number; approvedProposals: number };
};

export type GroupReviewStatus = {
  signature: string;
  needsExplicitReview: boolean;
  canBatchApply: boolean;
  hasStaleBaseline: boolean;
  hasReviewRequired: boolean;
  hasOverlaps: boolean;
  hasReplayConflict: boolean;
  overlappingReadySlides: boolean;
  reasons: string[];
};

export function evaluateProposalReviewNotice(proposal: TaskProposalBrief, deckRevision: number): string | null {
  if (proposal.status !== 'pending' && proposal.status !== 'stopped') return null;
  if (proposal.hasReplayConflict) {
    return '该草稿与最新正式稿存在字段冲突，请打开提案查看冲突详情。';
  }
  if ((proposal.overlapCount ?? 0) > 0) {
    return `正式稿更新后合并预览检测到 ${proposal.overlapCount} 处同页新文字重叠提醒，请先查看提案复审确认。`;
  }
  if (proposal.reviewRequired) {
    return `正式稿已更新至 v${deckRevision}，该草稿需查看最新合并预览并明确复审确认后再合入。`;
  }
  const baseline = proposal.originRevision ?? proposal.baseRevision;
  if (baseline !== undefined && baseline !== deckRevision) {
    return `该草稿基于正式稿 v${baseline} 生成，当前正式稿已更新至 v${deckRevision}，合入前需复审最新预览。`;
  }
  return null;
}

export function evaluateGroupReviewStatus(group: TaskGroupView, deckRevision: number): GroupReviewStatus {
  const taskById = new Map(group.tasks.map(t => [t.id, t]));
  let hasStaleBaseline = false;
  let hasReviewRequired = false;
  let hasOverlaps = false;
  let hasReplayConflict = false;
  let overlappingReadySlides = false;

  const seenTaskIds = new Set<string>();
  const seenSlides = new Set<string>();
  const seenScopes: TaskScope[] = [];

  for (const { taskId, proposal } of group.readyProposals) {
    if (proposal.hasReplayConflict) hasReplayConflict = true;
    if ((proposal.overlapCount ?? 0) > 0) hasOverlaps = true;
    if (proposal.reviewRequired) hasReviewRequired = true;
    if (
      (proposal.originRevision !== undefined && proposal.originRevision !== deckRevision) ||
      (proposal.baseRevision !== undefined && proposal.baseRevision !== deckRevision)
    ) {
      hasStaleBaseline = true;
    }

    const ownerTask = taskById.get(taskId);
    if (group.readyProposals.length > 1 && ownerTask) {
      const scope = ownerTask.scope;
      const scopeSlides = scope.kind === 'deck' ? null : scope.kind === 'pages' ? scope.slideIds : [scope.slideId];
      const touched = new Set<string>([...(scopeSlides ?? []), ...proposal.touchedSlideIds]);
      if (
        scopeSlides === null ||
        touched.size === 0 ||
        seenTaskIds.has(ownerTask.id) ||
        seenScopes.some(prev => scopesConflict(prev, scope)) ||
        [...touched].some(id => seenSlides.has(id))
      ) {
        overlappingReadySlides = true;
      }
      seenTaskIds.add(ownerTask.id);
      seenScopes.push(scope);
      for (const id of touched) seenSlides.add(id);
    }
  }

  const reasons: string[] = [];
  if (hasReplayConflict) {
    reasons.push('存在与最新正式稿冲突的待审提案，请逐份打开提案处理冲突');
  }
  if (overlappingReadySlides) {
    reasons.push('待审提案存在同页或整稿范围重叠，请逐份查看合并预览并依次审阅合入');
  }
  if (hasOverlaps) {
    reasons.push('合并预览检测到同页新文字重叠提醒，请先查看提案预览核对版面');
  }
  if (hasReviewRequired) {
    reasons.push('部分提案需人工复审最新合并预览，确认无误后再统一合入');
  } else if (hasStaleBaseline) {
    reasons.push(`正式稿已更新至 v${deckRevision}（晚于提案生成基线），请先查看最新合并预览并勾选确认后再统一合入`);
  }

  const needsExplicitReview = hasStaleBaseline || hasReviewRequired || hasOverlaps;
  const canBatchApply = group.readyProposals.length > 0 && !hasReplayConflict && !overlappingReadySlides;
  const signature = `${deckRevision}:${group.readyProposals.map(r => `${r.proposal.id}@${r.proposal.version}`).join(',')}`;

  return {
    signature,
    needsExplicitReview,
    canBatchApply,
    hasStaleBaseline,
    hasReviewRequired,
    hasOverlaps,
    hasReplayConflict,
    overlappingReadySlides,
    reasons,
  };
}

export function summarizeTaskGroups(tasks: AgentTask[]): {
  groups: Map<string, TaskGroupView>;
  orderedEntries: ({ kind: 'single'; task: AgentTask } | { kind: 'group'; group: TaskGroupView })[];
} {
  const groups = new Map<string, TaskGroupView>();
  for (const task of tasks) {
    const c = task.coordination;
    if (!c?.groupId) continue;
    let group = groups.get(c.groupId);
    if (!group) {
      group = {
        groupId: c.groupId,
        title: c.groupTitle ?? '多 Agent 协同分工',
        reviewPolicy: c.reviewPolicy,
        sharedStyle: c.sharedStyle,
        tasks: [],
        activeWaveBusy: false,
        readyProposals: [],
        counts: { total: 0, running: 0, waitingApproval: 0, completed: 0, approvedProposals: 0 },
      };
      groups.set(c.groupId, group);
    }
    group.tasks.push(task);
  }

  for (const group of groups.values()) {
    group.tasks.sort((a, b) => (a.coordination?.stepOrder ?? 0) - (b.coordination?.stepOrder ?? 0) || Number(BigInt(a.seq) - BigInt(b.seq)));
    for (const t of group.tasks) {
      group.counts.total++;
      if (t.status === 'running' || (t.status === 'queued' && (!t.dependencyStatus || t.dependencyStatus === 'ready'))) {
        group.counts.running++;
        group.activeWaveBusy = true;
      } else if (t.status === 'queued' && t.dependencyStatus === 'waiting_approval') {
        group.counts.waitingApproval++;
      } else if (t.status === 'completed') {
        group.counts.completed++;
      }
      for (const p of t.proposalSummaries ?? []) {
        if (p.status === 'pending') group.readyProposals.push({ taskId: t.id, proposal: p });
        if (p.status === 'applied') group.counts.approvedProposals++;
      }
    }
  }

  const seenGroups = new Set<string>();
  const orderedEntries: ({ kind: 'single'; task: AgentTask } | { kind: 'group'; group: TaskGroupView })[] = [];
  for (const task of tasks) {
    const gid = task.coordination?.groupId;
    if (!gid) {
      orderedEntries.push({ kind: 'single', task });
    } else if (!seenGroups.has(gid)) {
      seenGroups.add(gid);
      orderedEntries.push({ kind: 'group', group: groups.get(gid)! });
    }
  }
  return { groups, orderedEntries };
}
