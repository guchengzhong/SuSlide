import type { Proposal, ProposalSummary } from './store.ts';

export function proposalSummary(value: Proposal | ProposalSummary): ProposalSummary {
  if ('operationCount' in value && !('draft' in value)) return value;
  const { ops, readSet, draft, warnings, ...summary } = value as Proposal;
  return { ...summary, operationCount: ops.length, warningCount: warnings.length };
}
