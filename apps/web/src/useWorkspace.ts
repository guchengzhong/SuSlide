import { useCallback, useEffect, useRef, useState } from 'react';
import { dependenciesFor, type Batch, type Deck, type Operation } from '@mappt/document';
import type { EventRecord, Proposal } from '../../api/src/store.ts';
import { api, ApiError, editorToken } from './api.ts';

export const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
type Pending = { deckId: string; batch: Batch; status: 'sending' | 'failed' | 'conflict'; error?: string };
type DeckSummary = { id: string; title: string; revision: number; slide_count: number };
const pendingKey = 'mappt.pending.v1';
function readPending(): Pending[] {
  try {
    const value = JSON.parse(localStorage.getItem(pendingKey) ?? '[]');
    return Array.isArray(value) ? value.map(item => ({ ...item, status: 'failed' })) : [];
  } catch { return []; }
}
export function useWorkspace() {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [deckList, setDeckList] = useState<DeckSummary[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Pending[]>(readPending);
  const pendingRef = useRef(pending);
  const deckRef = useRef<Deck | null>(null);
  const activeId = useRef<string | null>(null);
  const inFlight = useRef(new Set<string>());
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
  const refresh = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    const [value, proposalResult, eventResult] = await Promise.all([
      api<Deck>(`/api/decks/${id}`), api(`/api/decks/${id}/proposals`), api(`/api/decks/${id}/events`),
    ]);
    if (activeId.current !== id) return;
    installDeck(value); setProposals(proposalResult.proposals); setEvents(eventResult.events);
  }, [installDeck]);
  const loadDeck = useCallback(async (id: string) => {
    activeId.current = id;
    deckRef.current = null;
    setLoading(true); setProposals([]); setEvents([]);
    try {
      const value = await api<Deck>(`/api/decks/${id}`);
      if (activeId.current !== id) return;
      installDeck(value);
      localStorage.setItem('mappt.deck', id);
      await refresh();
    } catch (error) { notify(error instanceof Error ? error.message : '文稿加载失败'); }
    finally { if (activeId.current === id) setLoading(false); }
  }, [installDeck, refresh, notify]);
  useEffect(() => {
    void api('/api/decks').then(result => {
      setDeckList(result.decks);
      const saved = localStorage.getItem('mappt.deck');
      const id = result.decks.find((item: DeckSummary) => item.id === saved)?.id
        ?? result.decks.find((item: DeckSummary) => item.id === 'deck_welcome')?.id ?? result.decks[0]?.id;
      if (id) void loadDeck(id); else setLoading(false);
    }).catch(error => { notify(error.message); setLoading(false); });
  }, [loadDeck, notify]);
  const savePending = useCallback((items: Pending[]) => {
    pendingRef.current = items; setPending(items);
    try { localStorage.setItem(pendingKey, JSON.stringify(items)); }
    catch { notify('浏览器存储空间不足，请保持页面开启并重试保存'); }
  }, [notify]);
  const sendPending = useCallback(async (item: Pending) => {
    const key = item.batch.idempotencyKey;
    if (inFlight.current.has(key)) return null;
    inFlight.current.add(key);
    savePending(pendingRef.current.map(p => p.batch.idempotencyKey === key ? { ...p, status: 'sending' } : p));
    try {
      const result = await api(`/api/decks/${item.deckId}/operations`, { method: 'POST', body: JSON.stringify(item.batch) });
      installDeck(result.deck);
      savePending(pendingRef.current.filter(p => p.batch.idempotencyKey !== key));
      if (item.status === 'failed') notify('连接已恢复，待提交修改已保存');
      return result.operation.id as string;
    } catch (error) {
      const conflict = error instanceof ApiError && [409, 410, 422].includes(error.status);
      const errorText = error instanceof Error ? error.message : '网络连接中断';
      savePending(pendingRef.current.map(p => p.batch.idempotencyKey === key ? { ...p, status: conflict ? 'conflict' : 'failed', error: errorText } : p));
      notify(conflict ? `修改未应用：${errorText}。本地候选已保留。` : '保存失败，修改已保留在本机，可重新提交');
      await refresh().catch(() => {});
      return null;
    } finally { inFlight.current.delete(key); }
  }, [installDeck, savePending, notify, refresh]);
  const submit = useCallback(async (ops: Operation[], base?: Deck) => {
    const snapshot = base ?? deckRef.current;
    if (!snapshot || snapshot.id !== activeId.current) return null;
    try {
      const item: Pending = { deckId: snapshot.id, status: 'sending', batch: {
        idempotencyKey: uid('edit'), readSet: dependenciesFor(snapshot, ops), ops,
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
      socket.onopen = () => socket!.send(JSON.stringify({ token: editorToken }));
      socket.onmessage = event => {
        const value = JSON.parse(event.data);
        if (value.kind === 'connected') {
          setConnected(true);
          void refreshRef.current().catch(() => {});
          void retryRef.current();
          return;
        }
        if (value.deckId !== activeId.current) {
          if (value.kind === 'deck.created') void api('/api/decks').then(result => setDeckList(result.decks));
          return;
        }
        setEvents(list => [value, ...list.filter(item => item.id !== value.id)].sort((a, b) => Number(BigInt(b.id) - BigInt(a.id))).slice(0, 150));
        if (value.data.deck) installDeck(value.data.deck);
        if (value.kind.startsWith('proposal.')) void refreshProposals(value.deckId).catch(() => {});
      };
      socket.onclose = () => { setConnected(false); if (!stopped) timer = setTimeout(connect, 1500); };
      socket.onerror = () => socket?.close();
    }
    connect();
    const online = () => { void retryRef.current(); void refreshRef.current().catch(() => {}); };
    window.addEventListener('online', online);
    return () => { stopped = true; clearTimeout(timer); socket?.close(); window.removeEventListener('online', online); };
  }, [installDeck, refreshProposals]);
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
    setDeckList(list => [{ id: value.id, title: value.title, revision: value.revision, slide_count: value.slides.length }, ...list.filter(d => d.id !== value.id)]);
    await loadDeck(value.id);
  }, [loadDeck]);
  const create = useCallback(async () => {
    try {
      const value = await api<Deck>('/api/decks', { method: 'POST', body: JSON.stringify({ title: '未命名演示' }) });
      await openCreatedDeck(value);
    } catch (error) { notify(error instanceof Error ? error.message : '新建失败'); }
  }, [openCreatedDeck, notify]);
  return { deck, deckRef, deckList, proposals, events, connected, loading, message, notify,
    pending, submit, retry, decide, undoOperation, create, openCreatedDeck, loadDeck, refresh,
    discardPending: (key: string) => savePending(pendingRef.current.filter(item => item.batch.idempotencyKey !== key)) };
}
