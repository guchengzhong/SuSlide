export type CommittedOperation = { id: string; revision: number };
export type HistoryAction = CommittedOperation & ({ kind: 'edit' } | { kind: 'undo' | 'redo'; target: string });

// Receipts can be delayed or repeated after a reconnect. Their revisions are the
// order in which this document actually changed.
export function addHistoryAction(actions: HistoryAction[], action: HistoryAction): HistoryAction[] {
  if (actions.some(existing => existing.id === action.id)) return actions;
  const index = actions.findIndex(existing => existing.revision > action.revision);
  if (index < 0) return [...actions, action];
  return [...actions.slice(0, index), action, ...actions.slice(index)];
}

export function historyTargets(actions: HistoryAction[]) {
  const undo = new Set<string>(), redo = new Set<string>();
  for (const action of actions) {
    if (action.kind === 'undo') {
      undo.delete(action.target);
      redo.add(action.id);
    } else {
      if (action.kind === 'redo') redo.delete(action.target);
      else redo.clear();
      undo.add(action.id);
    }
  }
  return { undoTarget: [...undo].at(-1), redoTarget: [...redo].at(-1) };
}
