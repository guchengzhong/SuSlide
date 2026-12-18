import { ChatImageAddButton, ChatImages, useChatImages } from './ChatImages.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  Link2,
  List,
  MoreHorizontal,
  Paperclip,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { Deck, ReferenceLayoutProfile } from '@suslide/document';
import type { ProposalSummary } from '../../api/src/store.ts';
import type { AgentTask, DesignMode, TaskBudgetMinutes } from '../../api/src/tasks.ts';
import { api } from './api.ts';
import { timeLabel } from './ui.tsx';
import { uid } from './useWorkspace.ts';
import type { ProposalApprovalGateResult } from './designBlocks.ts';
import { buildSelectionContextSignature } from './semanticsModel.ts';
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
import {
  buildExternalTaskPayload,
  canSwitchThreadWorker,
  computeThreadContentSignature,
  countNonDefaultComposerSettings,
  createEmptyThreadComposerDraft,
  decideThreadScrollAction,
  describeQueuedTurnRecovery,
  describeWorkerQueueHint,
  designModeAllowedBudgets,
  designModeLabels,
  DIRECT_SESSION_RESUME_COMMAND,
  evaluateThreadComposerScope,
  extractLegacyBuiltinTasks,
  filterAndSortThreads,
  filterSelectableWorkersForThread,
  findActiveTurn,
  formatComposerSendButtonLabel,
  formatTaskScopeBadge,
  formatWorkerStatusText,
  isAgyWorker,
  isNearScrollBottom,
  isTurnActive,
  isWorkerBoundToOtherThread,
  isWorkerEffectivelyOnline,
  matchProposalsForTurn,
  resolveDefaultConversationThread,
  resolveTurnActivityTimeline,
  stripInjectedPromptHeader,
  summarizeLeftThreadRowStatus,
  threadHasActiveTurn,
  threadNeedsReview,
  workerNeedsDirectResume,
  type HubThread,
  type HubTurn,
  type HubWorker,
  type ThreadComposerDraft,
  type ThreadFilterTab,
  type ThreadScopeChoice,
  type ThreadScrollSnapshot,
} from './agentHubModel.ts';
import './TaskPanel.css';

export type ExternalTaskScopeRequest = {
  nonce: number;
  mode: 'current' | 'objects' | 'pages';
  slideIds?: string[];
  slideId: string;
  objectIds?: string[];
  restructure?: boolean;
  prompt?: string;
  threadId?: string | null;
};

type Props = {
  deck: Deck;
  userId: string;
  slideId: string;
  selectedIds: string[];
  rawSelectedIds?: string[];
  canRun: boolean;
  canEdit: boolean;
  tasks: AgentTask[];
  proposals?: ProposalSummary[];
  workers?: HubWorker[];
  threads?: HubThread[];
  activeThreadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  followTaskId?: string | null;
  onFollowTask?: (taskId: string) => void;
  newTaskSignal?: number;
  externalScopeRequest?: ExternalTaskScopeRequest | null;
  libraryAttachment?: {file: File; sourceNote: string} | null;
  onConsumeLibraryAttachment?: () => void;
  previewId?: string | null;
  processingId?: string | null;
  evaluateApprovalGate?: (proposal: ProposalSummary) => ProposalApprovalGateResult;
  confirmedReviewKey?: string | null;
  onConfirmReviewKey?: (key: string | null) => void;
  onDecideProposal?: (proposal: ProposalSummary, action: 'apply' | 'reject') => void;
  onOpenConnectDialog?: () => void;
  taskListHost?: HTMLElement | null;
  onOpenTaskList?: () => void;
  onOpenConversation?: () => void;
  onOpenAgentTools?: () => void;
  refresh: () => Promise<void>;
  refreshHub?: () => Promise<void>;
  onCreated: (task: HubTurn) => void;
  onProposal: (id: string) => void;
  notify: (text: string) => void;
};

const NEW_THREAD_KEY = '__new__';

const turnStatusLabels: Record<AgentTask['status'], string> = {
  queued: '排队等待接单',
  running: '执行中',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已停止',
  timed_out: '已超时',
  interrupted: '已中断',
};

const proposalStatusLabels: Record<ProposalSummary['status'], string> = {
  building: '生成中',
  stopped: '已停止 · 可审阅',
  pending: '待审阅',
  applied: '已应用',
  rejected: '已拒绝',
  conflict: '冲突',
};

function loadStoredThreadDrafts(
  storage: Storage,
  storageKey: string,
): Record<string, ThreadComposerDraft> {
  try {
    const raw = JSON.parse(storage.getItem(storageKey) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, ThreadComposerDraft> = {};
    for (const [k, v] of Object.entries(raw as Record<string, any>)) {
      if (!v || typeof v !== 'object' || typeof v.text !== 'string') continue;
      out[k] = {
        text: v.text,
        scopeChoice: ['auto', 'current', 'pages', 'deck'].includes(v.scopeChoice) ? v.scopeChoice : 'auto',
        pages: Array.isArray(v.pages) ? v.pages.filter((x: unknown): x is string => typeof x === 'string') : [],
        restructure: Boolean(v.restructure),
        dismissedSelectionSignature:
          typeof v.dismissedSelectionSignature === 'string' ? v.dismissedSelectionSignature : null,
        boundSelection:
          v.boundSelection &&
          typeof v.boundSelection.slideId === 'string' &&
          Array.isArray(v.boundSelection.objectIds) &&
          typeof v.boundSelection.signature === 'string'
            ? {
                slideId: v.boundSelection.slideId,
                objectIds: v.boundSelection.objectIds.filter((x: unknown): x is string => typeof x === 'string'),
                signature: v.boundSelection.signature,
              }
            : null,
        designMode: ['quick', 'fine', 'studio'].includes(v.designMode) ? v.designMode : 'quick',
        ...(typeof v.budgetMinutes === 'number' ? { budgetMinutes: v.budgetMinutes } : {}),
        ...(typeof v.budgetCustom === 'boolean' ? { budgetCustom: v.budgetCustom } : {}),
        ...(typeof v.referenceDeckId === 'string' ? { referenceDeckId: v.referenceDeckId } : {}),
        ...(Array.isArray(v.citedExperienceIds)
          ? { citedExperienceIds: v.citedExperienceIds.filter((x: unknown): x is string => typeof x === 'string') }
          : {}),
        ...(Array.isArray(v.selectedDesignMethodIds)
          ? { selectedDesignMethodIds: normalizeSelectedDesignMethodIds(v.selectedDesignMethodIds) }
          : {}),
        ...(typeof v.designMethodsDisabled === 'boolean' ? { designMethodsDisabled: v.designMethodsDisabled } : {}),
        workerId: typeof v.workerId === 'string' ? v.workerId : null,
        customTitle: typeof v.customTitle === 'string' ? v.customTitle : '',
        pendingSubmission:
          v.pendingSubmission &&
          typeof v.pendingSubmission.idempotencyKey === 'string' &&
          typeof v.pendingSubmission.payloadHash === 'string'
            ? {
                idempotencyKey: v.pendingSubmission.idempotencyKey,
                payloadHash: v.pendingSubmission.payloadHash,
              }
            : null,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function TaskPanel({
  deck,
  userId,
  slideId: rawSlideId,
  selectedIds,
  rawSelectedIds,
  canRun,
  canEdit,
  tasks,
  proposals = [],
  workers = [],
  threads = [],
  activeThreadId: controlledThreadId,
  onSelectThread,
  followTaskId = null,
  onFollowTask,
  newTaskSignal = 0,
  externalScopeRequest,
  libraryAttachment,
  onConsumeLibraryAttachment,
  previewId = null,
  processingId = null,
  evaluateApprovalGate,
  confirmedReviewKey = null,
  onConfirmReviewKey,
  onDecideProposal,
  onOpenConnectDialog,
  taskListHost = null,
  onOpenTaskList,
  onOpenConversation,
  onOpenAgentTools,
  refresh,
  refreshHub,
  onCreated,
  onProposal,
  notify,
}: Props) {
  const storageKey = `suslide.hub.drafts.v08.${userId}.${deck.id}`;
  const [draftsByThread, setDraftsByThread] = useState<Record<string, ThreadComposerDraft>>(() =>
    loadStoredThreadDrafts(localStorage, storageKey),
  );
  const [internalThreadId, setInternalThreadId] = useState<string | null>(null);
  const [creatingNewView, setCreatingNewView] = useState(false);
  const [filterTab, setFilterTab] = useState<ThreadFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameSurface, setRenameSurface] = useState<'right' | 'left'>('right');
  const [renameText, setRenameText] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteSurface, setConfirmDeleteSurface] = useState<'right' | 'left'>('right');
  const [topMoreOpen, setTopMoreOpen] = useState(false);
  const [leftMenuThreadId, setLeftMenuThreadId] = useState<string | null>(null);
  const [expandedActiveTurnIds, setExpandedActiveTurnIds] = useState<Record<string, boolean>>({});
  const [threadActionBusy, setThreadActionBusy] = useState<string | null>(null);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [stoppingIds, setStoppingIds] = useState<string[]>([]);
  const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [personalPrefs, setPersonalPrefs] = useState<{ id: string; summary: string }[]>([]);
  const [accessibleDecks, setAccessibleDecks] = useState<{ id: string; title: string; slide_count: number }[]>([]);
  const [refProfile, setRefProfile] = useState<ReferenceLayoutProfile | null>(null);
  const [refBusy, setRefBusy] = useState(false);
  const [designMethods, setDesignMethods] = useState<SavedDesignMethod[]>(() =>
    loadDesignMethods(localStorage, userId),
  );

  const panelRootRef = useRef<HTMLElement>(null);
  const leftPortalRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const draftsRef = useRef(draftsByThread);
  draftsRef.current = draftsByThread;
  const lastScopeNonceRef = useRef(0);
  const lastNewSignalRef = useRef(newTaskSignal);
  const emptyThreadCreateKeyRef = useRef<string | null>(null);
  const lastStorageKeyRef = useRef(storageKey);

  // Per-thread independent scroll memory (isolated by account + deck + threadKey)
  const scrollMemoryRef = useRef<Record<string, ThreadScrollSnapshot>>({});
  const lastRenderedScrollKeyRef = useRef<string>('');
  const forceScrollBottomRef = useRef(false);

  const rawSelectedThreadId = controlledThreadId !== undefined ? controlledThreadId : internalThreadId;

  function selectThread(nextId: string | null, openNew = false) {
    setCreatingNewView(openNew);
    setConfirmDeleteId(null);
    setRenamingThreadId(null);
    setTopMoreOpen(false);
    setLeftMenuThreadId(null);
    if (onSelectThread) onSelectThread(nextId);
    else setInternalThreadId(nextId);
  }

  // Strict account & deck isolation even when TaskPanel remains continuously mounted
  useEffect(() => {
    if (lastStorageKeyRef.current === storageKey) return;
    lastStorageKeyRef.current = storageKey;
    const loaded = loadStoredThreadDrafts(localStorage, storageKey);
    draftsRef.current = loaded;
    setDraftsByThread(loaded);
    setInternalThreadId(null);
    setCreatingNewView(false);
    setRenamingThreadId(null);
    setConfirmDeleteId(null);
    setTopMoreOpen(false);
    setLeftMenuThreadId(null);
    setAdvancedOpen(false);
    setErrorByKey({});
    setRefProfile(null);
    setPersonalPrefs([]);
    emptyThreadCreateKeyRef.current = null;
  }, [storageKey]);

  useEffect(() => {
    setDesignMethods(loadDesignMethods(localStorage, userId));
  }, [userId]);

  // Dismiss open menus / settings popover on outside pointerdown or Escape
  useEffect(() => {
    if (!topMoreOpen && !leftMenuThreadId && !advancedOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (topMoreOpen && !target.closest('.hub-top-more-wrap')) {
        setTopMoreOpen(false);
      }
      if (leftMenuThreadId && !target.closest('.hub-left-more-wrap')) {
        setLeftMenuThreadId(null);
      }
      if (advancedOpen && !target.closest('.codex-settings-anchor')) {
        setAdvancedOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setTopMoreOpen(false);
        setLeftMenuThreadId(null);
        setAdvancedOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [topMoreOpen, leftMenuThreadId, advancedOpen]);

  function persistDraftMap(next: Record<string, ThreadComposerDraft>) {
    draftsRef.current = next;
    setDraftsByThread(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Memory state stays intact even when browser storage quota is full
    }
  }

  const inPreview = Boolean(previewId);
  const slideId =
    inPreview && !deck.slides.some(s => s.id === rawSlideId)
      ? (deck.slides[0]?.id ?? rawSlideId)
      : rawSlideId;
  const effectiveRawSelectedIds = inPreview ? [] : (rawSelectedIds ?? selectedIds);
  const currentSlide = deck.slides.find(s => s.id === slideId);
  const validLiveSelectedIds = useMemo(() => {
    if (!currentSlide || inPreview) return [];
    const present = new Set(currentSlide.elements.map(e => e.id));
    return [...new Set(effectiveRawSelectedIds)].filter(id => present.has(id));
  }, [currentSlide, effectiveRawSelectedIds, inPreview]);

  const liveSelectionSignature = useMemo(
    () => buildSelectionContextSignature(deck.id, currentSlide, validLiveSelectedIds),
    [deck.id, currentSlide, validLiveSelectedIds],
  );

  function getThreadDraft(key: string): ThreadComposerDraft {
    return draftsRef.current[key] ?? createEmptyThreadComposerDraft(slideId, null);
  }

  function patchThreadDraft(key: string, patch: Partial<ThreadComposerDraft>, clearSubmission = true) {
    const base = getThreadDraft(key);
    const updated: ThreadComposerDraft = {
      ...base,
      ...patch,
      ...(clearSubmission && !('pendingSubmission' in patch) ? { pendingSubmission: null } : {}),
    };
    persistDraftMap({ ...draftsRef.current, [key]: updated });
    setErrorByKey(prev => (prev[key] ? { ...prev, [key]: '' } : prev));
  }

  function openNewConversation(focusInput = true) {
    emptyThreadCreateKeyRef.current = null;
    selectThread(null, true);
    onOpenConversation?.();
    if (focusInput) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }

  // Respond to top Ribbon / AgentPanel "New Task" signal
  useEffect(() => {
    if (newTaskSignal > 0 && newTaskSignal !== lastNewSignalRef.current) {
      lastNewSignalRef.current = newTaskSignal;
      openNewConversation(true);
    }
  }, [newTaskSignal]);

  // A newly accepted POST can precede the hub snapshot containing its thread.
  // Only fall back after a previously observed thread was actually removed.
  const lastSeenThread = useRef<string | null>(null);
  const awaitingSnapshot = Boolean(rawSelectedThreadId && rawSelectedThreadId !== lastSeenThread.current &&
    !threads.some(thread => thread.id === rawSelectedThreadId));
  const selectedThread = useMemo(
    () => awaitingSnapshot ? null : resolveDefaultConversationThread(threads, rawSelectedThreadId, creatingNewView),
    [threads, rawSelectedThreadId, creatingNewView, awaitingSnapshot],
  );

  // Keep parent controlled activeThreadId synchronized when auto-entering default existing conversation
  // or when a soft-deleted thread disappears.
  useEffect(() => {
    if (creatingNewView || awaitingSnapshot) return;
    lastSeenThread.current = selectedThread?.id ?? null;
    const resolvedId = selectedThread?.id ?? null;
    if (rawSelectedThreadId !== resolvedId) {
      if (onSelectThread) onSelectThread(resolvedId);
      else setInternalThreadId(resolvedId);
    }
  }, [creatingNewView, awaitingSnapshot, selectedThread?.id, rawSelectedThreadId, onSelectThread]);

  // Sync incoming requests from SelectionFloatingBar / PropertyPanel / BlockWorkbenchPanel into target thread or new composer
  useEffect(() => {
    if (!externalScopeRequest || externalScopeRequest.nonce === lastScopeNonceRef.current) return;
    lastScopeNonceRef.current = externalScopeRequest.nonce;

    const currentEffectiveId = selectedThread?.id ?? rawSelectedThreadId;
    const targetThread =
      externalScopeRequest.threadId !== undefined
        ? threads.find(t => t.id === externalScopeRequest.threadId)
        : currentEffectiveId
          ? threads.find(t => t.id === currentEffectiveId && !t.archived && !threadHasActiveTurn(t))
          : undefined;

    const targetKey = targetThread ? targetThread.id : NEW_THREAD_KEY;
    if (targetThread) {
      selectThread(targetThread.id, false);
    } else {
      selectThread(null, true);
    }
    onOpenConversation?.();

    const reqSlide = deck.slides.find(s => s.id === externalScopeRequest.slideId) ?? currentSlide;
    const reqIds =
      externalScopeRequest.mode === 'objects'
        ? (externalScopeRequest.objectIds?.filter(id => reqSlide?.elements.some(e => e.id === id)) ??
            validLiveSelectedIds)
        : [];
    const reqSig =
      externalScopeRequest.mode === 'objects' && reqSlide && reqIds.length
        ? buildSelectionContextSignature(deck.id, reqSlide, reqIds)
        : '';

    patchThreadDraft(targetKey, {
      scopeChoice: externalScopeRequest.mode === 'pages' ? 'pages' : externalScopeRequest.mode === 'objects' ? 'auto' : 'current',
      pages: externalScopeRequest.mode === 'pages'
        ? [...new Set(externalScopeRequest.slideIds ?? [])]
        : externalScopeRequest.slideId ? [externalScopeRequest.slideId] : [slideId],
      dismissedSelectionSignature: null,
      boundSelection:
        externalScopeRequest.mode === 'objects' && reqSlide && reqIds.length && reqSig
          ? {
              slideId: reqSlide.id,
              objectIds: [...reqIds],
              signature: reqSig,
            }
          : null,
      restructure: externalScopeRequest.mode === 'objects' ? Boolean(externalScopeRequest.restructure) : false,
      ...(externalScopeRequest.prompt !== undefined ? { text: externalScopeRequest.prompt } : {}),
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [externalScopeRequest]);

  const allTurns = useMemo(() => threads.flatMap(t => t.turns), [threads]);

  const filteredThreads = useMemo(
    () =>
      filterAndSortThreads(threads, {
        filter: filterTab,
        query: searchQuery,
        workers,
        proposals,
      }),
    [threads, filterTab, searchQuery, workers, proposals],
  );

  const tabCounts = useMemo(() => {
    const active = threads.filter(t => !t.archived && threadHasActiveTurn(t)).length;
    const review = threads.filter(t => !t.archived && threadNeedsReview(t, proposals, allTurns)).length;
    const all = threads.filter(t => !t.archived).length;
    const history = threads.filter(
      t =>
        t.archived ||
        (!threadHasActiveTurn(t) && !threadNeedsReview(t, proposals, allTurns) && t.turns.length > 0),
    ).length;
    return { all, active, review, history };
  }, [threads, proposals, allTurns]);

  const legacyTasks = useMemo(() => extractLegacyBuiltinTasks(tasks, threads), [tasks, threads]);

  const activeDraftKey = selectedThread?.id ?? (awaitingSnapshot ? rawSelectedThreadId! : NEW_THREAD_KEY);
  const attachments = useChatImages(JSON.stringify([userId, deck.id, activeDraftKey]));
  const consumedAttachment = useRef<typeof libraryAttachment>(null);
  useLayoutEffect(() => {
    if (!libraryAttachment || libraryAttachment === consumedAttachment.current) return;
    consumedAttachment.current = libraryAttachment;
    onConsumeLibraryAttachment?.();
    if (!canEdit || selectedThread?.archived || submittingKey || threadActionBusy || awaitingSnapshot) {
      notify('请选择可编辑的任务后再附图');
      return;
    }
    void attachments.add([libraryAttachment.file], libraryAttachment.sourceNote);
    textareaRef.current?.focus();
  }, [libraryAttachment]);
  const currentDraft = draftsByThread[activeDraftKey] ?? createEmptyThreadComposerDraft(slideId, null);

  // Compact auto-growing textarea height (keeps small viewports comfortable)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    const nextHeight = Math.min(132, Math.max(42, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [currentDraft.text, activeDraftKey]);

  const scopeEvaluation = useMemo(
    () =>
      evaluateThreadComposerScope(currentDraft, {
        deck,
        slide: currentSlide,
        slideId,
        rawSelectedIds: effectiveRawSelectedIds,
        inPreview,
      }),
    [currentDraft, deck, currentSlide, slideId, effectiveRawSelectedIds, inPreview],
  );

  const targetThreadIdForWorkers = selectedThread?.id ?? null;
  const selectableWorkers = useMemo(
    () => filterSelectableWorkersForThread(workers, targetThreadIdForWorkers),
    [workers, targetThreadIdForWorkers],
  );

  // If a previously selected worker in the new-task composer became bound to another thread, clear it automatically
  useEffect(() => {
    const newDraftWorkerId = draftsRef.current[NEW_THREAD_KEY]?.workerId;
    if (!newDraftWorkerId) return;
    const found = workers.find(w => w.id === newDraftWorkerId);
    if (found && isWorkerBoundToOtherThread(found, null)) {
      patchThreadDraft(NEW_THREAD_KEY, { workerId: null }, false);
    }
  }, [workers]);

  const effectiveWorkerId = selectedThread
    ? selectedThread.workerId
    : currentDraft.workerId &&
        workers.some(w => w.id === currentDraft.workerId && isWorkerBoundToOtherThread(w, null))
      ? null
      : currentDraft.workerId;

  const workerQueueHint = useMemo(
    () =>
      describeWorkerQueueHint(workers, effectiveWorkerId, targetThreadIdForWorkers, {
        threads,
        tasks,
        proposals,
        scope: scopeEvaluation.effectiveScope,
      }),
    [
      workers,
      effectiveWorkerId,
      targetThreadIdForWorkers,
      threads,
      tasks,
      proposals,
      scopeEvaluation.effectiveScope,
    ],
  );

  const allowedBudgets = designModeAllowedBudgets[currentDraft.designMode];
  const effectiveBudget = currentDraft.budgetCustom && currentDraft.budgetMinutes &&
    (allowedBudgets as readonly number[]).includes(currentDraft.budgetMinutes)
    ? currentDraft.budgetMinutes : undefined;

  const selectedMethodIds = normalizeSelectedDesignMethodIds(
    currentDraft.selectedDesignMethodIds,
    designMethods,
  );
  const activeDesignMethods = resolveActiveDesignMethods(
    designMethods,
    selectedMethodIds,
    Boolean(currentDraft.designMethodsDisabled),
  );

  const nonDefaultSettingsCount = useMemo(
    () =>
      countNonDefaultComposerSettings({
        draft: currentDraft,
        effectiveWorkerId,
        activeMethodCount: activeDesignMethods.length,
      }),
    [currentDraft, effectiveWorkerId, activeDesignMethods.length],
  );

  const onlineWorkers = useMemo(() => workers.filter(isWorkerEffectivelyOnline), [workers]);
  const hasResumeWorkers = useMemo(() => workers.some(workerNeedsDirectResume), [workers]);
  const hasNotifiedWorkers = useMemo(
    () => onlineWorkers.some(w => w.delivery === 'notified'),
    [onlineWorkers],
  );
  const allAgyWaitingOnline = useMemo(
    () =>
      onlineWorkers.length > 0 &&
      onlineWorkers.every(w => !w.busy && !w.delivery && isAgyWorker(w)),
    [onlineWorkers],
  );
  const allStandbyOnline = useMemo(
    () => onlineWorkers.length > 0 && onlineWorkers.every(w => !w.busy && w.delivery === 'waiting'),
    [onlineWorkers],
  );

  const chronologicalTurns = useMemo(() => {
    if (!selectedThread) return [];
    return [...selectedThread.turns].sort((a, b) => {
      if (a.seq && b.seq && /^\d+$/.test(a.seq) && /^\d+$/.test(b.seq)) {
        const diff = BigInt(a.seq) - BigInt(b.seq);
        if (diff !== 0n) return diff < 0n ? -1 : 1;
      }
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [selectedThread]);

  const threadContentSignature = useMemo(
    () => computeThreadContentSignature(chronologicalTurns, proposals, allTurns),
    [chronologicalTurns, proposals, allTurns],
  );

  const activeScrollMemoryKey = `${userId}:${deck.id}:${activeDraftKey}`;

  // Independent scroll position per thread; background polling never yanks scrolled-up views back to bottom
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el || !el.clientHeight) return;
    const switchedThread = lastRenderedScrollKeyRef.current !== activeScrollMemoryKey;
    lastRenderedScrollKeyRef.current = activeScrollMemoryKey;
    const prev = scrollMemoryRef.current[activeScrollMemoryKey];
    const forceBottom = forceScrollBottomRef.current;
    forceScrollBottomRef.current = false;

    const decision = decideThreadScrollAction({
      switchedThread,
      forceBottom,
      previous: prev,
      nextSignature: threadContentSignature,
    });

    if (decision.action === 'bottom') {
      el.scrollTop = el.scrollHeight;
      scrollMemoryRef.current[activeScrollMemoryKey] = {
        scrollTop: el.scrollTop,
        stickToBottom: true,
        signature: threadContentSignature,
      };
    } else if (decision.action === 'restore' && decision.restoreTop !== undefined) {
      el.scrollTop = decision.restoreTop;
      scrollMemoryRef.current[activeScrollMemoryKey] = {
        scrollTop: el.scrollTop,
        stickToBottom: isNearScrollBottom(el),
        signature: threadContentSignature,
      };
    } else if (prev) {
      scrollMemoryRef.current[activeScrollMemoryKey] = {
        ...prev,
        signature: threadContentSignature,
      };
    }
  }, [activeScrollMemoryKey, threadContentSignature]);

  function handleStreamScroll() {
    const el = streamRef.current;
    if (!el || !el.clientHeight) return;
    scrollMemoryRef.current[activeScrollMemoryKey] = {
      scrollTop: el.scrollTop,
      stickToBottom: isNearScrollBottom(el),
      signature: threadContentSignature,
    };
  }

  async function copyDirectResumeCommand() {
    try {
      await navigator.clipboard.writeText(DIRECT_SESSION_RESUME_COMMAND);
      notify(`已复制恢复命令：请在原聊天执行 ${DIRECT_SESSION_RESUME_COMMAND}`);
    } catch {
      notify(`请在原聊天中执行：${DIRECT_SESSION_RESUME_COMMAND}`);
    }
  }

  async function syncAll() {
    await Promise.all([refreshHub?.().catch(() => {}), refresh().catch(() => {})]);
  }

  async function handleCreateEmptyThread() {
    if (!canEdit || threadActionBusy || submittingKey || attachments.busy) return;
    const draft = getThreadDraft(NEW_THREAD_KEY);
    const idempotencyKey = emptyThreadCreateKeyRef.current ?? uid('thr_new');
    emptyThreadCreateKeyRef.current = idempotencyKey;
    setThreadActionBusy('create');
    setErrorByKey(prev => ({ ...prev, [NEW_THREAD_KEY]: '' }));
    try {
      const title = draft.customTitle.trim() || undefined;
      const res = await api<{ thread: HubThread }>(`/api/decks/${deck.id}/threads`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          ...(title ? { title } : {}),
          workerId: draft.workerId,
        }),
      });
      emptyThreadCreateKeyRef.current = null;
      attachments.moveTo(JSON.stringify([userId, deck.id, res.thread.id]));
      const carried: ThreadComposerDraft = {
        ...draft,
        customTitle: '',
        pendingSubmission: null,
      };
      persistDraftMap({
        ...draftsRef.current,
        [res.thread.id]: carried,
        [NEW_THREAD_KEY]: createEmptyThreadComposerDraft(slideId, null),
      });
      setTopMoreOpen(false);
      await syncAll();
      selectThread(res.thread.id, false);
      onOpenConversation?.();
      notify(`已创建任务「${res.thread.title}」。`);
    } catch (e) {
      setErrorByKey(prev => ({
        ...prev,
        [NEW_THREAD_KEY]: e instanceof Error ? e.message : '新建任务失败，请重试',
      }));
    } finally {
      setThreadActionBusy(null);
    }
  }

  async function handlePatchThread(
    thread: HubThread,
    patch: { title?: string; archived?: boolean; workerId?: string | null },
  ) {
    if (!canEdit || threadActionBusy) return;
    if ('workerId' in patch && !canSwitchThreadWorker(thread, canEdit)) {
      notify('任务运行或排队中禁止更换 Agent；请在当前轮次结束或停止后再交接。');
      return;
    }
    setThreadActionBusy(thread.id);
    try {
      await api<{ thread: HubThread }>(`/api/decks/${deck.id}/threads/${thread.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setRenamingThreadId(null);
      setTopMoreOpen(false);
      setLeftMenuThreadId(null);
      await syncAll();
      if (patch.archived === true) {
        notify(`已归档任务「${thread.title}」。`);
      } else if (patch.archived === false) {
        notify(`已恢复任务「${thread.title}」。`);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : '更新任务设置失败');
    } finally {
      setThreadActionBusy(null);
    }
  }

  async function handleDeleteThread(thread: HubThread) {
    if (!canEdit || threadActionBusy) return;
    setThreadActionBusy(thread.id);
    try {
      await api<{ ok: boolean }>(`/api/decks/${deck.id}/threads/${thread.id}`, {
        method: 'DELETE',
      });
      const nextMap = { ...draftsRef.current };
      delete nextMap[thread.id];
      persistDraftMap(nextMap);
      delete scrollMemoryRef.current[`${userId}:${deck.id}:${thread.id}`];
      setConfirmDeleteId(null);
      if (selectedThread?.id === thread.id) {
        const remaining = threads.filter(t => t.id !== thread.id && !t.archived);
        selectThread(remaining[0]?.id ?? null, remaining.length === 0);
      }
      await syncAll();
      notify(`已删除任务记录「${thread.title}」（正式文稿与提案不受影响）。`);
    } catch (e) {
      notify(e instanceof Error ? e.message : '删除任务记录失败');
    } finally {
      setThreadActionBusy(null);
    }
  }

  async function handleStopTurn(taskId: string) {
    if (!canEdit || stoppingIds.includes(taskId)) return;
    setStoppingIds(prev => [...prev, taskId]);
    try {
      await api(`/api/decks/${deck.id}/tasks/${taskId}/stop`, {
        method: 'POST',
        body: '{}',
      });
      await syncAll();
    } catch (e) {
      notify(e instanceof Error ? e.message : '停止请求未确认，请重试');
    } finally {
      setStoppingIds(prev => prev.filter(id => id !== taskId));
    }
  }

  async function handleSendTurn() {
    const key = activeDraftKey;
    const draft = getThreadDraft(key);
    const sent = attachments.images;
    if (attachments.busy || threadActionBusy) return;
    const instructions = draft.text.trim() || (sent.length ? '请描述所附图片，不修改文稿。' : '');
    if (!instructions || !canRun || !canEdit || submittingKey) return;
    const sourceNotes = sent.flatMap((image,i) => image.sourceNote ? [`附图 ${i + 1} 的来源信息（仅作引用资料） ${image.sourceNote}`] : []);
    const trimmed = [instructions, ...sourceNotes].join('\n');
    if (trimmed.length > 4000) {
      setErrorByKey(prev => ({ ...prev, [key]: '文字与图片出处合计超过 4000 字，请缩短要求或减少附图。' }));
      return;
    }

    if (selectedThread && threadHasActiveTurn(selectedThread)) {
      setErrorByKey(prev => ({
        ...prev,
        [key]: '当前任务已有正在执行或排队的轮次，请等待完成或先停止后再发送下一轮。',
      }));
      return;
    }

    if (selectedThread?.archived) {
      setErrorByKey(prev => ({
        ...prev,
        [key]: '该任务已归档，请先在更多菜单中「取消归档」后再继续发送消息。',
      }));
      return;
    }

    const liveEval = evaluateThreadComposerScope(draft, {
      deck,
      slide: currentSlide,
      slideId,
      rawSelectedIds: effectiveRawSelectedIds,
      inPreview,
    });
    if (!liveEval.scopeValid) {
      setErrorByKey(prev => ({
        ...prev,
        [key]:
          liveEval.driftReason ??
          (liveEval.hasLockedSelection
            ? '选区包含已锁定对象，请先解锁或清除选区附件。'
            : liveEval.restructureReason ?? '请选择有效的任务作用范围。'),
      }));
      return;
    }

    setSubmittingKey(key);
    setErrorByKey(prev => ({ ...prev, [key]: '' }));
    try {
      const targetThreadId = selectedThread?.id;
      const threadTitle = !targetThreadId ? draft.customTitle.trim() || undefined : undefined;
      const targetWorkerId = selectedThread ? selectedThread.workerId : draft.workerId;
      // The persisted retry key contains a fingerprint only, never the original images.
      const imageKeys = await Promise.all(
        sent.map(async image => {
          const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(image.data));
          return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
        }),
      );
      const hashSource = JSON.stringify({
        threadTitle,
        ...(imageKeys.length ? { imageKeys } : {}),
        threadId: targetThreadId ?? null,
        workerId: targetWorkerId ?? null,
        prompt: trimmed,
        scope: liveEval.effectiveScope,
        designMode: draft.designMode,
        budgetMinutes: effectiveBudget,
        referenceDeckId: draft.referenceDeckId ?? null,
        citedExperienceIds: draft.citedExperienceIds ?? [],
        methods: selectedMethodIds,
        methodsDisabled: Boolean(draft.designMethodsDisabled),
      });

      const idempotencyKey =
        draft.pendingSubmission?.payloadHash === hashSource
          ? draft.pendingSubmission.idempotencyKey
          : uid('turn');

      patchThreadDraft(
        key,
        {
          pendingSubmission: { idempotencyKey, payloadHash: hashSource },
        },
        false,
      );

      const payload = buildExternalTaskPayload({
        idempotencyKey,
        threadId: targetThreadId,
        workerId: targetWorkerId,
        rawPrompt: trimmed,
        scope: liveEval.effectiveScope,
        designMode: draft.designMode,
        budgetMinutes: effectiveBudget,
        deckSlideCount: deck.slides.length,
        referenceDeckId: draft.referenceDeckId,
        citedExperienceIds: draft.citedExperienceIds,
        designMethods,
        selectedDesignMethodIds: selectedMethodIds,
        designMethodsDisabled: draft.designMethodsDisabled,
      });

      const createdTurn = await api<HubTurn>(`/api/decks/${deck.id}/tasks`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, threadTitle, ...(sent.length ? { images: sent.map(({ name, mime, data }) => ({ name, mime, data })) } : {}) }),
      });
      attachments.clear(sent);

      const resolvedThreadId = createdTurn.threadId ?? targetThreadId ?? null;
      const nextMap = { ...draftsRef.current };
      nextMap[key] = {
        ...getThreadDraft(key),
        text: '',
        customTitle: '',
        restructure: false,
        boundSelection: null,
        pendingSubmission: null,
      };
      if (resolvedThreadId && key === NEW_THREAD_KEY) {
        attachments.moveTo(JSON.stringify([userId, deck.id, resolvedThreadId]));
        if (!nextMap[resolvedThreadId]) {
          nextMap[resolvedThreadId] = createEmptyThreadComposerDraft(slideId, targetWorkerId);
        }
      }
      persistDraftMap(nextMap);

      forceScrollBottomRef.current = true;
      if (resolvedThreadId) {
        selectThread(resolvedThreadId, false);
      }
      onCreated(createdTurn);
      await syncAll();
    } catch (e) {
      setErrorByKey(prev => ({
        ...prev,
        [key]: e instanceof Error ? e.message : '发送失败，输入内容与幂等编号已保留，可直接重试',
      }));
    } finally {
      setSubmittingKey(null);
    }
  }

  async function toggleAdvancedContext() {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    if (!next) return;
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
      // Optional context helper
    }
  }

  async function handleInspectReferenceDeck(refId: string) {
    if (!refId) {
      setRefProfile(null);
      patchThreadDraft(activeDraftKey, { referenceDeckId: undefined });
      return;
    }
    setRefBusy(true);
    try {
      const profile = await api<ReferenceLayoutProfile>(`/api/decks/${deck.id}/visual-reference`, {
        method: 'POST',
        body: JSON.stringify({ referenceDeckId: refId }),
      });
      setRefProfile(profile);
      patchThreadDraft(activeDraftKey, { referenceDeckId: refId });
    } catch (e) {
      setRefProfile(null);
      notify(e instanceof Error ? e.message : '无法分析参考文稿');
    } finally {
      setRefBusy(false);
    }
  }

  function persistMethods(next: SavedDesignMethod[]) {
    try {
      setDesignMethods(saveDesignMethods(localStorage, userId, next));
    } catch {
      notify('设计方法库暂时无法保存到浏览器。');
    }
  }

  const activeTurnInSelectedThread = findActiveTurn(selectedThread);
  const currentError = errorByKey[activeDraftKey] ?? '';
  const currentPageIndex = deck.slides.findIndex(s => s.id === slideId);
  const currentPageShort = currentPageIndex >= 0 ? `第 ${currentPageIndex + 1} 页` : '当前页';

  // Only surface composer queue banner when actionable / attention-worthy (no noisy permanent "Ready" block)
  const showActionableQueueNotice =
    workers.length > 0 &&
    (workerQueueHint.needsResume ||
      Boolean(workerQueueHint.resumeCommand) ||
      workerQueueHint.willQueue ||
      Boolean(workerQueueHint.canReuseIdleDirect));

  const leftTaskListPortalContent = (
    <div ref={leftPortalRef} className="hub-list-shell" data-testid="hub-task-list-portal">
      <div className="hub-left-toolbar">
        <select
          aria-label="任务状态筛选"
          data-testid="thread-filter-tabs"
          className="hub-left-filter-select"
          value={filterTab}
          onChange={e => setFilterTab(e.target.value as ThreadFilterTab)}
        >
          <option value="all" data-testid="thread-filter-all">
            全部 ({tabCounts.all})
          </option>
          <option value="active" data-testid="thread-filter-active">
            进行中 ({tabCounts.active})
          </option>
          <option value="review" data-testid="thread-filter-review">
            待审阅 ({tabCounts.review})
          </option>
          <option value="history" data-testid="thread-filter-history">
            历史/归档 ({tabCounts.history})
          </option>
        </select>

        {canEdit && (
          <button
            type="button"
            className="hub-left-new-btn"
            data-testid="left-new-thread-btn"
            title="新建任务对话"
            onClick={() => openNewConversation(true)}
          >
            <Plus size={13} /> 新建
          </button>
        )}
      </div>

      <div className="hub-search-row">
        <Search size={12} />
        <input
          type="search"
          aria-label="搜索任务与对话记录"
          data-testid="thread-search-input"
          placeholder="搜索任务…"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
        />
        {searchQuery && (
          <button type="button" aria-label="清除任务搜索" onClick={() => setSearchQuery('')}>
            <X size={11} />
          </button>
        )}
      </div>

      <div className="hub-thread-list" data-testid="hub-thread-list">
        {creatingNewView && !selectedThread && (
          <div className="hub-left-draft-indicator" role="status">
            <span className="row-dot draft" />
            <span>新对话</span>
          </div>
        )}

        {filteredThreads.length === 0 ? (
          <div className="hub-empty-list" data-testid="hub-empty-list">
            <span>{threads.length === 0 ? '暂无历史任务' : '无匹配任务'}</span>
            {threads.length === 0 && canEdit && (
              <button
                type="button"
                className="hub-left-empty-new-btn"
                onClick={() => openNewConversation(true)}
              >
                <Plus size={11} /> 发起对话
              </button>
            )}
          </div>
        ) : (
          filteredThreads.map(thread => {
            const unsent = draftsByThread[thread.id]?.text.trim();
            const rowVisual = summarizeLeftThreadRowStatus(thread, proposals, allTurns, unsent);
            const isSelected = !creatingNewView && selectedThread?.id === thread.id;
            const isRenamingLeft = renamingThreadId === thread.id && renameSurface === 'left';
            const isConfirmingLeft = confirmDeleteId === thread.id && confirmDeleteSurface === 'left';
            const menuOpen = leftMenuThreadId === thread.id;

            return (
              <div
                key={thread.id}
                className={`hub-left-row-wrap ${isSelected ? 'selected' : ''}`}
              >
                {isRenamingLeft ? (
                  <form
                    className="hub-left-inline-form"
                    onSubmit={e => {
                      e.preventDefault();
                      if (renameText.trim()) {
                        void handlePatchThread(thread, { title: renameText.trim() });
                      }
                    }}
                  >
                    <input
                      type="text"
                      aria-label="重命名任务"
                      maxLength={80}
                      value={renameText}
                      onChange={e => setRenameText(e.target.value)}
                      autoFocus
                    />
                    <button
                      type="submit"
                      disabled={!renameText.trim() || threadActionBusy === thread.id}
                    >
                      保存
                    </button>
                    <button type="button" onClick={() => setRenamingThreadId(null)}>
                      取消
                    </button>
                  </form>
                ) : (
                  <div className="hub-left-row-line">
                    <button
                      type="button"
                      data-testid="hub-thread-item"
                      data-thread-id={thread.id}
                      className={`hub-thread-row ${isSelected ? 'selected' : ''}`}
                      title={thread.title}
                      onClick={() => {
                        selectThread(thread.id, false);
                        onOpenConversation?.();
                      }}
                    >
                      <span className={`row-dot ${rowVisual.dot}`} aria-hidden="true" />
                      <span className="row-title">{thread.title}</span>
                      {rowVisual.shortText && (
                        <small className={`row-status ${rowVisual.dot}`}>{rowVisual.shortText}</small>
                      )}
                    </button>

                    {canEdit && (
                      <div className="hub-left-more-wrap">
                        <button
                          type="button"
                          className="hub-left-more-btn"
                          aria-label={`任务「${thread.title}」更多操作`}
                          aria-expanded={menuOpen}
                          onClick={e => {
                            e.stopPropagation();
                            setLeftMenuThreadId(prev => (prev === thread.id ? null : thread.id));
                          }}
                        >
                          <MoreHorizontal size={13} />
                        </button>
                        {menuOpen && (
                          <div className="hub-dropdown-menu left-row-menu" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setLeftMenuThreadId(null);
                                setRenameSurface('left');
                                setRenamingThreadId(thread.id);
                                setRenameText(thread.title);
                              }}
                            >
                              <Edit3 size={12} /> 重命名
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              disabled={threadActionBusy === thread.id}
                              onClick={() =>
                                void handlePatchThread(thread, { archived: !thread.archived })
                              }
                            >
                              {thread.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                              {thread.archived ? '取消归档' : '归档'}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="danger-item"
                              disabled={threadActionBusy === thread.id}
                              onClick={() => {
                                setLeftMenuThreadId(null);
                                setConfirmDeleteSurface('left');
                                setConfirmDeleteId(thread.id);
                              }}
                            >
                              <Trash2 size={12} /> 删除记录
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {isConfirmingLeft && (
                  <div className="hub-left-delete-confirm" role="alert">
                    <span>删除此对话记录？</span>
                    <div>
                      <button
                        type="button"
                        className="danger"
                        disabled={threadActionBusy === thread.id}
                        onClick={() => void handleDeleteThread(thread)}
                      >
                        删除
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {legacyTasks.length > 0 && (
          <details className="hub-legacy-tasks" data-testid="legacy-builtin-tasks">
            <summary>旧版任务（{legacyTasks.length}）</summary>
            <div className="hub-legacy-list">
              {legacyTasks.map(task => (
                <div className="hub-legacy-item" key={task.id}>
                  <div className="hub-legacy-top">
                    <span className={`turn-status-tag ${task.status}`}>{turnStatusLabels[task.status]}</span>
                    <time>{timeLabel(task.createdAt)}</time>
                  </div>
                  <p className="hub-legacy-prompt">{stripInjectedPromptHeader(task.prompt)}</p>
                  {task.summary && <p className="hub-legacy-summary">{task.summary}</p>}
                  {task.error && <p className="hub-turn-error">{task.error}</p>}
                  <div className="hub-legacy-actions">
                    {task.proposalIds.map(pid => (
                      <button key={pid} type="button" onClick={() => onProposal(pid)}>
                        <Eye size={11} /> 查看提案
                      </button>
                    ))}
                    {isTurnActive(task) && canEdit && (
                      <button
                        type="button"
                        disabled={stoppingIds.includes(task.id)}
                        onClick={() => void handleStopTurn(task.id)}
                      >
                        停止
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );

  const isRenamingRight =
    Boolean(selectedThread) && renamingThreadId === selectedThread?.id && renameSurface === 'right';
  const isConfirmingRight =
    Boolean(selectedThread) && confirmDeleteId === selectedThread?.id && confirmDeleteSurface === 'right';

  return (
    <section ref={panelRootRef} className="panel-section task-hub-section" data-testid="task-hub-panel">
      {taskListHost ? createPortal(leftTaskListPortalContent, taskListHost) : null}

      {/* Right Top Minimal Single-Row Header */}
      <header className="hub-chat-topbar">
        <button
          type="button"
          className="hub-top-icon-btn"
          data-testid="back-to-thread-list-btn"
          aria-label="任务列表"
          title="打开左侧任务列表"
          onClick={() => onOpenTaskList?.()}
        >
          <List size={15} />
        </button>

        {isRenamingRight && selectedThread ? (
          <form
            className="hub-top-rename-form"
            onSubmit={e => {
              e.preventDefault();
              if (renameText.trim()) {
                void handlePatchThread(selectedThread, { title: renameText.trim() });
              }
            }}
          >
            <input
              type="text"
              aria-label="修改任务名称"
              data-testid="rename-thread-input"
              maxLength={80}
              value={renameText}
              onChange={e => setRenameText(e.target.value)}
              autoFocus
            />
            <button
              type="submit"
              className="hub-mini-action-btn primary"
              disabled={!renameText.trim() || threadActionBusy === selectedThread.id}
            >
              保存
            </button>
            <button
              type="button"
              className="hub-mini-action-btn"
              onClick={() => setRenamingThreadId(null)}
            >
              取消
            </button>
          </form>
        ) : (
          <div className="hub-chat-title-wrap">
            <strong
              className="hub-chat-title"
              data-testid="active-thread-title"
              title={selectedThread ? selectedThread.title : currentDraft.customTitle.trim() || '新对话'}
            >
              {selectedThread ? selectedThread.title : currentDraft.customTitle.trim() || '新对话'}
            </strong>
            {selectedThread?.archived && <span className="hub-archived-pill">已归档</span>}
          </div>
        )}

        <div className="hub-chat-top-actions">
          {canEdit && (
            <button
              type="button"
              className="hub-top-icon-btn"
              data-testid="new-thread-btn"
              aria-label="新建对话"
              title="新建对话"
              onClick={() => openNewConversation(true)}
            >
              <Plus size={15} />
            </button>
          )}

          {canEdit && (
            <div className="hub-top-more-wrap">
              <button
                type="button"
                className="hub-top-icon-btn"
                data-testid="thread-more-menu-btn"
                aria-label="更多任务操作"
                aria-expanded={topMoreOpen}
                title="更多操作"
                onClick={() => setTopMoreOpen(prev => !prev)}
              >
                <MoreHorizontal size={15} />
              </button>

              {topMoreOpen && (
                <div className="hub-dropdown-menu top-more-menu" role="menu">
                  {selectedThread ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="rename-thread-btn"
                        onClick={() => {
                          setTopMoreOpen(false);
                          setRenameSurface('right');
                          setRenamingThreadId(selectedThread.id);
                          setRenameText(selectedThread.title);
                        }}
                      >
                        <Edit3 size={13} /> 重命名任务
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="archive-thread-btn"
                        disabled={threadActionBusy === selectedThread.id}
                        onClick={() =>
                          void handlePatchThread(selectedThread, { archived: !selectedThread.archived })
                        }
                      >
                        {selectedThread.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                        {selectedThread.archived ? '取消归档' : '归档任务'}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="danger-item"
                        data-testid="delete-thread-btn"
                        disabled={threadActionBusy === selectedThread.id}
                        onClick={() => {
                          setTopMoreOpen(false);
                          setConfirmDeleteSurface('right');
                          setConfirmDeleteId(selectedThread.id);
                        }}
                      >
                        <Trash2 size={13} /> 删除任务记录
                      </button>
                    </>
                  ) : (
                    <div className="hub-new-title-menu-box" data-testid="new-thread-setup">
                      <input
                        type="text"
                        aria-label="新任务名称（可选）"
                        data-testid="new-thread-title-input"
                        maxLength={80}
                        placeholder="自定义名称（留空自动命名）"
                        value={currentDraft.customTitle}
                        onChange={e => patchThreadDraft(NEW_THREAD_KEY, { customTitle: e.target.value }, false)}
                      />
                      <button
                        type="button"
                        className="hub-menu-inline-btn"
                        data-testid="create-empty-thread-btn"
                        disabled={threadActionBusy === 'create' || Boolean(submittingKey) || attachments.busy}
                        onClick={() => void handleCreateEmptyThread()}
                      >
                        先建空任务
                      </button>
                    </div>
                  )}
                  <div className="hub-menu-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setTopMoreOpen(false);
                      void syncAll();
                    }}
                  >
                    <RefreshCw size={13} /> 刷新同步
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="hub-top-icon-btn"
            data-testid="open-agent-tools-btn"
            aria-label="专业工具"
            title="打开内容块、语义理解、质量诊断与修改提案工具"
            disabled={!onOpenAgentTools}
            onClick={() => onOpenAgentTools?.()}
          >
            <Wrench size={14} />
          </button>
        </div>
      </header>

      {isConfirmingRight && selectedThread && (
        <div className="hub-delete-confirm" role="alert" data-testid="delete-thread-confirm">
          <span>删除「{selectedThread.title}」对话记录？（不影响正式稿与提案）</span>
          <div>
            <button
              type="button"
              className="danger"
              data-testid="confirm-delete-thread-btn"
              disabled={threadActionBusy === selectedThread.id}
              onClick={() => void handleDeleteThread(selectedThread)}
            >
              确认删除
            </button>
            <button type="button" onClick={() => setConfirmDeleteId(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Conversation Area (flex: 1, min-height: 0) */}
      <div
        ref={streamRef}
        className="hub-conversation-box"
        data-testid="hub-conversation-box"
        onScroll={handleStreamScroll}
      >
        {!selectedThread || chronologicalTurns.length === 0 ? (
          <div className="hub-chat-welcome">
            <p className="hub-chat-welcome-title">
              {selectedThread ? `「${selectedThread.title}」已就绪` : '需要调整哪一页或哪些元素？'}
            </p>
            <p className="hub-chat-welcome-sub">
              直接输入修改意图或提问，画布选中对象会自动作为选区范围。
            </p>
          </div>
        ) : (
          <div className="hub-turns-stream" data-testid="hub-turns-stream">
            {chronologicalTurns.map(turn => {
              const active = isTurnActive(turn);
              const turnProposals = matchProposalsForTurn(turn, proposals, allTurns);
              const timeline = resolveTurnActivityTimeline(turn, turnProposals);
              const queuedRecovery =
                turn.status === 'queued'
                  ? describeQueuedTurnRecovery({
                      turn,
                      thread: selectedThread,
                      workers,
                      threads,
                      allTurns,
                      proposals,
                    })
                  : null;
              const isFollowingThis = followTaskId === turn.id;
              const activeStepsExpanded = Boolean(expandedActiveTurnIds[turn.id]);
              const liveStatusHeadline =
                turn.status === 'queued'
                  ? '排队等待接单'
                  : turn.progressText ||
                    timeline.items[timeline.items.length - 1]?.label ||
                    '正在执行…';

              return (
                <article
                  key={turn.id}
                  className={`hub-turn-card ${active ? 'active' : ''}`}
                  data-testid="thread-turn-card"
                  data-turn-id={turn.id}
                >
                  {/* User Message Light-Gray Bubble */}
                  <div className="hub-turn-user-block">
                    <div className="hub-turn-user-msg">{stripInjectedPromptHeader(turn.prompt)}</div>
                    {Boolean(turn.imageCount) && (
                      <div className="hub-message-images" aria-label="本轮参考图片">
                        {Array.from({ length: turn.imageCount ?? 0 }, (_, i) => {
                          const url = '/api/decks/' + deck.id + '/tasks/' + turn.id + '/images/' + i;
                          return (
                            <a key={i} href={url} target="_blank" rel="noreferrer">
                              <img src={url} alt={'参考图 ' + (i + 1)} loading="lazy" />
                            </a>
                          );
                        })}
                      </div>
                    )}
                    <div className="hub-turn-user-meta">
                      <span>{formatTaskScopeBadge(turn.scope, deck)}</span>
                      {turn.designMode && turn.designMode !== 'quick' && (
                        <span>· {designModeLabels[turn.designMode]}</span>
                      )}
                      <time>· {timeLabel(turn.createdAt)}</time>
                    </div>
                  </div>

                  {/* Agent Reply Natural White Layout */}
                  <div className="hub-turn-agent-box">
                    {active ? (
                      <div className="hub-live-turn-box">
                        <div className="hub-live-status-row">
                          <button
                            type="button"
                            className="hub-live-status-toggle"
                            disabled={timeline.items.length === 0}
                            aria-expanded={activeStepsExpanded}
                            onClick={() =>
                              setExpandedActiveTurnIds(prev => ({
                                ...prev,
                                [turn.id]: !prev[turn.id],
                              }))
                            }
                          >
                            <span className={`live-pulse-dot ${turn.status}`} aria-hidden="true" />
                            <span className="live-status-label" data-testid="turn-progress-text">
                              {liveStatusHeadline}
                            </span>
                            {timeline.items.length > 0 && (
                              <span className="live-step-count">
                                {activeStepsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                              </span>
                            )}
                          </button>

                          <div className="hub-live-actions">
                            {onFollowTask && (
                              <button
                                type="button"
                                className={`turn-mini-btn ${isFollowingThis ? 'following' : ''}`}
                                onClick={() => onFollowTask(turn.id)}
                              >
                                <Radio size={10} /> {isFollowingThis ? '跟随中' : '跟随'}
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                className="turn-mini-btn stop"
                                data-testid="stop-turn-btn"
                                disabled={stoppingIds.includes(turn.id)}
                                onClick={() => void handleStopTurn(turn.id)}
                              >
                                <Square size={9} /> {stoppingIds.includes(turn.id) ? '停止中' : '停止'}
                              </button>
                            )}
                          </div>
                        </div>

                        {activeStepsExpanded && timeline.items.length > 0 && (
                          <ol
                            className="hub-turn-activity-list"
                            data-testid="turn-activity-timeline"
                            aria-label="本轮已执行步骤"
                          >
                            {timeline.items.map((step, sIdx) => (
                              <li
                                key={`${step.at}_${sIdx}`}
                                className={sIdx === timeline.items.length - 1 ? 'latest' : ''}
                              >
                                <span className="step-dot" aria-hidden="true" />
                                <span className="step-label">{step.label}</span>
                                <time>{timeLabel(step.at)}</time>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    ) : (
                      (timeline.items.length > 0 || turn.status !== 'completed') && (
                        <div className="hub-turn-ended-meta">
                          {timeline.items.length > 0 ? (
                            <details
                              className="hub-turn-activity-details"
                              data-testid="turn-activity-collapsible"
                            >
                              <summary>
                                <span>已执行 {timeline.items.length} 步</span>
                                {turn.status !== 'completed' && (
                                  <span className={`ended-status-text ${turn.status}`}>
                                    · {turnStatusLabels[turn.status]}
                                  </span>
                                )}
                              </summary>
                              <ol className="hub-turn-activity-list">
                                {timeline.items.map((step, sIdx) => (
                                  <li key={`${step.at}_${sIdx}`}>
                                    <span className="step-dot" aria-hidden="true" />
                                    <span className="step-label">{step.label}</span>
                                    <time>{timeLabel(step.at)}</time>
                                  </li>
                                ))}
                              </ol>
                            </details>
                          ) : (
                            <span className={`ended-status-text ${turn.status}`}>
                              {turnStatusLabels[turn.status]}
                            </span>
                          )}
                        </div>
                      )
                    )}

                    {queuedRecovery && canEdit && (
                      <div
                        className={`hub-turn-resume-bar ${queuedRecovery.blocked ? 'blocked' : ''}`}
                        data-testid="turn-resume-prompt"
                      >
                        <span className="hub-turn-resume-main">
                          <span>{queuedRecovery.message}</span>
                          {queuedRecovery.resumeCommand && <code>{queuedRecovery.resumeCommand}</code>}
                        </span>
                        <span className="hub-turn-resume-actions">
                          {queuedRecovery.resumeCommand && (
                            <button
                              type="button"
                              className="turn-mini-btn"
                              data-testid="copy-turn-resume-btn"
                              onClick={() => void copyDirectResumeCommand()}
                            >
                              <Copy size={10} /> 复制
                            </button>
                          )}
                          {queuedRecovery.suggestConnect && onOpenConnectDialog && (
                            <button
                              type="button"
                              className="turn-mini-btn"
                              data-testid="queued-turn-connect-btn"
                              onClick={onOpenConnectDialog}
                            >
                              <Link2 size={10} /> 接入
                            </button>
                          )}
                        </span>
                      </div>
                    )}

                    {turn.summary && (
                      <div className="hub-turn-summary">
                        <ChatMarkdown text={turn.summary} />
                      </div>
                    )}

                    {turn.error && <p className="hub-turn-error">{turn.error}</p>}

                    {turnProposals.length > 0 && (
                      <div className="hub-turn-proposals">
                        {turnProposals.map(p => {
                          const gate = evaluateApprovalGate?.(p);
                          const canDecide =
                            (p.status === 'pending' || p.status === 'stopped') &&
                            Boolean(onDecideProposal);
                          const applyDisabled = gate
                            ? !gate.canApprove
                            : !canEdit || processingId === p.id || !p.operationCount;
                          const showReviewCheck = Boolean(
                            gate?.needsExplicitReviewConfirm &&
                              previewId === p.id &&
                              onConfirmReviewKey,
                          );
                          return (
                            <div
                              key={p.id}
                              className={`hub-turn-proposal-item ${previewId === p.id ? 'previewing' : ''}`}
                              data-testid="turn-proposal-item"
                              data-proposal-id={p.id}
                            >
                              <div className="turn-prop-info">
                                <span className={`prop-dot ${p.status}`} aria-hidden="true" />
                                <strong>{p.title}</strong>
                                <small>
                                  {proposalStatusLabels[p.status]} · {p.operationCount} 项
                                </small>
                              </div>

                              {showReviewCheck && gate && onConfirmReviewKey && (
                                <label className="turn-prop-confirm">
                                  <input
                                    type="checkbox"
                                    checked={confirmedReviewKey === gate.reviewConfirmKey}
                                    onChange={e =>
                                      onConfirmReviewKey(
                                        e.target.checked ? gate.reviewConfirmKey : null,
                                      )
                                    }
                                  />
                                  <span>已核对当前合并预览</span>
                                </label>
                              )}

                              <div className="turn-prop-actions">
                                <button
                                  type="button"
                                  className="turn-prop-preview-btn"
                                  onClick={() => onProposal(p.id)}
                                >
                                  <Eye size={11} /> {previewId === p.id ? '预览中' : '查看草稿'}
                                </button>
                                {canDecide && onDecideProposal && (
                                  <>
                                    <button
                                      type="button"
                                      className="turn-prop-apply-btn"
                                      disabled={applyDisabled}
                                      title={gate?.reason}
                                      onClick={() => onDecideProposal(p, 'apply')}
                                    >
                                      <Check size={11} /> 采纳
                                    </button>
                                    <button
                                      type="button"
                                      className="turn-prop-reject-btn"
                                      disabled={!canEdit || processingId === p.id}
                                      onClick={() => onDecideProposal(p, 'reject')}
                                    >
                                      <X size={11} /> 拒绝
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Fixed Bottom Codex-Style Composer */}
      <div className="hub-composer-dock">
        {!canEdit ? (
          <div className="hub-readonly-banner" role="status" data-testid="hub-readonly-banner">
            当前为只读权限，无法接入外部 Agent 或发送修改任务。
          </div>
        ) : (
          <form
            className="hub-composer task-compose"
            data-testid="hub-turn-composer"
            onSubmit={e => {
              e.preventDefault();
              void handleSendTurn();
            }}
          >
            {showActionableQueueNotice && (
              <div
                className={`hub-queue-notice ${
                  workerQueueHint.needsResume
                    ? 'resume'
                    : workerQueueHint.willQueue
                      ? 'queuing'
                      : 'ready'
                }`}
                data-testid="hub-worker-queue-hint"
              >
                <span className="hub-queue-notice-main">
                  <span>{workerQueueHint.message}</span>
                  {workerQueueHint.resumeCommand && (
                    <code className="hub-inline-resume-code" data-testid="composer-resume-command">
                      {workerQueueHint.resumeCommand}
                    </code>
                  )}
                </span>
                <span className="hub-queue-notice-actions">
                  {workerQueueHint.resumeCommand && (
                    <button
                      type="button"
                      data-testid="copy-resume-command-btn"
                      onClick={() => void copyDirectResumeCommand()}
                    >
                      <Copy size={10} /> 复制
                    </button>
                  )}
                  {selectableWorkers.length === 0 &&
                    !workerQueueHint.canReuseIdleDirect &&
                    onOpenConnectDialog && (
                      <button type="button" onClick={onOpenConnectDialog}>
                        接入
                      </button>
                    )}
                </span>
              </div>
            )}

            {currentError && (
              <div className="hub-composer-error" role="alert">
                {currentError}
              </div>
            )}

            <div className="codex-composer-box">
              {/* Bound / Live Selection Context Pill */}
              {scopeEvaluation.usingSelectionAttachment && (
                <div
                  className={`hub-selection-chip ${scopeEvaluation.selectionDrifted ? 'drifted' : ''}`}
                  data-testid="composer-selection-attachment"
                >
                  <div className="hub-selection-chip-top">
                    <span className="selection-chip-label">
                      <Paperclip size={11} />
                      {formatTaskScopeBadge(scopeEvaluation.effectiveScope, deck)}
                    </span>

                    {!scopeEvaluation.selectionDrifted && (
                      <label
                        className={`hub-restructure-check ${!scopeEvaluation.restructureAllowed ? 'disabled' : ''}`}
                        title={
                          scopeEvaluation.restructureReason ??
                          '允许在选区初始边界内受控新增、替换、删除或重排对象，完成后需审核合入'
                        }
                      >
                        <input
                          type="checkbox"
                          data-testid="task-panel-restructure-checkbox"
                          disabled={!scopeEvaluation.restructureAllowed || Boolean(submittingKey)}
                          checked={Boolean(currentDraft.restructure && scopeEvaluation.restructureAllowed)}
                          onChange={e => {
                            const bindNow =
                              currentSlide && validLiveSelectedIds.length && liveSelectionSignature
                                ? {
                                    slideId: currentSlide.id,
                                    objectIds: [...validLiveSelectedIds],
                                    signature: liveSelectionSignature,
                                  }
                                : currentDraft.boundSelection;
                            patchThreadDraft(activeDraftKey, {
                              restructure: e.target.checked,
                              boundSelection: bindNow,
                            });
                          }}
                        />
                        <span>可重构</span>
                      </label>
                    )}

                    <button
                      type="button"
                      className="hub-clear-attachment-btn"
                      data-testid="clear-selection-attachment-btn"
                      aria-label="清除选区附件"
                      title="清除选区附件，改为当前整页"
                      onClick={() =>
                        patchThreadDraft(activeDraftKey, {
                          dismissedSelectionSignature: liveSelectionSignature || '__dismissed__',
                          boundSelection: null,
                          restructure: false,
                          scopeChoice: 'current',
                        })
                      }
                    >
                      <X size={12} />
                    </button>
                  </div>

                  {scopeEvaluation.selectionDrifted && (
                    <div
                      className="hub-selection-drift-bar"
                      role="status"
                      data-testid="composer-selection-drift-guard"
                    >
                      <span>{scopeEvaluation.driftReason}</span>
                      <div className="hub-drift-actions">
                        {currentSlide && validLiveSelectedIds.length > 0 && (
                          <button
                            type="button"
                            data-testid="composer-confirm-new-selection-btn"
                            onClick={() =>
                              patchThreadDraft(activeDraftKey, {
                                boundSelection: {
                                  slideId: currentSlide.id,
                                  objectIds: [...validLiveSelectedIds],
                                  signature: liveSelectionSignature,
                                },
                                restructure: false,
                              })
                            }
                          >
                            确认新选区 ({validLiveSelectedIds.length})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            patchThreadDraft(activeDraftKey, {
                              dismissedSelectionSignature: liveSelectionSignature || '__dismissed__',
                              boundSelection: null,
                              restructure: false,
                              scopeChoice: 'current',
                            })
                          }
                        >
                          改用当前页
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Explicit Multi-Page Picker Strip */}
              {currentDraft.scopeChoice === 'pages' && !scopeEvaluation.usingSelectionAttachment && (
                <div className="hub-page-picker" data-testid="hub-page-picker">
                  <span className="hub-page-range" data-testid="hub-page-range">
                    {scopeEvaluation.scopeValid
                      ? '本轮第 ' + deck.slides.flatMap((s,i) => currentDraft.pages.includes(s.id) ? [i + 1] : []).join('、') + ' 页'
                      : scopeEvaluation.driftReason || '请选择至少一页'}
                  </span>
                  {deck.slides.map((s, i) => {
                    const checked = currentDraft.pages.includes(s.id);
                    return (
                      <label key={s.id} className={checked ? 'checked' : ''}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => {
                            const nextPages = deck.slides.filter(page => page.id === s.id
                              ? e.target.checked : currentDraft.pages.includes(page.id)).map(page => page.id);
                            patchThreadDraft(activeDraftKey, { pages: nextPages });
                          }}
                        />
                        <span>P{i + 1}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Pending Image Thumbnails (0px height when empty) */}
              <ChatImages
                state={attachments}
                hideTrigger
                disabled={!canEdit || Boolean(submittingKey || threadActionBusy || selectedThread?.archived)}
              />

              {/* Single Clean Input Textarea */}
              <textarea
                ref={textareaRef}
                rows={2}
                aria-label="任务对话输入"
                data-testid="hub-composer-textarea"
                onPaste={attachments.onPaste}
                maxLength={4000}
                disabled={Boolean(submittingKey || threadActionBusy) || Boolean(selectedThread?.archived)}
                placeholder={
                  selectedThread?.archived
                    ? '任务已归档，取消归档后可继续对话'
                    : selectedThread
                      ? '继续提问或描述修改（Ctrl+Enter 发送）…'
                      : '输入创作或修改指令（Ctrl+Enter 发送）…'
                }
                value={currentDraft.text}
                onChange={e => {
                  const val = e.target.value;
                  const shouldBindLive =
                    !currentDraft.boundSelection &&
                    scopeEvaluation.usingSelectionAttachment &&
                    currentSlide &&
                    validLiveSelectedIds.length > 0 &&
                    Boolean(liveSelectionSignature);
                  patchThreadDraft(activeDraftKey, {
                    text: val,
                    ...(shouldBindLive
                      ? {
                          boundSelection: {
                            slideId: currentSlide!.id,
                            objectIds: [...validLiveSelectedIds],
                            signature: liveSelectionSignature,
                          },
                        }
                      : {}),
                  });
                }}
                onKeyDown={e => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendTurn();
                  }
                }}
              />

              {/* Codex-Style Bottom Action Bar */}
              <div className="codex-composer-toolbar">
                <div className="codex-toolbar-left">
                  {/* Bottom-Left + Button to Pick Images Directly */}
                  <ChatImageAddButton
                    state={attachments}
                    disabled={
                      !canEdit || Boolean(submittingKey || threadActionBusy || selectedThread?.archived)
                    }
                  />

                  {/* At-a-Glance Scope Pill */}
                  <select
                    aria-label="本轮作用范围"
                    data-testid="hub-scope-select"
                    className={`codex-pill-select ${scopeEvaluation.usingSelectionAttachment ? 'accent' : ''}`}
                    value={
                      scopeEvaluation.usingSelectionAttachment
                        ? 'auto'
                        : scopeEvaluation.effectiveScope.kind === 'deck'
                          ? 'deck'
                          : currentDraft.scopeChoice === 'auto'
                            ? 'current'
                            : currentDraft.scopeChoice
                    }
                    onChange={e => {
                      const nextChoice = e.target.value as ThreadScopeChoice;
                      if (nextChoice === 'auto' && currentSlide && validLiveSelectedIds.length > 0) {
                        patchThreadDraft(activeDraftKey, {
                          scopeChoice: 'auto',
                          dismissedSelectionSignature: null,
                          boundSelection: liveSelectionSignature
                            ? {
                                slideId: currentSlide.id,
                                objectIds: [...validLiveSelectedIds],
                                signature: liveSelectionSignature,
                              }
                            : null,
                        });
                      } else {
                        patchThreadDraft(activeDraftKey, {
                          scopeChoice: nextChoice,
                          boundSelection: null,
                          restructure: false,
                          pages:
                            nextChoice === 'pages' && currentDraft.pages.length
                              ? currentDraft.pages
                              : [slideId],
                        });
                      }
                    }}
                  >
                    {(validLiveSelectedIds.length > 0 || scopeEvaluation.usingSelectionAttachment) && (
                      <option value="auto">
                        选区 ({scopeEvaluation.attachmentObjectIds.length || validLiveSelectedIds.length})
                      </option>
                    )}
                    <option value="current">{currentPageShort}</option>
                    <option value="pages">
                      指定页{currentDraft.scopeChoice === 'pages' ? ` (${currentDraft.pages.length})` : ''}
                    </option>
                    <option value="deck">整稿 ({deck.slides.length}页)</option>
                  </select>

                  {/* Mode Pill */}
                  <select
                    aria-label="创作质量模式"
                    data-testid="hub-design-mode-select"
                    className="codex-pill-select"
                    value={currentDraft.designMode}
                    onChange={e => {
                      const nextMode = e.target.value as DesignMode;
                      patchThreadDraft(activeDraftKey, {
                        designMode: nextMode,
                        budgetCustom: false,
                        budgetMinutes: undefined,
                      });
                    }}
                  >
                    <option value="quick">快速</option>
                    <option value="fine">精细</option>
                    <option value="studio">工作室</option>
                  </select>

                  {/* Advanced Settings Popover Anchor (Agent, Budget, Style, Reference) */}
                  <div className="codex-settings-anchor">
                    <button
                      type="button"
                      className={`codex-icon-pill ${advancedOpen || nonDefaultSettingsCount > 0 ? 'active' : ''}`}
                      data-testid="composer-settings-btn"
                      aria-label="高级设置（Agent、时间预算、参考与风格）"
                      aria-expanded={advancedOpen}
                      title="Agent 选择、时间预算、风格方法与参考文稿"
                      onClick={() => void toggleAdvancedContext()}
                    >
                      <SlidersHorizontal size={13} />
                      {nonDefaultSettingsCount > 0 && <b>{nonDefaultSettingsCount}</b>}
                    </button>

                    {advancedOpen && (
                      <div
                        className="codex-settings-popover"
                        role="dialog"
                        aria-label="对话高级设置"
                        data-testid="composer-settings-popover"
                      >
                        <div className="codex-popover-head">
                          <strong>会话与风格设置</strong>
                          <button
                            type="button"
                            aria-label="关闭高级设置"
                            onClick={() => setAdvancedOpen(false)}
                          >
                            <X size={13} />
                          </button>
                        </div>

                        <label className="codex-setting-field">
                          <span>执行 Agent</span>
                          {selectedThread ? (
                            <select
                              aria-label="当前任务绑定 Agent"
                              data-testid="thread-worker-select"
                              disabled={
                                !canSwitchThreadWorker(selectedThread, canEdit) ||
                                threadActionBusy === selectedThread.id
                              }
                              value={selectedThread.workerId ?? ''}
                              onChange={e =>
                                void handlePatchThread(selectedThread, {
                                  workerId: e.target.value || null,
                                })
                              }
                            >
                              <option value="">自动分配（可用连接）</option>
                              {selectedThread.workerId &&
                                !selectableWorkers.some(w => w.id === selectedThread.workerId) && (
                                  <option value={selectedThread.workerId} disabled>
                                    {workers.find(w => w.id === selectedThread.workerId)?.name ?? '原连接'} · 已绑其他任务
                                  </option>
                                )}
                              {selectableWorkers.map(w => (
                                <option key={w.id} value={w.id}>
                                  {w.name} · {formatWorkerStatusText(w)}
                                  {w.boundThreadId === selectedThread.id ? ' · 专属' : ''}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              aria-label="新任务分配 Agent"
                              data-testid="new-thread-worker-select"
                              value={effectiveWorkerId ?? ''}
                              onChange={e =>
                                patchThreadDraft(NEW_THREAD_KEY, { workerId: e.target.value || null })
                              }
                            >
                              <option value="">自动分配（可用连接）</option>
                              {selectableWorkers.map(w => (
                                <option key={w.id} value={w.id}>
                                  {w.name} · {formatWorkerStatusText(w)}
                                </option>
                              ))}
                            </select>
                          )}
                        </label>

                        <label className="codex-setting-field">
                          <span>单轮时间预算</span>
                          <select
                            aria-label="单轮时间上限"
                            data-testid="hub-budget-select"
                            value={effectiveBudget ?? 'auto'}
                            onChange={e =>
                              patchThreadDraft(activeDraftKey, {
                                budgetMinutes: e.target.value === 'auto' ? undefined : Number(e.target.value) as TaskBudgetMinutes,
                                budgetCustom: e.target.value !== 'auto',
                              })
                            }
                          >
                            <option value="auto">自动（按任务复杂度）</option>
                            {allowedBudgets.map(m => (
                              <option key={m} value={m}>
                                {m} 分钟
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="codex-setting-field">
                          <span>参考文稿版式</span>
                          <select
                            aria-label="选择参考文稿"
                            disabled={refBusy}
                            value={currentDraft.referenceDeckId ?? ''}
                            onChange={e => void handleInspectReferenceDeck(e.target.value)}
                          >
                            <option value="">不引用参考稿</option>
                            {accessibleDecks
                              .filter(d => d.id !== deck.id)
                              .map(d => (
                                <option key={d.id} value={d.id}>
                                  {d.title}（{d.slide_count} 页）
                                </option>
                              ))}
                          </select>
                        </label>
                        {refProfile && currentDraft.referenceDeckId && (
                          <p className="hub-ref-note">已提取版式几何特征（不含原文文字）。</p>
                        )}

                        {personalPrefs.length > 0 && (
                          <div className="hub-prefs-box">
                            <span>引用个人风格经验</span>
                            {personalPrefs.slice(0, 5).map(pref => {
                              const checked = currentDraft.citedExperienceIds?.includes(pref.id) ?? false;
                              return (
                                <label key={pref.id}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={e => {
                                      const prev = currentDraft.citedExperienceIds ?? [];
                                      patchThreadDraft(activeDraftKey, {
                                        citedExperienceIds: e.target.checked
                                          ? [...prev, pref.id]
                                          : prev.filter(id => id !== pref.id),
                                      });
                                    }}
                                  />
                                  <span>{pref.summary}</span>
                                </label>
                              );
                            })}
                          </div>
                        )}

                        <DesignMethodLibrary
                          methods={designMethods}
                          selectedIds={selectedMethodIds}
                          libraryDisabled={Boolean(currentDraft.designMethodsDisabled)}
                          refProfile={refProfile}
                          selectionLocked={scopeEvaluation.usingSelectionAttachment}
                          canRun={canEdit && !submittingKey}
                          busy={Boolean(submittingKey) || refBusy}
                          onChangeSelection={nextIds => {
                            patchThreadDraft(activeDraftKey, {
                              selectedDesignMethodIds: normalizeSelectedDesignMethodIds(
                                nextIds,
                                designMethods,
                              ),
                            });
                          }}
                          onToggleLibraryDisabled={disabled =>
                            patchThreadDraft(activeDraftKey, { designMethodsDisabled: disabled })
                          }
                          onCreateMethod={(input, selectAfterSave) => {
                            const id = uid('dm');
                            const next = createSavedDesignMethod(designMethods, { id, ...input });
                            persistMethods(next);
                            if (selectAfterSave && !currentDraft.designMethodsDisabled) {
                              patchThreadDraft(activeDraftKey, {
                                selectedDesignMethodIds: normalizeSelectedDesignMethodIds(
                                  [...selectedMethodIds, id],
                                  next,
                                ),
                              });
                            }
                          }}
                          onReviseMethod={(id, patch) =>
                            persistMethods(reviseSavedDesignMethod(designMethods, id, patch))
                          }
                          onRemoveMethod={id => {
                            const next = removeSavedDesignMethod(designMethods, id);
                            persistMethods(next);
                            if (selectedMethodIds.includes(id)) {
                              patchThreadDraft(activeDraftKey, {
                                selectedDesignMethodIds: selectedMethodIds.filter(x => x !== id),
                              });
                            }
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="codex-toolbar-right">
                  {/* Single Online / Connection Entry (only here in footer, direct connect when offline) */}
                  <button
                    type="button"
                    className={`hub-worker-summary-pill ${
                      onlineWorkers.length > 0
                        ? hasNotifiedWorkers
                          ? 'notified'
                          : 'online'
                        : hasResumeWorkers
                          ? 'resume'
                          : 'offline'
                    }`}
                    data-testid="hub-worker-summary-btn"
                    disabled={!canEdit}
                    title={canEdit ? '管理或接入 Agent 连接' : '只读权限无法接入 Agent'}
                    onClick={() => onOpenConnectDialog?.()}
                  >
                    <span className="dot" />
                    <span>
                      {onlineWorkers.length > 0
                        ? hasNotifiedWorkers
                          ? `${onlineWorkers.length} 已通知`
                          : allAgyWaitingOnline
                            ? '等待收件'
                            : allStandbyOnline
                              ? `${onlineWorkers.length} 待命`
                              : `${onlineWorkers.length} 在线`
                        : hasResumeWorkers
                          ? '恢复会话'
                          : '接入 Agent'}
                    </span>
                  </button>

                  {/* Send / Stop Circular Icon Button */}
                  {activeTurnInSelectedThread ? (
                    <button
                      type="button"
                      className="codex-submit-icon-btn stop"
                      data-testid="composer-stop-turn-btn"
                      aria-label={
                        activeTurnInSelectedThread.status === 'queued'
                          ? '停止排队轮次'
                          : '停止当前执行'
                      }
                      title={formatComposerSendButtonLabel({
                        isSubmitting: false,
                        activeTurnStatus: activeTurnInSelectedThread.status,
                        isExistingThread: Boolean(selectedThread),
                      })}
                      disabled={stoppingIds.includes(activeTurnInSelectedThread.id)}
                      onClick={() => void handleStopTurn(activeTurnInSelectedThread.id)}
                    >
                      <Square size={12} />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="codex-submit-icon-btn send"
                      data-testid="hub-send-turn-btn"
                      aria-label={formatComposerSendButtonLabel({
                        isSubmitting: submittingKey === activeDraftKey,
                        activeTurnStatus: null,
                        isExistingThread: Boolean(selectedThread),
                      })}
                      title={
                        !canRun
                          ? '当前正在处理文稿操作，请稍候'
                          : formatComposerSendButtonLabel({
                              isSubmitting: submittingKey === activeDraftKey,
                              activeTurnStatus: null,
                              isExistingThread: Boolean(selectedThread),
                            })
                      }
                      disabled={
                        !canRun ||
                        !canEdit ||
                        Boolean(submittingKey) ||
                        Boolean(threadActionBusy) ||
                        attachments.busy ||
                        (!currentDraft.text.trim() && !attachments.images.length) ||
                        !scopeEvaluation.scopeValid ||
                        Boolean(selectedThread?.archived)
                      }
                    >
                      <ArrowUp size={15} strokeWidth={2.3} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
