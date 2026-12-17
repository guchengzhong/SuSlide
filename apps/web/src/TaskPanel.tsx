import { useEffect, useRef, useState } from 'react';
import { Check, Clock3, GitCompareArrows, Layers, Play, Plus, RefreshCw, Sparkles, Square } from 'lucide-react';
import type { Deck, ReferenceLayoutProfile } from '@suslide/document';
import type {
  AgentTask,
  ReviewPolicy,
  TaskBudgetMinutes,
  TaskProposalBrief,
  TaskRole,
  TaskScope,
} from '../../api/src/tasks.ts';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';
import {
  analyzeDivisionPlan,
  budgetOptionsForDesignMode,
  createDefaultMultiPlan,
  defaultRoleInstruction,
  designModeLabels,
  effectiveComposeBudget,
  effectiveDesignModeOf,
  evaluateGroupReviewStatus,
  evaluateProposalReviewNotice,
  findContinuableDraft,
  maxParallelPageTasks,
  prepareSingleTaskSubmission,
  readStoredPanelDraft,
  resolveComposeScope,
  sharedStylePresets,
  summarizeTaskGroups,
  taskRoleLabels,
  type ContinuationDraftState,
  type DesignMode,
  type DivisionItemDraft,
  type Mode,
  type MultiPlanDraft,
  type PanelDraft,
  type TaskGroupView,
} from './taskPanelModel.ts';
import {
  createSavedDesignMethod,
  loadDesignMethods,
  normalizeSelectedDesignMethodIds,
  removeSavedDesignMethod,
  resolveActiveDesignMethods,
  reviseSavedDesignMethod,
  saveDesignMethods,
  type SavedDesignMethod,
} from './designMethodLibrary.ts';
import { DesignMethodLibrary } from './DesignMethodLibrary.tsx';
import { evaluateSelectionRestructureEligibility } from './semanticsModel.ts';
import './TaskPanel.css';

export type ExternalTaskScopeRequest = {
  nonce: number;
  mode: 'current' | 'objects';
  slideId: string;
  restructure?: boolean;
  prompt?: string;
};

type Props = {
  deck: Deck;
  userId: string;
  slideId: string;
  selectedIds: string[];
  canRun: boolean;
  canEdit: boolean;
  tasks: AgentTask[];
  externalScopeRequest?: ExternalTaskScopeRequest | null;
  refresh: () => Promise<void>;
  onCreated: (task: AgentTask) => void;
  onProposal: (id: string) => void;
  notify: (text: string) => void;
};

const labels = {
  queued: '排队中',
  running: '执行中',
  completed: '已结束',
  failed: '未完成',
  cancelled: '已停止',
  timed_out: '已超时',
  interrupted: '已中断',
};

const pageStatusLabels = {
  queued: '排队中',
  waiting_approval: '待前置获批',
  running: '生成中',
  ready_for_review: '待审阅',
  approved: '已合入',
  stopped: '已保存部分',
  failed: '未完成',
};

const budgetOptions: TaskBudgetMinutes[] = [5, 12, 20];

export function TaskPanel({
  deck,
  userId,
  slideId,
  selectedIds,
  canRun,
  canEdit,
  tasks,
  externalScopeRequest,
  refresh,
  onCreated,
  onProposal,
  notify,
}: Props) {
  const key = `mappt.tasks.v1.${userId}.${deck.id}`;
  const [draft, setDraft] = useState<PanelDraft>(() => readStoredPanelDraft(localStorage, key, slideId, deck));
  const lastScopeNonceRef = useRef<number>(0);
  const [runner, setRunner] = useState<{ available: boolean; message: string; budgetMinutes?: number[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState<string[]>([]);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [groupBusy, setGroupBusy] = useState<string | null>(null);
  const [groupReviewConfirmed, setGroupReviewConfirmed] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [styleContextOpen, setStyleContextOpen] = useState(false);
  const [personalPrefs, setPersonalPrefs] = useState<{ id: string; summary: string }[]>([]);
  const [accessibleDecks, setAccessibleDecks] = useState<{ id: string; title: string; slide_count: number }[]>([]);
  const [refProfile, setRefProfile] = useState<ReferenceLayoutProfile | null>(null);
  const [refBusy, setRefBusy] = useState(false);
  const [refError, setRefError] = useState('');
  const [designMethods, setDesignMethods] = useState<SavedDesignMethod[]>(() =>
    loadDesignMethods(localStorage, userId),
  );

  const local = useRef(draft);
  const busyRef = useRef(false);
  const stoppingRef = useRef(new Set<string>());
  const confirmed = useRef(new Set<string>());
  const created = useRef(onCreated);
  local.current = draft;
  created.current = onCreated;

  function persist(next: PanelDraft) {
    local.current = next;
    setDraft(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      notify('任务描述暂时无法保存到浏览器，请复制所需文字。');
    }
  }

  function change(next: Partial<PanelDraft>) {
    persist({ ...local.current, ...next, submission: undefined });
    setError('');
  }

  function changeMultiPlan(patch: Partial<MultiPlanDraft>) {
    const base = local.current.multiPlan ?? createDefaultMultiPlan(deck);
    persist({
      ...local.current,
      multiPlan: { ...base, ...patch, submissionKey: undefined },
    });
    setError('');
  }

  async function availability() {
    try {
      setRunner(await api('/api/agent-runner'));
    } catch {
      setRunner({ available: false, message: '无法读取本机执行器状态，请重试。' });
    }
  }

  useEffect(() => {
    void availability();
  }, []);

  useEffect(() => {
    setDesignMethods(loadDesignMethods(localStorage, userId));
  }, [userId]);

  useEffect(() => {
    if (!externalScopeRequest || externalScopeRequest.nonce === lastScopeNonceRef.current) return;
    lastScopeNonceRef.current = externalScopeRequest.nonce;
    persist({
      ...local.current,
      composeTab: 'single',
      mode: externalScopeRequest.mode,
      pages: externalScopeRequest.slideId ? [externalScopeRequest.slideId] : local.current.pages,
      restructure:
        externalScopeRequest.mode === 'objects'
          ? Boolean(externalScopeRequest.restructure)
          : false,
      ...(externalScopeRequest.prompt !== undefined ? { text: externalScopeRequest.prompt } : {}),
      submission: undefined,
    });
  }, [externalScopeRequest]);

  function persistDesignMethods(next: SavedDesignMethod[]) {
    try {
      const saved = saveDesignMethods(localStorage, userId, next);
      setDesignMethods(saved);
    } catch {
      notify('设计方法库暂时无法保存到此浏览器。');
    }
  }

  function handleCreateDesignMethod(
    input: { name: string; summary: string; tags: string[] },
    selectAfterSave: boolean,
  ) {
    const id = uid('dm');
    const nextList = createSavedDesignMethod(designMethods, { id, ...input });
    persistDesignMethods(nextList);
    if (selectAfterSave && !local.current.submission && !local.current.designMethodsDisabled) {
      const prev = local.current.selectedDesignMethodIds ?? [];
      const nextSelected = normalizeSelectedDesignMethodIds([...prev, id], nextList);
      persist({ ...local.current, selectedDesignMethodIds: nextSelected });
    }
  }

  function handleReviseDesignMethod(
    id: string,
    patch: { name?: string; summary?: string; enabled?: boolean },
  ) {
    const nextList = reviseSavedDesignMethod(designMethods, id, patch);
    persistDesignMethods(nextList);
  }

  function handleRemoveDesignMethod(id: string) {
    const nextList = removeSavedDesignMethod(designMethods, id);
    persistDesignMethods(nextList);
    const cur = local.current;
    if (!cur.submission && cur.selectedDesignMethodIds?.includes(id)) {
      persist({
        ...cur,
        selectedDesignMethodIds: cur.selectedDesignMethodIds.filter(x => x !== id),
      });
    }
  }

  const hasActiveTasks = tasks.some(t => ['queued', 'running'].includes(t.status));
  useEffect(() => {
    if (!hasActiveTasks) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasActiveTasks]);

  function confirm(task: AgentTask) {
    if (confirmed.current.has(task.requestKey)) return;
    confirmed.current.add(task.requestKey);
    const cur = local.current;
    const clearSingle = cur.submission?.key === task.requestKey;
    const clearCont = cur.continuation?.idempotencyKey === task.requestKey;
    if (clearSingle || clearCont) {
      persist({
        ...cur,
        ...(clearSingle ? { text: '', budgetCustom: false, budgetMinutes: undefined, submission: undefined } : {}),
        ...(clearCont ? { continuation: null } : {}),
      });
    }
    setError('');
    created.current(task);
  }

  useEffect(() => {
    const cur = local.current;
    if (cur.submission) {
      const task = tasks.find(t => t.actor.id === userId && t.requestKey === cur.submission!.key);
      if (task) confirm(task);
    }
    if (cur.continuation) {
      const contTask = tasks.find(
        t => t.actor.id === userId && (t.requestKey === cur.continuation!.idempotencyKey || t.continuation?.sourceTaskId === cur.continuation!.taskId),
      );
      if (contTask) {
        persist({ ...local.current, continuation: null });
      }
    }
  }, [tasks, userId]);

  const currentSlide = deck.slides.find(s => s.id === slideId);
  const pageValid = Boolean(currentSlide);
  const selected = selectedIds.filter(id => currentSlide?.elements.some(e => e.id === id));
  const restructureEligibility = evaluateSelectionRestructureEligibility(currentSlide, selected);
  const pagesValid = draft.pages.length > 0 && draft.pages.every(id => deck.slides.some(s => s.id === id));
  const scopeValid =
    draft.mode === 'deck' ||
    (draft.mode === 'objects' && selected.length > 0 && (!draft.restructure || restructureEligibility.allowed)) ||
    (draft.mode === 'current' && pageValid) ||
    (draft.mode === 'pages' && pagesValid);

  useEffect(() => {
    if (local.current.restructure && !restructureEligibility.allowed && !local.current.submission) {
      persist({ ...local.current, restructure: false });
    }
  }, [restructureEligibility.allowed]);

  const budgetState = effectiveComposeBudget(draft, slideId, selected, deck.slides.length);
  const activeDesignMode = effectiveDesignModeOf(draft);
  const composeBudgetOptions = budgetOptionsForDesignMode(activeDesignMode);
  const selectedMethodIds = normalizeSelectedDesignMethodIds(draft.selectedDesignMethodIds, designMethods);
  const activeDesignMethods = resolveActiveDesignMethods(
    designMethods,
    selectedMethodIds,
    Boolean(draft.designMethodsDisabled),
  );

  async function openStyleAndReferenceContext() {
    const nextOpen = !styleContextOpen;
    setStyleContextOpen(nextOpen);
    if (!nextOpen) return;
    try {
      const [learningData, decksData] = await Promise.all([
        api<{ experiences?: { id: string; status: string; summary: string }[] }>(`/api/decks/${deck.id}/learning`),
        api<{ decks?: { id: string; title: string; slide_count: number }[] }>('/api/decks'),
      ]);
      setPersonalPrefs(
        (learningData.experiences ?? [])
          .filter(e => e.status === 'active' && e.summary.trim().length > 0)
          .slice(0, 16)
          .map(e => ({ id: e.id, summary: e.summary })),
      );
      setAccessibleDecks(decksData.decks ?? []);
    } catch {
      // Optional context helper; non-blocking if unavailable
    }
  }

  async function inspectReferenceDeck(refId: string) {
    if (!refId) {
      setRefProfile(null);
      setRefError('');
      change({ referenceDeckId: undefined });
      return;
    }
    setRefBusy(true);
    setRefError('');
    try {
      const profile = await api<ReferenceLayoutProfile>(`/api/decks/${deck.id}/visual-reference`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({ referenceDeckId: refId }),
      });
      setRefProfile(profile);
      change({ referenceDeckId: refId });
    } catch (e) {
      setRefProfile(null);
      setRefError(e instanceof Error ? e.message : '无法分析该参考文稿');
    } finally {
      setRefBusy(false);
    }
  }

  async function submit() {
    if (busyRef.current || !canRun || !runner?.available || (!local.current.text.trim() && !local.current.submission) || (!scopeValid && !local.current.submission)) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    let submission = local.current.submission;
    if (!submission) {
      const d = local.current;
      submission = prepareSingleTaskSubmission(d, slideId, selected, deck.slides.length, designMethods, () =>
        uid('task'),
      );
      persist({ ...d, submission });
    }
    const current = submission;
    try {
      const task = await api<AgentTask>(`/api/decks/${deck.id}/tasks`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: current.key,
          prompt: current.prompt,
          scope: current.scope,
          ...(current.quality ? { quality: current.quality } : {}),
          ...(current.designMode ? { designMode: current.designMode } : {}),
          ...(current.referenceDeckId ? { referenceDeckId: current.referenceDeckId } : {}),
          ...(current.citedExperienceIds?.length ? { citedExperienceIds: current.citedExperienceIds } : {}),
          ...(current.budgetMinutes !== undefined ? { budgetMinutes: current.budgetMinutes } : {}),
          ...(current.parallel ? { parallel: true } : {}),
          ...(current.coordination ? { coordination: current.coordination } : {}),
        }),
      });
      confirm(task);
      await refresh();
    } catch (e) {
      if (!confirmed.current.has(current.key)) {
        setError(e instanceof Error ? e.message : '提交失败，描述与范围仍保留，可重试');
      }
      void refresh().catch(() => {});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitMultiPlan() {
    const plan = local.current.multiPlan ?? createDefaultMultiPlan(deck);
    const analysis = analyzeDivisionPlan(plan, deck);
    if (busyRef.current || !canRun || !runner?.available || !analysis.valid) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    const submissionKey = plan.submissionKey ?? uid('group_plan');
    if (!plan.submissionKey) {
      persist({ ...local.current, multiPlan: { ...plan, submissionKey } });
    }
    try {
      const response = await api<{ groupId: string; tasks: AgentTask[] }>(`/api/decks/${deck.id}/task-groups`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: submissionKey,
          title: plan.title.trim() || '多页协同分工',
          reviewPolicy: plan.reviewPolicy,
          ...(plan.sharedStyle.trim() ? { sharedStyle: plan.sharedStyle.trim() } : {}),
          budgetMinutes: plan.budgetMinutes,
          items: plan.items.map(item => ({
            role: item.role,
            prompt: item.prompt.trim(),
            scope: { kind: 'pages' as const, slideIds: item.slideIds },
            budgetMinutes: item.budgetMinutes ?? plan.budgetMinutes,
            parallel: true,
            ...(item.dependsOnIndices.length ? { dependsOnIndices: item.dependsOnIndices } : {}),
          })),
        }),
      });
      persist({
        ...local.current,
        composeTab: 'single',
        multiPlan: createDefaultMultiPlan(deck),
      });
      setShowAll(true);
      if (response.tasks[0]) created.current(response.tasks[0]);
      await refresh();
      notify(`已提交 ${response.tasks.length} 项多 Agent 分工任务（最多 ${maxParallelPageTasks} 页并行）。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '分工计划提交失败，配置已保留可重试');
      void refresh().catch(() => {});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function stop(task: AgentTask) {
    if (!canEdit || stoppingRef.current.has(task.id)) return;
    stoppingRef.current.add(task.id);
    setStopping([...stoppingRef.current]);
    setFailures(f => ({ ...f, [task.id]: '' }));
    try {
      await api(`/api/decks/${deck.id}/tasks/${task.id}/stop`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: '{}',
      });
      await refresh();
    } catch (e) {
      setFailures(f => ({ ...f, [task.id]: e instanceof Error ? e.message : '停止请求未确认，请重试' }));
    } finally {
      stoppingRef.current.delete(task.id);
      setStopping([...stoppingRef.current]);
    }
  }

  async function retry(task: AgentTask, overrideBudget?: TaskBudgetMinutes) {
    if (!canRun || busyRef.current || local.current.text.trim()) return;
    const scope = task.scope;
    const taskMode: DesignMode = task.designMode ?? 'quick';
    const budgetMinutes = overrideBudget ?? task.budgetMinutes ?? 5;
    const coord = task.coordination;
    persist({
      ...local.current,
      text: task.prompt,
      mode: scope.kind,
      pages: scope.kind === 'pages' ? scope.slideIds : local.current.pages,
      restructure: scope.kind === 'objects' ? Boolean(scope.restructure) : false,
      designMode: taskMode,
      referenceDeckId: task.referenceDeckId,
      citedExperienceIds: task.citedExperienceIds,
      budgetMinutes,
      budgetCustom: true,
      submission: {
        key: uid('task_retry'),
        prompt: task.prompt,
        scope,
        quality: task.quality,
        designMode: taskMode,
        ...(task.referenceDeckId ? { referenceDeckId: task.referenceDeckId } : {}),
        ...(task.citedExperienceIds?.length ? { citedExperienceIds: task.citedExperienceIds } : {}),
        budgetMinutes,
        ...(task.parallel ? { parallel: true } : {}),
        ...(coord
          ? {
              coordination: {
                groupId: coord.groupId,
                groupTitle: coord.groupTitle,
                parallel: coord.parallel,
                role: coord.role,
                reviewPolicy: coord.reviewPolicy,
                sharedStyle: coord.sharedStyle,
                dependsOnTaskIds: coord.dependsOnTaskIds,
                stepOrder: coord.stepOrder,
              },
            }
          : {}),
      },
    });
    await submit();
  }

  function openContinueConfirm(task: AgentTask, proposal: TaskProposalBrief) {
    const existing = local.current.continuation;
    const next: ContinuationDraftState =
      existing && existing.taskId === task.id && existing.proposalId === proposal.id
        ? { ...existing, proposalVersion: proposal.version, expectedDeckRevision: deck.revision }
        : {
            taskId: task.id,
            proposalId: proposal.id,
            proposalVersion: proposal.version,
            expectedDeckRevision: deck.revision,
            note: '',
            budgetMinutes: task.budgetMinutes ?? 12,
            confirmed: false,
            idempotencyKey: uid('task_cont'),
          };
    persist({ ...local.current, continuation: next });
    setFailures(f => ({ ...f, [task.id]: '' }));
  }

  function updateContinuation(patch: Partial<ContinuationDraftState>) {
    const cur = local.current.continuation;
    if (!cur) return;
    persist({ ...local.current, continuation: { ...cur, ...patch } });
  }

  async function confirmAdoptAndContinue(task: AgentTask, proposal: TaskProposalBrief) {
    const cont = local.current.continuation;
    if (
      !cont ||
      cont.taskId !== task.id ||
      !cont.confirmed ||
      cont.expectedDeckRevision !== deck.revision ||
      cont.proposalVersion !== proposal.version ||
      proposal.hasReplayConflict ||
      busyRef.current ||
      !canRun ||
      !canEdit
    ) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setFailures(f => ({ ...f, [task.id]: '' }));
    try {
      const response = await api<{
        task: AgentTask;
        adoptedProposalId: string;
        adoptedRevision: number;
        operationId: string;
      }>(`/api/decks/${deck.id}/tasks/${task.id}/continue`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: cont.idempotencyKey,
          confirmAdopt: true,
          proposalId: proposal.id,
          expectedProposalVersion: cont.proposalVersion,
          expectedDeckRevision: cont.expectedDeckRevision,
          ...(cont.note.trim() ? { prompt: cont.note.trim() } : {}),
          budgetMinutes: cont.budgetMinutes,
        }),
      });
      persist({ ...local.current, continuation: null });
      created.current(response.task);
      await refresh();
      notify(`已将草稿正式合入文稿 v${response.adoptedRevision}，并启动剩余项续写任务。`);
    } catch (e) {
      setFailures(f => ({
        ...f,
        [task.id]: e instanceof Error ? e.message : '采纳续写未完成，请核对最新正式稿与草稿版本后重试',
      }));
      void refresh().catch(() => {});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function decideUnifiedGroup(group: TaskGroupView, action: 'apply' | 'reject', reviewedRevision?: number) {
    if (!canEdit || groupBusy || !group.readyProposals.length) return;
    setGroupBusy(group.groupId);
    setFailures(f => ({ ...f, [group.groupId]: '' }));
    try {
      const response = await api<{ deckRevision?: number; proposals: unknown[] }>(
        `/api/decks/${deck.id}/task-groups/${group.groupId}/review`,
        {
          method: 'POST',
          headers: { 'X-Mappt-User': userId },
          body: JSON.stringify({
            idempotencyKey: uid(`review_${action}`),
            action,
            proposals: group.readyProposals.map(({ proposal }) => ({
              proposalId: proposal.id,
              expectedVersion: proposal.version,
            })),
            ...(action === 'apply' && reviewedRevision !== undefined ? { reviewedRevision } : {}),
          }),
        },
      );
      setGroupReviewConfirmed(prev => ({ ...prev, [group.groupId]: '' }));
      await refresh();
      notify(
        action === 'apply'
          ? `已统一批准合入 ${response.proposals.length} 份分工提案（正式稿 v${response.deckRevision ?? deck.revision}）。`
          : `已统一拒绝本批 ${response.proposals.length} 份提案。`,
      );
    } catch (e) {
      setFailures(f => ({ ...f, [group.groupId]: e instanceof Error ? e.message : '统一审阅操作失败，请刷新重试' }));
      void refresh().catch(() => {});
    } finally {
      setGroupBusy(null);
    }
  }

  const multiPlan = draft.multiPlan ?? createDefaultMultiPlan(deck);
  const planAnalysis = analyzeDivisionPlan(multiPlan, deck);
  const { orderedEntries } = summarizeTaskGroups(tasks);
  const visibleEntries = showAll
    ? orderedEntries
    : orderedEntries.filter((entry, index) =>
        index === 0 ||
        (entry.kind === 'single'
          ? ['queued', 'running'].includes(entry.task.status) || local.current.continuation?.taskId === entry.task.id
          : entry.group.counts.running > 0 || entry.group.readyProposals.length > 0 || entry.group.counts.waitingApproval > 0),
      );

  function updateDivisionItem(index: number, patch: Partial<DivisionItemDraft>) {
    const items = multiPlan.items.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    changeMultiPlan({ items });
  }

  function renderTaskCard(t: AgentTask) {
    const continuable = canEdit && canRun ? findContinuableDraft(t) : null;
    const contOpen = draft.continuation?.taskId === t.id && continuable ? draft.continuation : null;
    const cardReviewNotices = (t.proposalSummaries ?? [])
      .map(p => evaluateProposalReviewNotice(p, deck.revision))
      .filter((msg): msg is string => Boolean(msg));
    const contStale = Boolean(
      contOpen &&
        continuable &&
        (contOpen.expectedDeckRevision !== deck.revision || contOpen.proposalVersion !== continuable.version),
    );
    const contReviewNotice = continuable ? evaluateProposalReviewNotice(continuable, deck.revision) : null;
    const elapsedSeconds = Math.max(0, Math.floor((now - new Date(t.startedAt ?? t.createdAt).getTime()) / 1000));
    const budget = t.budgetMinutes ?? 5;
    const statusText =
      t.status === 'queued' && t.dependencyStatus === 'waiting_approval'
        ? '待前置获批'
        : t.status === 'queued' && t.dependencyStatus === 'waiting_tasks'
          ? '等待前置任务'
          : labels[t.status];

    return (
      <article className={`task-card ${t.status}`} key={t.id} data-task-id={t.id} data-task-status={t.status}>
        <div className="task-card-heading">
          <span className="task-status">
            <Clock3 size={12} />
            {statusText}
          </span>
          <span>{t.actor.name}</span>
          {t.status === 'running' ? (
            <small>
              {elapsedSeconds} 秒 / {budget} 分钟
            </small>
          ) : (
            <small>预算 {budget} 分钟</small>
          )}
        </div>

        {(t.coordination || t.parallel || t.status === 'timed_out' || (t.designMode && t.designMode !== 'quick') || t.visualWorkflow || (t.scope.kind === 'objects' && t.scope.restructure)) && (
          <div className="task-badge-row">
            {t.scope.kind === 'objects' && t.scope.restructure && (
              <span className="task-pill">选区内重构 · 需审核</span>
            )}
            {t.designMode && t.designMode !== 'quick' && (
              <span className="task-pill">{designModeLabels[t.designMode]}</span>
            )}
            {t.visualWorkflow && (
              <span className="task-pill">
                第 {Math.min(t.visualWorkflow.activeSlideIndex + 1, Math.max(1, t.visualWorkflow.plannedSlides))}/
                {Math.max(1, t.visualWorkflow.plannedSlides)} 页
                {t.visualWorkflow.controlState === 'paused' ? ' · 已暂停' : t.visualWorkflow.controlState === 'human_takeover' ? ' · 已人工接管' : ''}
              </span>
            )}
            {t.visualWorkflow?.visionUnavailable && <span className="task-pill warn">视觉不可读 · 待人工复核</span>}
            {t.coordination && <span className="task-pill">{taskRoleLabels[t.coordination.role]}</span>}
            {(t.parallel || t.coordination?.parallel) && <span className="task-pill">页面并行</span>}
            {t.coordination?.dependsOnTaskIds?.length ? (
              <span className="task-pill">依赖 {t.coordination.dependsOnTaskIds.length} 项已审结果</span>
            ) : null}
            {t.status === 'timed_out' && <span className="task-pill warn">超出 {budget} 分钟时限</span>}
          </div>
        )}

        {t.continuation && (
          <div className="task-provenance" data-testid="task-provenance">
            <GitCompareArrows size={11} /> 续写来源：已显式采纳草稿 v{t.continuation.adoptedProposalVersion} → 正式稿 v
            {t.continuation.adoptedRevision}（保留 {t.continuation.completedOpCount} 项已完成修改，不重复生成）
            <button type="button" onClick={() => onProposal(t.continuation!.sourceProposalId)}>
              查看来源草稿
            </button>
          </div>
        )}

        <details className="task-description">
          <summary>{t.prompt.slice(0, 70)}</summary>
          <p>{t.prompt}</p>
        </details>

        <p className="task-targets" title={t.targets.join('、')}>
          {t.scope.kind === 'objects'
            ? t.scope.restructure
              ? '选区内重构'
              : '所选对象'
            : t.scope.kind === 'deck'
              ? '整份文稿'
              : '指定页面'}{' '}
          · {t.targets.slice(0, 3).join('、')}
          {t.targets.length > 3 ? ` 等 ${t.targets.length} 项` : ''}
        </p>

        {t.pageProgress && t.pageProgress.length > 0 && (
          <div className="task-page-progress" aria-label="页面进度">
            {t.pageProgress.map(page => (
              <span key={page.slideId} className={`task-page-chip ${page.status}`}>
                {page.slideName} · {pageStatusLabels[page.status]}
                {page.groups > 0 ? ` (${page.groups}组/${page.operationCount}项)` : ''}
              </span>
            ))}
          </div>
        )}

        {t.error && <p className="task-error">{t.error}</p>}
        {!contOpen && cardReviewNotices.length > 0 && (
          <div className="task-notice" role="status">
            {cardReviewNotices[0]}
          </div>
        )}
        {t.summary && (
          <details className="task-result">
            <summary>查看任务结果</summary>
            <p>{t.summary}</p>
          </details>
        )}

        <div className="task-card-actions">
          {t.proposalIds.map((id, i) => (
            <button key={id} type="button" onClick={() => onProposal(id)}>
              查看提案{t.proposalIds.length > 1 ? ` ${i + 1}` : ''}
            </button>
          ))}
          {continuable && !contOpen && (
            <button
              type="button"
              disabled={!canRun || busy}
              onClick={() => openContinueConfirm(t, continuable)}
              title="将已保存草稿经权限与冲突校验合入正式稿，并仅针对剩余未完成项续写"
            >
              <GitCompareArrows size={11} /> 采纳已完成部分并续写
            </button>
          )}
          {canEdit && ['failed', 'timed_out', 'interrupted', 'cancelled'].includes(t.status) && (
            <>
              <button
                type="button"
                disabled={!canRun || busy || Boolean(draft.text.trim())}
                title={draft.text.trim() ? '请先清空上方未提交输入后再重试' : '沿用原描述与范围创建新任务（不自动采纳未审草稿）'}
                onClick={() => void retry(t)}
              >
                <RefreshCw size={11} /> 重试任务
              </button>
              {(() => {
                const modeBudgets = budgetOptionsForDesignMode(t.designMode ?? 'quick');
                const nextBudget = modeBudgets.find(m => m > budget);
                return t.status === 'timed_out' && nextBudget ? (
                  <button
                    type="button"
                    disabled={!canRun || busy || Boolean(draft.text.trim())}
                    onClick={() => void retry(t, nextBudget)}
                  >
                    升至 {nextBudget} 分钟重试
                  </button>
                ) : null;
              })()}
            </>
          )}
          {canEdit && t.canStop && (
            <button type="button" className="task-stop" disabled={stopping.includes(t.id)} onClick={() => void stop(t)}>
              <Square size={11} />
              {stopping.includes(t.id) ? '正在停止…' : '停止执行'}
            </button>
          )}
          {t.status === 'completed' && !t.proposalIds.length && <span>本次未提交修改提案</span>}
        </div>

        {contOpen && continuable && (
          <div className="task-continue-box" role="region" aria-label="采纳已完成部分并续写确认">
            <strong>确认采纳已保存草稿并续写剩余项</strong>
            <div>
              草稿版本 v{continuable.version}（已完成 {continuable.groups} 组 · {continuable.operationCount} 项操作；基线正式稿 v
              {continuable.baseRevision ?? deck.revision}，当前正式稿 v{deck.revision}）
            </div>
            {continuable.completedItems.length > 0 && (
              <ul className="task-continue-items">
                {continuable.completedItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
            {contReviewNotice && (
              <div className="task-notice" role="status">
                {contReviewNotice} 提交时将校验原审批权限与字段冲突；若存在同字段冲突会安全拦截，不会覆盖正式稿。
              </div>
            )}
            {contStale && (
              <div className="task-notice" role="alert">
                打开确认框后正式稿或草稿版本已更新（当前正式稿 v{deck.revision}，草稿 v{continuable.version}）。请核对最新内容后重新勾选确认。
              </div>
            )}
            <div className="task-budget-row">
              <span>续写执行预算</span>
              <div className="task-budget-pills">
                {budgetOptionsForDesignMode(t.designMode ?? 'quick').map(m => (
                  <button
                    key={m}
                    type="button"
                    className={contOpen.budgetMinutes === m ? 'selected' : ''}
                    onClick={() => updateContinuation({ budgetMinutes: m })}
                  >
                    {m} 分钟
                  </button>
                ))}
              </div>
            </div>
            <textarea
              aria-label="续写补充说明"
              rows={2}
              maxLength={1500}
              placeholder="可选：补充剩余未完成项说明（留空则按正式内容＋原任务剩余项自动续写，已完成项不重复）"
              value={contOpen.note}
              onChange={e => updateContinuation({ note: e.target.value })}
            />
            <label className="task-continue-confirm">
              <input
                type="checkbox"
                aria-label="确认采纳已完成草稿并续写"
                checked={contOpen.confirmed && !contStale}
                disabled={Boolean(continuable.hasReplayConflict)}
                onChange={e =>
                  updateContinuation({
                    confirmed: e.target.checked,
                    expectedDeckRevision: deck.revision,
                    proposalVersion: continuable.version,
                    ...(contStale ? { idempotencyKey: uid('task_cont') } : {}),
                  })
                }
              />
              <span>我明确确认：已核对正式稿 v{deck.revision} 下的草稿内容，校验版本、原授权与冲突后将该草稿正式合入文稿（可一次撤销），再基于正式稿续写剩余部分。</span>
            </label>
            <div className="task-continue-actions">
              <button
                type="button"
                className="confirm-btn"
                disabled={!contOpen.confirmed || contStale || Boolean(continuable.hasReplayConflict) || busy || !runner?.available}
                onClick={() => void confirmAdoptAndContinue(t, continuable)}
              >
                <Check size={12} /> {busy ? '正在核验并续写…' : '确认采纳并续写'}
              </button>
              <button type="button" disabled={busy} onClick={() => persist({ ...local.current, continuation: null })}>
                取消
              </button>
            </div>
          </div>
        )}

        {failures[t.id] && (
          <p className="task-error" role="alert">
            {failures[t.id]}
          </p>
        )}
      </article>
    );
  }

  function renderGroupCard(group: TaskGroupView) {
    const activeTasks = group.tasks.filter(t => t.canStop);
    const groupReview = evaluateGroupReviewStatus(group, deck.revision);
    const groupExplicitConfirmed = groupReviewConfirmed[group.groupId] === groupReview.signature;
    return (
      <section className="task-group-card" key={group.groupId} data-task-group-id={group.groupId}>
        <div className="task-group-header">
          <strong>
            <Layers size={12} /> {group.title}
          </strong>
          <span className="task-pill">{group.reviewPolicy === 'unified' ? '统一审阅策略' : '逐项审阅策略'}</span>
        </div>
        <p className="task-group-meta">
          共 {group.counts.total} 项分工 · 执行/就绪 {group.counts.running} · 待审提案 {group.readyProposals.length} · 已批准{' '}
          {group.counts.approvedProposals}
          {group.counts.waitingApproval > 0 ? ` · 等待前置获批 ${group.counts.waitingApproval}` : ''}
        </p>
        {group.sharedStyle && <p className="task-group-meta">共享风格：{group.sharedStyle}</p>}

        {activeTasks.length > 1 && canEdit && (
          <button
            type="button"
            className="task-stop"
            style={{ fontSize: '10px', color: '#a15d48', marginBottom: '4px' }}
            onClick={() => {
              for (const t of activeTasks) void stop(t);
            }}
          >
            <Square size={10} /> 停止本批全部运行任务（{activeTasks.length}）
          </button>
        )}

        {group.reviewPolicy === 'unified' && group.readyProposals.length > 0 && (
          <div className="task-unified-review" aria-label="多 Agent 统一审阅栏">
            <span>
              本批已有 {group.readyProposals.length} 份待审提案。
              {group.activeWaveBusy
                ? '同阶段并行任务仍在生成中，完成后可统一批准合入（未获批准绝不自动写正式稿）。'
                : '本阶段生成已就绪，可逐份查看预览或统一批准合入正式稿。'}
            </span>
            {!group.activeWaveBusy && groupReview.reasons.length > 0 && (
              <div className="task-notice" role="status">
                {groupReview.reasons.join('；')}
              </div>
            )}
            {canEdit && !group.activeWaveBusy && groupReview.canBatchApply && groupReview.needsExplicitReview && (
              <label className="task-continue-confirm">
                <input
                  type="checkbox"
                  aria-label="确认已复审本批最新合并预览"
                  checked={groupExplicitConfirmed}
                  onChange={e =>
                    setGroupReviewConfirmed(prev => ({
                      ...prev,
                      [group.groupId]: e.target.checked ? groupReview.signature : '',
                    }))
                  }
                />
                <span>
                  我已核对正式稿 v{deck.revision} 下的最新合并预览，明确确认统一合入本批 {group.readyProposals.length} 份提案。
                </span>
              </label>
            )}
            {canEdit && !group.activeWaveBusy && (
              <div className="task-unified-actions">
                <button
                  type="button"
                  className="unified-apply"
                  disabled={
                    groupBusy === group.groupId ||
                    !groupReview.canBatchApply ||
                    (groupReview.needsExplicitReview && !groupExplicitConfirmed)
                  }
                  onClick={() =>
                    void decideUnifiedGroup(
                      group,
                      'apply',
                      groupReview.needsExplicitReview && groupExplicitConfirmed ? deck.revision : undefined,
                    )
                  }
                >
                  <Check size={12} />{' '}
                  {groupBusy === group.groupId ? '正在统一合入…' : `统一批准合入（${group.readyProposals.length} 份）`}
                </button>
                <button
                  type="button"
                  className="unified-reject"
                  disabled={groupBusy === group.groupId}
                  onClick={() => void decideUnifiedGroup(group, 'reject')}
                >
                  统一拒绝
                </button>
              </div>
            )}
          </div>
        )}

        {failures[group.groupId] && (
          <p className="task-error" role="alert">
            {failures[group.groupId]}
          </p>
        )}

        {group.tasks.map(renderTaskCard)}
      </section>
    );
  }

  return (
    <section
      className="task-panel"
      onKeyDown={e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          if (draft.composeTab === 'multi') void submitMultiPlan();
          else void submit();
        }
      }}
    >
      <div className="section-title">
        <span>发起 Codex 任务</span>
        <span className="tiny-label">修改先进入待审草稿</span>
      </div>

      <div className="task-mode-tabs" role="tablist" aria-label="任务组织方式">
        <button
          type="button"
          role="tab"
          aria-selected={draft.composeTab !== 'multi'}
          className={draft.composeTab !== 'multi' ? 'active' : ''}
          onClick={() => change({ composeTab: 'single' })}
        >
          单任务发起
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={draft.composeTab === 'multi'}
          className={draft.composeTab === 'multi' ? 'active' : ''}
          onClick={() => change({ composeTab: 'multi', multiPlan: draft.multiPlan ?? createDefaultMultiPlan(deck) })}
        >
          多 Agent 分工（最多 {maxParallelPageTasks} 并行）
        </button>
      </div>

      {runner && !runner.available && (
        <div className="task-notice">
          {runner.message}
          <button type="button" aria-label="刷新执行器状态" onClick={() => void availability()}>
            <RefreshCw size={12} />
            重新检查
          </button>
        </div>
      )}

      {draft.composeTab !== 'multi' ? (
        <form
          className="task-compose"
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            aria-label="Codex 任务描述"
            maxLength={4000}
            rows={4}
            placeholder="例如：把标题改得更简洁，或新建一套 10 页产品发布汇报文稿（复杂整稿自动匹配 12/20 分钟预算）。"
            readOnly={!canRun}
            disabled={busy}
            value={draft.text}
            onChange={e => change({ text: e.target.value })}
          />
          <label className="task-scope-label">
            修改范围
            <select
              aria-label="Codex 任务范围"
              disabled={!canRun || busy}
              value={draft.mode}
              onChange={e =>
                change({
                  mode: e.target.value as Mode,
                  ...(e.target.value !== 'objects' ? { restructure: false } : {}),
                })
              }
            >
              <option value="current">当前页面</option>
              <option value="objects">所选对象（{selected.length}）</option>
              <option value="pages">指定页面</option>
              <option value="deck">整份文稿</option>
            </select>
          </label>
          {draft.mode === 'objects' && (
            <div className="task-objects-scope-box">
              <p className="task-help">
                {draft.restructure
                  ? '选区内重构：仅在当前选区固定边界内受控增删、替换或重排对象，不影响外部对象与连接，完成后须人工审核合入（可一键撤销）。'
                  : '默认仅修改所选对象的内容、样式、位置或数据，可读取所在页作为上下文。'}
                {!selected.length ? ' 请先在画布中选择对象。' : ''}
              </p>
              <label
                className="task-continue-confirm"
                title={restructureEligibility.reason ?? '允许在创建任务时的选区边界框内受控增删与重排对象'}
              >
                <input
                  type="checkbox"
                  data-testid="taskpanel-restructure-checkbox"
                  disabled={!canRun || busy || !restructureEligibility.allowed}
                  checked={Boolean(draft.restructure && restructureEligibility.allowed)}
                  onChange={e => change({ restructure: e.target.checked })}
                />
                <span>允许选区内重构（受限于当前选区边界，需审核合入）</span>
              </label>
              {selected.length > 0 && !restructureEligibility.allowed && restructureEligibility.reason && (
                <p className="task-help">{restructureEligibility.reason}</p>
              )}
            </div>
          )}
          {draft.mode === 'pages' && (
            <div className="task-pages">
              {deck.slides.map((s, i) => (
                <label key={s.id}>
                  <input
                    type="checkbox"
                    aria-label={`任务选择第 ${i + 1} 页`}
                    disabled={!canRun || busy}
                    checked={draft.pages.includes(s.id)}
                    onChange={e =>
                      change({
                        pages: e.target.checked ? [...draft.pages, s.id] : draft.pages.filter(id => id !== s.id),
                      })
                    }
                  />
                  {i + 1} · {s.name}
                </label>
              ))}
              {draft.pages.some(id => !deck.slides.some(s => s.id === id)) && (
                <div className="task-notice">
                  原选定页面已删除。
                  <button type="button" disabled={busy} onClick={() => change({ pages: [slideId] })}>
                    重新选择当前页
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="task-budget-row" role="group" aria-label="视觉设计模式">
            <span>设计模式</span>
            <div className="task-budget-pills">
              {(['quick', 'fine', 'studio'] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={activeDesignMode === m}
                  disabled={!canRun || busy || (draft.mode === 'objects' && m !== 'quick')}
                  className={activeDesignMode === m ? 'selected' : ''}
                  onClick={() => change({ designMode: m, budgetCustom: false, budgetMinutes: undefined })}
                >
                  {designModeLabels[m]}
                </button>
              ))}
            </div>
          </div>
          <p className="task-budget-hint">
            <span>
              {draft.mode === 'objects'
                ? '所选对象局部修改保持快速模式（5/12/20 分钟）'
                : activeDesignMode === 'studio'
                  ? '专业工作室：艺术指导/内容/插画/图表/审查五阶段 ＋ 关键页多方案渲染对比'
                  : activeDesignMode === 'fine'
                    ? '精细逐页：整稿构思 → 逐页绘制 → 看图八维审查 → 返工 → 缩略图总览'
                    : '快速模式：适合批量草拟或单处快速微调修复'}
            </span>
          </p>

          <div className="task-budget-row" role="group" aria-label="执行预算">
            <span>执行预算</span>
            <div className="task-budget-pills">
              {composeBudgetOptions.map(minutes => (
                <button
                  key={minutes}
                  type="button"
                  aria-pressed={budgetState.budgetMinutes === minutes}
                  disabled={!canRun || busy}
                  className={budgetState.budgetMinutes === minutes ? 'selected' : ''}
                  onClick={() => change({ budgetMinutes: minutes, budgetCustom: true })}
                >
                  {minutes} 分钟
                </button>
              ))}
            </div>
          </div>
          {budgetState.isAutoUpgraded && (
            <p className="task-budget-hint">
              <span>已按 {designModeLabels[activeDesignMode]} 复杂度匹配 {budgetState.budgetMinutes} 分钟预算</span>
            </p>
          )}
          {draft.budgetCustom && draft.budgetMinutes !== budgetState.recommended && (
            <p className="task-budget-hint">
              <span>已手动指定 {draft.budgetMinutes} 分钟（推荐 {budgetState.recommended} 分钟）</span>
              <button type="button" onClick={() => change({ budgetCustom: false, budgetMinutes: undefined })}>
                恢复推荐
              </button>
            </p>
          )}

          {draft.mode !== 'objects' && (
            <div className="task-visual-extras">
              <button
                type="button"
                className="task-visual-extras-toggle"
                disabled={!canRun || busy}
                onClick={() => void openStyleAndReferenceContext()}
              >
                <Sparkles size={11} />{' '}
                {styleContextOpen
                  ? '收起风格偏好、参考稿与设计方法库'
                  : `按需引用个人风格、参考稿与设计方法库${
                      (activeDesignMode !== 'quick'
                        ? (draft.citedExperienceIds?.length ?? 0) + (draft.referenceDeckId ? 1 : 0)
                        : 0) +
                        activeDesignMethods.length >
                      0
                        ? '（已选）'
                        : '（可选）'
                    }`}
              </button>
              {!styleContextOpen && activeDesignMethods.length > 0 && (
                <div className="design-method-active-bar" role="status">
                  <span>
                    已选设计方法：{activeDesignMethods.map(m => `《${m.name}》`).join('、')}（仅辅助版式，不覆盖直接要求）
                  </span>
                  <div className="design-method-active-actions">
                    <button
                      type="button"
                      disabled={!canRun || busy || Boolean(draft.submission)}
                      onClick={() => change({ selectedDesignMethodIds: [] })}
                    >
                      取消选择
                    </button>
                    <button
                      type="button"
                      disabled={!canRun || busy || Boolean(draft.submission)}
                      onClick={() => change({ designMethodsDisabled: true })}
                    >
                      禁用
                    </button>
                  </div>
                </div>
              )}
              {styleContextOpen && (
                <div className="task-visual-extras-body">
                  {activeDesignMode !== 'quick' && (
                    <div>
                      <span className="tiny-label">按需引用已有个人风格偏好：</span>
                      {personalPrefs.length === 0 ? (
                        <p className="task-help">暂无已保存的个人偏好，可在下方“技能与经验”提交改稿反馈沉淀风格。</p>
                      ) : (
                        <div className="task-slide-chips">
                          {personalPrefs.map(pref => {
                            const checked = (draft.citedExperienceIds ?? []).includes(pref.id);
                            return (
                              <label key={pref.id} className={`task-chip ${checked ? 'checked' : ''}`}>
                                <input
                                  type="checkbox"
                                  disabled={!canRun || busy || Boolean(draft.submission)}
                                  checked={checked}
                                  onChange={e => {
                                    const prev = draft.citedExperienceIds ?? [];
                                    change({
                                      citedExperienceIds: e.target.checked
                                        ? [...prev, pref.id]
                                        : prev.filter(id => id !== pref.id),
                                    });
                                  }}
                                />
                                {pref.summary.slice(0, 34)}
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  <div>
                    <label className="task-scope-label">
                      参考稿版式特征提取（仅提取安全边距/字号比/留白节奏，授权范围内不跨账号）
                      <select
                        aria-label="选择参考文稿提取版式特征"
                        disabled={refBusy || busy || Boolean(draft.submission)}
                        value={draft.referenceDeckId ?? ''}
                        onChange={e => void inspectReferenceDeck(e.target.value)}
                      >
                        <option value="">不指定参考文稿</option>
                        {accessibleDecks.map(d => (
                          <option key={d.id} value={d.id}>
                            {d.title}（{d.slide_count} 页）
                          </option>
                        ))}
                      </select>
                    </label>
                    {refError && <p className="task-error">{refError}</p>}
                    {refProfile && (
                      <ul className="task-continue-items">
                        {refProfile.explanations.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <DesignMethodLibrary
                    methods={designMethods}
                    selectedIds={selectedMethodIds}
                    libraryDisabled={Boolean(draft.designMethodsDisabled)}
                    refProfile={refProfile}
                    selectionLocked={!canRun || busy || Boolean(draft.submission)}
                    canRun={canRun}
                    busy={busy}
                    onCreateMethod={handleCreateDesignMethod}
                    onReviseMethod={handleReviseDesignMethod}
                    onRemoveMethod={handleRemoveDesignMethod}
                    onChangeSelection={nextIds => change({ selectedDesignMethodIds: nextIds })}
                    onToggleLibraryDisabled={disabled => change({ designMethodsDisabled: disabled })}
                  />
                </div>
              )}
            </div>
          )}

          {draft.mode !== 'deck' && (
            <label className="task-parallel-opt">
              <input
                type="checkbox"
                disabled={!canRun || busy}
                checked={Boolean(draft.parallel)}
                onChange={e => change({ parallel: e.target.checked })}
              />
              <span>允许与互不重叠的授权页面任务并行（最多 {maxParallelPageTasks} 个）</span>
            </label>
          )}

          {draft.submission && (
            <p className="task-help">
              提交范围已固定，网络重试不会创建重复任务。
              <button type="button" disabled={busy} onClick={() => change({})}>
                重新选择范围
              </button>
            </p>
          )}
          {error && (
            <div className="task-error" role="alert">
              {error}
            </div>
          )}
          <div className="task-submit">
            <span>预算 {budgetState.budgetMinutes} 分钟 · Ctrl＋Enter</span>
            {draft.text && (
              <button type="button" disabled={busy} onClick={() => change({ text: '', budgetCustom: false, budgetMinutes: undefined })}>
                清空
              </button>
            )}
            <button
              type="submit"
              disabled={!canRun || !runner?.available || busy || !draft.text.trim() || (!scopeValid && !draft.submission)}
            >
              <Play size={13} />
              {busy ? '正在提交…' : draft.submission ? '重试提交' : '开始任务'}
            </button>
          </div>
        </form>
      ) : (
        <form
          className="task-compose task-multi-compose"
          onSubmit={e => {
            e.preventDefault();
            void submitMultiPlan();
          }}
        >
          <div className="task-multi-toolbar">
            <span className="tiny-label">独立凭证 · 互不重叠页并行 · 依赖基于已审结果</span>
            <button
              type="button"
              disabled={!canRun || busy}
              onClick={() => changeMultiPlan(createDefaultMultiPlan(deck))}
            >
              按页面重置分工
            </button>
          </div>

          <label className="task-scope-label">
            审阅策略
            <select
              aria-label="多 Agent 审阅策略"
              disabled={!canRun || busy}
              value={multiPlan.reviewPolicy}
              onChange={e => changeMultiPlan({ reviewPolicy: e.target.value as ReviewPolicy })}
            >
              <option value="unified">统一审阅（同阶段全部完成后集中批准合入）</option>
              <option value="per_task">逐项审阅（各页提案可分别批准合入）</option>
            </select>
          </label>

          <div className="task-style-box">
            <span className="tiny-label">共享风格规范（同步注入所有分工 Agent）</span>
            <div className="task-style-presets">
              {sharedStylePresets.map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={!canRun || busy}
                  onClick={() => changeMultiPlan({ sharedStyle: preset.value })}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              aria-label="共享风格规范"
              maxLength={1000}
              disabled={!canRun || busy}
              placeholder="输入全组统一的色调、字号层级、语气与排版规范…"
              value={multiPlan.sharedStyle}
              onChange={e => changeMultiPlan({ sharedStyle: e.target.value })}
            />
          </div>

          <div className="task-budget-row">
            <span>批次默认预算</span>
            <div className="task-budget-pills">
              {budgetOptions.map(minutes => (
                <button
                  key={minutes}
                  type="button"
                  disabled={!canRun || busy}
                  className={multiPlan.budgetMinutes === minutes ? 'selected' : ''}
                  onClick={() => changeMultiPlan({ budgetMinutes: minutes })}
                >
                  {minutes} 分钟
                </button>
              ))}
            </div>
          </div>

          <div className="task-division-list">
            {multiPlan.items.map((item, idx) => (
              <div className="task-division-item" key={item.id}>
                <div className="task-division-header">
                  <strong>Agent #{idx + 1}</strong>
                  <select
                    aria-label={`分工角色 ${idx + 1}`}
                    disabled={!canRun || busy}
                    value={item.role}
                    onChange={e => {
                      const nextRole = e.target.value as TaskRole;
                      const shouldReplacePrompt =
                        !item.prompt.trim() || item.prompt === defaultRoleInstruction(item.role);
                      updateDivisionItem(idx, {
                        role: nextRole,
                        ...(shouldReplacePrompt ? { prompt: defaultRoleInstruction(nextRole) } : {}),
                      });
                    }}
                  >
                    <option value="content">内容撰写</option>
                    <option value="design">视觉设计</option>
                    <option value="data">数据图表</option>
                    <option value="general">综合编辑</option>
                  </select>
                  {multiPlan.items.length > 1 && (
                    <button
                      type="button"
                      disabled={!canRun || busy}
                      onClick={() => {
                        const nextItems = multiPlan.items
                          .filter((_, i) => i !== idx)
                          .map((entry, newIndex) => ({
                            ...entry,
                            dependsOnIndices: entry.dependsOnIndices
                              .filter(d => d !== idx)
                              .map(d => (d > idx ? d - 1 : d))
                              .filter(d => d < newIndex),
                          }));
                        changeMultiPlan({ items: nextItems });
                      }}
                    >
                      移除
                    </button>
                  )}
                </div>

                <div className="task-slide-chips" aria-label={`Agent ${idx + 1} 授权页面`}>
                  {deck.slides.map((s, sIdx) => {
                    const checked = item.slideIds.includes(s.id);
                    return (
                      <label key={s.id} className={`task-chip ${checked ? 'checked' : ''}`}>
                        <input
                          type="checkbox"
                          disabled={!canRun || busy}
                          checked={checked}
                          onChange={e =>
                            updateDivisionItem(idx, {
                              slideIds: e.target.checked
                                ? [...item.slideIds, s.id]
                                : item.slideIds.filter(id => id !== s.id),
                            })
                          }
                        />
                        第 {sIdx + 1} 页
                      </label>
                    );
                  })}
                </div>

                {idx > 0 && (
                  <div className="task-dep-chips">
                    <span className="tiny-label">依赖已审前置：</span>
                    {multiPlan.items.slice(0, idx).map((prev, pIdx) => {
                      const checked = item.dependsOnIndices.includes(pIdx);
                      return (
                        <label key={prev.id} className={`task-chip ${checked ? 'checked' : ''}`}>
                          <input
                            type="checkbox"
                            disabled={!canRun || busy}
                            checked={checked}
                            onChange={e =>
                              updateDivisionItem(idx, {
                                dependsOnIndices: e.target.checked
                                  ? [...item.dependsOnIndices, pIdx]
                                  : item.dependsOnIndices.filter(d => d !== pIdx),
                              })
                            }
                          />
                          #{pIdx + 1} {taskRoleLabels[prev.role]}
                        </label>
                      );
                    })}
                  </div>
                )}

                <textarea
                  aria-label={`Agent ${idx + 1} 任务要求`}
                  rows={2}
                  maxLength={4000}
                  disabled={!canRun || busy}
                  placeholder="输入该分工的具体页面任务要求…"
                  value={item.prompt}
                  onChange={e => updateDivisionItem(idx, { prompt: e.target.value })}
                />
              </div>
            ))}
          </div>

          {multiPlan.items.length < 6 && (
            <button
              type="button"
              className="copy-prompt secondary"
              style={{ minHeight: '28px', padding: '4px 8px' }}
              disabled={!canRun || busy}
              onClick={() => {
                const used = new Set(multiPlan.items.flatMap(i => i.slideIds));
                const unusedSlide = deck.slides.find(s => !used.has(s.id)) ?? deck.slides[0];
                const roles: TaskRole[] = ['content', 'design', 'data'];
                const nextRole = roles[multiPlan.items.length % roles.length];
                changeMultiPlan({
                  items: [
                    ...multiPlan.items,
                    {
                      id: uid('slot'),
                      role: nextRole,
                      slideIds: unusedSlide ? [unusedSlide.id] : [],
                      prompt: defaultRoleInstruction(nextRole),
                      dependsOnIndices: [],
                    },
                  ],
                });
              }}
            >
              <Plus size={12} /> 添加分工 Agent（{multiPlan.items.length}/6）
            </button>
          )}

          <div className="task-badge-row">
            {planAnalysis.overlappingPairs.length === 0 ? (
              <span className="task-pill ok">页面互不重叠 · 首批可 {planAnalysis.estimatedParallelism} 路并行</span>
            ) : (
              <span className="task-pill warn">
                检测到 {planAnalysis.overlappingPairs.length} 组同页重叠，重叠任务将自动按顺序排队
              </span>
            )}
          </div>

          {error && (
            <div className="task-error" role="alert">
              {error}
            </div>
          )}

          <div className="task-submit">
            <span>每项预算 {multiPlan.budgetMinutes} 分钟 · 独立授权凭证</span>
            <button
              type="submit"
              disabled={!canRun || !runner?.available || busy || !planAnalysis.valid}
            >
              <Play size={13} />
              {busy ? '正在派发…' : `启动 ${multiPlan.items.length} 项分工`}
            </button>
          </div>
        </form>
      )}

      {tasks.length > 0 && (
        <div className="task-list">
          <div className="section-title">
            <span>任务记录</span>
            {tasks.length > 1 && (
              <button type="button" onClick={() => setShowAll(v => !v)}>
                {showAll ? '收起' : `查看最近 ${tasks.length} 项`}
              </button>
            )}
          </div>
          {visibleEntries.map(entry =>
            entry.kind === 'group' ? renderGroupCard(entry.group) : renderTaskCard(entry.task),
          )}
        </div>
      )}
    </section>
  );
}
