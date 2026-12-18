import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Check, Copy, Edit3, Link2, LoaderCircle, LogOut, RefreshCw, Terminal, X } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { api } from './api.ts';
import { IconButton, timeLabel } from './ui.tsx';
import {
  buildJoinTicketCommand,
  classifyWorkerVisualStatus,
  canManageWorker,
  DIRECT_SESSION_RESUME_COMMAND,
  isLegacyAgyParkedWorker,
  isTicketExpiredAt,
  isWorkerEffectivelyOnline,
  sanitizeWorkerDisplayName,
  shouldAcceptTicketResponse,
  validatePendingTicketSession,
  type ConnectInspectInfo,
  type ConnectTicketCreated,
  type ConnectTicketPollResult,
  type ConnectTicketStatus,
  type HubWorker,
} from './agentHubModel.ts';
import './AgentConnectDialog.css';

type Props = {
  deck: Deck;
  canEdit: boolean;
  workers: HubWorker[];
  hubLoading?: boolean;
  onRefreshHub: () => Promise<void>;
  onRenameWorker?: (worker: HubWorker, nextName: string) => Promise<boolean>;
  onDisconnectWorker: (worker: HubWorker) => Promise<void>;
  onClose: () => void;
  notify: (text: string) => void;
};

type StrictTicketHandoff = {
  deckId: string;
  promise: Promise<ConnectTicketCreated>;
  resolved: ConnectTicketCreated | null;
  latestStatus: ConnectTicketStatus;
  cleanupTimer: number | null;
};

let strictTicketHandoff: StrictTicketHandoff | null = null;

function cancelTicketQuietly(deckId: string, ticketId: string) {
  void api(`/api/decks/${deckId}/connect/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'DELETE',
  }).catch(() => {});
}

export function AgentConnectDialog({
  deck,
  canEdit,
  workers,
  hubLoading = false,
  onRefreshHub,
  onRenameWorker,
  onDisconnectWorker,
  onClose,
  notify,
}: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const activeDeckIdRef = useRef(deck.id);
  activeDeckIdRef.current = deck.id;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const epochRef = useRef(0);
  const activeTicketRef = useRef<ConnectTicketCreated | null>(null);
  const ticketStatusRef = useRef<ConnectTicketStatus | 'creating' | 'error'>('creating');

  const [activeTicket, setActiveTicket] = useState<ConnectTicketCreated | null>(null);
  const [ticketStatus, setTicketStatus] = useState<ConnectTicketStatus | 'creating' | 'error'>('creating');
  const [ticketExpiresAt, setTicketExpiresAt] = useState<string>('');
  const [pendingSession, setPendingSession] = useState<ConnectInspectInfo | null>(null);
  const [ticketError, setTicketError] = useState('');
  const [pollRetrying, setPollRetrying] = useState(false);
  const [approvingTicket, setApprovingTicket] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);

  // Worker rename & disconnect states
  const [editingWorkerId, setEditingWorkerId] = useState<string | null>(null);
  const [editingWorkerName, setEditingWorkerName] = useState('');
  const [renamingWorkerId, setRenamingWorkerId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);

  // Collapsed legacy manual pairing states
  const [legacyCode, setLegacyCode] = useState('');
  const [legacyInspect, setLegacyInspect] = useState<ConnectInspectInfo | null>(null);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [legacyError, setLegacyError] = useState('');

  function syncTicketStatus(next: ConnectTicketStatus | 'creating' | 'error') {
    ticketStatusRef.current = next;
    setTicketStatus(next);
    if (
      strictTicketHandoff &&
      activeTicketRef.current &&
      strictTicketHandoff.resolved?.id === activeTicketRef.current.id &&
      next !== 'creating' &&
      next !== 'error'
    ) {
      strictTicketHandoff.latestStatus = next;
    }
  }

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const mintTicket = useCallback(
    async (options: { cancelExisting?: boolean; allowStrictReuse?: boolean } = {}) => {
      const targetDeckId = deck.id;
      if (!canEditRef.current) return;

      if (options.cancelExisting) {
        if (strictTicketHandoff?.cleanupTimer) {
          window.clearTimeout(strictTicketHandoff.cleanupTimer);
        }
        strictTicketHandoff = null;
        const prev = activeTicketRef.current;
        const prevStatus = ticketStatusRef.current;
        if (prev && (prevStatus === 'waiting' || prevStatus === 'pending')) {
          cancelTicketQuietly(targetDeckId, prev.id);
        }
      }

      const reqEpoch = ++epochRef.current;
      activeTicketRef.current = null;
      setActiveTicket(null);
      setPendingSession(null);
      setTicketError('');
      setPollRetrying(false);
      setCopiedFlash(false);
      syncTicketStatus('creating');

      let entry: StrictTicketHandoff;
      if (
        options.allowStrictReuse &&
        strictTicketHandoff &&
        strictTicketHandoff.deckId === targetDeckId &&
        (strictTicketHandoff.latestStatus === 'waiting' || strictTicketHandoff.latestStatus === 'pending')
      ) {
        if (strictTicketHandoff.cleanupTimer !== null) {
          window.clearTimeout(strictTicketHandoff.cleanupTimer);
          strictTicketHandoff.cleanupTimer = null;
        }
        entry = strictTicketHandoff;
      } else {
        const promise = api<ConnectTicketCreated>(`/api/decks/${targetDeckId}/connect/tickets`, {
          method: 'POST',
          body: '{}',
        });
        entry = {
          deckId: targetDeckId,
          promise,
          resolved: null,
          latestStatus: 'waiting',
          cleanupTimer: null,
        };
        strictTicketHandoff = entry;
      }

      try {
        const created = await entry.promise;
        entry.resolved = created;
        if (
          !shouldAcceptTicketResponse({
            requestEpoch: reqEpoch,
            currentEpoch: epochRef.current,
            requestDeckId: targetDeckId,
            activeDeckId: activeDeckIdRef.current,
            canEdit: canEditRef.current,
          })
        ) {
          return;
        }
        activeTicketRef.current = created;
        setActiveTicket(created);
        setTicketExpiresAt(created.expiresAt);
        if (isTicketExpiredAt(created.expiresAt)) {
          syncTicketStatus('expired');
        } else {
          syncTicketStatus('waiting');
        }
      } catch (err) {
        if (strictTicketHandoff === entry) {
          strictTicketHandoff = null;
        }
        if (
          !shouldAcceptTicketResponse({
            requestEpoch: reqEpoch,
            currentEpoch: epochRef.current,
            requestDeckId: targetDeckId,
            activeDeckId: activeDeckIdRef.current,
            canEdit: canEditRef.current,
          })
        ) {
          return;
        }
        const status = (err as { status?: number } | null)?.status;
        setTicketError(
          status === 401 || status === 403
            ? '当前会话未授权或无编辑权限，请刷新页面后重试。'
            : err instanceof Error
              ? err.message
              : '生成接入命令失败，请点击重试。',
        );
        syncTicketStatus('error');
      }
    },
    [deck.id],
  );

  // Initialize ticket on open / deck change, with StrictMode-safe deferred cancel on unmount
  useEffect(() => {
    setLegacyCode('');
    setLegacyInspect(null);
    setLegacyError('');
    setEditingWorkerId(null);

    if (!canEdit) {
      epochRef.current++;
      activeTicketRef.current = null;
      setActiveTicket(null);
      setPendingSession(null);
      return;
    }

    const mountDeckId = deck.id;
    void mintTicket({ allowStrictReuse: true });

    return () => {
      epochRef.current++;
      const handoffAtCleanup = strictTicketHandoff;
      if (handoffAtCleanup && handoffAtCleanup.deckId === mountDeckId) {
        if (handoffAtCleanup.cleanupTimer !== null) {
          window.clearTimeout(handoffAtCleanup.cleanupTimer);
        }
        handoffAtCleanup.cleanupTimer = window.setTimeout(() => {
          if (strictTicketHandoff === handoffAtCleanup) {
            strictTicketHandoff = null;
          }
          if (
            handoffAtCleanup.resolved &&
            (handoffAtCleanup.latestStatus === 'waiting' || handoffAtCleanup.latestStatus === 'pending')
          ) {
            cancelTicketQuietly(mountDeckId, handoffAtCleanup.resolved.id);
          }
        }, 100);
      } else {
        const current = activeTicketRef.current;
        const st = ticketStatusRef.current;
        if (current && (st === 'waiting' || st === 'pending')) {
          cancelTicketQuietly(mountDeckId, current.id);
        }
      }
    };
  }, [deck.id, canEdit, mintTicket]);

  // Poll active ticket status without overlapping requests
  useEffect(() => {
    if (!canEdit || !activeTicket) return;
    if (ticketStatus !== 'waiting' && ticketStatus !== 'pending' && ticketStatus !== 'ready') {
      return;
    }

    const targetDeckId = deck.id;
    const targetTicketId = activeTicket.id;
    const pollEpoch = epochRef.current;
    let cancelled = false;
    let timerId: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void runPoll();
      }, delayMs);
    };

    const runPoll = async () => {
      if (cancelled) return;
      if (
        (ticketStatusRef.current === 'waiting' || ticketStatusRef.current === 'pending') &&
        isTicketExpiredAt(ticketExpiresAt || activeTicket.expiresAt)
      ) {
        setPendingSession(null);
        setPollRetrying(false);
        syncTicketStatus('expired');
        return;
      }

      try {
        const res = await api<ConnectTicketPollResult>(
          `/api/decks/${targetDeckId}/connect/tickets/${encodeURIComponent(targetTicketId)}`,
        );
        if (
          cancelled ||
          !shouldAcceptTicketResponse({
            requestEpoch: pollEpoch,
            currentEpoch: epochRef.current,
            requestDeckId: targetDeckId,
            activeDeckId: activeDeckIdRef.current,
            requestTicketId: targetTicketId,
            activeTicketId: activeTicketRef.current?.id ?? null,
            canEdit: canEditRef.current,
          })
        ) {
          return;
        }

        setPollRetrying(false);
        if (res.expiresAt) {
          setTicketExpiresAt(res.expiresAt);
        }

        if (
          (res.status === 'waiting' || res.status === 'pending') &&
          isTicketExpiredAt(res.expiresAt || activeTicket.expiresAt)
        ) {
          setPendingSession(null);
          syncTicketStatus('expired');
          return;
        }

        setPendingSession(res.status === 'pending' ? (res.session ?? null) : null);
        syncTicketStatus(res.status);

        if (res.status === 'connected') {
          void onRefreshHub();
          return;
        }
        if (res.status === 'expired' || res.status === 'cancelled') {
          return;
        }
        scheduleNext(1200);
      } catch (err) {
        if (
          cancelled ||
          !shouldAcceptTicketResponse({
            requestEpoch: pollEpoch,
            currentEpoch: epochRef.current,
            requestDeckId: targetDeckId,
            activeDeckId: activeDeckIdRef.current,
            requestTicketId: targetTicketId,
            activeTicketId: activeTicketRef.current?.id ?? null,
            canEdit: canEditRef.current,
          })
        ) {
          return;
        }
        const status = (err as { status?: number } | null)?.status;
        if (status === 401 || status === 403) {
          setPollRetrying(false);
          setTicketError('当前会话未授权或已失去文稿编辑权限。');
          syncTicketStatus('error');
          return;
        }
        if (status === 404) {
          setPollRetrying(false);
          setPendingSession(null);
          syncTicketStatus('expired');
          return;
        }
        // Transient network hiccup: keep current one-time ticket command intact and retry
        setPollRetrying(true);
        scheduleNext(2200);
      }
    };

    scheduleNext(1000);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [canEdit, deck.id, activeTicket, ticketStatus, ticketExpiresAt, onRefreshHub]);

  function handleCloseDialog() {
    if (approvingTicket || legacyBusy || disconnectingId || renamingWorkerId) return;
    if (strictTicketHandoff?.cleanupTimer) {
      window.clearTimeout(strictTicketHandoff.cleanupTimer);
    }
    strictTicketHandoff = null;
    epochRef.current++;
    const current = activeTicketRef.current;
    const st = ticketStatusRef.current;
    if (current && (st === 'waiting' || st === 'pending')) {
      cancelTicketQuietly(deck.id, current.id);
    }
    activeTicketRef.current = null;
    onClose();
  }

  const command = activeTicket ? buildJoinTicketCommand(deck.id, activeTicket.ticket) : '';
  const onlineCount = workers.filter(isWorkerEffectivelyOnline).length;
  const pendingValidation =
    ticketStatus === 'pending'
      ? validatePendingTicketSession(pendingSession ?? undefined, deck.id, deck.title)
      : null;

  async function copyResumeCommand() {
    try {
      await navigator.clipboard.writeText(DIRECT_SESSION_RESUME_COMMAND);
      notify(`已复制恢复命令：回原聊天执行 ${DIRECT_SESSION_RESUME_COMMAND}`);
    } catch {
      setTicketError(`请在原聊天中执行：${DIRECT_SESSION_RESUME_COMMAND}`);
    }
  }

  async function copyCommand() {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopiedFlash(true);
      window.setTimeout(() => setCopiedFlash(false), 1800);
      notify('已复制接入命令，发送给当前聊天中的 Agent 执行即可。');
    } catch {
      setTicketError('浏览器未授予剪贴板权限，请直接选中上方命令复制。');
    }
  }

  async function approveTicketSession() {
    if (!canEdit || !activeTicket || !pendingSession?.bindingCode || approvingTicket) return;
    const check = validatePendingTicketSession(pendingSession, deck.id, deck.title);
    if (!check.ok) {
      setTicketError(check.reason);
      return;
    }
    const reqEpoch = epochRef.current;
    const targetDeckId = deck.id;
    const targetTicketId = activeTicket.id;
    setApprovingTicket(true);
    setTicketError('');
    try {
      await api('/api/connect/approve', {
        method: 'POST',
        body: JSON.stringify({ bindingCode: pendingSession.bindingCode }),
      });
      if (
        !shouldAcceptTicketResponse({
          requestEpoch: reqEpoch,
          currentEpoch: epochRef.current,
          requestDeckId: targetDeckId,
          activeDeckId: activeDeckIdRef.current,
          requestTicketId: targetTicketId,
          activeTicketId: activeTicketRef.current?.id ?? null,
          canEdit: canEditRef.current,
        })
      ) {
        return;
      }
      setPendingSession(null);
      syncTicketStatus('ready');
      notify(`已确认「${check.agentLabel}」接入，正在同步连接状态…`);
      await onRefreshHub();
    } catch (e) {
      if (
        shouldAcceptTicketResponse({
          requestEpoch: reqEpoch,
          currentEpoch: epochRef.current,
          requestDeckId: targetDeckId,
          activeDeckId: activeDeckIdRef.current,
          requestTicketId: targetTicketId,
          activeTicketId: activeTicketRef.current?.id ?? null,
          canEdit: canEditRef.current,
        })
      ) {
        setTicketError(e instanceof Error ? e.message : '确认接入失败，请刷新命令后重试');
      }
    } finally {
      setApprovingTicket(false);
    }
  }

  async function handleDisconnect(worker: HubWorker) {
    if (!canEdit || !canManageWorker(worker) || disconnectingId) return;
    setDisconnectingId(worker.id);
    setTicketError('');
    try {
      await onDisconnectWorker(worker);
    } catch (e) {
      setTicketError(e instanceof Error ? e.message : '退出连接失败，请重试');
    } finally {
      setDisconnectingId(null);
    }
  }

  async function handleSaveWorkerName(worker: HubWorker) {
    if (!canEdit || !canManageWorker(worker) || !onRenameWorker || renamingWorkerId) return;
    const cleaned = sanitizeWorkerDisplayName(editingWorkerName);
    if (!cleaned) {
      setTicketError('名称不能为空');
      return;
    }
    if (cleaned === worker.name) {
      setEditingWorkerId(null);
      return;
    }
    setRenamingWorkerId(worker.id);
    setTicketError('');
    try {
      const ok = await onRenameWorker(worker, cleaned);
      if (ok) {
        setEditingWorkerId(null);
      }
    } finally {
      setRenamingWorkerId(null);
    }
  }

  async function inspectLegacyCode() {
    if (!canEdit || !legacyCode.trim() || legacyBusy) return;
    setLegacyBusy(true);
    setLegacyError('');
    setLegacyInspect(null);
    try {
      const code = legacyCode.trim().toUpperCase();
      const data = await api<ConnectInspectInfo>(`/api/connect/inspect/${encodeURIComponent(code)}`);
      setLegacyInspect(data);
    } catch (e) {
      setLegacyError(e instanceof Error ? e.message : '配对码无效或已过期');
    } finally {
      setLegacyBusy(false);
    }
  }

  async function approveLegacyCode() {
    if (!canEdit || !legacyInspect?.bindingCode || legacyBusy) return;
    if (legacyInspect.deckId && legacyInspect.deckId !== deck.id) {
      setLegacyError(`该配对码指向其他文稿《${legacyInspect.deckTitle}》，请使用当前文稿重新发起连接。`);
      return;
    }
    setLegacyBusy(true);
    setLegacyError('');
    try {
      await api('/api/connect/approve', {
        method: 'POST',
        body: JSON.stringify({ bindingCode: legacyInspect.bindingCode }),
      });
      notify(`已确认「${legacyInspect.agentName}」接入。`);
      setLegacyCode('');
      setLegacyInspect(null);
      await onRefreshHub();
    } catch (e) {
      setLegacyError(e instanceof Error ? e.message : '确认接入失败，请重试');
    } finally {
      setLegacyBusy(false);
    }
  }

  const modalBusy = approvingTicket || legacyBusy || Boolean(disconnectingId) || Boolean(renamingWorkerId);

  return (
    <div
      className="image-crop-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !modalBusy) handleCloseDialog();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-connect-dialog-title"
        data-testid="agent-connect-dialog"
        className="image-crop-dialog agent-connect-dialog"
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Escape' && !modalBusy) {
            e.preventDefault();
            if (editingWorkerId) {
              setEditingWorkerId(null);
              return;
            }
            handleCloseDialog();
          }
        }}
      >
        <header className="image-crop-header">
          <span>
            <Link2 size={17} />
            <strong id="agent-connect-dialog-title">接入与管理 Agent</strong>
          </span>
          <IconButton label="关闭接入弹窗" disabled={modalBusy} onClick={handleCloseDialog}>
            <X size={18} />
          </IconButton>
        </header>

        <div className="agent-connect-dialog-body">
          {!canEdit ? (
            <div className="agent-connect-readonly" role="status" data-testid="agent-connect-readonly">
              当前账号对本篇文稿为只读或评论权限，无法接入 Agent 或派发修改任务。
            </div>
          ) : (
            <section className="agent-connect-block" data-testid="ticket-connect-section">
              <div className="agent-connect-block-head">
                <strong>交给当前聊天中的 Agent 执行</strong>
                {ticketStatus === 'waiting' ? (
                  <button
                    type="button"
                    className="agent-connect-refresh-btn"
                    data-testid="refresh-connect-ticket-btn"
                    onClick={() => void mintTicket({ cancelExisting: true })}
                  >
                    <RefreshCw size={11} /> 刷新命令
                  </button>
                ) : <span className="agent-connect-keepalive-tag">执行后保持会话在线</span>}
              </div>

              {command && ticketStatus !== 'expired' && ticketStatus !== 'cancelled' && ticketStatus !== 'error' && (
                <div className="agent-connect-cmd-box">
                  <Terminal size={14} />
                  <code data-testid="connect-agent-command">{command}</code>
                  <button
                    type="button"
                    className="agent-connect-copy-btn"
                    data-testid="copy-connect-command-btn"
                    onClick={() => void copyCommand()}
                  >
                    {copiedFlash ? <Check size={12} /> : <Copy size={12} />}
                    {copiedFlash ? '已复制' : '一键复制'}
                  </button>
                </div>
              )}

              {ticketStatus === 'creating' && (
                <div className="agent-ticket-status-row" role="status" data-testid="ticket-status-creating">
                  <LoaderCircle size={13} className="spin" />
                  <span>正在生成一次性接入命令…</span>
                </div>
              )}

              {ticketStatus === 'waiting' && (
                <div className="agent-ticket-status-row" role="status" data-testid="ticket-status-waiting">
                  <span className="ticket-pulse-dot" aria-hidden="true" />
                  <span>
                    {pollRetrying ? '网络波动自动重试中，等待 Agent 接入…' : '等待 Agent 接入…'}
                  </span>
                </div>
              )}

              {ticketStatus === 'pending' && (
                <div className="agent-connect-inspect-box" role="region" aria-label="确认 Agent 接入" data-testid="ticket-pending-confirm">
                  {pendingValidation?.ok ? (
                    <>
                      <div className="agent-connect-inspect-main">
                        <Bot size={18} />
                        <div>
                          <strong>检测到「{pendingValidation.agentLabel}」请求接入</strong>
                          <span>确认接入文稿：《{pendingValidation.deckTitle}》</span>
                        </div>
                      </div>
                      <div className="agent-ticket-confirm-actions">
                        <button
                          type="button"
                          className="approve-connect-btn"
                          data-testid="approve-ticket-connect-btn"
                          disabled={approvingTicket}
                          onClick={() => void approveTicketSession()}
                        >
                          <Check size={14} /> {approvingTicket ? '确认中…' : '确认接入'}
                        </button>
                        <button
                          type="button"
                          className="agent-connect-refresh-btn"
                          disabled={approvingTicket}
                          onClick={() => void mintTicket({ cancelExisting: true })}
                        >
                          取消并换新命令
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="agent-connect-error" role="alert">
                        {pendingValidation?.reason ?? '接入请求校验未通过，请重新生成命令。'}
                      </div>
                      <button
                        type="button"
                        className="agent-connect-refresh-btn"
                        onClick={() => void mintTicket({ cancelExisting: true })}
                      >
                        <RefreshCw size={11} /> 重新生成命令
                      </button>
                    </>
                  )}
                </div>
              )}

              {ticketStatus === 'ready' && (
                <div className="agent-ticket-status-row" role="status" data-testid="ticket-status-ready">
                  <LoaderCircle size={13} className="spin" />
                  <span>已确认接入，正在完成会话连接…</span>
                </div>
              )}

              {ticketStatus === 'connected' && (
                <div className="agent-ticket-connected-row" role="status" data-testid="ticket-status-connected">
                  <Check size={14} />
                  <span>Agent 已接入成功，请保持原会话在线。</span>
                  <button
                    type="button"
                    className="agent-connect-refresh-btn"
                    data-testid="mint-another-ticket-btn"
                    onClick={() => void mintTicket({ cancelExisting: false })}
                  >
                    <RefreshCw size={11} /> 再接入一个
                  </button>
                </div>
              )}

              {(ticketStatus === 'expired' || ticketStatus === 'cancelled') && (
                <div className="agent-ticket-expired-row" role="status" data-testid="ticket-status-expired">
                  <span>{ticketStatus === 'cancelled' ? '当前接入命令已取消。' : '当前一次性接入命令已超时失效。'}</span>
                  <button
                    type="button"
                    className="agent-connect-refresh-btn"
                    data-testid="regenerate-expired-ticket-btn"
                    onClick={() => void mintTicket({ cancelExisting: false })}
                  >
                    <RefreshCw size={11} /> 重新生成命令
                  </button>
                </div>
              )}

              {ticketStatus === 'error' && (
                <div className="agent-ticket-expired-row" role="alert" data-testid="ticket-status-error">
                  <span>{ticketError || '无法生成接入命令'}</span>
                  <button
                    type="button"
                    className="agent-connect-refresh-btn"
                    onClick={() => void mintTicket({ cancelExisting: false })}
                  >
                    <RefreshCw size={11} /> 重试
                  </button>
                </div>
              )}

              <p className="agent-connect-hint">
                同一团队中有本稿编辑权限的成员可共用此连接。CLI 可能保留会话上下文，建议使用团队专用会话。
              </p>
            </section>
          )}

          {ticketError && ticketStatus !== 'error' && (
            <div className="agent-connect-error" role="alert">
              {ticketError}
            </div>
          )}

          <section className="agent-connect-block">
            <div className="agent-connect-block-head">
              <strong>
                已连接 Agent（在线 {onlineCount} / 共 {workers.length}）
              </strong>
              <button
                type="button"
                className="agent-connect-refresh-btn"
                disabled={hubLoading}
                onClick={() => void onRefreshHub()}
              >
                <RefreshCw size={12} className={hubLoading ? 'spin' : ''} /> 刷新
              </button>
            </div>

            {workers.length === 0 ? (
              <p className="agent-connect-empty" data-testid="connect-workers-empty">
                暂无已连接 Agent。执行上方命令并在网页确认后，会在此实时显示状态。
              </p>
            ) : (
              <div className="agent-connect-worker-list" data-testid="connect-worker-list">
                {workers.map(worker => {
                  const visual = classifyWorkerVisualStatus(worker);
                  const manageable = canEdit && canManageWorker(worker);
                  const isEditingName = manageable && editingWorkerId === worker.id;
                  const showResumeBar = manageable && (visual.needsResume || (!worker.busy && worker.delivery === 'notified'));
                  return (
                    <div
                      className={`agent-connect-worker-row ${visual.pillClass}`}
                      key={worker.id}
                      data-testid="connect-worker-row"
                      data-worker-id={worker.id}
                    >
                      <span className={`worker-dot ${visual.dotClass}`} aria-hidden="true" />
                      <div className="worker-info">
                        {isEditingName ? (
                          <form
                            className="worker-rename-form"
                            onSubmit={e => {
                              e.preventDefault();
                              void handleSaveWorkerName(worker);
                            }}
                          >
                            <input
                              type="text"
                              aria-label="修改 Agent 名称"
                              data-testid="rename-worker-input"
                              maxLength={80}
                              value={editingWorkerName}
                              disabled={renamingWorkerId === worker.id}
                              onChange={e => setEditingWorkerName(e.target.value)}
                              autoFocus
                            />
                            <button
                              type="submit"
                              className="worker-mini-save-btn"
                              disabled={!editingWorkerName.trim() || renamingWorkerId === worker.id}
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              className="worker-mini-cancel-btn"
                              disabled={renamingWorkerId === worker.id}
                              onClick={() => setEditingWorkerId(null)}
                            >
                              取消
                            </button>
                          </form>
                        ) : (
                          <div className="worker-title-line">
                            <strong>{worker.name}</strong>
                            {worker.shared && <span className="worker-bound-tag">{worker.ownerName || '成员'}共享</span>}
                            <span className={`worker-status-pill ${visual.pillClass}`}>{!manageable && visual.needsResume ? '离线' : visual.label}</span>
                            {worker.boundThreadId && (
                              <span className="worker-bound-tag">已绑定任务</span>
                            )}
                          </div>
                        )}
                        {showResumeBar && (
                          <div className="worker-resume-bar" data-testid="worker-resume-bar">
                            <span>
                              {isLegacyAgyParkedWorker(worker)
                                ? 'AGY 停等中（不会后台通知），请在原聊天执行：'
                                : visual.needsResume
                                  ? '已停等，请在原聊天执行：'
                                  : '原聊天执行：'}
                              <code data-testid="worker-resume-command">{DIRECT_SESSION_RESUME_COMMAND}</code>
                            </span>
                            <button
                              type="button"
                              className="worker-copy-resume-btn"
                              data-testid="copy-worker-resume-btn"
                              onClick={() => void copyResumeCommand()}
                            >
                              <Copy size={10} /> 一键复制
                            </button>
                          </div>
                        )}
                        <small>
                          {worker.slideIds?.length ? `限定 ${worker.slideIds.length} 页` : '整份文稿'}
                          {worker.boundThreadId && workers.length === 1
                            ? ' · 同范围任务完成并审核后空闲可接新任务'
                            : ''}
                          {worker.lastSeenAt ? ` · 最近活跃 ${timeLabel(worker.lastSeenAt)}` : ''}
                        </small>
                      </div>
                      {manageable && !isEditingName && (
                        <div className="worker-row-actions">
                          {onRenameWorker && (
                            <button
                              type="button"
                              className="worker-rename-btn"
                              data-testid="rename-worker-btn"
                              disabled={Boolean(renamingWorkerId) || disconnectingId === worker.id}
                              onClick={() => {
                                setEditingWorkerId(worker.id);
                                setEditingWorkerName(worker.name);
                              }}
                            >
                              <Edit3 size={11} /> 改名
                            </button>
                          )}
                          <button
                            type="button"
                            className="worker-disconnect-btn"
                            data-testid="disconnect-worker-btn"
                            disabled={disconnectingId === worker.id}
                            onClick={() => void handleDisconnect(worker)}
                          >
                            <LogOut size={12} />
                            {disconnectingId === worker.id ? '退出中…' : '退出'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {canEdit && (
            <details className="agent-legacy-pairing" data-testid="legacy-code-pairing">
              <summary>高级选项</summary>
              <div className="agent-legacy-body">
                <form
                  className="agent-connect-code-row"
                  onSubmit={e => {
                    e.preventDefault();
                    void inspectLegacyCode();
                  }}
                >
                  <input
                    type="text"
                    aria-label="旧版配对码"
                    data-testid="connect-binding-code-input"
                    placeholder="输入旧版命令生成的 6 位配对码"
                    maxLength={12}
                    disabled={legacyBusy}
                    value={legacyCode}
                    onChange={e => setLegacyCode(e.target.value.toUpperCase())}
                  />
                  <button
                    type="submit"
                    className="primary-button"
                    data-testid="inspect-binding-code-btn"
                    disabled={legacyBusy || !legacyCode.trim()}
                  >
                    {legacyBusy && !legacyInspect ? '查询中…' : '查询'}
                  </button>
                </form>

                {legacyError && (
                  <div className="agent-connect-error" role="alert">
                    {legacyError}
                  </div>
                )}

                {legacyInspect && (
                  <div className="agent-connect-inspect-box" data-testid="connect-inspect-result">
                    <div className="agent-connect-inspect-main">
                      <Bot size={17} />
                      <div>
                        <strong>{legacyInspect.agentName}</strong>
                        <span>
                          目标文稿：《{legacyInspect.deckTitle}》
                          {legacyInspect.deckId !== deck.id ? '（与当前文稿不一致）' : ''}
                        </span>
                      </div>
                    </div>
                    {legacyInspect.status === 'PENDING' ? (
                      <button
                        type="button"
                        className="approve-connect-btn"
                        data-testid="approve-binding-code-btn"
                        disabled={legacyBusy || legacyInspect.deckId !== deck.id}
                        onClick={() => void approveLegacyCode()}
                      >
                        <Check size={14} /> 确认接入
                      </button>
                    ) : (
                      <span className="connect-status-badge">状态：{legacyInspect.status}</span>
                    )}
                  </div>
                )}
              </div>
            </details>
          )}
        </div>

        <footer className="image-crop-footer">
          <span>可使用共享连接，仅接入者能改名或退出</span>
          <button type="button" disabled={modalBusy} onClick={handleCloseDialog}>
            完成
          </button>
        </footer>
      </div>
    </div>
  );
}
