import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventRecord } from '../apps/api/src/store.ts';
import { mergeActivityEvents } from '../apps/web/src/useWorkspace.ts';

function event(id: string, data: EventRecord['data'] = {}): EventRecord {
  return { id, deckId: 'deck', kind: 'operation.committed', at: '2026-11-01T00:00:00Z',
    actor: { id: 'agent', name: 'Agent', role: 'agent' }, data };
}

test('older history responses preserve live events, including bigint IDs, without retaining snapshots', () => {
  const commit = event('9007199254740993', { deck: { revision: 2 }, operationId: 'op' });
  const proposal = event('9007199254740992', { proposal: { id: 'draft' }, label: '完成一组修改' });
  const live = mergeActivityEvents([], [proposal, commit]);
  const history = mergeActivityEvents(live, [proposal, event('7')]);
  assert.deepEqual(history.map(item => item.id), [commit.id, proposal.id, '7']);
  assert.deepEqual(history.map(item => item.data), [{ operationId: 'op' }, { label: '完成一组修改' }, {}]);
  assert.deepEqual(commit.data.deck, { revision: 2 });
  assert.equal(mergeActivityEvents(history, [proposal, commit]), history);
});

test('incoming history cannot evict newer activity beyond the 150-event window', () => {
  const older = Array.from({ length: 150 }, (_, i) => event(String(i + 1)));
  const history = mergeActivityEvents([event('151')], older);
  assert.equal(history.length, 150);
  assert.equal(history[0].id, '151');
  assert.equal(history.at(-1)?.id, '2');
});
