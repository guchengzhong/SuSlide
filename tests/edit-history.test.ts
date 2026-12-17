import assert from 'node:assert/strict';
import test from 'node:test';
import { addHistoryAction, historyTargets, type HistoryAction } from '../apps/web/src/editHistory.ts';

test('local undo follows committed revisions even when acknowledgments arrive out of order or twice', () => {
  const first: HistoryAction = { kind: 'edit', id: 'first', revision: 2 };
  const second: HistoryAction = { kind: 'edit', id: 'second', revision: 3 };
  const actions = addHistoryAction(addHistoryAction([], second), first);
  assert.deepEqual(historyTargets(actions), { undoTarget: 'second', redoTarget: undefined });
  assert.equal(addHistoryAction(actions, { ...first }), actions);
  const undone = addHistoryAction(actions, { kind: 'undo', id: 'undo-second', target: 'second', revision: 4 });
  assert.deepEqual(historyTargets(undone), { undoTarget: 'first', redoTarget: 'undo-second' });
  const redone = addHistoryAction(undone, { kind: 'redo', id: 'redo-second', target: 'undo-second', revision: 5 });
  assert.deepEqual(historyTargets(redone), { undoTarget: 'redo-second', redoTarget: undefined });
});

test('an earlier edit receipt preserves a later redo branch, a later replayed edit clears it', () => {
  const actions: HistoryAction[] = [
    { kind: 'edit', id: 'edited', revision: 4 },
    { kind: 'undo', id: 'undone', target: 'edited', revision: 5 },
  ];
  const earlier = addHistoryAction(actions, { kind: 'edit', id: 'late-ack', revision: 3 });
  assert.deepEqual(historyTargets(earlier), { undoTarget: 'late-ack', redoTarget: 'undone' });
  const replay = addHistoryAction(earlier, { kind: 'edit', id: 'replay', revision: 6 });
  assert.deepEqual(historyTargets(replay), { undoTarget: 'replay', redoTarget: undefined });
});
