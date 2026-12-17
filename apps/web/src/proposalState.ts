import type { AutoApproveState, Proposal, ProposalFeed, ProposalSummary } from '../../api/src/store.ts';
import { proposalSummary } from '../../api/src/proposal-summary.ts';

export { proposalSummary };

export function isProposalActive(value: Pick<ProposalSummary, 'status'>): boolean {
  return value.status === 'building' || value.status === 'pending' || value.status === 'stopped';
}

export function proposalEffectiveBaseRevision(
  value: Pick<ProposalSummary, 'baseRevision' | 'checkedRevision' | 'stream'> | Proposal,
): number | undefined {
  if (typeof value.checkedRevision === 'number') return value.checkedRevision;
  if (typeof value.baseRevision === 'number') return value.baseRevision;
  if (typeof value.stream?.baseRevision === 'number') return value.stream.baseRevision;
  if ('draft' in value && 'ops' in value) {
    return value.ops.length ? Math.max(1, value.draft.revision - 1) : value.draft.revision;
  }
  return undefined;
}

export function proposalEffectiveOriginRevision(
  value: Pick<ProposalSummary, 'originRevision' | 'baseRevision' | 'stream'> | Proposal,
): number | undefined {
  if (typeof value.originRevision === 'number') return value.originRevision;
  if (typeof value.baseRevision === 'number') return value.baseRevision;
  if (typeof value.stream?.baseRevision === 'number') return value.stream.baseRevision;
  if ('draft' in value && 'ops' in value) {
    return value.ops.length ? Math.max(1, value.draft.revision - 1) : value.draft.revision;
  }
  return undefined;
}

export function isProposalPreviewStale(
  value: Pick<ProposalSummary, 'status' | 'baseRevision' | 'checkedRevision' | 'stream'> | Proposal,
  deckRevision?: number,
): boolean {
  if ((value.status !== 'pending' && value.status !== 'stopped') || deckRevision === undefined) return false;
  const baseRev = proposalEffectiveBaseRevision(value);
  return baseRev !== undefined && baseRev !== deckRevision;
}

export function isProposalNeedsReview(
  value: Pick<ProposalSummary, 'status' | 'originRevision' | 'baseRevision' | 'reviewRequired' | 'stream'> | Proposal,
  deckRevision?: number,
): boolean {
  if (value.status !== 'pending' && value.status !== 'stopped') return false;
  if (value.reviewRequired) return true;
  if (deckRevision === undefined) return false;
  const originRev = proposalEffectiveOriginRevision(value);
  return originRev !== undefined && originRev !== deckRevision;
}

export function isEligibleForAutoApprove(
  proposal: ProposalSummary,
  state: AutoApproveState | null | undefined,
  deckRevision: number | undefined,
): boolean {
  if (!state?.configured || !state.enabled || deckRevision === undefined) return false;
  if (proposal.status !== 'pending' || !proposal.operationCount) return false;
  if (proposal.replayConflict || isProposalNeedsReview(proposal, deckRevision) || isProposalPreviewStale(proposal, deckRevision)) {
    return false;
  }
  if (typeof proposal.seq === 'number') {
    if (proposal.seq <= state.afterSeq) return false;
    if (state.enabledAt) {
      const createdMs = Date.parse(proposal.createdAt);
      const enabledMs = Date.parse(state.enabledAt);
      // Same-millisecond server creation is disambiguated by monotonic proposal.seq > state.afterSeq.
      if (Number.isFinite(createdMs) && Number.isFinite(enabledMs) && createdMs + 1 < enabledMs) return false;
    }
    return true;
  }
  if (!state.enabledAt) return false;
  return Date.parse(proposal.createdAt) > Date.parse(state.enabledAt);
}

function statusRank(value: Pick<ProposalSummary, 'status'>): number {
  if (value.status === 'applied' || value.status === 'rejected' || value.status === 'conflict') return 2;
  if (value.status === 'pending' || value.status === 'stopped') return 1;
  return 0;
}

export function compareProposalVersions(a: ProposalSummary | Proposal, b: ProposalSummary | Proposal) {
  return (a.version ?? 0) - (b.version ?? 0)
    || statusRank(a) - statusRank(b)
    || ((a.checkedRevision ?? a.baseRevision ?? 0) - (b.checkedRevision ?? b.baseRevision ?? 0))
    || a.updatedAt.localeCompare(b.updatedAt);
}

const byNewest = (a: ProposalSummary, b: ProposalSummary) =>
  b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/**
 * HTTP recovery and WebSocket updates may arrive out of order.
 * Active proposals (building / pending / stopped) are pinned at the top and never evicted
 * by closed history; closed history keeps up to Math.max(0, maxTotal - active.length).
 */
export function mergeProposals(
  current: (Proposal | ProposalSummary)[],
  incoming: (Proposal | ProposalSummary)[],
  previewId?: string | null,
  maxTotal = 100,
): ProposalSummary[] {
  const values = new Map(current.map(p => [p.id, proposalSummary(p)]));
  for (const next of incoming) {
    const old = values.get(next.id);
    if (!old || compareProposalVersions(next, old) >= 0) values.set(next.id, proposalSummary(next));
  }
  const active: ProposalSummary[] = [];
  const closed: ProposalSummary[] = [];
  for (const item of values.values()) {
    if (isProposalActive(item)) active.push(item);
    else closed.push(item);
  }
  active.sort(byNewest);
  closed.sort(byNewest);
  const closedLimit = Math.max(0, maxTotal - active.length);
  const recent = [...active, ...closed.slice(0, closedLimit)];
  const selected = previewId && values.get(previewId);
  if (selected && !recent.some(p => p.id === selected.id)) recent.push(selected);
  return recent;
}

export function reconcileProposalFeed(
  current: (Proposal | ProposalSummary)[],
  feed: Pick<ProposalFeed<Proposal | ProposalSummary>, 'active' | 'history' | 'asOfSeq'>,
  previewId?: string | null,
  closedCapacity = 100,
): ProposalSummary[] {
  const activeIds = new Set(feed.active.map(item => item.id));
  const historyIds = new Set(feed.history.map(item => item.id));
  const retained = current.filter(item => {
    const summary = proposalSummary(item);
    if (!isProposalActive(summary)) return true;
    if (activeIds.has(summary.id) || historyIds.has(summary.id)) return true;
    // Proposals with seq > asOfSeq arrived live after the feed snapshot was taken.
    if (typeof summary.seq === 'number') return summary.seq > feed.asOfSeq;
    return false;
  });
  const incoming = [...feed.active, ...feed.history];
  const activeCount = new Set([...retained.filter(p => isProposalActive(proposalSummary(p))).map(p => p.id), ...activeIds]).size;
  return mergeProposals(retained, incoming, previewId, Math.max(100, activeCount + closedCapacity));
}

export function parseProposalCursor(cursor: string | null | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  try {
    const normalized = cursor.replaceAll('-', '+').replaceAll('_', '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const json = typeof atob === 'function' ? atob(padded) : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed.createdAt === 'string' && typeof parsed.id === 'string') {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
  } catch {}
  return null;
}

export function isCursorOlder(a: string, b: string): boolean {
  const pa = parseProposalCursor(a);
  const pb = parseProposalCursor(b);
  if (!pa || !pb) return false;
  return pa.createdAt < pb.createdAt || (pa.createdAt === pb.createdAt && pa.id < pb.id);
}
