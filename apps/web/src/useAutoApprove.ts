import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutoApproveState, ProposalSummary } from '../../api/src/store.ts';
import { api } from './api.ts';
import { isEligibleForAutoApprove } from './proposalState.ts';

const CHANNEL_NAME = 'mappt.autoApprove.sync';
const REMOTE_EVENT = 'mappt.autoApprove.remote';

export const autoApproveLegacyKey = (userId: string, deckId: string) => `mappt.autoApprove.${userId}.${deckId}`;
export const autoApproveStateKey = (userId: string, deckId: string) => `mappt.autoApprove.state.${userId}.${deckId}`;

function readStoredState(userId: string, deckId: string | undefined): AutoApproveState | null {
  if (!userId || !deckId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(autoApproveStateKey(userId, deckId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed
      && typeof parsed.configured === 'boolean'
      && typeof parsed.enabled === 'boolean'
      && typeof parsed.version === 'number'
      && typeof parsed.afterSeq === 'number'
      && (parsed.enabledAt === null || typeof parsed.enabledAt === 'string')
    ) {
      return parsed as AutoApproveState;
    }
  } catch {}
  return null;
}

function readLegacyEnabled(userId: string, deckId: string | undefined): boolean {
  if (!userId || !deckId || typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(autoApproveLegacyKey(userId, deckId)) === 'true';
  } catch {
    return false;
  }
}

function writeStoredState(userId: string, deckId: string, state: AutoApproveState, broadcast = true) {
  if (typeof localStorage === 'undefined') return;
  try {
    if (state.configured) {
      localStorage.setItem(autoApproveStateKey(userId, deckId), JSON.stringify(state));
      localStorage.setItem(autoApproveLegacyKey(userId, deckId), String(state.enabled));
    } else if (!readLegacyEnabled(userId, deckId)) {
      localStorage.removeItem(autoApproveStateKey(userId, deckId));
    }
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('mappt.autoApprove.changed'));
  }
  if (broadcast && typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage({ userId, deckId, state });
      channel.close();
    } catch {}
  }
}

export function publishRemoteAutoApprove(userId: string, deckId: string, state: AutoApproveState) {
  writeStoredState(userId, deckId, state, true);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(REMOTE_EVENT, { detail: { userId, deckId, state } }));
  }
}

export function useAutoApprove(
  userId: string,
  deckId: string | undefined,
  deckRevision: number | undefined,
  canEdit: boolean,
  canRun: boolean,
  connected: boolean,
  proposals: ProposalSummary[],
  apply: (proposal: ProposalSummary) => void,
) {
  const scope = deckId ? `${userId}:${deckId}` : '';
  const [serverState, setServerState] = useState<AutoApproveState | null>(() => readStoredState(userId, deckId));
  const [pendingDesired, setPendingDesired] = useState<boolean | null>(null);
  const [legacyFallback, setLegacyFallback] = useState<boolean>(() => readLegacyEnabled(userId, deckId));

  const serverRef = useRef<AutoApproveState | null>(serverState);
  serverRef.current = serverState;
  const desiredRef = useRef<boolean | null>(null);
  const togglingRef = useRef(false);
  const scopeGenRef = useRef(0);
  const attempted = useRef(new Set<string>());

  const acceptRemote = useCallback((uid: string, did: string, incoming: AutoApproveState, broadcast = false) => {
    const current = serverRef.current;
    if (current && current.configured && incoming.configured && incoming.version < current.version) return;
    serverRef.current = incoming;
    setServerState(incoming);
    if (incoming.configured) setLegacyFallback(incoming.enabled);
    writeStoredState(uid, did, incoming, broadcast);
  }, []);

  // Reset cleanly on account or document switch.
  useEffect(() => {
    scopeGenRef.current++;
    desiredRef.current = null;
    togglingRef.current = false;
    attempted.current.clear();
    const cached = readStoredState(userId, deckId);
    serverRef.current = cached;
    setServerState(cached);
    setPendingDesired(null);
    setLegacyFallback(readLegacyEnabled(userId, deckId));
  }, [scope, userId, deckId]);

  const syncWithServer = useCallback(async () => {
    if (!deckId || !userId) return;
    const gen = scopeGenRef.current;
    const uid = userId, did = deckId;
    const cached = readStoredState(uid, did);
    const hasLegacyTrue = readLegacyEnabled(uid, did);
    try {
      const remote = hasLegacyTrue && !cached?.configured && canEdit
        ? await api<AutoApproveState>(`/api/decks/${did}/auto-approve`, {
            method: 'POST',
            headers: { 'X-Mappt-User': uid },
            body: JSON.stringify({ enabled: true, onlyIfUnconfigured: true }),
          })
        : await api<AutoApproveState>(`/api/decks/${did}/auto-approve`, {
            headers: { 'X-Mappt-User': uid },
          });
      if (gen !== scopeGenRef.current) return;
      acceptRemote(uid, did, remote, hasLegacyTrue && !cached?.configured);
    } catch {
      // Keep safe closed gate until server cursor is reachable.
    }
  }, [userId, deckId, canEdit, acceptRemote]);

  useEffect(() => {
    void syncWithServer();
  }, [syncWithServer, connected]);

  // Cross-tab & remote WebSocket synchronization.
  useEffect(() => {
    if (!deckId || !userId) return;
    const uid = userId, did = deckId;
    const legacyKey = autoApproveLegacyKey(uid, did);
    const stateKey = autoApproveStateKey(uid, did);

    function onStorage(event: StorageEvent) {
      if (event.storageArea !== localStorage) return;
      if (event.key === stateKey) {
        const next = readStoredState(uid, did);
        if (next) {
          desiredRef.current = null;
          setPendingDesired(null);
          acceptRemote(uid, did, next, false);
        }
      } else if (event.key === legacyKey && !readStoredState(uid, did)?.configured) {
        setLegacyFallback(readLegacyEnabled(uid, did));
        void syncWithServer();
      }
    }

    function onRemote(event: Event) {
      const detail = (event as CustomEvent<{ userId: string; deckId: string; state: AutoApproveState }>).detail;
      if (detail?.userId === uid && detail?.deckId === did && detail.state) {
        if (desiredRef.current === null) {
          acceptRemote(uid, did, detail.state, false);
        } else if (detail.state.version > (serverRef.current?.version ?? 0)) {
          acceptRemote(uid, did, detail.state, false);
        }
      }
    }

    const onFocus = () => { if (!togglingRef.current) void syncWithServer(); };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = msg => {
          const data = msg.data as { userId?: string; deckId?: string; state?: AutoApproveState } | null;
          if (data?.userId === uid && data?.deckId === did && data.state) {
            desiredRef.current = null;
            setPendingDesired(null);
            acceptRemote(uid, did, data.state, false);
          }
        };
      } catch {}
    }

    window.addEventListener('storage', onStorage);
    window.addEventListener(REMOTE_EVENT, onRemote);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(REMOTE_EVENT, onRemote);
      window.removeEventListener('focus', onFocus);
      channel?.close();
    };
  }, [userId, deckId, acceptRemote, syncWithServer]);

  const setEnabled = useCallback((value: boolean) => {
    if (!deckId || !userId || !canEdit) return;
    const uid = userId, did = deckId, gen = scopeGenRef.current;
    desiredRef.current = value;
    setPendingDesired(value);
    setLegacyFallback(value);
    try {
      localStorage.setItem(autoApproveLegacyKey(uid, did), String(value));
    } catch {}
    window.dispatchEvent(new Event('mappt.autoApprove.changed'));

    if (togglingRef.current) return;
    togglingRef.current = true;
    void (async () => {
      try {
        while (desiredRef.current !== null && gen === scopeGenRef.current) {
          const target = desiredRef.current;
          const remote = await api<AutoApproveState>(`/api/decks/${did}/auto-approve`, {
            method: 'POST',
            headers: { 'X-Mappt-User': uid },
            body: JSON.stringify({ enabled: target }),
          });
          if (gen !== scopeGenRef.current) return;
          acceptRemote(uid, did, remote, true);
          if (desiredRef.current === target) {
            desiredRef.current = null;
            setPendingDesired(null);
            break;
          }
        }
      } catch {
        if (gen === scopeGenRef.current) {
          desiredRef.current = null;
          setPendingDesired(null);
          await syncWithServer();
        }
      } finally {
        if (gen === scopeGenRef.current) togglingRef.current = false;
      }
    })();
  }, [userId, deckId, canEdit, acceptRemote, syncWithServer]);

  const enabled = !canEdit
    ? false
    : pendingDesired !== null
      ? pendingDesired
      : serverState?.configured
        ? serverState.enabled
        : legacyFallback;

  const canAutoApply = Boolean(
    canEdit
    && canRun
    && pendingDesired === null
    && !togglingRef.current
    && serverState?.configured
    && serverState.enabled
    && deckRevision !== undefined,
  );

  useEffect(() => {
    if (!canAutoApply || !serverState || !deckId) return;
    const next = proposals.find(p => {
      if (p.deckId !== deckId) return false;
      const attemptKey = `${p.id}:${p.version ?? 1}:${serverState.version}`;
      if (attempted.current.has(attemptKey)) return false;
      return isEligibleForAutoApprove(p, serverState, deckRevision);
    });
    if (next) {
      attempted.current.add(`${next.id}:${next.version ?? 1}:${serverState.version}`);
      apply(next);
    }
  }, [canAutoApply, serverState, proposals, deckId, deckRevision, apply]);

  return { enabled, syncing: pendingDesired !== null, state: serverState, setEnabled };
}
