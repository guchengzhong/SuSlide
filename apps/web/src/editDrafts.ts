import { operationSchema, type Dependency, type Operation } from '@suslide/document';
import type { PendingEdit, PendingEdits } from './pendingEdits.ts';

export const createTabId = () => `tab_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
export const resolveBrowserTabId = createTabId;

export type InputDraft = {
  draftId: string;
  idempotencyKey: string;
  userId: string;
  deckId: string;
  tabId: string;
  targetKey: string;
  readSet: Dependency[];
  ops: Operation[];
  updatedAt: number;
};

export type DraftLockManager = {
  request<T>(name: string, callback: (lock: object | null) => Promise<T> | T): Promise<T>;
  request<T>(name: string, options: { ifAvailable?: boolean }, callback: (lock: object | null) => Promise<T> | T): Promise<T>;
};

const HEARTBEAT_INTERVAL_MS = 2000;
const HEARTBEAT_STALE_MS = 6000;
const ORPHAN_CONFLICT_MESSAGE = '检测到异常关闭前未提交的本地草稿，请确认后处理';

function validDraft(value: unknown, expectedUserId: string): value is InputDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<InputDraft>;
  return typeof draft.draftId === 'string'
    && typeof draft.idempotencyKey === 'string'
    && draft.userId === expectedUserId
    && typeof draft.deckId === 'string'
    && typeof draft.tabId === 'string'
    && typeof draft.targetKey === 'string'
    && typeof draft.updatedAt === 'number'
    && Array.isArray(draft.readSet) && draft.readSet.length > 0
    && Array.isArray(draft.ops) && draft.ops.length > 0
    && draft.ops.every(op => operationSchema.safeParse(op).success);
}

/**
 * Persists per-keystroke editing candidates isolated by user, deck, and per-page-lifecycle tabId.
 * Uses Web Locks (with heartbeat fallback when unavailable) to guarantee active sibling tabs are
 * never disturbed, and places unpromoted crash orphans strictly into manual conflict confirmation.
 */
export class EditDraftStore {
  private active = new Map<string, InputDraft>();
  private editingOnly = new Map<string, { deckId: string; targetKey: string }>();
  private memoryOnly = new Set<string>();
  private retainedBackups = new Map<string, string>();
  private listeners = new Set<() => void>();
  private flushHooks = new Set<() => void>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private locks: DraftLockManager | null;
  private releaseLock: (() => void) | null = null;
  private undurableCheck?: (deckId: string, idempotencyKey: string) => boolean;
  private itemPrefix: string;
  private tabPrefix: string;
  storageError = false;
  pageHidden = false;

  constructor(
    public readonly userId: string,
    private storage: Storage,
    public readonly tabId = createTabId(),
    locks?: DraftLockManager | null,
  ) {
    const encodedUser = encodeURIComponent(userId);
    this.itemPrefix = `mappt.draft.v1.${encodedUser}:item:`;
    this.tabPrefix = `mappt.draft.v1.${encodedUser}:tab:`;
    this.locks = locks !== undefined
      ? locks
      : (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? navigator.locks : null);
    this.acquireTabLock();
  }

  private itemKey(deckId: string, draftId: string) {
    return `${this.itemPrefix}${encodeURIComponent(deckId)}:${encodeURIComponent(draftId)}`;
  }

  private tabKey(tabId: string) {
    return `${this.tabPrefix}${encodeURIComponent(tabId)}`;
  }

  private lockName(tabId: string) {
    return `mappt.draft.tab.${this.userId}.${tabId}`;
  }

  private acquireTabLock() {
    if (!this.locks || this.releaseLock) return;
    let released = false;
    let releaseFn: (() => void) | null = null;
    this.releaseLock = () => {
      released = true;
      releaseFn?.();
      this.releaseLock = null;
    };
    try {
      void this.locks.request(this.lockName(this.tabId), () => new Promise<void>(resolve => {
        if (released) { resolve(); return; }
        releaseFn = resolve;
      })).catch(() => {});
    } catch {
      this.releaseLock = null;
    }
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private touchHeartbeat() {
    try { this.storage.setItem(this.tabKey(this.tabId), String(Date.now())); } catch {}
    if (!this.heartbeatTimer && this.active.size > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (!this.active.size) { this.stopHeartbeat(true); return; }
        try { this.storage.setItem(this.tabKey(this.tabId), String(Date.now())); } catch {}
      }, HEARTBEAT_INTERVAL_MS);
    }
  }

  private stopHeartbeat(removeKey = false) {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (removeKey) {
      try { this.storage.removeItem(this.tabKey(this.tabId)); } catch {}
    }
  }

  setUndurableCheck(check: (deckId: string, idempotencyKey: string) => boolean) {
    this.undurableCheck = check;
  }

  purgeRetained(deckId: string, idempotencyKey: string) {
    const mapKey = `${deckId}:${idempotencyKey}`;
    const storageKey = this.retainedBackups.get(mapKey);
    if (!storageKey) return;
    this.retainedBackups.delete(mapKey);
    try { this.storage.removeItem(storageKey); } catch {}
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  registerFlush(hook: () => void) {
    this.flushHooks.add(hook);
    return () => { this.flushHooks.delete(hook); };
  }

  hasActive(deckId?: string): boolean {
    for (const draft of this.active.values()) if (!deckId || draft.deckId === deckId) return true;
    for (const item of this.editingOnly.values()) if (!deckId || item.deckId === deckId) return true;
    return false;
  }

  hasDraftWithKey(deckId: string, idempotencyKey: string): boolean {
    for (const draft of this.active.values()) {
      if (draft.deckId === deckId && draft.idempotencyKey === idempotencyKey) return true;
    }
    return false;
  }

  listActive(deckId?: string): InputDraft[] {
    return [...this.active.values()]
      .filter(draft => !deckId || draft.deckId === deckId)
      .sort((a, b) => a.updatedAt - b.updatedAt || a.draftId.localeCompare(b.draftId));
  }

  hasMemoryOnly(): boolean {
    return this.memoryOnly.size > 0;
  }

  markEditing(draftId: string, deckId: string, targetKey: string) {
    const existing = this.active.get(draftId);
    if (existing) {
      this.active.delete(draftId);
      this.memoryOnly.delete(draftId);
      try { this.storage.removeItem(this.itemKey(existing.deckId, draftId)); } catch {}
    }
    this.editingOnly.set(draftId, { deckId, targetKey });
    if (!this.active.size) this.stopHeartbeat(true);
    this.emit();
  }

  save(input: {
    draftId: string;
    idempotencyKey: string;
    deckId: string;
    targetKey: string;
    readSet: Dependency[];
    ops: Operation[];
  }): boolean {
    this.pageHidden = false;
    this.acquireTabLock();
    if (!input.readSet.length || !input.ops.length || !input.ops.every(op => operationSchema.safeParse(op).success)) {
      this.markEditing(input.draftId, input.deckId, input.targetKey);
      return true;
    }
    this.editingOnly.delete(input.draftId);
    const previous = this.active.get(input.draftId);
    if (previous && previous.deckId !== input.deckId) {
      try { this.storage.removeItem(this.itemKey(previous.deckId, input.draftId)); } catch {}
    }
    const draft: InputDraft = {
      ...input,
      userId: this.userId,
      tabId: this.tabId,
      updatedAt: Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
    };
    this.active.set(draft.draftId, draft);
    let persisted = false;
    try {
      this.storage.setItem(this.itemKey(draft.deckId, draft.draftId), JSON.stringify(draft));
      this.memoryOnly.delete(draft.draftId);
      persisted = true;
    } catch {
      this.memoryOnly.add(draft.draftId);
      this.storageError = true;
    }
    this.touchHeartbeat();
    this.emit();
    return persisted;
  }

  remove(draftId: string) {
    const existing = this.active.get(draftId);
    const changed = this.active.delete(draftId) || this.editingOnly.delete(draftId) || this.memoryOnly.delete(draftId);
    if (existing) {
      const storageKey = this.itemKey(existing.deckId, draftId);
      if (this.undurableCheck?.(existing.deckId, existing.idempotencyKey)) {
        this.retainedBackups.set(`${existing.deckId}:${existing.idempotencyKey}`, storageKey);
      } else {
        try { this.storage.removeItem(storageKey); } catch {}
      }
    }
    if (!this.active.size) this.stopHeartbeat(true);
    if (changed) this.emit();
  }

  removeByKey(deckId: string, idempotencyKey: string) {
    for (const draft of this.active.values()) {
      if (draft.deckId === deckId && draft.idempotencyKey === idempotencyKey) {
        this.remove(draft.draftId);
      }
    }
  }

  promoteOwnToQueue(
    queue: PendingEdits,
    promote?: (draft: InputDraft) => PendingEdit,
  ): InputDraft[] {
    this.pageHidden = true;
    for (const hook of this.flushHooks) {
      try { hook(); } catch {}
    }
    const list = this.listActive();
    const promoted: InputDraft[] = [];
    let allDurable = true;
    for (const draft of list) {
      const item = promote
        ? promote(draft)
        : queue.enqueue(
            draft.deckId,
            draft.idempotencyKey,
            () => ({ idempotencyKey: draft.idempotencyKey, readSet: draft.readSet, ops: draft.ops }),
            { status: 'failed', originTabId: this.tabId, delivery: 'unsent' },
          );
      promoted.push(draft);
      if (queue.isItemDurable(item)) {
        try { this.storage.removeItem(this.itemKey(draft.deckId, draft.draftId)); } catch {}
        this.active.delete(draft.draftId);
        this.memoryOnly.delete(draft.draftId);
      } else {
        this.memoryOnly.add(draft.draftId);
        allDurable = false;
      }
    }
    const hadEditing = this.editingOnly.size > 0;
    this.editingOnly.clear();
    if (allDurable) {
      this.stopHeartbeat(true);
      this.releaseLock?.();
    } else {
      this.stopHeartbeat(false);
    }
    if (list.length || hadEditing) this.emit();
    return promoted;
  }

  private hasRecentHeartbeat(tabId: string): boolean {
    try {
      const ts = Number(this.storage.getItem(this.tabKey(tabId)) ?? 0);
      return Number.isFinite(ts) && ts > 0 && Date.now() - ts < HEARTBEAT_STALE_MS;
    } catch {
      return false;
    }
  }

  private async isTabAlive(foreignTabId: string): Promise<boolean> {
    if (foreignTabId === this.tabId) return true;
    if (this.locks) {
      try {
        return await this.locks.request(
          this.lockName(foreignTabId),
          { ifAvailable: true },
          lock => lock === null,
        );
      } catch {}
    }
    return this.hasRecentHeartbeat(foreignTabId);
  }

  async recoverCrashedToQueue(queue: PendingEdits): Promise<number> {
    const candidates: { storageKey: string; draft: InputDraft }[] = [];
    try {
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (!key?.startsWith(this.itemPrefix)) continue;
        const raw = this.storage.getItem(key);
        if (!raw) continue;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (validDraft(parsed, this.userId) && parsed.tabId !== this.tabId) {
            candidates.push({ storageKey: key, draft: parsed });
          }
        } catch {}
      }
    } catch {
      return 0;
    }
    if (!candidates.length) return 0;
    const foreignTabIds = [...new Set(candidates.map(item => item.draft.tabId))];
    const alive = new Set<string>();
    for (const tabId of foreignTabIds) {
      if (await this.isTabAlive(tabId)) alive.add(tabId);
    }
    const dead = candidates
      .filter(item => !alive.has(item.draft.tabId))
      .sort((a, b) => a.draft.updatedAt - b.draft.updatedAt || a.draft.draftId.localeCompare(b.draft.draftId));
    let recovered = 0;
    for (const { storageKey } of dead) {
      try {
        const latestRaw = this.storage.getItem(storageKey);
        if (latestRaw === null) continue;
        const latest: unknown = JSON.parse(latestRaw);
        if (!validDraft(latest, this.userId) || latest.tabId === this.tabId) continue;
        if (await this.isTabAlive(latest.tabId)) continue;
        const item = queue.enqueueConflictCandidate(
          latest.deckId,
          { idempotencyKey: latest.idempotencyKey, readSet: latest.readSet, ops: latest.ops },
          ORPHAN_CONFLICT_MESSAGE,
          latest.tabId,
        );
        recovered++;
        if (queue.isItemDurable(item)) {
          this.storage.removeItem(storageKey);
          this.storage.removeItem(this.tabKey(latest.tabId));
        }
      } catch {
        this.storageError = true;
      }
    }
    return recovered;
  }

  dispose() {
    this.stopHeartbeat(false);
    this.releaseLock?.();
  }
}
