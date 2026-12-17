import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VersionSummary } from '../apps/api/src/store.ts';
import { mergedVersionRanges, type VersionPage } from '../apps/web/src/versionHistory.ts';

function page(top: number, before: number | null): VersionPage {
  const version: VersionSummary = {
    id: 'v' + top, deckId: 'test', revision: top, title: 'Deck', slideCount: 1, objectCount: 0,
    actor: { id: 'editor', name: 'Editor', role: 'editor' }, kind: 'edit', summary: 'Edit',
    createdAt: '2026-12-03T00:00:00Z',
  };
  return { versions: [version], nextBeforeRevision: before };
}

test('a new head preserves the earlier cursor and cannot reopen an exhausted history', () => {
  let loaded = mergedVersionRanges([], page(95, 66));
  loaded = mergedVersionRanges(loaded, page(65, 36), 66);
  assert.deepEqual(mergedVersionRanges(loaded, page(96, 67)), [{ top: 96, before: 36 }]);
  loaded = mergedVersionRanges(loaded, page(35, null), 36);
  assert.deepEqual(mergedVersionRanges(loaded, page(97, 68)), [{ top: 97, before: null }]);
});

test('disjoint pages remain reachable until old and new ranges actually meet', () => {
  let loaded = mergedVersionRanges([], page(70, 41));
  loaded = mergedVersionRanges(loaded, page(145, 116));
  loaded = mergedVersionRanges(loaded, page(40, null), 41);
  assert.equal(loaded[0].before, 116);
  loaded = mergedVersionRanges(loaded, page(115, 86), 116);
  assert.equal(loaded[0].before, 86);
  loaded = mergedVersionRanges(loaded, page(85, 56), 86);
  assert.deepEqual(loaded, [{ top: 145, before: null }]);
});
