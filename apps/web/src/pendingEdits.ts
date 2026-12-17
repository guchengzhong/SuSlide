import type { Batch, Dependency } from '@suslide/document';

export type PendingDelivery = 'unsent' | 'uncertain';
export type PendingEdit = {
  deckId: string;
  batch: Batch;
  status: 'sending' | 'failed' | 'conflict';
  error?: string;
  queuedAt: number;
  writerId?: string;
  originTabId?: string;
  delivery?: PendingDelivery;
  followsKey?: string;
};
type LegacyEdit = Omit<PendingEdit, 'queuedAt'>;
const identity = (deckId: string, key: string) => `${encodeURIComponent(deckId)}:${encodeURIComponent(key)}`;
const makeTabId = () => `tab_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

export function coalesceSignature(batch: Batch): string | null {
  if (batch.ops.length !== 1 || !batch.readSet.length) return null;
  const op = batch.ops[0];
  switch (op.type) {
    case 'setText':
      return `setText:${op.slideId}:${op.objectId}`;
    case 'setRichText':
      return `setRichText:${op.slideId}:${op.objectId}`;
    case 'renameDeck':
      return 'renameDeck';
    case 'renameSlide':
      return `renameSlide:${op.slideId}`;
    default:
      return null;
  }
}

function sameReadSet(a: Dependency[], b: Dependency[]): boolean {
  if (a.length !== b.length) return false;
  const normalize = (items: Dependency[]) =>
    [...items].sort((x, y) => x.targetId.localeCompare(y.targetId) || x.field.localeCompare(y.field));
  const left = normalize(a), right = normalize(b);
  return left.every((dep, i) => dep.targetId === right[i].targetId && dep.field === right[i].field && dep.version === right[i].version);
}

/** Only enqueue writes the payload. A late error in another tab cannot recreate a removed edit. */
export class PendingEdits {
  private entries = new Map<string, PendingEdit>();
  private memoryOnly = new Set<string>();
  private undurableAliases = new Map<string, string>();
  private prefix: string;
  private legacyKeys: string[];
  storageError = false;

  constructor(private userId: string, private storage: Storage, public readonly tabId = makeTabId()) {
    this.prefix = 'mappt.pending.v2.' + encodeURIComponent(userId) + ':';
    this.legacyKeys = ['mappt.pending.v1.' + userId];
    if (userId === 'local-editor') this.legacyKeys.push('mappt.pending.v1');
    this.sync();
  }

  observes(key: string | null) { return key === null || key.startsWith(this.prefix) || this.legacyKeys.includes(key); }
  hasMemoryOnly() { return this.memoryOnly.size > 0; }
  hasUndurable(deckId: string, key: string) {
    const id = identity(deckId, key);
    return this.memoryOnly.has(this.undurableAliases.get(id) ?? id);
  }
  isItemDurable(item: PendingEdit): boolean {
    const id = identity(item.deckId, item.batch.idempotencyKey);
    if (this.memoryOnly.has(id)) return false;
    try {
      const raw = this.storage.getItem(this.prefix + 'edit:' + id);
      if (raw === null) return false;
      if (item.status !== 'conflict') return true;
      if (this.storage.getItem(this.prefix + 'conflict:' + id) !== null) return true;
      return (JSON.parse(raw) as Partial<PendingEdit>).status === 'conflict';
    } catch {
      return false;
    }
  }
  get(deckId: string, key: string) { return this.entries.get(identity(deckId, key)); }
  list() {
    return [...this.entries.values()].sort((a, b) => a.queuedAt - b.queuedAt
      || a.deckId.localeCompare(b.deckId) || a.batch.idempotencyKey.localeCompare(b.batch.idempotencyKey));
  }
  private clearAliasesFor(targetId: string) {
    for (const [alias, target] of this.undurableAliases) {
      if (target === targetId || alias === targetId) this.undurableAliases.delete(alias);
    }
  }
  private persist(key: string, value: string) {
    try { this.storage.setItem(key, value); return true; }
    catch { this.storageError = true; return false; }
  }
  private legacy(key: string): LegacyEdit[] {
    const value = JSON.parse(this.storage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value : [];
  }

  private withStoredStatus(id: string, edit: PendingEdit): PendingEdit {
    if (edit.status === 'conflict') return edit;
    const local = this.entries.get(id);
    const conflict = this.storage.getItem(this.prefix + 'conflict:' + id);
    if (conflict !== null) return { ...edit, status: 'conflict', error: conflict };
    if (local?.status === 'conflict') {
      this.persist(this.prefix + 'conflict:' + id, local.error ?? '修改存在冲突');
      return local;
    }
    if (local?.status === 'sending') return { ...edit, status: 'sending', error: undefined, delivery: local.delivery ?? edit.delivery };
    const error = this.storage.getItem(this.prefix + 'error:' + id);
    if (error !== null) return { ...edit, status: 'failed', error };
    return local ? { ...edit, status: local.status, error: local.error, delivery: local.delivery ?? edit.delivery }
      : (edit.status === 'sending' ? { ...edit, status: 'failed' } : edit);
  }

  private syncEdit(id: string) {
    try {
      if (this.memoryOnly.size || this.legacyKeys.some(key => this.storage.getItem(key) !== null)) {
        this.sync();
        return;
      }
      // Read the current payload even when the event is an older error or removal.
      const value = this.storage.getItem(this.prefix + 'edit:' + id);
      if (value === null) this.entries.delete(id);
      else this.entries.set(id, this.withStoredStatus(id, JSON.parse(value)));
    } catch { this.storageError = true; }
  }

  sync(key?: string | null) {
    if (key?.startsWith(this.prefix)) {
      const end = key.indexOf(':', this.prefix.length);
      const kind = key.slice(this.prefix.length, end);
      if (kind === 'edit' || kind === 'error' || kind === 'conflict') {
        this.syncEdit(key.slice(end + 1));
        return;
      }
    }
    const next = new Map<string, PendingEdit>();
    try {
      let order = 0;
      for (const key of this.legacyKeys) {
        if (this.storage.getItem(key) === null) continue;
        let migrated = true;
        for (const item of this.legacy(key)) {
          if (!item?.deckId || !item.batch?.idempotencyKey) continue;
          const id = identity(item.deckId, item.batch.idempotencyKey), payload = this.prefix + 'edit:' + id;
          const edit: PendingEdit = { ...item, status: item.status === 'conflict' ? 'conflict' : 'failed', queuedAt: ++order };
          if (this.storage.getItem(payload) === null && !this.persist(payload, JSON.stringify(edit))) {
            next.set(id, edit); migrated = false;
          }
        }
        if (migrated) this.storage.removeItem(key);
      }
      const payloadPrefix = this.prefix + 'edit:';
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (!key?.startsWith(payloadPrefix)) continue;
        const id = key.slice(payloadPrefix.length);
        if (this.memoryOnly.has(id) && this.entries.has(id)) {
          const local = this.entries.get(id)!;
          next.set(id, local);
          if (this.persist(key, JSON.stringify(local))) {
            this.memoryOnly.delete(id);
            this.clearAliasesFor(id);
          }
          continue;
        }
        const value = this.storage.getItem(key);
        if (value === null) continue;
        const edit: PendingEdit = JSON.parse(value);
        next.set(id, edit);
        this.memoryOnly.delete(id);
        this.clearAliasesFor(id);
      }
      for (const [id, edit] of next) next.set(id, this.withStoredStatus(id, edit));
      for (const id of this.memoryOnly) {
        const local = this.entries.get(id);
        if (local && !next.has(id)) {
          next.set(id, local);
          if (this.persist(this.prefix + 'edit:' + id, JSON.stringify(local))) {
            this.memoryOnly.delete(id);
            this.clearAliasesFor(id);
          }
        }
      }
      this.entries = next;
    } catch { this.storageError = true; }
  }

  private canCoalesce(existing: PendingEdit, deckId: string, candidate: Batch, tabId: string): boolean {
    if (existing.deckId !== deckId || existing.status === 'conflict') return false;
    if (existing.writerId !== this.userId || !existing.originTabId || existing.originTabId !== tabId) return false;
    const signature = coalesceSignature(existing.batch);
    return signature !== null && signature === coalesceSignature(candidate) && sameReadSet(existing.batch.readSet, candidate.readSet);
  }

  enqueue(
    deckId: string,
    key: string,
    createBatch: () => Batch,
    options?: { status?: 'sending' | 'failed'; originTabId?: string; delivery?: PendingDelivery },
  ) {
    this.sync();
    const id = identity(deckId, key), existing = this.entries.get(id);
    if (existing) return existing;
    const batch = createBatch();
    const tabId = options?.originTabId ?? this.tabId;
    const status = options?.status ?? 'sending';
    const delivery = options?.delivery ?? 'unsent';
    const matches = this.list().filter(entry => this.canCoalesce(entry, deckId, batch, tabId));
    const unsentMatch = matches.find(entry => entry.delivery === 'unsent');
    if (unsentMatch) {
      const targetId = identity(deckId, unsentMatch.batch.idempotencyKey);
      const updated: PendingEdit = {
        ...unsentMatch,
        batch: { ...unsentMatch.batch, ops: batch.ops },
        status,
        error: undefined,
        delivery: 'unsent',
      };
      try { this.storage.removeItem(this.prefix + 'error:' + targetId); } catch {}
      this.entries.set(targetId, updated);
      if (!this.persist(this.prefix + 'edit:' + targetId, JSON.stringify(updated))) {
        this.memoryOnly.add(targetId);
        this.undurableAliases.set(id, targetId);
      } else {
        this.memoryOnly.delete(targetId);
        this.clearAliasesFor(targetId);
      }
      return updated;
    }
    const uncertainMatch = matches.at(-1);
    const queuedAt = Math.max(Date.now(), (this.list().at(-1)?.queuedAt ?? 0) + 1);
    const item: PendingEdit = {
      deckId,
      batch,
      status,
      queuedAt,
      writerId: this.userId,
      originTabId: tabId,
      delivery,
      ...(uncertainMatch ? { followsKey: uncertainMatch.batch.idempotencyKey } : {}),
    };
    this.entries.set(id, item);
    if (!this.persist(this.prefix + 'edit:' + id, JSON.stringify(item))) this.memoryOnly.add(id);
    return item;
  }

  markDispatched(item: PendingEdit): PendingEdit | null {
    const id = identity(item.deckId, item.batch.idempotencyKey);
    this.syncEdit(id);
    const current = this.entries.get(id);
    if (!current || current.status === 'conflict') return null;
    const updated: PendingEdit = { ...current, status: 'sending', error: undefined, delivery: 'uncertain' };
    try { this.storage.removeItem(this.prefix + 'error:' + id); } catch {}
    this.entries.set(id, updated);
    if (!this.memoryOnly.has(id) && !this.persist(this.prefix + 'edit:' + id, JSON.stringify(updated))) {
      this.memoryOnly.add(id);
    }
    return updated;
  }

  rebaseFollowers(deckId: string, completedKey: string, nextVersions: ReadonlyMap<string, number> | null): PendingEdit[] {
    const followers = this.list().filter(entry => entry.deckId === deckId && entry.followsKey === completedKey);
    const result: PendingEdit[] = [];
    for (const follower of followers) {
      const id = identity(follower.deckId, follower.batch.idempotencyKey);
      const canAdvance = nextVersions !== null && follower.batch.readSet.every(dep => nextVersions.has(`${dep.targetId}:${dep.field}`));
      const readSet = canAdvance
        ? follower.batch.readSet.map(dep => ({ ...dep, version: nextVersions!.get(`${dep.targetId}:${dep.field}`)! }))
        : follower.batch.readSet;
      const { followsKey: _removed, ...rest } = follower;
      const updated: PendingEdit = { ...rest, batch: { ...follower.batch, readSet } };
      this.entries.set(id, updated);
      if (!this.persist(this.prefix + 'edit:' + id, JSON.stringify(updated))) this.memoryOnly.add(id);
      else {
        this.memoryOnly.delete(id);
        this.clearAliasesFor(id);
      }
      result.push(updated);
    }
    return result;
  }

  failFollowersOnConflict(deckId: string, conflictedKey: string, error: string): boolean {
    const followers = this.list().filter(
      entry => entry.deckId === deckId && entry.followsKey === conflictedKey && entry.originTabId === this.tabId && entry.delivery === 'unsent',
    );
    if (!followers.length) return false;
    this.remove(deckId, conflictedKey);
    for (const follower of followers) {
      const id = identity(follower.deckId, follower.batch.idempotencyKey);
      const { followsKey: _removed, ...rest } = follower;
      const conflicted: PendingEdit = { ...rest, status: 'conflict', error };
      this.entries.set(id, conflicted);
      if (!this.persist(this.prefix + 'edit:' + id, JSON.stringify(conflicted))) this.memoryOnly.add(id);
      else {
        this.memoryOnly.delete(id);
        this.clearAliasesFor(id);
        this.persist(this.prefix + 'conflict:' + id, error);
      }
    }
    return true;
  }

  enqueueConflictCandidate(deckId: string, batch: Batch, error: string, originTabId = this.tabId): PendingEdit {
    this.sync();
    const id = identity(deckId, batch.idempotencyKey);
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.status !== 'conflict') this.update(existing, 'conflict', error);
      return this.entries.get(id) ?? { ...existing, status: 'conflict', error };
    }
    const queuedAt = Math.max(Date.now(), (this.list().at(-1)?.queuedAt ?? 0) + 1);
    const item: PendingEdit = {
      deckId,
      batch,
      status: 'conflict',
      error,
      queuedAt,
      writerId: this.userId,
      originTabId,
      delivery: 'unsent',
    };
    this.entries.set(id, item);
    if (!this.persist(this.prefix + 'edit:' + id, JSON.stringify(item))) {
      this.memoryOnly.add(id);
    } else {
      this.memoryOnly.delete(id);
      this.clearAliasesFor(id);
      this.persist(this.prefix + 'conflict:' + id, error);
    }
    return item;
  }

  update(item: PendingEdit, status: PendingEdit['status'], error?: string) {
    const id = identity(item.deckId, item.batch.idempotencyKey);
    this.syncEdit(id);
    const current = this.entries.get(id);
    if (!current || current.status === 'conflict') return false;
    if (status === 'sending') {
      try { this.storage.removeItem(this.prefix + 'error:' + id); } catch {}
    } else if (error !== undefined && !this.memoryOnly.has(id)) {
      this.persist(this.prefix + (status === 'conflict' ? 'conflict:' : 'error:') + id, error);
    }
    this.entries.set(id, { ...current, status, error });
    return true;
  }

  remove(deckId: string, key: string) {
    const id = identity(deckId, key);
    try {
      // A full browser store can leave a legacy array as the only durable copy.
      for (const legacyKey of this.legacyKeys) {
        const old = this.legacy(legacyKey), rest = old.filter(item => item.deckId !== deckId || item.batch.idempotencyKey !== key);
        if (rest.length !== old.length) {
          if (rest.length) this.storage.setItem(legacyKey, JSON.stringify(rest)); else this.storage.removeItem(legacyKey);
        }
      }
      for (const type of ['edit:', 'error:', 'conflict:']) this.storage.removeItem(this.prefix + type + id);
    } catch { this.storageError = true; }
    this.memoryOnly.delete(id);
    this.clearAliasesFor(id);
    this.entries.delete(id);
  }
}
