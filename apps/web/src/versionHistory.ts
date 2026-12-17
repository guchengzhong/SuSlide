import { useEffect, useRef, useState } from 'react';
import type { Deck } from '@suslide/document';
import type { DocumentVersion, VersionSummary } from '../../api/src/store.ts';
import { api } from './api.ts';

export type VersionPage = { versions: VersionSummary[]; nextBeforeRevision: number | null };
type Range = { top: number; before: number | null };
export function mergedVersionRanges(loaded: Range[], page: VersionPage, requestedBefore?: number): Range[] {
  const top = requestedBefore ?? page.versions[0]?.revision;
  if (top === undefined) return loaded;
  const ranges: Range[] = [];
  for (const range of [...loaded, { top, before: page.nextBeforeRevision }].sort((a, b) => b.top - a.top)) {
    const last = ranges.at(-1);
    if (!last || (last.before !== null && last.before > range.top)) ranges.push({ ...range });
    else last.before = last.before === null || range.before === null ? null : Math.min(last.before, range.before);
  }
  return ranges;
}
export function mergeVersionList(previous: VersionSummary[], incoming: VersionSummary[]) {
  const byId = new Map(previous.map(v => [v.id, v]));
  for (const version of incoming) byId.set(version.id, version);
  return [...byId.values()].sort((a, b) => b.revision - a.revision);
}
export function readSignal(controller: AbortController) {
  return AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
}

// Both selectors share immutable versions for the lifetime of this dialog.
export function useVersionDetails(deck: Deck, versions: VersionSummary[], selected: string | null, target: string | null, waitForList: boolean) {
  const [entries, setEntries] = useState(new Map<string, DocumentVersion | Error>());
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const pending = requests.current;
    return () => { for (const read of pending.values()) read.abort(); pending.clear(); };
  }, []);
  useEffect(() => {
    const wanted = new Set([selected, target].filter((id): id is string => id !== null));
    const pending = requests.current;
    function remember(id: string, result: DocumentVersion | Error) {
      setEntries(previous => {
        const next = new Map(previous);
        next.set(id, result);
        // Keep both displayed versions and at most one recent comparison.
        for (const key of next.keys()) {
          if (next.size <= 3) break;
          if (!wanted.has(key)) next.delete(key);
        }
        return next;
      });
    }
    for (const [id, controller] of pending) {
      if (!wanted.has(id)) { controller.abort(); pending.delete(id); }
    }
    for (const id of wanted) {
      if (entries.has(id) || pending.has(id)) continue;
      const summary = versions.find(v => v.id === id);
      if (summary?.deckId === deck.id && summary.revision === deck.revision) {
        remember(id, { ...summary, deck });
      } else if (!waitForList || summary) {
        const controller = new AbortController();
        pending.set(id, controller);
        void api<DocumentVersion>(`/api/decks/${deck.id}/versions/${id}`, { signal: readSignal(controller) })
          .then(result => { if (!controller.signal.aborted) remember(id, result); })
          .catch(error => { if (!controller.signal.aborted) remember(id, error instanceof Error ? error : new Error('读取版本失败')); })
          .finally(() => { if (pending.get(id) === controller) pending.delete(id); });
      }
    }
  }, [deck, versions, selected, target, waitForList, entries]);
  const left = selected ? entries.get(selected) : undefined, right = target ? entries.get(target) : undefined;
  function retry() {
    setEntries(previous => {
      const next = new Map(previous);
      for (const id of [selected, target]) if (id && next.get(id) instanceof Error) next.delete(id);
      return next;
    });
  }
  return { snapshot: left instanceof Error ? undefined : left, targetVersion: right instanceof Error ? undefined : right,
    error: left instanceof Error ? left.message : right instanceof Error ? right.message : '', retry };
}
