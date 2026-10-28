import { useCallback, useEffect, useRef, useState } from 'react';
import { dependenciesFor, type Batch, type Deck, type Operation } from '@mappt/document';
import type { EventRecord, Proposal } from '../../api/src/store.ts';
import { api, ApiError, type Session } from './api.ts';
import type { DeckAccess, MemberRole } from '../../api/src/auth.ts';
import type { AgentTask } from '../../api/src/tasks.ts';

export const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
type Pending = { deckId: string; batch: Batch; status: 'sending' | 'failed' | 'conflict'; error?: string };
type DeckSummary = { id: string; title: string; revision: number; slide_count: number; workspace_id: string; workspace_name?: string; role?: MemberRole };
function readPending(pendingKey: string, legacy: boolean): Pending[] {
  try {
    if (legacy && !localStorage.getItem(pendingKey) && localStorage.getItem('mappt.pending.v1')) { localStorage.setItem(pendingKey, localStorage.getItem('mappt.pending.v1')!); localStorage.removeItem('mappt.pending.v1'); }
    const value = JSON.parse(localStorage.getItem(pendingKey) ?? '[]');
    return Array.isArray(value) ? value.map(item => ({ ...item, status: 'failed' })) : [];
  } catch { return []; }
}
export function useWorkspace(session: Session) {
  const userId = session.user.id, defaultWorkspaceId = session.user.defaultWorkspaceId, pendingKey = `mappt.pending.v1.${userId}`, deckKey = `mappt.deck.${userId}`, workspaceKey = `mappt.workspace.${userId}`;
  const [deck, setDeck] = useState<Deck | null>(null);
  const [deckList, setDeckList] = useState<DeckSummary[]>([]);
  const [workspaceId, setWorkspaceId] = useState(() => { const saved = localStorage.getItem(workspaceKey); return session.workspaces.some(w=>w.id===saved) ? saved! : defaultWorkspaceId; });
  const workspaceIdRef = useRef(workspaceId); workspaceIdRef.current = workspaceId;
  const [access, setAccess] = useState<DeckAccess | null>(null), [presence, setPresence] = useState<{ id: string; name: string; role: MemberRole }[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [tasks,setTasks] = useState<AgentTask[]>([]);
  const [commentSummary,setCommentSummary]=useState<{total:number;open:number;pages:Record<string,{total:number;open:number}>}>({total:0,open:0,pages:{}});
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Pending[]>(() => readPending(pendingKey, userId === 'local-editor'));
  const pendingRef = useRef(pending);
  const deckRef = useRef<Deck | null>(null);
  const activeId = useRef<string | null>(null);
  const inFlight = useRef(new Set<string>());
  const socketRef = useRef<WebSocket | null>(null), loadDeckRef = useRef<(id: string) => Promise<void>>(async () => {});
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
    deckRef.current = value;
    setDeck(value);
    setDeckList(list => list.map(item => item.id === value.id ? { ...item, title: value.title, revision: value.revision, slide_count: value.slides.length } : item));
  }, []);
  const refreshProposals = useCallback(async (id: string) => {
    const result = await api(`/api/decks/${id}/proposals`);
    if (activeId.current === id) setProposals(result.proposals);
  }, []);
  const installTasks=useCallback((id:string,next:AgentTask[])=>{if(activeId.current!==id)return;setTasks(values=>{const map=new Map(values.map(t=>[t.id,t]));for(const task of next){const old=map.get(task.id);if(!old||task.version>=old.version)map.set(task.id,task)}return [...map.values()].sort((a,b)=>Number(BigInt(b.seq)-BigInt(a.seq))).slice(0,30)})},[]);
  const refreshTasks=useCallback(async()=>{const id=activeId.current;if(!id)return;const result=await api<{tasks:AgentTask[]}>(`/api/decks/${id}/tasks`);installTasks(id,result.tasks)},[installTasks]);
  const loadProposal=useCallback(async(id:string)=>{const result=await api<Proposal>(`/api/proposals/${id}`);if(activeId.current===result.deckId)setProposals(values=>[result,...values.filter(p=>p.id!==result.id)]);return result},[]);
  const catalog = useCallback(async () => { const result = await api<{ decks: DeckSummary[] }>('/api/decks'); setDeckList(result.decks); return result.decks; }, []);
  const refreshComments=useCallback(async()=>{const id=activeId.current;if(!id)return;const summary=await api<typeof commentSummary>(`/api/decks/${id}/comments/summary`);if(activeId.current===id)setCommentSummary(summary)},[]);
  const recoverAccess = useCallback(async () => {
    const list = await catalog(), id = activeId.current;
    if (id && list.some(d => d.id === id)) return;
    activeId.current = null; deckRef.current = null; setDeck(null); setAccess(null); setPresence([]); setProposals([]); setEvents([]);setTasks([]);setCommentSummary({total:0,open:0,pages:{}});
    const next = list.find(d => d.workspace_id === workspaceIdRef.current) ?? list.find(d => d.workspace_id === defaultWorkspaceId);
    if (next) await loadDeckRef.current(next.id); else { rememberWorkspace(defaultWorkspaceId); setLoading(false); }
  }, [catalog, defaultWorkspaceId, rememberWorkspace]);
  const refresh = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    try {
      const [value, proposalResult, eventResult, permissions, online, summary, taskResult] = await Promise.all([
        api<Deck>(`/api/decks/${id}`), api(`/api/decks/${id}/proposals`), api(`/api/decks/${id}/events`), api<DeckAccess>(`/api/decks/${id}/access`), api(`/api/decks/${id}/presence`), api<typeof commentSummary>(`/api/decks/${id}/comments/summary`),
        api<{tasks:AgentTask[]}>(`/api/decks/${id}/tasks`),
      ]);
      if (activeId.current !== id) return;
      installDeck(value); setAccess(permissions); setPresence(online.members); setProposals(proposalResult.proposals); setEvents(eventResult.events);setCommentSummary(summary);installTasks(id,taskResult.tasks);
    } catch (e) { if (e instanceof ApiError && [403,404].includes(e.status)) { await recoverAccess(); return; } throw e; }
  }, [installDeck, recoverAccess, installTasks]);
  const loadDeck = useCallback(async (id: string) => {
    activeId.current = id;
    deckRef.current = null;
    setLoading(true); setProposals([]); setEvents([]);setTasks([]);
    setCommentSummary({total:0,open:0,pages:{}});
    try {
      const [value, permissions] = await Promise.all([api<Deck>(`/api/decks/${id}`), api<DeckAccess>(`/api/decks/${id}/access`)]);
      if (activeId.current !== id) return;
      installDeck(value); setAccess(permissions); rememberWorkspace(permissions.workspaceId);
      localStorage.setItem(deckKey, id);
      if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ kind: 'presence', deckId: id }));
      await refresh();
    } catch (error) { notify(error instanceof Error ? error.message : '文稿加载失败'); }
    finally { if (activeId.current === id) setLoading(false); }
  }, [installDeck, refresh, notify, deckKey, rememberWorkspace]);
  loadDeckRef.current = loadDeck;
  useEffect(() => {
    void catalog().then(list => {
      if (userId === 'local-editor' && !localStorage.getItem(deckKey) && localStorage.getItem('mappt.deck')) { localStorage.setItem(deckKey, localStorage.getItem('mappt.deck')!); localStorage.removeItem('mappt.deck'); }
      const selected = list.filter(d => d.workspace_id === workspaceIdRef.current), saved = localStorage.getItem(deckKey);
      const id = selected.find(item => item.id === saved)?.id ?? selected.find(item => item.id === 'deck_welcome')?.id ?? selected[0]?.id;
      if (id) void loadDeck(id); else setLoading(false);
    }).catch(error => { notify(error.message); setLoading(false); });
  }, [loadDeck, notify, catalog, deckKey, userId]);
  const savePending = useCallback((items: Pending[]) => {
    pendingRef.current = items; setPending(items);
    try { localStorage.setItem(pendingKey, JSON.stringify(items)); }
    catch { notify('浏览器存储空间不足，请保持页面开启并重试保存'); }
  }, [notify, pendingKey]);
  const sendPending = useCallback(async (item: Pending) => {
    const key = item.batch.idempotencyKey;
    if (inFlight.current.has(key)) return null;
    inFlight.current.add(key);
    savePending(pendingRef.current.map(p => p.batch.idempotencyKey === key ? { ...p, status: 'sending' } : p));
    try {
      const result = await api(`/api/decks/${item.deckId}/operations`, { method: 'POST', headers: { 'X-Mappt-User': userId }, body: JSON.stringify(item.batch) });
      installDeck(result.deck);
      savePending(pendingRef.current.filter(p => p.batch.idempotencyKey !== key));
      if (item.status === 'failed') notify('连接已恢复，待提交修改已保存');
      return result.operation.id as string;
    } catch (error) {
      const conflict = error instanceof ApiError && [403, 409, 410, 422].includes(error.status);
      const errorText = error instanceof Error ? error.message : '网络连接中断';
      savePending(pendingRef.current.map(p => p.batch.idempotencyKey === key ? { ...p, status: conflict ? 'conflict' : 'failed', error: errorText } : p));
      notify(conflict ? `修改未应用：${errorText}。本地候选已保留。` : '保存失败，修改已保留在本机，可重新提交');
      await refresh().catch(() => {});
      return null;
    } finally { inFlight.current.delete(key); }
  }, [installDeck, savePending, notify, refresh, userId]);
  const submit = useCallback(async (ops: Operation[], base?: Deck, idempotencyKey = uid('edit')) => {
    const snapshot = base ?? deckRef.current;
    if (!snapshot || snapshot.id !== activeId.current) return null;
    try {
      const existing = pendingRef.current.find(p => p.batch.idempotencyKey === idempotencyKey && p.deckId === snapshot.id);
      if (existing) return await sendPending(existing);
      const item: Pending = { deckId: snapshot.id, status: 'sending', batch: {
        idempotencyKey, readSet: dependenciesFor(snapshot, ops), ops,
      } };
      savePending([...pendingRef.current, item]);
      return await sendPending(item);
    } catch (error) { notify(error instanceof Error ? error.message : '修改无效'); return null; }
  }, [savePending, sendPending, notify]);
  const retry = useCallback(async () => {
    for (const item of [...pendingRef.current]) if (item.status !== 'conflict') await sendPending(item);
  }, [sendPending]);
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
      socket.onopen = () => socket!.send(JSON.stringify({ kind: 'authenticate' }));
      socket.onmessage = event => {
        const value = JSON.parse(event.data);
        if (value.kind === 'connected') {
          setConnected(true);
          if (activeId.current) socket!.send(JSON.stringify({ kind: 'presence', deckId: activeId.current }));
          void refreshRef.current().catch(() => {});
          void retryRef.current();
          return;
        }
        if (value.kind === 'presence.changed') { if (value.deckId === activeId.current) setPresence(value.data.members); return; }
        if (value.kind === 'access.revoked' || value.kind === 'access.changed') { void recoverAccess().then(() => refreshRef.current()).catch(() => {}); window.dispatchEvent(new Event('mappt.access.changed')); return; }
        if (value.deckId !== activeId.current) {
          if (value.kind === 'deck.created') void catalog().catch(() => {});
          return;
        }
        setEvents(list => [value, ...list.filter(item => item.id !== value.id)].sort((a, b) => Number(BigInt(b.id) - BigInt(a.id))).slice(0, 150));
        if (value.data.deck) installDeck(value.data.deck);
        if (value.kind==='comments.changed') void refreshComments().catch(()=>{});
        if (value.kind==='task.changed') void refreshTasks().catch(()=>{});
        if (value.kind.startsWith('proposal.')) void refreshProposals(value.deckId).catch(() => {});
      };
      socket.onclose = event => { setConnected(false); if (event.code === 1008) window.dispatchEvent(new Event('mappt.auth.expired')); if (!stopped) timer = setTimeout(connect, 1500); };
      socket.onerror = () => socket?.close();
    }
    connect();
    const online = () => { void retryRef.current(); void refreshRef.current().catch(() => {}); };
    window.addEventListener('online', online);
    return () => { stopped = true; clearTimeout(timer); socket?.close(); window.removeEventListener('online', online); };
  }, [installDeck, refreshProposals, catalog, recoverAccess, refreshComments, refreshTasks]);
  const decide = useCallback(async (proposal: Proposal, action: 'apply' | 'reject') => {
    try {
      const result = await api(`/api/proposals/${proposal.id}/${action}`, { method: 'POST', body: JSON.stringify({ idempotencyKey: `decision_${proposal.id}_${action}` }) });
      installDeck(result.deck);
      await refreshProposals(proposal.deckId);
      return result.proposal.operationId as string | undefined;
    } catch (error) { notify(error instanceof Error ? error.message : '提案处理失败'); await refresh(); return undefined; }
  }, [installDeck, refreshProposals, refresh, notify]);
  const undoOperation = useCallback(async (operationId: string) => {
    if (!activeId.current) return null;
    try {
      const result = await api(`/api/decks/${activeId.current}/undo/${operationId}`, { method: 'POST', body: JSON.stringify({ idempotencyKey: `undo_${operationId}` }) });
      installDeck(result.deck);
      return result.operation.id as string;
    } catch (error) { notify(error instanceof Error ? error.message : '无法撤销'); await refresh(); return null; }
  }, [installDeck, notify, refresh]);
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
    rememberWorkspace(id); activeId.current = null; deckRef.current = null; setDeck(null); setAccess(null); setPresence([]); setProposals([]); setEvents([]);setTasks([]);setCommentSummary({total:0,open:0,pages:{}});
    if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ kind: 'presence', deckId: null }));
    const list = await catalog(), first = list.find(d => d.workspace_id === id); if (first) await loadDeck(first.id); else setLoading(false);
  }, [rememberWorkspace, catalog, loadDeck]);
  return { deck, deckRef, deckList, workspaceId, selectWorkspace, access, presence, proposals, events, tasks, refreshTasks, loadProposal, commentSummary, refreshComments, connected, loading, message, notify,
    pending, submit, retry, decide, undoOperation, create, openCreatedDeck, loadDeck, refresh,
    discardPending: (key: string) => savePending(pendingRef.current.filter(item => item.batch.idempotencyKey !== key)) };
}
