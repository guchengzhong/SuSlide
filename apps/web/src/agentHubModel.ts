import type { Deck, Slide } from '@suslide/document';
import type { ProposalSummary } from '../../api/src/store.ts';
import type { QualityReport } from '../../api/src/quality.ts';
import type { AgentTask, DesignMode, TaskBudgetMinutes, TaskScope } from '../../api/src/tasks.ts';
import {
  designModeAllowedBudgets,
  designModeLabels,
  recommendBudgetMinutes,
} from '../../api/src/task-governance.ts';
import {
  buildSelectionContextSignature,
  evaluateSelectionRestructureEligibility,
  normalizeSelectionKey,
} from './semanticsModel.ts';
import {
  composePromptWithDesignMethods,
  normalizeSelectedDesignMethodIds,
  type SavedDesignMethod,
} from './designMethodLibrary.ts';

export { designModeAllowedBudgets, designModeLabels, recommendBudgetMinutes };

export type WorkerCli = 'codex' | 'opencode' | 'agy';

export type WorkerDeliveryState = 'waiting' | 'notified' | 'resume';

export const DIRECT_SESSION_RESUME_COMMAND = 'node scripts/direct-session.mjs next';

export type HubWorker = {
  id: string;
  name: string;
  cli: string;
  online: boolean;
  busy: boolean;
  lastSeenAt?: string;
  slideIds: string[] | null;
  activeTaskId?: string;
  shared?: boolean;
  canManage?: boolean;
  ownerName?: string;
  availableForTask?: boolean;
  sessionMode?: 'direct' | string;
  boundThreadId?: string | null;
  delivery?: WorkerDeliveryState;
};

export type HubTurnActivityItem = {
  label: string;
  at: string;
};

export type HubTurn = AgentTask & {
  progressText?: string;
  threadId?: string;
  workerId?: string | null;
  execution?: 'external' | 'builtin' | string;
  activity?: HubTurnActivityItem[];
};

export type HubThread = {
  id: string;
  deckId: string;
  title: string;
  workerId: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  turns: HubTurn[];
};

export type AgentHubResponse = {
  agents: HubWorker[];
  threads: HubThread[];
};

export type ConnectInspectInfo = {
  id: string;
  bindingCode: string;
  agentName: string;
  deckId: string;
  deckTitle: string;
  status: 'PENDING' | 'READY' | 'CONNECTED' | 'REJECTED' | 'EXPIRED';
  slideIds: string[] | null;
  expiresAt: string;
  mcpUrl?: string;
  purpose?: 'worker' | string;
  cli?: WorkerCli | string;
};

export type ConnectTicketCreated = {
  id: string;
  ticket: string;
  expiresAt: string;
};

export type ConnectTicketStatus =
  | 'waiting'
  | 'pending'
  | 'ready'
  | 'connected'
  | 'expired'
  | 'cancelled';

export type ConnectTicketPollResult = {
  status: ConnectTicketStatus;
  expiresAt: string;
  session?: ConnectInspectInfo;
};

export const workerCliLabels: Record<string, string> = {
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'AGY',
};

export function formatWorkerCli(cli: string | undefined): string {
  if (!cli) return '自动识别';
  const norm = cli.trim().toLowerCase();
  return workerCliLabels[norm] ?? cli;
}

export function sanitizeAgentCliName(raw: string): string {
  const cleaned = raw.replace(/[\r\n"`$\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);
  return cleaned || '我的助理';
}

export function sanitizeWorkerDisplayName(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function buildJoinTicketCommand(deckId: string, ticket: string): string {
  return `node scripts/connect-agent.mjs --deck ${deckId.trim()} --join ${ticket.trim()}`;
}

export function buildConnectAgentCommand(
  deckId: string,
  agentName = '我的助理',
  cli?: WorkerCli | 'auto' | null,
): string {
  const safeName = sanitizeAgentCliName(agentName);
  const base = `node scripts/connect-agent.mjs --deck ${deckId} --name "${safeName}"`;
  if (cli && cli !== 'auto') {
    return `${base} --cli ${cli}`;
  }
  return base;
}

export type TicketResponseGuardInput = {
  requestEpoch: number;
  currentEpoch: number;
  requestDeckId: string;
  activeDeckId: string | null | undefined;
  requestTicketId?: string;
  activeTicketId?: string | null;
  canEdit: boolean;
};

export function shouldAcceptTicketResponse(input: TicketResponseGuardInput): boolean {
  if (!input.canEdit) return false;
  if (input.requestEpoch !== input.currentEpoch) return false;
  if (!input.activeDeckId || input.requestDeckId !== input.activeDeckId) return false;
  if (input.requestTicketId !== undefined && input.requestTicketId !== input.activeTicketId) {
    return false;
  }
  return true;
}

export function isTicketExpiredAt(expiresAt: string | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

export type PendingTicketValidation =
  | {
      ok: true;
      agentLabel: string;
      deckTitle: string;
    }
  | {
      ok: false;
      reason: string;
    };

export function validatePendingTicketSession(
  session: ConnectInspectInfo | undefined,
  activeDeckId: string,
  fallbackDeckTitle: string,
): PendingTicketValidation {
  if (!session || typeof session.bindingCode !== 'string' || !session.bindingCode.trim()) {
    return {
      ok: false,
      reason: '接入请求信息不完整，请刷新命令后重新执行。',
    };
  }
  if (session.deckId && session.deckId !== activeDeckId) {
    return {
      ok: false,
      reason: `该请求指向其他文稿《${session.deckTitle || session.deckId}》，已阻止跨文稿接入。`,
    };
  }
  const baseName = sanitizeWorkerDisplayName(session.agentName || '') || '外部 Agent';
  const cliText = session.cli ? formatWorkerCli(session.cli) : '';
  const agentLabel =
    cliText && !baseName.toLowerCase().includes(cliText.toLowerCase())
      ? `${baseName}（${cliText}）`
      : baseName;
  return {
    ok: true,
    agentLabel,
    deckTitle: session.deckTitle || fallbackDeckTitle,
  };
}

export type HubPollGuardInput = {
  requestSeq: number;
  latestAppliedSeq: number;
  requestDeckId: string;
  activeDeckId: string | null | undefined;
  requestUserId: string;
  activeUserId: string | null | undefined;
  canRead: boolean;
};

export function shouldAcceptHubPollResponse(input: HubPollGuardInput): boolean {
  if (!input.canRead) return false;
  if (input.requestSeq <= input.latestAppliedSeq) return false;
  if (!input.activeDeckId || input.requestDeckId !== input.activeDeckId) return false;
  if (!input.activeUserId || input.requestUserId !== input.activeUserId) return false;
  return true;
}

export function isTurnActive(turn: Pick<HubTurn, 'status'>): boolean {
  return turn.status === 'queued' || turn.status === 'running';
}

export function findActiveTurn(thread: Pick<HubThread, 'turns'> | null | undefined): HubTurn | undefined {
  if (!thread) return undefined;
  return thread.turns.find(isTurnActive);
}

export function threadHasActiveTurn(thread: Pick<HubThread, 'turns'> | null | undefined): boolean {
  return Boolean(findActiveTurn(thread));
}

export function canSwitchThreadWorker(
  thread: Pick<HubThread, 'turns'> | null | undefined,
  canEdit: boolean,
): boolean {
  if (!canEdit) return false;
  if (!thread) return true;
  return !threadHasActiveTurn(thread);
}

export function isWorkerBoundToOtherThread(
  worker: Pick<HubWorker, 'sessionMode' | 'boundThreadId'>,
  targetThreadId: string | null | undefined,
): boolean {
  if (!worker.boundThreadId) return false;
  if (!targetThreadId) return true;
  return worker.boundThreadId !== targetThreadId;
}

export function canManageWorker(worker: Pick<HubWorker, 'shared' | 'canManage'>): boolean {
  return !worker.shared && worker.canManage !== false;
}

export function composerEnterAction(
  event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode' | 'repeat' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey'>,
): 'native' | 'ignore' | 'newline' | 'send' {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.altKey) return 'native';
  if (event.repeat) return 'ignore';
  return event.ctrlKey || event.metaKey || event.shiftKey ? 'newline' : 'send';
}

export function isWorkerSelectableForThread(
  worker: Pick<HubWorker, 'sessionMode' | 'boundThreadId' | 'availableForTask'>,
  targetThreadId: string | null | undefined,
): boolean {
  if (targetThreadId && worker.boundThreadId === targetThreadId) return true;
  return worker.availableForTask ?? !isWorkerBoundToOtherThread(worker, targetThreadId);
}

export function filterSelectableWorkersForThread<
  T extends Pick<HubWorker, 'sessionMode' | 'boundThreadId'>,
>(workers: readonly T[], targetThreadId: string | null | undefined): T[] {
  return workers.filter(w => isWorkerSelectableForThread(w, targetThreadId));
}

export function isAgyWorker(worker: Partial<Pick<HubWorker, 'cli'>>): boolean {
  return (worker.cli ?? '').trim().toLowerCase() === 'agy';
}

export function isLegacyAgyParkedWorker(
  worker: Partial<Pick<HubWorker, 'cli' | 'busy' | 'delivery'>>,
): boolean {
  if (!isAgyWorker(worker) || worker.busy) return false;
  return worker.delivery === 'waiting' || worker.delivery === 'notified';
}

export function isWorkerEffectivelyOnline(
  worker: Pick<HubWorker, 'online' | 'delivery'> & Partial<Pick<HubWorker, 'cli' | 'busy'>>,
): boolean {
  if (worker.busy) return worker.online;
  if (!worker.online || worker.delivery === 'resume') return false;
  if (isLegacyAgyParkedWorker(worker)) return false;
  return true;
}

export function workerNeedsDirectResume(
  worker: Pick<HubWorker, 'online' | 'sessionMode' | 'delivery'> &
    Partial<Pick<HubWorker, 'cli' | 'busy'>>,
): boolean {
  if (worker.busy) return false;
  if (worker.delivery === 'resume') return true;
  if (isLegacyAgyParkedWorker(worker)) return true;
  if (worker.sessionMode === 'direct' && !worker.online) return true;
  return false;
}

export type WorkerVisualStatusKind =
  | 'busy'
  | 'notified'
  | 'standby'
  | 'online'
  | 'resume'
  | 'offline';

export type WorkerVisualStatus = {
  kind: WorkerVisualStatusKind;
  dotClass: 'online' | 'busy' | 'offline';
  pillClass: 'online' | 'busy' | 'standby' | 'notified' | 'resume' | 'offline';
  label: string;
  needsResume: boolean;
  effectivelyOnline: boolean;
};

export function classifyWorkerVisualStatus(
  worker: Pick<HubWorker, 'online' | 'busy' | 'sessionMode' | 'delivery'> &
    Partial<Pick<HubWorker, 'cli'>>,
): WorkerVisualStatus {
  if (worker.busy) {
    return {
      kind: 'busy',
      dotClass: 'busy',
      pillClass: 'busy',
      label: worker.online ? '忙碌' : '等待重连',
      needsResume: false,
      effectivelyOnline: worker.online,
    };
  }
  if (worker.delivery === 'resume') {
    return {
      kind: 'resume',
      dotClass: 'offline',
      pillClass: 'resume',
      label: '请恢复原会话',
      needsResume: true,
      effectivelyOnline: false,
    };
  }
  if (isLegacyAgyParkedWorker(worker)) {
    return {
      kind: 'resume',
      dotClass: 'offline',
      pillClass: 'resume',
      label: '停等 · 请执行 next',
      needsResume: true,
      effectivelyOnline: false,
    };
  }
  if (!worker.online) {
    if (worker.sessionMode === 'direct') {
      return {
        kind: 'resume',
        dotClass: 'offline',
        pillClass: 'resume',
        label: '需恢复原会话',
        needsResume: true,
        effectivelyOnline: false,
      };
    }
    return {
      kind: 'offline',
      dotClass: 'offline',
      pillClass: 'offline',
      label: '离线',
      needsResume: false,
      effectivelyOnline: false,
    };
  }
  if (worker.delivery === 'notified') {
    return {
      kind: 'notified',
      dotClass: 'busy',
      pillClass: 'notified',
      label: '已通知待接单',
      needsResume: false,
      effectivelyOnline: true,
    };
  }
  if (worker.delivery === 'waiting') {
    return {
      kind: 'standby',
      dotClass: 'online',
      pillClass: 'standby',
      label: '后台待命',
      needsResume: false,
      effectivelyOnline: true,
    };
  }
  if (isAgyWorker(worker)) {
    return {
      kind: 'standby',
      dotClass: 'online',
      pillClass: 'standby',
      label: '等待收件',
      needsResume: false,
      effectivelyOnline: true,
    };
  }
  return {
    kind: 'online',
    dotClass: 'online',
    pillClass: 'online',
    label: '空闲',
    needsResume: false,
    effectivelyOnline: true,
  };
}

export function formatWorkerStatusText(
  worker: Pick<HubWorker, 'online' | 'busy' | 'sessionMode' | 'delivery'> &
    Partial<Pick<HubWorker, 'cli'>>,
): string {
  const status = classifyWorkerVisualStatus(worker);
  return status.needsResume ? '离线' : status.label;
}

// The chat shows status only. Recovery commands belong in AgentConnectDialog.
export function composerConnectionStatus(
  workers: readonly HubWorker[],
  turn: Pick<HubTurn, 'id' | 'status' | 'workerId'> | undefined,
  selectedWorkerId?: string | null,
): { label: string; tone: 'online' | 'offline' | 'notified'; reconnecting?: boolean } {
  const assignedId = turn?.workerId ?? selectedWorkerId;
  if (turn?.status === 'running') {
    const worker = workers.find(w => w.activeTaskId === turn.id) ?? workers.find(w => w.id === assignedId);
    if (worker && !worker.online) return { label: '等待重连', tone: 'notified', reconnecting: true };
    return { label: '执行中', tone: 'online' };
  }
  const scoped = assignedId ? workers.filter(w => w.id === assignedId) : workers;
  const online = scoped.filter(isWorkerEffectivelyOnline);
  if (!online.length) return { label: workers.length ? '离线' : '接入 Agent', tone: 'offline' };
  const notified = online.filter(w => !w.busy && w.delivery === 'notified').length;
  if (notified) return { label: `${notified} 已通知`, tone: 'notified' };
  if (online.every(w => !w.busy && !w.delivery && isAgyWorker(w))) return { label: '等待收件', tone: 'online' };
  if (online.every(w => !w.busy && w.delivery === 'waiting')) return { label: `${online.length} 待命`, tone: 'online' };
  return { label: `${online.length} 在线`, tone: 'online' };
}

export function scopeSlideIdsOf(scope: TaskScope): string[] | null {
  if (scope.kind === 'deck') return null;
  return scope.kind === 'pages' ? [...new Set(scope.slideIds)].sort() : [scope.slideId];
}

export function workerCoversTaskScope(
  workerSlideIds: readonly string[] | null | undefined,
  scope: TaskScope,
): boolean {
  if (!workerSlideIds) return true;
  const targetSlides = scopeSlideIdsOf(scope);
  if (!targetSlides) return false;
  const allowed = new Set(workerSlideIds);
  return targetSlides.every(id => allowed.has(id));
}

export function areTaskScopesEquivalent(a: TaskScope, b: TaskScope): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'deck' && b.kind === 'deck') return true;
  if (a.kind === 'pages' && b.kind === 'pages') {
    const slidesA = [...new Set(a.slideIds)].sort();
    const slidesB = [...new Set(b.slideIds)].sort();
    if (slidesA.length !== slidesB.length || slidesA.some((id, i) => id !== slidesB[i])) return false;
    const objsA = [...new Set(a.objectIds ?? [])].sort();
    const objsB = [...new Set(b.objectIds ?? [])].sort();
    return objsA.length === objsB.length && objsA.every((id, i) => id === objsB[i]);
  }
  if (a.kind === 'objects' && b.kind === 'objects') {
    if (a.slideId !== b.slideId) return false;
    if (Boolean(a.restructure) !== Boolean(b.restructure)) return false;
    const objsA = [...new Set(a.objectIds)].sort();
    const objsB = [...new Set(b.objectIds)].sort();
    return objsA.length === objsB.length && objsA.every((id, i) => id === objsB[i]);
  }
  return false;
}

export type QueueHintContext = {
  threads?: readonly HubThread[];
  tasks?: readonly AgentTask[];
  proposals?: readonly ProposalSummary[];
  scope?: TaskScope;
};

export type WorkerQueueHint = {
  onlineCount: number;
  idleOnlineCount: number;
  selectableCount: number;
  boundElsewhereCount: number;
  willQueue: boolean;
  needsResume: boolean;
  hasNotifiedStandby: boolean;
  canReuseIdleDirect?: boolean;
  reusableIdleWorkerId?: string | null;
  resumeCommand?: string;
  message: string;
};

export function describeWorkerQueueHint(
  workers: readonly HubWorker[],
  selectedWorkerId: string | null | undefined,
  targetThreadId: string | null | undefined = null,
  context?: QueueHintContext,
): WorkerQueueHint {
  const selectable = filterSelectableWorkersForThread(workers, targetThreadId);
  const boundElsewhere = workers.filter(w => isWorkerBoundToOtherThread(w, targetThreadId));
  const boundElsewhereCount = boundElsewhere.length;
  const online = selectable.filter(isWorkerEffectivelyOnline);
  const idleOnline = online.filter(w => !w.busy);

  if (workers.length === 0) {
    return {
      onlineCount: 0,
      idleOnlineCount: 0,
      selectableCount: 0,
      boundElsewhereCount: 0,
      willQueue: true,
      needsResume: false,
      hasNotifiedStandby: false,
      message: '未接入 Agent，发送后将先排队等待接入。',
    };
  }

  if (selectedWorkerId) {
    const target = workers.find(w => w.id === selectedWorkerId);
    if (!target) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: false,
        hasNotifiedStandby: false,
        message: '原指定连接已退出，可切换为自动分配或接入新连接。',
      };
    }
    if (isWorkerBoundToOtherThread(target, targetThreadId)) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: false,
        hasNotifiedStandby: false,
        message: `「${target.name}」已绑定其他任务，请改为自动分配或接入新连接。`,
      };
    }
    if (workerNeedsDirectResume(target)) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: true,
        hasNotifiedStandby: false,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: isLegacyAgyParkedWorker(target)
          ? `「${target.name}」（AGY）当前停等中（不会后台通知）：请在原聊天复制执行 next 收件。`
          : `「${target.name}」需恢复原会话：回原聊天执行 next 接单。`,
      };
    }
    if (!isWorkerEffectivelyOnline(target)) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: false,
        hasNotifiedStandby: false,
        message: `「${target.name}」当前离线，发送后排队保留。`,
      };
    }
    if (target.busy) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: false,
        hasNotifiedStandby: false,
        message: `「${target.name}」正在执行任务，发送后按顺序排队。`,
      };
    }
    if (target.delivery === 'notified') {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: false,
        needsResume: false,
        hasNotifiedStandby: true,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: `「${target.name}」已通知待接单；若原聊天未自动开始，请执行 next。`,
      };
    }
    if (target.delivery === 'waiting') {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: false,
        needsResume: false,
        hasNotifiedStandby: false,
        message: `「${target.name}」后台待命中。`,
      };
    }
    if (isAgyWorker(target)) {
      return {
        onlineCount: online.length,
        idleOnlineCount: idleOnline.length,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: false,
        needsResume: false,
        hasNotifiedStandby: false,
        message: `已指定「${target.name}」（等待收件 · 保持原聊天命令在线即可接单）。`,
      };
    }
    return {
      onlineCount: online.length,
      idleOnlineCount: idleOnline.length,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: false,
      needsResume: false,
      hasNotifiedStandby: false,
      message: `已指定「${target.name}」（空闲${target.boundThreadId ? ' · 专属绑定' : ''}）。`,
    };
  }

  if (selectable.length === 0) {
    // Evaluate whether a unique bound direct connection exists (online idle, busy, or parked/resume)
    const liveBoundWorkers = boundElsewhere.filter(w => isWorkerEffectivelyOnline(w) || w.busy);

    if (liveBoundWorkers.length === 0 && boundElsewhere.length === 1 && workerNeedsDirectResume(boundElsewhere[0])) {
      const parked = boundElsewhere[0];
      return {
        onlineCount: 0,
        idleOnlineCount: 0,
        selectableCount: 0,
        boundElsewhereCount,
        willQueue: true,
        needsResume: true,
        hasNotifiedStandby: false,
        canReuseIdleDirect: false,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: isLegacyAgyParkedWorker(parked)
          ? `「${parked.name}」（AGY）当前停等中（不会后台通知）：同范围的任务完成并审核后，在原聊天执行 next 可接新任务（历史分开，CLI 保留原聊天）。`
          : `「${parked.name}」已停等：同范围的任务完成并审核后，在原聊天执行 next 可接新任务（历史分开，CLI 保留原聊天）。`,
      };
    }

    if (liveBoundWorkers.length === 1) {
      const sole = liveBoundWorkers[0];
      const hasFullContext = Boolean(context?.threads && context?.proposals && context?.scope);
      const anyBusyOrActive =
        sole.busy ||
        workers.some(w => w.busy) ||
        Boolean(context?.threads?.some(threadHasActiveTurn)) ||
        Boolean(context?.tasks?.some(isTurnActive));
      const hasUnreviewed = Boolean(
        context?.proposals?.some(
          p => p.status === 'building' || p.status === 'pending' || p.status === 'stopped',
        ),
      );

      if (hasFullContext && context?.scope) {
        const boundThread = sole.boundThreadId
          ? context.threads?.find(t => t.id === sole.boundThreadId)
          : undefined;
        const lastBoundScope = boundThread?.turns[boundThread.turns.length - 1]?.scope;
        const coversWorker = workerCoversTaskScope(sole.slideIds, context.scope);
        const sameScope =
          coversWorker &&
          Boolean(boundThread) &&
          (!lastBoundScope || areTaskScopesEquivalent(lastBoundScope, context.scope));

        if (!anyBusyOrActive && !hasUnreviewed && sameScope && isWorkerEffectivelyOnline(sole)) {
          const isNotified = sole.delivery === 'notified';
          const agyWaiting = isAgyWorker(sole);
          return {
            onlineCount: 1,
            idleOnlineCount: 1,
            selectableCount: 0,
            boundElsewhereCount,
            willQueue: false,
            needsResume: false,
            hasNotifiedStandby: isNotified,
            canReuseIdleDirect: true,
            reusableIdleWorkerId: sole.id,
            ...(isNotified ? { resumeCommand: DIRECT_SESSION_RESUME_COMMAND } : {}),
            message: isNotified
              ? `自动分配将复用空闲直连「${sole.name}」（网页历史分开，CLI 保留原聊天）；若未自动开始请执行 next。`
              : agyWaiting
                ? `自动分配可复用「${sole.name}」（等待收件 · 无需重连；网页历史分开，CLI 会保留原聊天）。`
                : `自动分配可复用空闲直连「${sole.name}」（无需重连；网页历史分开，CLI 会保留原聊天）。`,
          };
        }

        if (!sameScope) {
          return {
            onlineCount: 0,
            idleOnlineCount: 0,
            selectableCount: 0,
            boundElsewhereCount,
            willQueue: true,
            needsResume: false,
            hasNotifiedStandby: false,
            canReuseIdleDirect: false,
            message: `当前范围与「${sole.name}」原绑定任务不同：同范围的任务完成并审核后，空闲连接可接新任务（网页历史分开，CLI 保留原聊天）；跨范围请接入新连接。`,
          };
        }

        if (hasUnreviewed) {
          return {
            onlineCount: 0,
            idleOnlineCount: 0,
            selectableCount: 0,
            boundElsewhereCount,
            willQueue: true,
            needsResume: false,
            hasNotifiedStandby: false,
            canReuseIdleDirect: false,
            message: `当前有待审阅草稿：同范围的任务完成并审核后，空闲连接「${sole.name}」可接新任务（网页历史分开，CLI 保留原聊天）。`,
          };
        }

        if (anyBusyOrActive) {
          return {
            onlineCount: 0,
            idleOnlineCount: 0,
            selectableCount: 0,
            boundElsewhereCount,
            willQueue: true,
            needsResume: false,
            hasNotifiedStandby: false,
            canReuseIdleDirect: false,
            message: `「${sole.name}」有任务执行或排队中：同范围的任务完成并审核后，空闲连接可接新任务（网页历史分开，CLI 保留原聊天）。`,
          };
        }
      }

      return {
        onlineCount: 0,
        idleOnlineCount: 0,
        selectableCount: 0,
        boundElsewhereCount,
        willQueue: true,
        needsResume: false,
        hasNotifiedStandby: false,
        canReuseIdleDirect: false,
        message: `同范围的任务完成并审核后，空闲连接「${sole.name}」可接新任务（网页历史分开，CLI 会保留原聊天）；并行或跨范围可接入新连接。`,
      };
    }

    return {
      onlineCount: 0,
      idleOnlineCount: 0,
      selectableCount: 0,
      boundElsewhereCount,
      willQueue: true,
      needsResume: false,
      hasNotifiedStandby: false,
      canReuseIdleDirect: false,
      message: '当前存在多个已绑定直连，自动分配不会跨会话猜测接管；可接入新连接或回对应任务继续。',
    };
  }

  if (online.length === 0) {
    const resumeTargets = selectable.filter(workerNeedsDirectResume);
    if (resumeTargets.length > 0) {
      const first = resumeTargets[0];
      const label = resumeTargets.length === 1 ? `「${first.name}」` : '原直连会话';
      const legacyAgy = resumeTargets.length === 1 && isLegacyAgyParkedWorker(first);
      return {
        onlineCount: 0,
        idleOnlineCount: 0,
        selectableCount: selectable.length,
        boundElsewhereCount,
        willQueue: true,
        needsResume: true,
        hasNotifiedStandby: false,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: legacyAgy
          ? `${label}（AGY）当前停等中（不会后台通知）：请在原聊天复制执行 next 收件。`
          : `${label}需恢复：请在原聊天执行 next，或接入新连接。`,
      };
    }
    return {
      onlineCount: 0,
      idleOnlineCount: 0,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: true,
      needsResume: false,
      hasNotifiedStandby: false,
      message: '可用连接当前离线，发送后排队等待。',
    };
  }

  if (idleOnline.length === 0) {
    return {
      onlineCount: online.length,
      idleOnlineCount: 0,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: true,
      needsResume: false,
      hasNotifiedStandby: false,
      message: `${online.length} 个可用连接忙碌中，发送后排队。`,
    };
  }

  const allNotified = idleOnline.every(w => w.delivery === 'notified');
  if (allNotified) {
    return {
      onlineCount: online.length,
      idleOnlineCount: idleOnline.length,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: false,
      needsResume: false,
      hasNotifiedStandby: true,
      resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
      message: '已通知后台会话待接单；若原聊天未自动开始，请执行 next。',
    };
  }

  const allAgyWaiting = idleOnline.every(w => isAgyWorker(w));
  if (allAgyWaiting) {
    return {
      onlineCount: online.length,
      idleOnlineCount: idleOnline.length,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: false,
      needsResume: false,
      hasNotifiedStandby: false,
      message: `等待收件（${idleOnline.length} 个可用连接，保持原聊天命令在线即可接单）。`,
    };
  }

  const allStandby = idleOnline.every(w => w.delivery === 'waiting' || w.delivery === 'notified');
  if (allStandby) {
    return {
      onlineCount: online.length,
      idleOnlineCount: idleOnline.length,
      selectableCount: selectable.length,
      boundElsewhereCount,
      willQueue: false,
      needsResume: false,
      hasNotifiedStandby: idleOnline.some(w => w.delivery === 'notified'),
      message: `后台待命就绪（${idleOnline.length} 个可用）。`,
    };
  }

  return {
    onlineCount: online.length,
    idleOnlineCount: idleOnline.length,
    selectableCount: selectable.length,
    boundElsewhereCount,
    willQueue: false,
    needsResume: false,
    hasNotifiedStandby: false,
    message: `就绪（${idleOnline.length} 个可用连接）。`,
  };
}

export type QueuedTurnRecovery = {
  blocked: boolean;
  message: string;
  resumeCommand?: string;
  suggestConnect?: boolean;
};

export function describeQueuedTurnRecovery(input: {
  turn: Pick<HubTurn, 'id' | 'status' | 'workerId' | 'scope'>;
  thread: Pick<HubThread, 'id' | 'workerId'>;
  workers: readonly HubWorker[];
  threads?: readonly HubThread[];
  allTurns?: readonly Pick<HubTurn, 'id' | 'status'>[];
  proposals?: readonly Pick<ProposalSummary, 'status'>[];
}): QueuedTurnRecovery | null {
  const { turn, thread, workers, threads = [], allTurns = [], proposals = [] } = input;
  if (turn.status !== 'queued') return null;

  if (workers.length === 0) {
    return {
      blocked: true,
      suggestConnect: true,
      message: '当前未接入 Agent：请点击「接入 Agent」复制接入命令到聊天中执行。',
    };
  }

  const assignedWorkerId = turn.workerId ?? thread.workerId ?? null;
  if (assignedWorkerId) {
    const assigned = workers.find(w => w.id === assignedWorkerId);
    if (!assigned) {
      return {
        blocked: true,
        suggestConnect: true,
        message: '原指定连接已退出：可在上方将执行 Agent 改为「自动分配」或接入新 Agent。',
      };
    }
    if (isWorkerBoundToOtherThread(assigned, thread.id)) {
      return {
        blocked: true,
        suggestConnect: true,
        message: `「${assigned.name}」已绑定其他任务：请改为「自动分配」或接入新连接。`,
      };
    }
    if (workerNeedsDirectResume(assigned)) {
      return {
        blocked: true,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: isLegacyAgyParkedWorker(assigned)
          ? `「${assigned.name}」（AGY）已停等（不会后台通知），请在原聊天复制执行：`
          : `「${assigned.name}」已停等，请在原聊天复制执行：`,
      };
    }
    if (!isWorkerEffectivelyOnline(assigned)) {
      return {
        blocked: true,
        suggestConnect: true,
        message: `「${assigned.name}」当前离线：请恢复终端连接或改派其他在线 Agent。`,
      };
    }
    if (!workerCoversTaskScope(assigned.slideIds, turn.scope)) {
      return {
        blocked: true,
        suggestConnect: true,
        message: `「${assigned.name}」页面授权范围不含本任务：请接入新连接或停止本轮调整范围。`,
      };
    }
    if (assigned.delivery === 'notified') {
      return {
        blocked: false,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: `已通知「${assigned.name}」待接单；若原聊天未自动开始，请执行：`,
      };
    }
    if (!assigned.busy && isAgyWorker(assigned)) {
      return {
        blocked: false,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: `「${assigned.name}」（AGY）等待收件中；若原聊天命令已结束，请执行：`,
      };
    }
    return null;
  }

  const selectable = filterSelectableWorkersForThread(workers, thread.id);
  if (selectable.length > 0) {
    const compatible = selectable.filter(w => workerCoversTaskScope(w.slideIds, turn.scope));
    if (compatible.length === 0) {
      return {
        blocked: true,
        suggestConnect: true,
        message: '现有可用连接的页面授权范围不含本任务：请接入新 Agent。',
      };
    }
    const idleCompatible = compatible.filter(w => isWorkerEffectivelyOnline(w) && !w.busy);
    if (idleCompatible.length > 0) {
      if (idleCompatible.every(w => w.delivery === 'notified')) {
        return {
          blocked: false,
          resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
          message: '已通知后台会话待接单；若原聊天未自动开始，请执行：',
        };
      }
      if (idleCompatible.every(w => isAgyWorker(w))) {
        return {
          blocked: false,
          resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
          message: 'AGY 等待收件中；若原聊天命令已结束停等，请执行：',
        };
      }
      return null;
    }
    if (compatible.some(w => w.busy)) {
      return null;
    }
    if (compatible.some(workerNeedsDirectResume)) {
      const target = compatible.find(workerNeedsDirectResume)!;
      return {
        blocked: true,
        resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
        message: isLegacyAgyParkedWorker(target)
          ? `「${target.name}」（AGY）已停等（不会后台通知），请在原聊天复制执行：`
          : '原直连会话已停等，请在原聊天复制执行：',
      };
    }
    return {
      blocked: true,
      suggestConnect: true,
      message: '可用连接当前离线：请恢复连接或接入新 Agent。',
    };
  }

  // selectable.length === 0: all workers are bound to other threads
  const boundElsewhere = workers.filter(w => isWorkerBoundToOtherThread(w, thread.id));
  const liveBound = boundElsewhere.filter(w => isWorkerEffectivelyOnline(w) || w.busy);

  if (liveBound.length > 1 || (liveBound.length === 0 && boundElsewhere.length > 1)) {
    return {
      blocked: true,
      suggestConnect: true,
      message: '存在多个已绑定其他任务的直连，无法自动判断接管会话：请点击「接入 Agent」新建连接。',
    };
  }

  const sole = liveBound[0] ?? boundElsewhere[0];
  if (!sole) return null;

  if (workerNeedsDirectResume(sole)) {
    return {
      blocked: true,
      suggestConnect: true,
      resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
      message: isLegacyAgyParkedWorker(sole)
        ? `「${sole.name}」（AGY）当前停等中（不会后台通知）：确保前序同范围任务完成并审核后，在原聊天执行：`
        : `「${sole.name}」已停等：确保前序同范围任务完成并审核后，在原聊天执行：`,
    };
  }

  const boundThread = sole.boundThreadId ? threads.find(t => t.id === sole.boundThreadId) : undefined;
  const lastBoundScope = boundThread?.turns[boundThread.turns.length - 1]?.scope;
  const sameScope =
    workerCoversTaskScope(sole.slideIds, turn.scope) &&
    Boolean(boundThread) &&
    (!lastBoundScope || areTaskScopesEquivalent(lastBoundScope, turn.scope));

  if (!sameScope) {
    return {
      blocked: true,
      suggestConnect: true,
      message: `现有直连「${sole.name}」绑定于其他范围任务，无法跨范围自动接管：请接入新 Agent，或停止本轮改为同范围。`,
    };
  }

  const hasUnreviewed = proposals.some(
    p => p.status === 'building' || p.status === 'pending' || p.status === 'stopped',
  );
  if (hasUnreviewed) {
    return {
      blocked: true,
      suggestConnect: true,
      message: `存在未审阅草稿：请先采纳或拒绝待审草稿，审核完成后空闲连接「${sole.name}」即可接管（或接入新 Agent）。`,
    };
  }

  const otherActive =
    sole.busy ||
    workers.some(w => w.busy) ||
    allTurns.some(t => t.id !== turn.id && isTurnActive(t));
  if (otherActive) {
    return {
      blocked: true,
      suggestConnect: true,
      message: `「${sole.name}」正在执行前序任务：待前序同范围任务完成并审核后可自动接管（如需并行请接入新 Agent）。`,
    };
  }

  if (isAgyWorker(sole)) {
    return {
      blocked: false,
      resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
      message: `「${sole.name}」（AGY）等待收件中；若原聊天命令已结束停等，请执行：`,
    };
  }

  if (sole.delivery === 'notified') {
    return {
      blocked: false,
      resumeCommand: DIRECT_SESSION_RESUME_COMMAND,
      message: `已通知「${sole.name}」待接单；若原聊天未自动开始，请执行：`,
    };
  }

  return null;
}

export function formatComposerSendButtonLabel(input: {
  isSubmitting: boolean;
  activeTurnStatus?: AgentTask['status'] | null;
  isExistingThread: boolean;
}): string {
  if (input.isSubmitting) return '发送中…';
  if (input.activeTurnStatus === 'queued') return '本轮排队中';
  if (input.activeTurnStatus) return '本轮执行中';
  return input.isExistingThread ? '发送追问' : '发送任务';
}

export const MAX_TURN_ACTIVITY_ITEMS = 6;

export type TurnActivityTimelineView = {
  mode: 'hidden' | 'inline' | 'collapsible';
  items: HubTurnActivityItem[];
};

/**
 * Resolve strictly factual server-reported turn activity steps (up to latest 6).
 * Never fabricates steps, future plans, or private thoughts.
 * Inline for active (`queued`/`running`) or review-pending turns; collapsible once completed & reviewed.
 */
export function resolveTurnActivityTimeline(
  turn: Pick<HubTurn, 'status' | 'activity'>,
  turnProposals: readonly Pick<ProposalSummary, 'status'>[],
): TurnActivityTimelineView {
  const raw = Array.isArray(turn.activity) ? turn.activity : [];
  const items: HubTurnActivityItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry.label !== 'string' || typeof entry.at !== 'string') continue;
    const label = entry.label.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!label) continue;
    items.push({ label, at: entry.at });
  }
  const bounded = items.slice(-MAX_TURN_ACTIVITY_ITEMS);
  if (bounded.length === 0) {
    return { mode: 'hidden', items: [] };
  }
  const active = isTurnActive(turn);
  const awaitingReview = turnProposals.some(isProposalAwaitingAction);
  return {
    mode: active || awaitingReview ? 'inline' : 'collapsible',
    items: bounded,
  };
}

/**
 * Strictly match proposals belonging to a single turn without leaking across concurrent workers or turns.
 */
export function matchProposalsForTurn(
  turn: Pick<HubTurn, 'id' | 'agentId' | 'proposalIds' | 'proposalSummaries'>,
  proposals: readonly ProposalSummary[],
  allTurns: readonly Pick<HubTurn, 'id' | 'agentId'>[],
): ProposalSummary[] {
  const explicitIds = new Set<string>([
    ...(turn.proposalIds ?? []),
    ...((turn.proposalSummaries ?? []).map(s => s.id)),
  ]);
  const agentIdSharedCount = turn.agentId
    ? allTurns.filter(t => t.agentId === turn.agentId).length
    : 0;
  const allowUniqueAgentFallback =
    explicitIds.size === 0 && Boolean(turn.agentId) && agentIdSharedCount <= 1;

  return proposals.filter(p => {
    if (explicitIds.has(p.id)) return true;
    if (p.stream?.taskId) return p.stream.taskId === turn.id;
    if (allowUniqueAgentFallback && p.actor.id === turn.agentId) return true;
    return false;
  });
}

export function isProposalAwaitingAction(p: Pick<ProposalSummary, 'status'>): boolean {
  return p.status === 'pending' || p.status === 'stopped' || p.status === 'building';
}

export function threadNeedsReview(
  thread: Pick<HubThread, 'turns'>,
  proposals: readonly ProposalSummary[],
  allTurns: readonly Pick<HubTurn, 'id' | 'agentId'>[],
): boolean {
  return thread.turns.some(turn =>
    matchProposalsForTurn(turn, proposals, allTurns).some(
      p => p.status === 'pending' || p.status === 'stopped',
    ),
  );
}

export function collectThreadProposals(
  thread: Pick<HubThread, 'turns'>,
  proposals: readonly ProposalSummary[],
  allTurns: readonly Pick<HubTurn, 'id' | 'agentId'>[],
): ProposalSummary[] {
  const seen = new Set<string>();
  const out: ProposalSummary[] = [];
  for (const turn of thread.turns) {
    for (const p of matchProposalsForTurn(turn, proposals, allTurns)) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        out.push(p);
      }
    }
  }
  return out;
}

export type ThreadFilterTab = 'all' | 'active' | 'review' | 'history';

export function filterAndSortThreads(
  threads: readonly HubThread[],
  options: {
    filter: ThreadFilterTab;
    query: string;
    workers: readonly HubWorker[];
    proposals: readonly ProposalSummary[];
  },
): HubThread[] {
  const allTurns = threads.flatMap(t => t.turns);
  const workerMap = new Map(options.workers.map(w => [w.id, w]));
  const tokens = options.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = threads.filter(thread => {
    const active = threadHasActiveTurn(thread);
    const review = threadNeedsReview(thread, options.proposals, allTurns);

    if (options.filter === 'all') {
      if (thread.archived) return false;
    } else if (options.filter === 'active') {
      if (thread.archived || !active) return false;
    } else if (options.filter === 'review') {
      if (thread.archived || !review) return false;
    } else if (options.filter === 'history') {
      const isIdleHistory = !active && !review && thread.turns.length > 0;
      if (!thread.archived && !isIdleHistory) return false;
    }

    if (!tokens.length) return true;
    const worker = thread.workerId ? workerMap.get(thread.workerId) : undefined;
    const haystack = [
      thread.title,
      worker?.name ?? '',
      worker?.cli ?? '',
      ...thread.turns.flatMap(t => [
        t.prompt,
        t.summary ?? '',
        t.progressText ?? '',
        t.error ?? '',
        ...(t.targets ?? []),
      ]),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every(tok => haystack.includes(tok));
  });

  return [...filtered].sort((a, b) => {
    const aActive = Number(threadHasActiveTurn(a));
    const bActive = Number(threadHasActiveTurn(b));
    if (aActive !== bActive && options.filter === 'all') return bActive - aActive;
    return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
  });
}

/**
 * Legacy built-in tasks (v0.2-v0.7) that do not belong to any v0.8 external thread.
 */
export function extractLegacyBuiltinTasks(
  tasks: readonly AgentTask[],
  threads: readonly HubThread[],
): HubTurn[] {
  const threadTurnIds = new Set(threads.flatMap(t => t.turns.map(turn => turn.id)));
  const threadIds = new Set(threads.map(t => t.id));
  return (tasks as readonly HubTurn[]).filter(task => {
    if (threadTurnIds.has(task.id)) return false;
    if (task.threadId && threadIds.has(task.threadId)) return false;
    if (task.execution === 'external') return false;
    return true;
  });
}

export function deriveAutoThreadTitle(prompt: string): string {
  const firstLine = prompt
    .replace(/\s+/g, ' ')
    .trim();
  if (!firstLine) return '新建创作任务';
  return firstLine.length <= 28 ? firstLine : `${firstLine.slice(0, 27).trimEnd()}…`;
}

export function stripInjectedPromptHeader(prompt: string): string {
  const marker = '\n\n【用户本次要求】\n';
  const idx = prompt.indexOf(marker);
  if (idx >= 0) return prompt.slice(idx + marker.length).trim();
  return prompt;
}

export function formatTaskScopeBadge(scope: TaskScope, deck: Deck): string {
  if (scope.kind === 'deck') {
    return `整份文稿（${deck.slides.length} 页）`;
  }
  if (scope.kind === 'objects') {
    const pageIdx = deck.slides.findIndex(s => s.id === scope.slideId);
    const pageLabel = pageIdx >= 0 ? `第 ${pageIdx + 1} 页` : '指定页';
    return `${pageLabel} · ${scope.restructure ? '选区重构' : '选区'} ${scope.objectIds.length} 项`;
  }
  if (scope.slideIds.length === 1) {
    const pageIdx = deck.slides.findIndex(s => s.id === scope.slideIds[0]);
    const pageLabel = pageIdx >= 0 ? `第 ${pageIdx + 1} 页` : '单页';
    if (scope.objectIds?.length) {
      return `${pageLabel} · ${scope.objectIds.length} 项对象`;
    }
    return pageLabel;
  }
  return `指定 ${scope.slideIds.length} 页`;
}

export type SelectionAttachment = {
  slideId: string;
  objectIds: string[];
  signature: string;
};

export type ThreadScopeChoice = 'auto' | 'current' | 'pages' | 'deck';

export type ThreadComposerDraft = {
  text: string;
  scopeChoice: ThreadScopeChoice;
  pages: string[];
  restructure: boolean;
  dismissedSelectionSignature: string | null;
  boundSelection: SelectionAttachment | null;
  designMode: DesignMode;
  budgetMinutes?: TaskBudgetMinutes;
  budgetCustom?: boolean;
  referenceDeckId?: string;
  citedExperienceIds?: string[];
  selectedDesignMethodIds?: string[];
  designMethodsDisabled?: boolean;
  workerId: string | null;
  customTitle: string;
  pendingSubmission?: {
    idempotencyKey: string;
    payloadHash: string;
  } | null;
};

export function createEmptyThreadComposerDraft(
  slideId: string,
  defaultWorkerId: string | null = null,
): ThreadComposerDraft {
  return {
    text: '',
    scopeChoice: 'auto',
    pages: slideId ? [slideId] : [],
    restructure: false,
    dismissedSelectionSignature: null,
    boundSelection: null,
    designMode: 'quick',
    workerId: defaultWorkerId,
    customTitle: '',
    pendingSubmission: null,
  };
}

export type EffectiveTurnScopeEvaluation = {
  usingSelectionAttachment: boolean;
  attachmentObjectIds: string[];
  attachmentSlideId: string;
  selectionDrifted: boolean;
  driftReason?: string;
  hasLockedSelection: boolean;
  restructureAllowed: boolean;
  restructureReason?: string;
  effectiveScope: TaskScope;
  scopeValid: boolean;
};

export function evaluateThreadComposerScope(
  draft: ThreadComposerDraft,
  live: {
    deck: Deck;
    slide: Slide | undefined;
    slideId: string;
    rawSelectedIds: readonly string[];
    inPreview?: boolean;
  },
): EffectiveTurnScopeEvaluation {
  const inPreview = Boolean(live.inPreview);
  const slide = live.slide;
  const presentMap = new Map((slide?.elements ?? []).map(e => [e.id, e]));
  // Never allow unmerged draft objects or preview selections to auto-become formal object authorization
  const rawUnique = inPreview ? [] : [...new Set(live.rawSelectedIds)];
  const validLiveIds = rawUnique.filter(id => presentMap.has(id));
  const missingRawCount = rawUnique.length - validLiveIds.length;
  const liveHasLocked = validLiveIds.some(id => Boolean(presentMap.get(id)?.locked));
  const liveSignature = inPreview ? '' : buildSelectionContextSignature(live.deck.id, slide, validLiveIds);

  // If the user previously bound a selection while composing, check whether the canvas selection drifted or lost objects!
  if (draft.boundSelection) {
    const boundSlide = live.deck.slides.find(s => s.id === draft.boundSelection!.slideId);
    const boundPresentMap = new Map((boundSlide?.elements ?? []).map(e => [e.id, e]));
    const missingBound = draft.boundSelection.objectIds.filter(id => !boundPresentMap.has(id));
    const currentKey = !inPreview && slide ? normalizeSelectionKey(slide.id, validLiveIds) : '';
    const boundKey = normalizeSelectionKey(draft.boundSelection.slideId, draft.boundSelection.objectIds);
    const currentSigOnBound =
      !inPreview && boundSlide && boundSlide.id === slide?.id
        ? liveSignature
        : buildSelectionContextSignature(live.deck.id, boundSlide, draft.boundSelection.objectIds);

    const drifted =
      inPreview ||
      !boundSlide ||
      boundSlide.id !== live.slideId ||
      missingBound.length > 0 ||
      missingRawCount > 0 ||
      currentKey !== boundKey ||
      currentSigOnBound !== draft.boundSelection.signature;

    const boundHasLocked = draft.boundSelection.objectIds.some(id => Boolean(boundPresentMap.get(id)?.locked));
    const elig = evaluateSelectionRestructureEligibility(boundSlide, draft.boundSelection.objectIds);
    const effectiveRestructure = Boolean(draft.restructure && elig.allowed && !drifted);

    return {
      usingSelectionAttachment: true,
      attachmentObjectIds: draft.boundSelection.objectIds,
      attachmentSlideId: draft.boundSelection.slideId,
      selectionDrifted: drifted,
      ...(drifted
        ? {
            driftReason: inPreview
              ? '正在预览待审草稿，草稿中的对象不可作为正式选区授权；请改用当前整页/整稿后再追问。'
              : missingBound.length > 0
                ? `原选区中有 ${missingBound.length} 个对象已删除或失效，请重新确认当前选区或清除选区附件。`
                : '画布选区或对象已变化，请确认使用当前新选区或清除选区附件后再发送。',
          }
        : {}),
      hasLockedSelection: boundHasLocked,
      restructureAllowed: elig.allowed,
      restructureReason: elig.reason,
      effectiveScope: {
        kind: 'objects',
        slideId: draft.boundSelection.slideId,
        objectIds: [...draft.boundSelection.objectIds].sort(),
        ...(effectiveRestructure ? { restructure: true } : {}),
      },
      scopeValid:
        !drifted &&
        !boundHasLocked &&
        draft.boundSelection.objectIds.length > 0 &&
        (!draft.restructure || elig.allowed),
    };
  }

  // Otherwise check automatic selection attachment when scopeChoice === 'auto'
  const shouldAttachLiveSelection =
    !inPreview &&
    draft.scopeChoice === 'auto' &&
    Boolean(slide) &&
    validLiveIds.length > 0 &&
    liveSignature !== '' &&
    liveSignature !== draft.dismissedSelectionSignature;

  if (shouldAttachLiveSelection && slide) {
    const elig = evaluateSelectionRestructureEligibility(slide, validLiveIds);
    const drifted = missingRawCount > 0;
    return {
      usingSelectionAttachment: true,
      attachmentObjectIds: validLiveIds,
      attachmentSlideId: slide.id,
      selectionDrifted: drifted,
      ...(drifted ? { driftReason: '部分原选中对象已被删除，请重新确认选区或清除选区附件。' } : {}),
      hasLockedSelection: liveHasLocked,
      restructureAllowed: elig.allowed,
      restructureReason: elig.reason,
      effectiveScope: {
        kind: 'objects',
        slideId: slide.id,
        objectIds: [...validLiveIds].sort(),
        ...(draft.restructure && elig.allowed ? { restructure: true } : {}),
      },
      scopeValid: !drifted && !liveHasLocked && (!draft.restructure || elig.allowed),
    };
  }

  if (draft.scopeChoice === 'deck') {
    return {
      usingSelectionAttachment: false,
      attachmentObjectIds: [],
      attachmentSlideId: live.slideId,
      selectionDrifted: false,
      hasLockedSelection: false,
      restructureAllowed: false,
      effectiveScope: { kind: 'deck' },
      scopeValid: live.deck.slides.length > 0,
    };
  }

  if (draft.scopeChoice === 'pages') {
    const validPages = draft.pages.filter(id => live.deck.slides.some(s => s.id === id));
    return {
      usingSelectionAttachment: false,
      attachmentObjectIds: [],
      attachmentSlideId: live.slideId,
      selectionDrifted: false,
      hasLockedSelection: false,
      restructureAllowed: false,
      effectiveScope: { kind: 'pages', slideIds: validPages },
      scopeValid: validPages.length > 0 && validPages.length === draft.pages.length,
      ...(validPages.length < draft.pages.length ? {driftReason: '部分页面已删除，请重新勾选。'} : {}),
    };
  }

  // 'current' or 'auto' with no active/undismissed selection -> current slide
  // If previewing an unmerged new draft slide not yet in formal `deck.slides`, safely fall back to formal deck scope
  const pageExists = live.deck.slides.some(s => s.id === live.slideId);
  if (!pageExists && inPreview && live.deck.slides.length > 0) {
    return {
      usingSelectionAttachment: false,
      attachmentObjectIds: [],
      attachmentSlideId: live.deck.slides[0].id,
      selectionDrifted: false,
      hasLockedSelection: false,
      restructureAllowed: false,
      effectiveScope: { kind: 'deck' },
      scopeValid: true,
    };
  }
  return {
    usingSelectionAttachment: false,
    attachmentObjectIds: [],
    attachmentSlideId: live.slideId,
    selectionDrifted: false,
    hasLockedSelection: false,
    restructureAllowed: false,
    effectiveScope: { kind: 'pages', slideIds: pageExists ? [live.slideId] : [] },
    scopeValid: pageExists,
  };
}

export type ExternalTaskRequestBody = {
  idempotencyKey: string;
  execution: 'external';
  threadId?: string;
  workerId?: string | null;
  reuseIdle?: boolean;
  prompt: string;
  scope: TaskScope;
  designMode?: DesignMode;
  budgetMinutes?: TaskBudgetMinutes;
  referenceDeckId?: string;
  citedExperienceIds?: string[];
  quality?: { reportId: string; issueIds: string[] };
};

export function buildExternalTaskPayload(input: {
  idempotencyKey: string;
  threadId?: string | null;
  workerId?: string | null;
  reuseIdle?: boolean;
  rawPrompt: string;
  scope: TaskScope;
  designMode: DesignMode;
  budgetMinutes?: TaskBudgetMinutes;
  deckSlideCount: number;
  referenceDeckId?: string;
  citedExperienceIds?: string[];
  designMethods?: readonly SavedDesignMethod[];
  selectedDesignMethodIds?: readonly string[];
  designMethodsDisabled?: boolean;
}): ExternalTaskRequestBody {
  const activeMethodIds = normalizeSelectedDesignMethodIds(
    input.selectedDesignMethodIds,
    input.designMethods,
  );
  const prompt = composePromptWithDesignMethods(
    input.rawPrompt,
    input.designMethods ?? [],
    activeMethodIds,
    {
      disabled: Boolean(input.designMethodsDisabled),
      scopeKind: input.scope.kind,
    },
  );
  const allowedBudgets = designModeAllowedBudgets[input.designMode];
  // Unset means the server chooses a limit from the live document and task complexity.
  const budgetMinutes = input.budgetMinutes === undefined ||
    (allowedBudgets as readonly number[]).includes(input.budgetMinutes)
      ? input.budgetMinutes
      : recommendBudgetMinutes(input.rawPrompt, input.scope, input.deckSlideCount, input.designMode);
  const autoAssignReuseIdle = !input.workerId && input.reuseIdle !== false;

  return {
    idempotencyKey: input.idempotencyKey,
    execution: 'external',
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
    ...(autoAssignReuseIdle ? { reuseIdle: true } : {}),
    prompt,
    scope: input.scope,
    designMode: input.designMode,
    ...(budgetMinutes !== undefined ? { budgetMinutes } : {}),
    ...(input.referenceDeckId ? { referenceDeckId: input.referenceDeckId } : {}),
    ...(input.citedExperienceIds?.length ? { citedExperienceIds: [...new Set(input.citedExperienceIds)] } : {}),
  };
}

export function buildSelectionExternalTaskPayload(input: {
  idempotencyKey: string;
  threadId?: string | null;
  workerId?: string | null;
  reuseIdle?: boolean;
  prompt: string;
  scope: TaskScope;
}): ExternalTaskRequestBody {
  const autoAssignReuseIdle = !input.workerId && input.reuseIdle !== false;
  return {
    idempotencyKey: input.idempotencyKey,
    execution: 'external',
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
    ...(autoAssignReuseIdle ? { reuseIdle: true } : {}),
    prompt: input.prompt,
    scope: input.scope,
    designMode: 'quick',
  };
}

export function buildQualityExternalTaskPayload(input: {
  report: QualityReport;
  selectedIssueIds: readonly string[];
  idempotencyKey: string;
  workerId?: string | null;
  reuseIdle?: boolean;
}): ExternalTaskRequestBody {
  const uniqueIds = [...new Set(input.selectedIssueIds)];
  const matchedIssues = uniqueIds
    .map(id => input.report.analysis.issues.find(i => i.id === id))
    .filter((i): i is NonNullable<typeof i> => Boolean(i));
  const objectIds = [...new Set(matchedIssues.flatMap(i => i.objectIds))].sort();
  const slideIds = [...input.report.scope.slideIds].sort();
  const prompt = `修复诊断 ${input.report.id} 中这些选中问题：${JSON.stringify(uniqueIds)}。用途：${input.report.analysis.profile}。\n先使用 quality_report_get 读取依据，再 draft_begin。对每个问题使用 quality_repair_plan（传 reportId、issueId、draftId），将返回的 ops/readSet 原样用于 draft_update，每组立即推送。空计划记录原因并跳过；不要改写事实、文字、图表或表格数据，不增删对象。修复后用 quality_compare 和 slide_preview 复查，最后 draft_finish。仅修复选中的问题，主观建议留给用户。`;
  const autoAssignReuseIdle = !input.workerId && input.reuseIdle !== false;

  return {
    idempotencyKey: input.idempotencyKey,
    execution: 'external',
    ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
    ...(autoAssignReuseIdle ? { reuseIdle: true } : {}),
    prompt,
    scope: {
      kind: 'pages',
      slideIds,
      objectIds,
    },
    quality: {
      reportId: input.report.id,
      issueIds: uniqueIds,
    },
  };
}

/**
 * Resolve which proposal should drive the active workbench & auto-follow without mixing concurrent threads.
 */
export function resolveFocusedWorkspaceProposal(input: {
  proposals: readonly ProposalSummary[];
  previewId: string | null;
  followTaskId: string | null;
  followAgentId: string | null;
  activeThreadId: string | null;
  threads: readonly HubThread[];
}): {
  previewProposal: ProposalSummary | undefined;
  activeProposal: ProposalSummary | undefined;
  followProposal: ProposalSummary | undefined;
} {
  const previewProposal = input.previewId
    ? input.proposals.find(p => p.id === input.previewId)
    : undefined;
  const allTurns = input.threads.flatMap(t => t.turns);

  let followProposal: ProposalSummary | undefined;
  if (input.followTaskId) {
    const targetTurn = allTurns.find(t => t.id === input.followTaskId);
    if (targetTurn) {
      followProposal = matchProposalsForTurn(targetTurn, input.proposals, allTurns).find(
        p => p.status === 'building' || p.status === 'pending',
      );
    } else {
      followProposal = input.proposals.find(
        p =>
          p.stream?.taskId === input.followTaskId &&
          (p.status === 'building' || p.status === 'pending'),
      );
    }
  } else if (input.followAgentId) {
    followProposal = input.proposals.find(
      p => p.actor.id === input.followAgentId && (p.status === 'building' || p.status === 'pending'),
    );
  } else {
    followProposal = input.proposals.find(p => p.status === 'building' || p.status === 'pending');
  }

  if (previewProposal) {
    return { previewProposal, activeProposal: previewProposal, followProposal };
  }

  if (input.followTaskId) {
    const turn = allTurns.find(t => t.id === input.followTaskId);
    if (turn) {
      const matched = matchProposalsForTurn(turn, input.proposals, allTurns).find(isProposalAwaitingAction);
      if (matched) return { previewProposal, activeProposal: matched, followProposal };
    }
  }

  if (input.activeThreadId) {
    const thread = input.threads.find(t => t.id === input.activeThreadId);
    if (thread) {
      const threadProps = collectThreadProposals(thread, input.proposals, allTurns);
      const activeInThread = [...threadProps].reverse().find(isProposalAwaitingAction);
      if (activeInThread) return { previewProposal, activeProposal: activeInThread, followProposal };
    }
  }

  const fallback = input.proposals.find(isProposalAwaitingAction);
  return { previewProposal, activeProposal: fallback, followProposal };
}

export function resolveDefaultConversationThread(
  threads: readonly HubThread[],
  selectedThreadId: string | null | undefined,
  creatingNewView: boolean,
): HubThread | null {
  if (creatingNewView) return null;
  if (selectedThreadId) {
    const matched = threads.find(t => t.id === selectedThreadId);
    if (matched) return matched;
  }
  if (threads.length === 0) return null;
  const activeCandidates = threads.filter(t => !t.archived);
  const pool = activeCandidates.length > 0 ? activeCandidates : threads;
  return [...pool].sort((a, b) => {
    const aActive = Number(threadHasActiveTurn(a));
    const bActive = Number(threadHasActiveTurn(b));
    if (aActive !== bActive) return bActive - aActive;
    return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
  })[0] ?? null;
}

export type LeftThreadRowVisual = {
  dot: 'running' | 'queued' | 'review' | 'archived' | 'draft' | 'idle';
  shortText: string;
};

export function summarizeLeftThreadRowStatus(
  thread: HubThread,
  proposals: readonly ProposalSummary[],
  allTurns: readonly Pick<HubTurn, 'id' | 'agentId'>[],
  unsentText?: string,
): LeftThreadRowVisual {
  if (thread.archived) {
    return { dot: 'archived', shortText: '归档' };
  }
  const activeTurn = findActiveTurn(thread);
  if (activeTurn) {
    return activeTurn.status === 'queued'
      ? { dot: 'queued', shortText: '排队' }
      : { dot: 'running', shortText: '执行中' };
  }
  if (threadNeedsReview(thread, proposals, allTurns)) {
    return { dot: 'review', shortText: '待审' };
  }
  if (unsentText && unsentText.trim().length > 0) {
    return { dot: 'draft', shortText: '草稿' };
  }
  if (thread.turns.length === 0) {
    return { dot: 'idle', shortText: '待发' };
  }
  return { dot: 'idle', shortText: '' };
}

export type ThreadScrollSnapshot = {
  scrollTop: number;
  stickToBottom: boolean;
  signature: string;
};

export function isNearScrollBottom(
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
  thresholdPx = 40,
): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= thresholdPx;
}

export function computeThreadContentSignature(
  turns: readonly HubTurn[],
  proposals: readonly ProposalSummary[],
  allTurns: readonly Pick<HubTurn, 'id' | 'agentId'>[],
): string {
  return turns
    .map(t => {
      const propsSig = matchProposalsForTurn(t, proposals, allTurns)
        .map(p => `${p.id}:${p.status}:${p.version}:${p.operationCount}`)
        .join(',');
      return `${t.id}:${t.status}:${t.progressText ?? ''}:${t.summary?.length ?? 0}:${t.error ?? ''}:${t.activity?.length ?? 0}:${propsSig}`;
    })
    .join('|');
}

export function decideThreadScrollAction(input: {
  switchedThread: boolean;
  forceBottom: boolean;
  previous: ThreadScrollSnapshot | undefined;
  nextSignature: string;
}): { action: 'bottom' | 'restore' | 'preserve'; restoreTop?: number } {
  if (input.forceBottom) {
    return { action: 'bottom' };
  }
  if (input.switchedThread) {
    if (!input.previous || input.previous.stickToBottom) {
      return { action: 'bottom' };
    }
    return { action: 'restore', restoreTop: input.previous.scrollTop };
  }
  if (!input.previous) {
    return { action: 'bottom' };
  }
  if (!input.previous.stickToBottom) {
    return { action: 'preserve' };
  }
  if (input.previous.signature !== input.nextSignature) {
    return { action: 'bottom' };
  }
  return { action: 'preserve' };
}

export function countNonDefaultComposerSettings(input: {
  draft: Pick<ThreadComposerDraft, 'budgetCustom' | 'referenceDeckId' | 'citedExperienceIds'>;
  effectiveWorkerId: string | null | undefined;
  activeMethodCount: number;
}): number {
  let count = 0;
  if (input.effectiveWorkerId) count += 1;
  if (input.draft.budgetCustom) count += 1;
  if (input.draft.referenceDeckId) count += 1;
  if ((input.draft.citedExperienceIds?.length ?? 0) > 0) count += 1;
  if (input.activeMethodCount > 0) count += 1;
  return count;
}
