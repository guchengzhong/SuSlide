import { addHistoryAction, historyTargets, type CommittedOperation, type HistoryAction } from './editHistory.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dependenciesFor, fieldVersion, type Deck, type Operation } from '@suslide/document';
import type { EventRecord, Proposal, ProposalFeed, ProposalSummary } from '../../api/src/store.ts';
import { createTabId, EditDraftStore } from './editDrafts.ts';
import type { ProposalRebaseDelta } from '../../api/src/drafts.ts';
import { PendingEdits, type PendingEdit } from './pendingEdits.ts';
import { api, ApiError, type Session } from './api.ts';
import type { DeckAccess, MemberRole } from '../../api/src/auth.ts';
import type { AgentTask } from '../../api/src/tasks.ts';
import {
  compareProposalVersions,
  isCursorOlder,
  isProposalActive,
  isProposalPreviewStale,
  mergeProposals,
  reconcileProposalFeed,
} from './proposalState.ts';
import { publishRemoteAutoApprove } from './useAutoApprove.ts';

type EditResponse = { deck: Deck; operation: CommittedOperation; duplicate: boolean };
const summaryHeaders = { 'X-Mappt-Response': 'summary' };
export const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
type DeckSummary = { id: string; title: string; revision: number; slide_count: number; workspace_id: string; workspace_name?: string; role?: MemberRole };

/** History and live delivery can overlap. Event IDs are immutable PostgreSQL bigint keys. */
export function mergeActivityEvents(current: EventRecord[], incoming: EventRecord[]): EventRecord[] {
  const seen = new Set(current.map(event => event.id));
  const added: EventRecord[] = [];
  for (const event of incoming) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const { deck, proposal, rebase, ...data } = event.data;
    added.push({ ...event, data });
  }
  if (!added.length) return current;
  return [...added, ...current].sort((a, b) => Number(BigInt(b.id) - BigInt(a.id))).slice(0, 150);
}

function patchRebasedProposal(previous: Proposal, summary: ProposalSummary, rebase: ProposalRebaseDelta): Proposal | ProposalSummary {
  if (previous.status !== 'building' || summary.status !== 'building') return summary;
  if ((previous.version ?? 1) + 1 !== summary.version) return summary;
  if (previous.stream?.baseRevision !== rebase.previousBaseRevision || summary.stream?.baseRevision !== rebase.baseRevision) return summary;
  const draftRevision = previous.ops.length > 0 ? rebase.baseRevision + 1 : rebase.baseRevision;
  const { operationCount: _operationCount, warningCount: _warningCount, ...header } = summary;
  if (rebase.kind === 'slideField') {
    const index = previous.draft.slides.findIndex(slide => slide.id === rebase.slideId);
    if (index < 0) return summary;
    const slide = previous.draft.slides[index];
    const slides = previous.draft.slides.slice();
    slides[index] = {
      ...slide,
      [rebase.field]: rebase.value,
      version: slide.version + rebase.slideVersionDelta,
      fieldVersions: { ...slide.fieldVersions, [rebase.field]: rebase.fieldVersion },
    };
    return { ...previous, ...header, ops: previous.ops, readSet: previous.readSet, warnings: previous.warnings,
      draft: { ...previous.draft, revision: draftRevision, slides } };
  }
  return { ...previous, ...header, ops: previous.ops, readSet: previous.readSet, warnings: previous.warnings,
    draft: { ...previous.draft, revision: draftRevision, title: rebase.title,
      fieldVersions: { ...previous.draft.fieldVersions, title: rebase.fieldVersion } } };
}

export function useWorkspace(session: Session, previewId: string | null) {
  const userId = session.user.id, defaultWorkspaceId = session.user.defaultWorkspaceId, deckKey = `mappt.deck.${userId}`, workspaceKey = `mappt.workspace.${userId}`;
  const [deck, setDeck] = useState<Deck | null>(null);
  const [deckList, setDeckList] = useState<DeckSummary[]>([]);
  const [workspaceId, setWorkspaceId] = useState(() => { const saved = localStorage.getItem(workspaceKey); return session.workspaces.some(w=>w.id===saved) ? saved! : defaultWorkspaceId; });
  const workspaceIdRef = useRef(workspaceId); workspaceIdRef.current = workspaceId;
  const [access, setAccess] = useState<DeckAccess | null>(null), [presence, setPresence] = useState<{ id: string; name: string; role: MemberRole }[]>([]);
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [proposalNextCursor, setProposalNextCursor] = useState<string | null>(null);
  const [loadingMoreProposals, setLoadingMoreProposals] = useState(false);
  const [proposalFeedError, setProposalFeedError] = useState('');
  const [refreshingProposalIds, setRefreshingProposalIds] = useState<string[]>([]);
  const snapshots = useRef(new Map<string, Proposal>());
  const closedCapacityRef = useRef(50);
  const hasPaginatedRef = useRef(false);
  const proposalNextCursorRef = useRef<string | null>(null);
  const loadMoreInFlightRef = useRef<string | null>(null);
  const proposalFeedReadRef = useRef<{ id: string; generation: number; opened: number; result: Promise<void> } | null>(null);
  const detailInFlightRef = useRef(new Map<string, Promise<Proposal | null>>());
  const focusedId = previewId ?? proposals.find(p => p.status === 'building' || p.status === 'pending' || p.status === 'stopped')?.id;
  const focusRef = useRef(focusedId);
  focusRef.current = focusedId;
  const focusedSummary = proposals.find(p => p.id === focusedId);
  const cached = focusedId ? snapshots.current.get(focusedId) : undefined;
  const cachedStale = Boolean(cached && deck && isProposalPreviewStale(cached, deck.revision));
  const proposalDetail = cached
    && !cachedStale
    && Boolean(access)
    && cached.deckId === deck?.id
    && (!focusedSummary || compareProposalVersions(cached, focusedSummary) >= 0)
    ? cached
    : undefined;
  // Retain previous frame strictly for the SAME deck and SAME focused proposal while its newer version loads,
  // preventing 250ms canvas unmount flashes; immediately cleared on deck switch, exit, or access loss.
  const retainedProposalDetail = cached
    && !cachedStale
    && Boolean(access)
    && Boolean(deck)
    && cached.deckId === deck?.id
    && cached.id === focusedId
    ? cached
    : undefined;
  const proposalDetailUpdating = Boolean(
    focusedId &&
      (!proposalDetail ||
        (focusedSummary && compareProposalVersions(proposalDetail, focusedSummary) < 0) ||
        refreshingProposalIds.includes(focusedId)),
  );
  const proposalStale = cachedStale || Boolean(focusedSummary && deck && isProposalPreviewStale(focusedSummary, deck.revision));
  const [proposalError, setProposalError] = useState('');
  const [proposalAttempt, setProposalAttempt] = useState(0);
  const resetProposalState = useCallback(() => {
    snapshots.current.clear();
    closedCapacityRef.current = 50;
    hasPaginatedRef.current = false;
    proposalNextCursorRef.current = null;
    loadMoreInFlightRef.current = null;
    proposalFeedReadRef.current = null;
    detailInFlightRef.current.clear();
    setProposals([]);
    setProposalNextCursor(null);
    setLoadingMoreProposals(false);
    setProposalFeedError('');
    setRefreshingProposalIds([]);
    setProposalError('');
  }, []);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [tasks,setTasks] = useState<AgentTask[]>([]);
  const [commentSummary,setCommentSummary]=useState<{total:number;open:number;pages:Record<string,{total:number;open:number}>}>({total:0,open:0,pages:{}});
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [tabId] = useState(createTabId);
  const [queue] = useState(() => new PendingEdits(userId, localStorage, tabId));
  const [drafts] = useState(() => {
    const store = new EditDraftStore(userId, localStorage, tabId);
    store.setUndurableCheck((dId, key) => queue.hasUndurable(dId, key));
    return store;
  });
  const [pending, setPending] = useState(() => queue.list());
  const [hasActiveDraft, setHasActiveDraft] = useState(() => drafts.hasActive());
  const accessRef = useRef<DeckAccess | null>(null); accessRef.current = access;
  const deckRef = useRef<Deck | null>(null);
  const activeId = useRef<string | null>(null);
  const [history, setHistory] = useState<HistoryAction[]>([]);
  const { undoTarget, redoTarget } = useMemo(() => historyTargets(history), [history]);
  const historyEpoch = useRef(0);
  const loadGeneration = useRef(0);
  const activateDeck = useCallback((id: string | null) => {
    // Each navigation owns its reads, even when the same document reopens.
    loadGeneration.current++;
    if (activeId.current === id) return;
    activeId.current = id;
    historyEpoch.current++;
    setHistory([]);
    resetProposalState();
  }, [resetProposalState]);
  const recordAction = useCallback((deckId: string, epoch: number, action: HistoryAction) => {
    if (activeId.current === deckId && historyEpoch.current === epoch) setHistory(actions => addHistoryAction(actions, action));
  }, []);
  const inFlight = useRef(new Set<string>());
  const socketRef = useRef<WebSocket | null>(null), loadDeckRef = useRef<(id: string) => Promise<void>>(async () => {});
  const socketMode = useRef<'offline' | 'all' | 'active-deck'>('offline');
  const loadingId = useRef<string | null>(null);
  const announce = useCallback((deckId: string | null, revision?: number) => {
    const socket = socketRef.current;
    if (socketMode.current === 'offline' || socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ kind:'presence', deckId, revision }));
    return socketMode.current === 'active-deck';
  }, []);
  const rememberWorkspace = useCallback((id: string) => { workspaceIdRef.current = id; setWorkspaceId(id); localStorage.setItem(workspaceKey, id); }, [workspaceKey]);
  const notify = useCallback((text: string) => setMessage(text), []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 8000);
    return () => clearTimeout(timer);
  }, [message]);
  const installDeck = useCallback((value: Deck) => {
    if (activeId.current !== value.id) return;
    if (deckRef.current?.id === value.id && deckRef.current.revision > value.revision) return;
    const revisionChanged = deckRef.current?.id === value.id && deckRef.current.revision !== value.revision;
    deckRef.current = value;
    if (revisionChanged) {
      for (const [id, snap] of snapshots.current) {
        if (snap.deckId === value.id && isProposalPreviewStale(snap, value.revision)) {
          snapshots.current.delete(id);
        }
      }
    }
    setDeck(value);
    setDeckList(list => list.map(item => item.id === value.id ? { ...item, title: value.title, revision: value.revision, slide_count: value.slides.length } : item));
  }, []);
  const socketGeneration = useRef(0);
  const applyProposalFeed = useCallback((id: string, feed: ProposalFeed<ProposalSummary>) => {
    if (activeId.current !== id) return;
    setProposalFeedError('');
    const currentCursor = proposalNextCursorRef.current;
    let nextCursor = feed.nextCursor;
    if (hasPaginatedRef.current) {
      if (!feed.nextCursor) {
        nextCursor = null;
      } else if (currentCursor && isCursorOlder(currentCursor, feed.nextCursor)) {
        nextCursor = currentCursor;
      }
    }
    proposalNextCursorRef.current = nextCursor;
    setProposalNextCursor(nextCursor);
    setProposals(values => reconcileProposalFeed(values, feed, focusRef.current, Math.max(50, closedCapacityRef.current)));
  }, []);
  const refreshProposals = useCallback((id: string) => {
    const generation = socketGeneration.current, opened = loadGeneration.current;
    const existing = proposalFeedReadRef.current;
    if (existing?.id === id && existing.generation === generation && existing.opened === opened) return existing.result;
    const pageLimit = Math.min(100, Math.max(50, closedCapacityRef.current));
    const result = api<ProposalFeed<ProposalSummary>>(`/api/decks/${id}/proposals/feed?view=summary&limit=${pageLimit}`)
      .then(feed => {
        if (activeId.current !== id || generation !== socketGeneration.current || opened !== loadGeneration.current) return;
        applyProposalFeed(id, feed);
      })
      .finally(() => {
        if (proposalFeedReadRef.current?.result === result) proposalFeedReadRef.current = null;
      });
    proposalFeedReadRef.current = { id, generation, opened, result };
    return result;
  }, [applyProposalFeed]);
  const loadMoreProposals = useCallback(async () => {
    const id = activeId.current, cursor = proposalNextCursorRef.current;
    if (!id || !cursor || loadMoreInFlightRef.current) return;
    const opened = loadGeneration.current;
    loadMoreInFlightRef.current = cursor;
    setLoadingMoreProposals(true);
    setProposalFeedError('');
    try {
      const feed = await api<ProposalFeed<ProposalSummary>>(
        `/api/decks/${id}/proposals/feed?view=summary&includeActive=false&limit=50&cursor=${encodeURIComponent(cursor)}`,
      );
      if (activeId.current !== id || opened !== loadGeneration.current) return;
      hasPaginatedRef.current = true;
      closedCapacityRef.current += feed.history.length;
      proposalNextCursorRef.current = feed.nextCursor;
      setProposalNextCursor(feed.nextCursor);
      setProposals(values => {
        const activeCount = values.filter(isProposalActive).length;
        return mergeProposals(values, feed.history, focusRef.current, Math.max(100, activeCount + closedCapacityRef.current));
      });
    } catch (error) {
      if (activeId.current === id && opened === loadGeneration.current) {
        setProposalFeedError(error instanceof Error ? error.message : '加载更早提案记录失败');
      }
    } finally {
      if (loadMoreInFlightRef.current === cursor) loadMoreInFlightRef.current = null;
      if (activeId.current === id && opened === loadGeneration.current) setLoadingMoreProposals(false);
    }
  }, []);
  const installTasks=useCallback((id:string,next:AgentTask[])=>{if(activeId.current!==id)return;setTasks(values=>{const map=new Map(values.map(t=>[t.id,t]));for(const task of next){const old=map.get(task.id);if(!old||task.version>=old.version)map.set(task.id,task)}return [...map.values()].sort((a,b)=>Number(BigInt(b.seq)-BigInt(a.seq))).slice(0,30)})},[]);
  const refreshTasks=useCallback(async()=>{const id=activeId.current;if(!id)return;const result=await api<{tasks:AgentTask[]}>(`/api/decks/${id}/tasks`);installTasks(id,result.tasks)},[installTasks]);
  const installProposal = useCallback((value: Proposal | ProposalSummary, rebase?: ProposalRebaseDelta) => {
    if (activeId.current !== value.deckId) return;
    const cache = snapshots.current;
    const previous = cache.get(value.id);
    if (previous && compareProposalVersions(value, previous) < 0) return;
    const next = !('draft' in value) && previous && rebase ? patchRebasedProposal(previous, value, rebase) : value;
    if ('draft' in next) {
      if (isProposalActive(next) || next.id === focusRef.current) {
        cache.delete(next.id);
        cache.set(next.id, next);
        if (cache.size > 2) {
          // Preserve the displayed draft when a different agent pushes a snapshot.
          const oldest = [...cache.keys()].find(id => id !== focusRef.current && id !== next.id);
          if (oldest !== undefined) cache.delete(oldest);
        }
      } else {
        cache.delete(next.id);
      }
    }
    setProposals(values => {
      const activeCount = values.filter(isProposalActive).length + (isProposalActive(next) ? 1 : 0);
      return mergeProposals(values, [next], focusRef.current, Math.max(100, activeCount + closedCapacityRef.current));
    });
  }, []);
  const refreshProposal = useCallback(async (id: string): Promise<Proposal | null> => {
    const currentDeckId = activeId.current;
    if (!currentDeckId) return null;
    const revKey = `${currentDeckId}:${id}:${deckRef.current?.revision ?? 0}`;
    const existing = detailInFlightRef.current.get(revKey);
    if (existing) return existing;
    const opened = loadGeneration.current;
    setRefreshingProposalIds(ids => ids.includes(id) ? ids : [...ids, id]);
    const request = api<Proposal>(`/api/proposals/${id}`)
      .then(value => {
        if (opened !== loadGeneration.current || activeId.current !== currentDeckId || value.deckId !== currentDeckId) return null;
        installProposal(value);
        return value;
      })
      .catch(error => {
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          snapshots.current.delete(id);
          setProposals(values => values.filter(v => v.id !== id));
        }
        if (opened === loadGeneration.current && activeId.current === currentDeckId) {
          notify(error instanceof Error ? error.message : '刷新合并预览失败');
        }
        return null;
      })
      .finally(() => {
        detailInFlightRef.current.delete(revKey);
        if (opened === loadGeneration.current && activeId.current === currentDeckId) {
          setRefreshingProposalIds(ids => ids.filter(item => item !== id));
        }
      });
    detailInFlightRef.current.set(revKey, request);
    return request;
  }, [installProposal, notify]);
  const focusedVersion = focusedSummary?.version, focusedAt = focusedSummary?.updatedAt, deckId = deck?.id, deckRevision = deck?.revision;
  useEffect(() => {
    setProposalError('');
    if (!focusedId || !deckId || !access || activeId.current !== deckId || proposalDetail) return;
    const controller = new AbortController();
    void api<Proposal>(`/api/proposals/${focusedId}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) }).then(value => {
      if (controller.signal.aborted) return;
      if (value.deckId !== deckId) throw new Error('提案不属于当前文稿');
      installProposal(value);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        snapshots.current.delete(focusedId);
        setProposals(values => values.filter(v => v.id !== focusedId));
      }
      setProposalError(error.message || '草稿加载失败');
    });
    return () => controller.abort();
  }, [focusedId, focusedVersion, focusedAt, deckId, deckRevision, access, proposalDetail, proposalAttempt, previewId, installProposal]);
  const catalog = useCallback(async (generation?: number) => {
    const { decks } = await api<{ decks: DeckSummary[] }>('/api/decks');
    if (generation === undefined || generation === loadGeneration.current) setDeckList(decks);
    return decks;
  }, []);
  const refreshComments=useCallback(async()=>{const id=activeId.current;if(!id)return;const summary=await api<typeof commentSummary>(`/api/decks/${id}/comments/summary`);if(activeId.current===id)setCommentSummary(summary)},[]);
  const recoverAccess = useCallback(async () => {
    const generation = loadGeneration.current;
    const list = await catalog(generation), id = activeId.current;
    if (generation !== loadGeneration.current) return;
    if (id && list.some(d => d.id === id)) return;
    activateDeck(null); deckRef.current = null; setDeck(null); setAccess(null); setPresence([]); resetProposalState(); setEvents([]);setTasks([]);setCommentSummary({total:0,open:0,pages:{}});
    const next = list.find(d => d.workspace_id === workspaceIdRef.current) ?? list.find(d => d.workspace_id === defaultWorkspaceId);
    if (next) await loadDeckRef.current(next.id); else { rememberWorkspace(defaultWorkspaceId); setLoading(false); }
  }, [catalog, defaultWorkspaceId, rememberWorkspace, activateDeck, resetProposalState]);
  const readActivity = useCallback(async (id: string) => {
    const generation = socketGeneration.current, opened = loadGeneration.current;
    const pageLimit = Math.min(100, Math.max(50, closedCapacityRef.current));
    const [proposalResult, eventResult, online, summary, taskResult] = await Promise.all([
      api<ProposalFeed<ProposalSummary>>(`/api/decks/${id}/proposals/feed?view=summary&limit=${pageLimit}`),
      api<{ events: EventRecord[] }>(`/api/decks/${id}/events?view=activity`),
      api<{ members: typeof presence }>(`/api/decks/${id}/presence`),
      api<typeof commentSummary>(`/api/decks/${id}/comments/summary`),
      api<{ tasks: AgentTask[] }>(`/api/decks/${id}/tasks`),
    ]);
    if (activeId.current !== id || generation !== socketGeneration.current || opened !== loadGeneration.current) return;
    setPresence(online.members);
    applyProposalFeed(id, proposalResult);
    setEvents(values => mergeActivityEvents(values, eventResult.events));
    setCommentSummary(summary);
    installTasks(id, taskResult.tasks);
  }, [installTasks, applyProposalFeed]);
  const activityRead = useRef<{ id: string; generation: number; opened: number; result: Promise<void> } | null>(null);
  const refreshActivity = useCallback((id: string) => {
    const generation = socketGeneration.current, opened = loadGeneration.current, existing = activityRead.current;
    if (existing?.id === id && existing.generation === generation && existing.opened === opened) return existing.result;
    const result = readActivity(id).catch(error => {
      if (opened === loadGeneration.current && generation === socketGeneration.current) throw error;
    }).finally(() => {
      if (activityRead.current?.result === result) activityRead.current = null;
    });
    activityRead.current = { id, generation, opened, result };
    return result;
  }, [readActivity]);
  const refresh = useCallback(async () => {
    const id = activeId.current, opened = loadGeneration.current;
    if (!id) return;
    try {
      const [value, permissions] = await Promise.all([
        api<Deck>(`/api/decks/${id}`), api<DeckAccess>(`/api/decks/${id}/access`), refreshActivity(id),
      ]);
      if (opened !== loadGeneration.current) return;
      installDeck(value); setAccess(permissions);
    } catch (e) {
      if (opened !== loadGeneration.current) return;
      if (e instanceof ApiError && [403,404].includes(e.status)) { await recoverAccess(); return; }
      throw e;
    }
  }, [installDeck, recoverAccess, refreshActivity]);
  const loadDeck = useCallback(async (id: string) => {
    activateDeck(id);
    const opened = loadGeneration.current;
    loadingId.current = id;
    resetProposalState();
    deckRef.current = null;
    setLoading(true); setEvents([]);setTasks([]);
    setCommentSummary({total:0,open:0,pages:{}});
    try {
      const [value, permissions] = await Promise.all([api<Deck>(`/api/decks/${id}`), api<DeckAccess>(`/api/decks/${id}/access`)]);
      if (opened !== loadGeneration.current) return;
      installDeck(value); setAccess(permissions); rememberWorkspace(permissions.workspaceId); setLoading(false);
      localStorage.setItem(deckKey, id);
      if (permissions.canEdit) void retryRef.current();
      if (!announce(id, value.revision)) await refreshActivity(id);
    } catch (error) {
      if (opened !== loadGeneration.current) return;
      if (error instanceof ApiError && [403,404].includes(error.status)) await recoverAccess();
      else notify(error instanceof Error ? error.message : '文稿加载失败');
    }
    finally { if (opened === loadGeneration.current) { loadingId.current = null; setLoading(false); } }
  }, [installDeck, refreshActivity, recoverAccess, notify, deckKey, rememberWorkspace, announce]);
  loadDeckRef.current = loadDeck;
  useEffect(() => {
    void catalog().then(list => {
      if (userId === 'local-editor' && !localStorage.getItem(deckKey) && localStorage.getItem('mappt.deck')) { localStorage.setItem(deckKey, localStorage.getItem('mappt.deck')!); localStorage.removeItem('mappt.deck'); }
      const selected = list.filter(d => d.workspace_id === workspaceIdRef.current), saved = localStorage.getItem(deckKey);
      const id = selected.find(item => item.id === saved)?.id ?? selected.find(item => item.id === 'deck_welcome')?.id ?? selected[0]?.id;
      if (id) void loadDeck(id); else setLoading(false);
    }).catch(error => { notify(error.message); setLoading(false); });
  }, [loadDeck, notify, catalog, deckKey, userId]);
  const publishPending = useCallback(() => {
    setPending(queue.list());
    if (queue.storageError) { queue.storageError = false; notify('浏览器存储空间不足，请保持页面开启并重试保存'); }
  }, [queue, notify]);
  const notifyStorageFull = useCallback(() => {
    drafts.storageError = false;
    queue.storageError = false;
    notify('浏览器存储空间不足，当前候选仅保留在页面内存中，请保持页面开启并尽快保存');
  }, [drafts, queue, notify]);
  const preserveReadOnlyDraft = useCallback((targetDeckId: string, idempotencyKey: string, base: Deck, ops: Operation[]) => {
    try {
      queue.enqueueConflictCandidate(
        targetDeckId,
        { idempotencyKey, readSet: dependenciesFor(base, ops), ops },
        '当前没有编辑权限，本地候选已保留',
      );
      publishPending();
    } catch {}
  }, [queue, publishPending]);
  useEffect(() => {
    const syncDraftState = () => {
      setHasActiveDraft(drafts.hasActive(activeId.current ?? undefined));
      if (drafts.storageError) {
        drafts.storageError = false;
        notify('浏览器存储空间不足，当前候选仅保留在页面内存中，请保持页面开启并尽快保存');
      }
    };
    syncDraftState();
    return drafts.subscribe(syncDraftState);
  }, [drafts, notify, deck?.id]);
  useEffect(() => () => { drafts.dispose(); }, [drafts]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.hasMemoryOnly() && !drafts.hasMemoryOnly()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [queue, drafts]);
  useEffect(() => {
    const onPageHide = () => {
      const promoted = drafts.promoteOwnToQueue(queue, draft =>
        accessRef.current && draft.deckId === activeId.current && !accessRef.current.canEdit
          ? queue.enqueueConflictCandidate(
              draft.deckId,
              { idempotencyKey: draft.idempotencyKey, readSet: draft.readSet, ops: draft.ops },
              '当前没有编辑权限，本地候选已保留',
            )
          : queue.enqueue(
              draft.deckId,
              draft.idempotencyKey,
              () => ({ idempotencyKey: draft.idempotencyKey, readSet: draft.readSet, ops: draft.ops }),
              { status: 'failed', originTabId: drafts.tabId, delivery: 'unsent' },
            ),
      );
      if (promoted.length) setPending(queue.list());
    };
    const onPageShow = () => {
      drafts.pageHidden = false;
      queue.sync();
      publishPending();
      void retryRef.current();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [drafts, queue, publishPending]);
  useEffect(() => {
    let stopped = false;
    void drafts.recoverCrashedToQueue(queue).then(count => {
      if (stopped || !count) return;
      publishPending();
      notify('检测到异常关闭前未提交的本地草稿，已保留在待处理修改中');
    });
    return () => { stopped = true; };
  }, [drafts, queue, publishPending, notify]);
  useEffect(() => {
    if (!deck?.id || !access || access.canEdit) return;
    const activeList = drafts.listActive(deck.id);
    if (!activeList.length) return;
    for (const draft of activeList) {
      queue.enqueueConflictCandidate(
        draft.deckId,
        { idempotencyKey: draft.idempotencyKey, readSet: draft.readSet, ops: draft.ops },
        '当前没有编辑权限，本地候选已保留',
      );
      drafts.remove(draft.draftId);
    }
    publishPending();
    notify('当前没有编辑权限，候选内容仍保留。');
  }, [access, deck?.id, drafts, queue, publishPending, notify]);
  useEffect(() => {
    function updated(event: StorageEvent) {
      if (event.storageArea === localStorage && queue.observes(event.key)) { queue.sync(event.key); publishPending(); }
    }
    window.addEventListener('storage', updated);
    queue.sync(); publishPending();
    return () => window.removeEventListener('storage', updated);
  }, [queue, publishPending]);
  const sendPending = useCallback(async (item: PendingEdit): Promise<string | null> => {
    const current = queue.get(item.deckId, item.batch.idempotencyKey) ?? item;
    if (current.followsKey) {
      const predecessor = queue.get(current.deckId, current.followsKey);
      if (predecessor) {
        if (predecessor.status === 'failed') {
          queue.update(current, 'failed', '等待前序修改确认');
          publishPending();
          return await sendPending(predecessor);
        }
        if (predecessor.status === 'sending') {
          queue.update(current, 'failed', '等待前序修改确认');
          publishPending();
          return null;
        }
      }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      queue.update(current, 'failed', '当前处于离线状态，联网后自动保存');
      publishPending();
      return null;
    }
    const key = current.batch.idempotencyKey, requestId = `${current.deckId}:${key}`;
    if (inFlight.current.has(requestId)) return null;
    const dispatched = queue.markDispatched(current);
    if (!dispatched) return null;
    const epoch = historyEpoch.current;
    inFlight.current.add(requestId); publishPending();
    try {
      const result = await api<EditResponse>(`/api/decks/${dispatched.deckId}/operations`, { method: 'POST', headers: { ...summaryHeaders, 'X-Mappt-User': userId }, body: JSON.stringify(dispatched.batch) });
      installDeck(result.deck);
      recordAction(dispatched.deckId, epoch, { kind: 'edit', ...result.operation });
      const nextVersions = new Map<string, number>();
      let canRebase = true;
      for (const dep of dispatched.batch.readSet) {
        try {
          const actual = fieldVersion(result.deck, dep.targetId, dep.field);
          if (result.duplicate && actual !== dep.version + 1) { canRebase = false; break; }
          nextVersions.set(`${dep.targetId}:${dep.field}`, actual);
        } catch { canRebase = false; break; }
      }
      queue.remove(dispatched.deckId, key);
      drafts.purgeRetained(dispatched.deckId, key);
      const followers = queue.rebaseFollowers(dispatched.deckId, key, canRebase ? nextVersions : null);
      if (current.status === 'failed' && current.error !== '等待前序修改确认' && !followers.length) notify('连接已恢复，待提交修改已保存');
      let lastOperationId: string | null = result.operation.id;
      inFlight.current.delete(requestId);
      publishPending();
      for (const follower of followers) {
        const followerOp = await sendPending(follower);
        if (followerOp) lastOperationId = followerOp;
      }
      return lastOperationId;
    } catch (error) {
      const conflict = error instanceof ApiError && [403, 409, 410, 422].includes(error.status);
      const errorText = error instanceof Error ? error.message : '网络连接中断';
      if (conflict && queue.failFollowersOnConflict(dispatched.deckId, key, errorText)) {
        notify(`修改未应用：${errorText}。本地候选已保留。`);
      } else if (queue.update(dispatched, conflict ? 'conflict' : 'failed', errorText)) {
        notify(conflict ? `修改未应用：${errorText}。本地候选已保留。` : '保存失败，修改已保留在本机，可重新提交');
      }
      if (typeof navigator === 'undefined' || navigator.onLine !== false) await refresh().catch(() => {});
      return null;
    } finally { inFlight.current.delete(requestId); publishPending(); }
  }, [installDeck, queue, drafts, publishPending, notify, refresh, userId, recordAction]);
  const submit = useCallback(async (ops: Operation[], base?: Deck, idempotencyKey = uid('edit')) => {
    const snapshot = base ?? deckRef.current;
    if (!snapshot) return null;
    if (snapshot.id !== activeId.current) {
      if (drafts.hasDraftWithKey(snapshot.id, idempotencyKey)) {
        try {
          queue.enqueueConflictCandidate(
            snapshot.id,
            { idempotencyKey, readSet: dependenciesFor(snapshot, ops), ops },
            '切换文稿时未提交的候选已保留，请确认后处理',
          );
          drafts.removeByKey(snapshot.id, idempotencyKey);
          publishPending();
        } catch {}
      }
      return null;
    }
    try {
      const item = queue.enqueue(snapshot.id, idempotencyKey, () => ({ idempotencyKey, readSet: dependenciesFor(snapshot, ops), ops }));
      return await sendPending(item);
    } catch (error) { notify(error instanceof Error ? error.message : '修改无效'); return null; }
  }, [queue, drafts, sendPending, publishPending, notify]);
  const retry = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    queue.sync();
    for (const item of queue.list()) {
      if (item.status === 'conflict') continue;
      const latest = queue.get(item.deckId, item.batch.idempotencyKey);
      if (latest && latest.status !== 'conflict') await sendPending(latest);
    }
  }, [queue, sendPending]);
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function connect() {
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/events/ws`);
      socketRef.current = socket;
      socket.onopen = () => socket!.send(JSON.stringify({ kind: 'authenticate', eventScope:'active-deck', proposalView:'summary' }));
      socket.onmessage = event => {
        const value = JSON.parse(event.data);
        if (value.kind === 'connected') {
          const reconnect = socketGeneration.current > 0;
          socketGeneration.current++;
          setConnected(true);
          socketMode.current = value.eventScope === 'active-deck' ? 'active-deck' : 'all';
          const id = activeId.current;
          if (id && (socketMode.current === 'all' || loadingId.current !== id || deckRef.current?.id === id)) {
            announce(id, deckRef.current?.id === id ? deckRef.current.revision : undefined);
          }
          if (socketMode.current === 'all') void refreshRef.current().catch(() => {});
          if (reconnect) void recoverAccess().catch(() => {});
          void retryRef.current();
          return;
        }
        if (value.kind === 'subscription.ready') {
          if (value.deckId !== activeId.current) return;
          socketGeneration.current++;
          if (value.data.deck) installDeck(value.data.deck);
          setAccess(value.data.access);
          void refreshActivity(value.deckId).catch(error => notify(error.message));
          return;
        }
        if (value.kind === 'presence.changed') { if (value.deckId === activeId.current) setPresence(value.data.members); return; }
        if (value.kind === 'auto_approve.changed') {
          if (value.deckId === activeId.current && value.data?.state) publishRemoteAutoApprove(userId, value.deckId, value.data.state);
          return;
        }
        if (value.kind === 'access.revoked' || value.kind === 'access.changed') {
          if (value.kind === 'access.revoked' && value.deckId === activeId.current) {
            setAccess(null);
            resetProposalState();
          }
          void recoverAccess().then(() => value.deckId === activeId.current ? refreshRef.current() : undefined).catch(() => {});
          window.dispatchEvent(new Event('mappt.access.changed'));
          return;
        }
        if (value.deckId !== activeId.current) {
          if (value.kind === 'deck.created') void catalog().catch(() => {});
          return;
        }
        const snapshot = value.data.proposal;
        setEvents(list => mergeActivityEvents(list, [value]));
        if (value.data.deck) installDeck(value.data.deck);
        if (value.kind==='comments.changed') void refreshComments().catch(()=>{});
        if (value.kind==='task.changed' || value.kind==='visual.workflow.changed') {
          void refreshTasks().catch(()=>{});
          if (value.kind==='visual.workflow.changed') {
            void refreshProposals(value.deckId).catch(()=>{});
            window.dispatchEvent(new CustomEvent('mappt.visual.changed', { detail: value }));
          }
        }
        if (value.kind.startsWith('proposal.')) {
          if (snapshot) installProposal(snapshot, value.data.rebase as ProposalRebaseDelta | undefined);
          else void refreshProposals(value.deckId).catch(() => {});
          if (value.kind === 'proposal.started') void refreshTasks().catch(() => {});
        }
      };
      socket.onclose = event => {
        if (stopped) return;
        const scoped = socketMode.current === 'active-deck';
        socketMode.current = 'offline';
        setConnected(false);
        if (event.code === 1008) window.dispatchEvent(new Event('mappt.auth.expired'));
        else if (scoped && activeId.current) void refreshActivity(activeId.current).catch(() => {});
        timer = setTimeout(connect, 1500);
      };
      socket.onerror = () => socket?.close();
    }
    connect();
    const online = () => { void retryRef.current(); void refreshRef.current().catch(() => {}); };
    window.addEventListener('online', online);
    return () => { stopped = true; socketMode.current = 'offline'; clearTimeout(timer); socket?.close(); window.removeEventListener('online', online); };
  }, [installDeck, installProposal, refreshProposals, catalog, recoverAccess, refreshComments, refreshTasks, refreshActivity, announce, notify, userId]);
  const decide = useCallback(async (proposal: ProposalSummary, action: 'apply' | 'reject', options?: { autoApproved?: boolean; reviewedRevision?: number }) => {
    if (activeId.current !== proposal.deckId) return null;
    const epoch = historyEpoch.current;
    const cachedSnap = snapshots.current.get(proposal.id);
    const latestKnown = cachedSnap && compareProposalVersions(cachedSnap, proposal) >= 0 ? cachedSnap : proposal;
    const expectedVersion = latestKnown.version;
    // Never auto-fill reviewedRevision to bypass reviewRequired; only forward an explicitly confirmed reviewedRevision.
    const reviewedRevision = action === 'apply' && !options?.autoApproved ? options?.reviewedRevision : undefined;
    const suffix = action === 'apply'
      ? `_v${expectedVersion ?? 1}_r${reviewedRevision ?? 0}${options?.autoApproved ? '_auto' : ''}`
      : '';
    try {
      const result = await api<{ deck: Deck; proposal: Proposal | ProposalSummary; operation?: CommittedOperation }>(
        `/api/proposals/${proposal.id}/${action}`,
        {
          method: 'POST',
          headers: { ...summaryHeaders, 'X-Mappt-User': userId },
          body: JSON.stringify({
            idempotencyKey: `decision_${proposal.id}_${action}${suffix}`,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            ...(reviewedRevision !== undefined ? { reviewedRevision } : {}),
            ...(options?.autoApproved ? { autoApproved: true } : {}),
          }),
        },
      );
      installDeck(result.deck);
      installProposal(result.proposal);
      if (result.operation) recordAction(proposal.deckId, epoch, { kind: 'edit', ...result.operation });
      return { outcome: 'decided' as const, proposal: result.proposal };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.payload) {
        if (error.payload.deck) installDeck(error.payload.deck);
        if (error.payload.proposal) installProposal(error.payload.proposal);
        if (error.payload.code === 'REVIEW_REQUIRED') {
          notify(error.message || '正式文稿已更新，已刷新合并预览，请检查后再次确认应用');
          return { outcome: 'review_required' as const, proposal: error.payload.proposal as Proposal | ProposalSummary };
        }
        if (options?.autoApproved && error.payload.code === 'AUTO_APPROVE_BLOCKED') {
          return null;
        }
      }
      notify(error instanceof Error ? error.message : '提案处理失败');
      await refresh().catch(() => {});
      return null;
    }
  }, [installDeck, installProposal, refresh, notify, userId, recordAction]);
  const undoOperation = useCallback(async (operationId: string, redo: boolean) => {
    const deckId = activeId.current, epoch = historyEpoch.current;
    if (!deckId) return null;
    try {
      const result = await api<EditResponse>(`/api/decks/${deckId}/undo/${operationId}`, { method: 'POST', headers: { ...summaryHeaders, 'X-Mappt-User': userId }, body: JSON.stringify({ idempotencyKey: `undo_${operationId}` }) });
      installDeck(result.deck);
      recordAction(deckId, epoch, { kind: redo ? 'redo' : 'undo', target: operationId, ...result.operation });
      return result.operation.id;
    } catch (error) { notify(error instanceof Error ? error.message : '无法撤销'); await refresh(); return null; }
  }, [installDeck, notify, refresh, recordAction, userId]);
  const stopDraft = useCallback(async (proposal: ProposalSummary) => {
    try { const result = await api<{proposal:Proposal}>(`/api/proposals/${proposal.id}/stop`, { method: 'POST', body: '{}' }); installProposal(result.proposal); await refreshTasks(); }
    catch (error) { notify(error instanceof Error ? error.message : '停止失败，请重试'); }
  }, [notify, refreshTasks, installProposal]);
  const openCreatedDeck = useCallback(async (value: Deck) => {
    await catalog();
    await loadDeck(value.id);
  }, [loadDeck, catalog]);
  const create = useCallback(async () => {
    try {
      const value = await api<Deck>('/api/decks', { method: 'POST', headers: { 'X-Mappt-User': userId }, body: JSON.stringify({ title: '未命名演示', workspaceId: workspaceIdRef.current }) });
      await openCreatedDeck(value);
    } catch (error) { notify(error instanceof Error ? error.message : '新建失败'); }
  }, [openCreatedDeck, notify, userId]);
  const selectWorkspace = useCallback(async (id: string) => {
    rememberWorkspace(id); activateDeck(null); deckRef.current = null; setDeck(null); setAccess(null); setPresence([]); resetProposalState(); setEvents([]);setTasks([]);setCommentSummary({total:0,open:0,pages:{}});
    announce(null);
    const generation = loadGeneration.current, list = await catalog(generation);
    if (generation !== loadGeneration.current) return;
    const first = list.find(d => d.workspace_id === id);
    if (first) await loadDeck(first.id); else setLoading(false);
  }, [rememberWorkspace, catalog, loadDeck, announce, activateDeck, resetProposalState]);
  return { deck, deckRef, deckList, workspaceId, selectWorkspace, access, presence, proposals, events, tasks, refreshTasks, proposalDetail, retainedProposalDetail, proposalDetailUpdating, proposalStale, proposalError,
    refreshingProposalIds, refreshProposal, hasMoreProposals: Boolean(proposalNextCursor), loadingMoreProposals, proposalFeedError, loadMoreProposals,
    retryProposal: () => setProposalAttempt(n => n + 1), commentSummary, refreshComments, connected, loading, message, notify,
    pending, drafts, hasActiveDraft, notifyStorageFull, preserveReadOnlyDraft, submit, retry, decide, stopDraft, undoTarget, redoTarget, undoOperation, create, openCreatedDeck, loadDeck, refresh,
    discardPending: (key: string) => { if (activeId.current) { queue.remove(activeId.current, key); drafts.purgeRetained(activeId.current, key); publishPending(); } } };
}
