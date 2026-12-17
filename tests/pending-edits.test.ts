import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Batch, Dependency, Operation } from '@suslide/document';
import { createTabId, EditDraftStore, resolveBrowserTabId, type DraftLockManager } from '../apps/web/src/editDrafts.ts';
import { coalesceSignature, PendingEdits } from '../apps/web/src/pendingEdits.ts';

class MemoryStorage implements Storage {
  data = new Map<string, string>();
  full = false;
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.full) throw new DOMException('Full', 'QuotaExceededError');
    this.data.set(key, value);
  }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
}
const batch = (idempotencyKey: string): Batch => ({ idempotencyKey, ops: [{ type: 'renameDeck', title: idempotencyKey }], readSet: [] });
const add = (q: PendingEdits, deck: string, key: string) => q.enqueue(deck, key, () => batch(key));
const ids = (q: PendingEdits) => q.list().map(e => [e.deckId, e.batch.idempotencyKey]);

test('two tabs preserve unrelated operations and late errors cannot resurrect a discarded or confirmed edit', () => {
  const storage = new MemoryStorage(), a = new PendingEdits('owner', storage), b = new PendingEdits('owner', storage);
  const first = add(a, 'deck1', 'shared-key'), second = add(b, 'deck2', 'shared-key');
  a.sync(); b.sync(); assert.deepEqual(ids(a), ids(b)); assert.equal(a.list().length, 2);
  b.remove('deck1', 'shared-key');
  assert.equal(a.update(first, 'failed', 'late error'), false);
  assert.equal(a.update(second, 'conflict', 'revision changed'), true);
  assert.equal(b.update(second, 'sending'), false);
  assert.equal(b.update(second, 'failed', 'late network error'), false);
  const recovered = new PendingEdits('owner', storage); assert.deepEqual(ids(recovered), [['deck2', 'shared-key']]);
  assert.deepEqual([recovered.list()[0].status, recovered.list()[0].error], ['conflict', 'revision changed']);
  assert.deepEqual(new PendingEdits('other', storage).list(), []);
});

test('legacy account queues preserve retry order, interrupted requests and terminal conflicts', () => {
  const storage = new MemoryStorage();
  const old = (key: string, status: string) => ({ deckId: 'doc', batch: batch(key), status });
  storage.setItem('mappt.pending.v1.owner', JSON.stringify([old('B', 'sending'), old('A', 'conflict')]));
  storage.setItem('mappt.pending.v1', JSON.stringify([old('local', 'failed')]));
  const queue = new PendingEdits('owner', storage);
  assert.deepEqual(queue.list().map(item => [item.batch.idempotencyKey, item.status]), [['B', 'failed'], ['A', 'conflict']]);
  assert.equal(storage.getItem('mappt.pending.v1.owner'), null); assert.ok(storage.getItem('mappt.pending.v1'));
  add(queue, 'doc', 'C'); assert.deepEqual(ids(new PendingEdits('owner', storage)), [['doc', 'B'], ['doc', 'A'], ['doc', 'C']]);
  assert.deepEqual(ids(new PendingEdits('local-editor', storage)), [['doc', 'local']]);
});

test('quota failures retain both legacy and memory-only edits while other tabs update the store', () => {
  const storage = new MemoryStorage();
  storage.setItem('mappt.pending.v1.owner', JSON.stringify([{ deckId: 'old', status: 'failed', batch: batch('legacy') }]));
  storage.full = true;
  const queue = new PendingEdits('owner', storage), memory = add(queue, 'new', 'memory');
  queue.update(memory, 'failed', 'offline'); assert.equal(queue.storageError, true);
  assert.ok(storage.getItem('mappt.pending.v1.owner'));
  storage.full = false;
  const peer = new PendingEdits('owner', storage); add(peer, 'peer', 'remote'); queue.sync();
  assert.deepEqual(new Set(ids(queue).flat()), new Set(['old', 'legacy', 'new', 'memory', 'peer', 'remote']));
  assert.equal(queue.update(memory, 'sending'), true);
  assert.equal(new PendingEdits('owner', storage).list().length, 3);
  peer.remove('peer', 'remote'); queue.sync();
  assert.deepEqual(ids(queue), [['old', 'legacy'], ['new', 'memory']]);
});

test('storage events read the latest entry and skip unrelated queue keys', () => {
  const storage = new MemoryStorage();
  const a = new PendingEdits('owner', storage), b = new PendingEdits('owner', storage);
  const first = add(a, 'doc', 'one');
  const editKey = 'mappt.pending.v2.owner:edit:doc:one';
  const errorKey = 'mappt.pending.v2.owner:error:doc:one';
  const conflictKey = 'mappt.pending.v2.owner:conflict:doc:one';
  b.sync(editKey);
  assert.equal(b.list()[0].status, 'failed');
  a.update(first, 'conflict', 'old version');
  b.sync(errorKey);
  assert.equal(b.list()[0].status, 'conflict');
  a.remove('doc', 'one');
  b.sync(conflictKey);
  assert.deepEqual(b.list(), []);
  add(a, 'doc', 'other');
  let enumerations = 0;
  const key = storage.key.bind(storage);
  storage.key = index => { enumerations++; return key(index); };
  b.sync('mappt.pending.v2.owner:edit:doc:other');
  assert.equal(b.list()[0].batch.idempotencyKey, 'other');
  assert.equal(enumerations, 0);
  storage.clear();
  b.sync(null);
  assert.deepEqual(b.list(), []);
});

class MockLockManager implements DraftLockManager {
  private held = new Set<string>();
  async request<T>(
    name: string,
    optionsOrCallback: { ifAvailable?: boolean } | ((lock: object | null) => Promise<T> | T),
    maybeCallback?: (lock: object | null) => Promise<T> | T,
  ): Promise<T> {
    const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
    if (options.ifAvailable && this.held.has(name)) return await callback(null);
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
    }
  }
}

const textDep: Dependency[] = [{ targetId: 'obj_1', field: 'text', version: 1 }];
const makeOpBatch = (idempotencyKey: string, op: Operation, readSet: Dependency[] = textDep): Batch => ({
  idempotencyKey,
  readSet,
  ops: [op],
});

test('offline coalescing merges only same-writer same-tab same-baseline identical text/title operations', () => {
  const storage = new MemoryStorage();
  const queue = new PendingEdits('owner', storage, 'tab_1');

  queue.enqueue('deck_1', 'k1', () => makeOpBatch('k1', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '120' }));
  queue.enqueue('deck_1', 'k2', () => makeOpBatch('k2', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '140' }));
  const merged = queue.enqueue('deck_1', 'k3', () => makeOpBatch('k3', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }));

  assert.equal(queue.list().length, 1);
  assert.equal(merged.batch.idempotencyKey, 'k1');
  assert.deepEqual(merged.batch.ops, [{ type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }]);

  // Different text op nature (setRichText vs setText) must not coalesce into setText
  queue.enqueue('deck_1', 'k4', () => makeOpBatch('k4', {
    type: 'setRichText',
    slideId: 'slide_1',
    objectId: 'obj_1',
    paragraphs: [{ runs: [{ text: '180', style: { bold: true } }] }],
  }));
  assert.equal(queue.list().length, 2);

  // Different baseline version must not coalesce
  queue.enqueue('deck_1', 'k5', () => makeOpBatch(
    'k5',
    { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '200' },
    [{ targetId: 'obj_1', field: 'text', version: 2 }],
  ));
  assert.equal(queue.list().length, 3);

  // Non-text operations (setGeometry, setStyle, setNotes) must never coalesce
  const geoDep: Dependency[] = [{ targetId: 'obj_1', field: 'geometry', version: 1 }];
  const g1 = makeOpBatch('g1', { type: 'setGeometry', slideId: 'slide_1', objectId: 'obj_1', geometry: { width: 120 } }, geoDep);
  const g2 = makeOpBatch('g2', { type: 'setGeometry', slideId: 'slide_1', objectId: 'obj_1', geometry: { width: 160 } }, geoDep);
  assert.equal(coalesceSignature(g1), null);
  queue.enqueue('deck_1', 'g1', () => g1);
  queue.enqueue('deck_1', 'g2', () => g2);
  assert.equal(queue.list().filter(item => item.batch.ops[0].type === 'setGeometry').length, 2);

  const styleDep: Dependency[] = [{ targetId: 'obj_1', field: 'style', version: 1 }];
  const s1 = makeOpBatch('s1', { type: 'setStyle', slideId: 'slide_1', objectId: 'obj_1', style: { fontSizePt: 14 } }, styleDep);
  const s2 = makeOpBatch('s2', { type: 'setStyle', slideId: 'slide_1', objectId: 'obj_1', style: { fontSizePt: 18 } }, styleDep);
  assert.equal(coalesceSignature(s1), null);
  queue.enqueue('deck_1', 's1', () => s1);
  queue.enqueue('deck_1', 's2', () => s2);
  assert.equal(queue.list().filter(item => item.batch.ops[0].type === 'setStyle').length, 2);

  // renameDeck and renameSlide coalesce within their own type and target
  const titleDep: Dependency[] = [{ targetId: 'deck_1', field: 'title', version: 1 }];
  queue.enqueue('deck_1', 't1', () => makeOpBatch('t1', { type: 'renameDeck', title: '初稿' }, titleDep));
  queue.enqueue('deck_1', 't2', () => makeOpBatch('t2', { type: 'renameDeck', title: '终稿' }, titleDep));
  const titles = queue.list().filter(item => item.batch.ops[0].type === 'renameDeck');
  assert.equal(titles.length, 1);
  assert.deepEqual(titles[0].batch.ops, [{ type: 'renameDeck', title: '终稿' }]);
});

test('multi-tab isolation prevents cross-tab coalescing and protects active drafts via Web Locks and heartbeats', async () => {
  assert.notEqual(createTabId(), resolveBrowserTabId());
  assert.notEqual(resolveBrowserTabId(), resolveBrowserTabId());

  const storage = new MemoryStorage();
  const tabA = new PendingEdits('owner', storage);
  const tabB = new PendingEdits('owner', storage);
  tabA.enqueue('deck_1', 'a1', () => makeOpBatch('a1', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: 'A' }));
  tabB.enqueue('deck_1', 'b1', () => makeOpBatch('b1', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: 'B' }));
  tabA.sync();
  assert.equal(tabA.list().length, 2);

  // Web Locks active tab protection: even with an aged heartbeat, a live tab lock prevents orphan recovery
  const locks = new MockLockManager();
  const draftsA = new EditDraftStore('owner', storage, tabA.tabId, locks);
  const draftsB = new EditDraftStore('owner', storage, tabB.tabId, locks);
  draftsA.save({
    draftId: 'draft_live',
    idempotencyKey: 'edit_live',
    deckId: 'deck_1',
    targetKey: 'deck:title',
    readSet: [{ targetId: 'deck_1', field: 'title', version: 1 }],
    ops: [{ type: 'renameDeck', title: '正在编辑' }],
  });
  storage.setItem(`mappt.draft.v1.owner:tab:${tabA.tabId}`, String(Date.now() - 60_000));
  assert.equal(await draftsB.recoverCrashedToQueue(tabB), 0);
  assert.equal(tabB.get('deck_1', 'edit_live'), undefined);

  // Simulate sudden crash of tabA without pagehide: releasing Web Lock converts orphan strictly to conflict
  draftsA.dispose();
  await Promise.resolve();
  assert.equal(await draftsB.recoverCrashedToQueue(tabB), 1);
  const orphan = tabB.get('deck_1', 'edit_live');
  assert.ok(orphan);
  assert.equal(orphan.status, 'conflict');

  // Normal pagehide promotes active draft to retryable queue ('failed', 'unsent') for auto-submit on reopen
  draftsB.save({
    draftId: 'draft_pagehide',
    idempotencyKey: 'edit_pagehide',
    deckId: 'deck_1',
    targetKey: 'slide:slide_1:name',
    readSet: [{ targetId: 'slide_1', field: 'name', version: 1 }],
    ops: [{ type: 'renameSlide', slideId: 'slide_1', name: '正常离开保存' }],
  });
  draftsB.promoteOwnToQueue(tabB);
  const reopened = new PendingEdits('owner', storage);
  const promoted = reopened.get('deck_1', 'edit_pagehide');
  assert.ok(promoted);
  assert.equal(promoted.status, 'failed');
  draftsB.dispose();
});

test('dispatched uncertain requests preserve idempotency while unsent followers coalesce, rebase, or collapse on conflict', () => {
  const storage = new MemoryStorage();
  const queue = new PendingEdits('owner', storage, 'tab_1');

  const first = queue.enqueue('deck_1', 'req_1', () => makeOpBatch('req_1', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '120' }));
  const dispatched = queue.markDispatched(first);
  assert.ok(dispatched);
  assert.equal(dispatched.delivery, 'uncertain');
  queue.update(dispatched, 'failed', 'timeout');

  // Subsequent offline edits must not mutate req_1, and must coalesce among themselves behind req_1
  queue.enqueue('deck_1', 'req_2', () => makeOpBatch('req_2', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '140' }));
  const follower = queue.enqueue('deck_1', 'req_3', () => makeOpBatch('req_3', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }));

  assert.equal(queue.list().length, 2);
  assert.deepEqual(queue.get('deck_1', 'req_1')?.batch.ops, [{ type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '120' }]);
  assert.equal(follower.batch.idempotencyKey, 'req_2');
  assert.equal(follower.followsKey, 'req_1');
  assert.deepEqual(follower.batch.ops, [{ type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }]);

  // When req_1 confirms cleanly at version 2, follower advances readSet to version 2
  queue.remove('deck_1', 'req_1');
  const [rebased] = queue.rebaseFollowers('deck_1', 'req_1', new Map([['obj_1:text', 2]]));
  assert.equal(rebased.followsKey, undefined);
  assert.equal(rebased.batch.readSet[0].version, 2);

  // If an uncertain predecessor hits a 409 conflict, superseded 120 is replaced by 160 as a single conflict
  const c1 = queue.enqueue('deck_2', 'c_1', () => makeOpBatch('c_1', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '120' }));
  queue.markDispatched(c1);
  queue.enqueue('deck_2', 'c_2', () => makeOpBatch('c_2', { type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }));
  assert.equal(queue.failFollowersOnConflict('deck_2', 'c_1', '内容已被他人修改'), true);
  const deck2Items = queue.list().filter(item => item.deckId === 'deck_2');
  assert.equal(deck2Items.length, 1);
  assert.equal(deck2Items[0].status, 'conflict');
  assert.deepEqual(deck2Items[0].batch.ops, [{ type: 'setText', slideId: 'slide_1', objectId: 'obj_1', text: '160' }]);
});

test('quota failures never delete the only durable draft during pagehide promotion, crash recovery, or commit', async () => {
  const storage = new MemoryStorage();
  const queue = new PendingEdits('owner', storage, 'tab_quota');
  const drafts = new EditDraftStore('owner', storage, 'tab_quota', null);
  drafts.setUndurableCheck((deckId, key) => queue.hasUndurable(deckId, key));

  assert.equal(drafts.save({
    draftId: 'd_1',
    idempotencyKey: 'e_1',
    deckId: 'deck_1',
    targetKey: 'deck:title',
    readSet: [{ targetId: 'deck_1', field: 'title', version: 1 }],
    ops: [{ type: 'renameDeck', title: '配额前已保存草稿' }],
  }), true);
  const draftStorageKey = 'mappt.draft.v1.owner:item:deck_1:d_1';
  assert.ok(storage.getItem(draftStorageKey));

  // Storage fills up before pagehide promotion: durable draft must remain in storage and memory-only guard stays on
  storage.full = true;
  drafts.promoteOwnToQueue(queue);
  assert.equal(queue.hasMemoryOnly(), true);
  assert.equal(drafts.hasMemoryOnly(), true);
  assert.ok(storage.getItem(draftStorageKey));

  // Crash recovery on another tab while storage is still full must also preserve the durable draft key
  storage.data.delete(`mappt.draft.v1.owner:tab:tab_quota`);
  const recoveryQueue = new PendingEdits('owner', storage, 'tab_recover');
  const recoveryDrafts = new EditDraftStore('owner', storage, 'tab_recover', null);
  assert.equal(await recoveryDrafts.recoverCrashedToQueue(recoveryQueue), 1);
  assert.equal(recoveryQueue.get('deck_1', 'e_1')?.status, 'conflict');
  assert.equal(recoveryQueue.hasMemoryOnly(), true);
  assert.ok(storage.getItem(draftStorageKey));

  // Once storage has space again, recovery persists the conflict durably and removes the old draft key
  storage.full = false;
  const finalQueue = new PendingEdits('owner', storage, 'tab_final');
  const finalDrafts = new EditDraftStore('owner', storage, 'tab_final', null);
  assert.equal(await finalDrafts.recoverCrashedToQueue(finalQueue), 1);
  const durableItem = finalQueue.get('deck_1', 'e_1');
  assert.ok(durableItem);
  assert.equal(finalQueue.isItemDurable(durableItem), true);
  assert.equal(storage.getItem(draftStorageKey), null);

  drafts.dispose();
  recoveryDrafts.dispose();
  finalDrafts.dispose();
});
