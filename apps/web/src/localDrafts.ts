// A save can finish after its panel was reopened and a new draft was written.
// Apply only the panel's edits to the latest stored drafts.
export function mergeDraftChanges<T extends { key: string }>(
  stored: Record<string, T>, previous: Record<string, T>, next: Record<string, T>,
): Record<string, T> {
  const result: Record<string, T> = Object.assign(Object.create(null), stored);
  for (const [id, draft] of Object.entries(next)) {
    if (previous[id] !== draft) result[id] = draft;
  }
  for (const [id, draft] of Object.entries(previous)) {
    if (!Object.hasOwn(next, id) && result[id]?.key === draft.key) delete result[id];
  }
  return result;
}
