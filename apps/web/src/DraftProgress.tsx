import type { EventRecord, ProposalSummary } from '../../api/src/store.ts';
import type { VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import { deriveUnifiedDraftProgress, type BlockState } from './designBlocks.ts';
import './DraftProgress.css';

export function DraftProgress({
  proposal,
  blocks,
  workflow,
  events,
  canStop,
  onStop,
}: {
  proposal: ProposalSummary;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
  events?: EventRecord[];
  canStop: boolean;
  onStop: () => void;
}) {
  const progress = proposal.stream;
  if (!progress) return null;
  const unified = deriveUnifiedDraftProgress({ proposal, blocks, workflow, events });
  const effectiveBlocks = blocks ?? (progress as { blocks?: BlockState }).blocks;

  return (
    <div
      className={`draft-progress ${proposal.status}`}
      data-draft-version={proposal.version}
      data-draft-groups={progress.groups}
      data-blocks-version={effectiveBlocks?.version}
      role="status"
      aria-live="polite"
    >
      <div>
        <strong>{unified.phaseLabel}</strong>
        <span>{unified.headline}</span>
      </div>
      <p>{unified.detailLabel}</p>
      <small>
        草稿 v{proposal.version ?? 1} · 基于正式稿 v{progress.baseRevision}
        {effectiveBlocks ? ` · 内容块 v${effectiveBlocks.version}` : ''}
      </small>
      {canStop && proposal.status === 'building' && (
        <button type="button" onClick={onStop}>
          停止生成，保留草稿
        </button>
      )}
    </div>
  );
}
