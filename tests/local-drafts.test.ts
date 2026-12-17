import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeDraftChanges } from '../apps/web/src/localDrafts.ts';

test('a delayed save clears only its submitted draft and keeps edits from a reopened panel', () => {
  const sent = { key: 'sent', text: 'first' };
  const replacement = { key: 'newer', text: 'second' };
  const other = { key: 'other', text: 'another page' };
  const previous = { current: sent };
  assert.deepEqual({ ...mergeDraftChanges({ current: replacement, other }, previous, {}) }, { current: replacement, other });
  assert.deepEqual({ ...mergeDraftChanges({ current: sent, other }, previous, {}) }, { other });
});

test('editing one draft leaves independent additions and removals in storage intact', () => {
  const earlier = { key: 'earlier' };
  const later = { key: 'later' };
  const previous = { edited: earlier, removedElsewhere: earlier };
  const next = { ...previous, edited: later };
  assert.deepEqual({ ...mergeDraftChanges({ edited: earlier, addedElsewhere: later }, previous, next) },
    { edited: later, addedElsewhere: later });
});
