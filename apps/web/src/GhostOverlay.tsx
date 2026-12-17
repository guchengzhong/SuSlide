import { useEffect, useMemo, useState } from 'react';
import { Sparkles, Check, X, Eye, LoaderCircle, Bot, ChevronUp, ChevronDown, Trash2, RefreshCw } from 'lucide-react';
import type { Slide, ObjectChange } from '@suslide/document';
import type { ProposalSummary } from '../../api/src/store.ts';
import type { VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import {
  blockStatusLabels,
  computeCanvasBlockOverlay,
  deriveUnifiedDraftProgress,
  HIGHLIGHT_FADE_MS,
  type BlockState,
  type ReviewViewMode,
} from './designBlocks.ts';

export type GhostHighlightItem = {
  id: string;
  name: string;
  status: 'added' | 'changed' | 'removed';
  fields?: string[];
  geometry: { x: number; y: number; width: number; height: number; rotation: number };
};

type Props = {
  scale: number;
  slide: Slide;
  proposal: ProposalSummary;
  inPreview: boolean;
  diffObjects: ObjectChange[];
  draftSlide?: Slide;
  processing: boolean;
  canApply: boolean;
  applyDisabledReason?: string;
  canStop: boolean;
  activeObjectIds?: string[];
  mode?: ReviewViewMode;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
  selectedVariantId?: string | null;
  fadeMs?: number;
  onStop: () => void;
  onApply: () => void;
  onReject: () => void;
  onTogglePreview: () => void;
};

export function GhostOverlay({
  scale,
  slide,
  proposal,
  inPreview,
  diffObjects,
  draftSlide,
  processing,
  canApply,
  applyDisabledReason,
  canStop,
  activeObjectIds,
  mode = 'follow',
  blocks,
  workflow,
  selectedVariantId,
  fadeMs = HIGHLIGHT_FADE_MS,
  onStop,
  onApply,
  onReject,
  onTogglePreview,
}: Props) {
  const [minimized, setMinimized] = useState(false);
  const [fadedSignature, setFadedSignature] = useState<string | null>(null);

  const overlay = useMemo(
    () =>
      computeCanvasBlockOverlay({
        mode,
        proposalId: proposal.id,
        proposalVersion: proposal.version,
        proposalStatus: proposal.status,
        hasStream: Boolean(proposal.stream),
        slide,
        draftSlide,
        inPreview,
        diffObjects,
        activeObjectIds,
        blocks,
        selectedVariantId,
      }),
    [mode, proposal.id, proposal.version, proposal.status, proposal.stream, slide, draftSlide, inPreview, diffObjects, activeObjectIds, blocks, selectedVariantId],
  );

  const unified = useMemo(
    () =>
      deriveUnifiedDraftProgress({
        proposal,
        blocks,
        workflow,
        currentSlideId: slide.id,
        selectedVariantId,
      }),
    [proposal, blocks, workflow, slide.id, selectedVariantId],
  );

  useEffect(() => {
    if (mode !== 'follow' || overlay.highlights.length === 0) return;
    const sig = overlay.highlightSignature;
    const timer = setTimeout(() => {
      setFadedSignature(sig);
    }, fadeMs);
    return () => clearTimeout(timer);
  }, [mode, overlay.highlightSignature, overlay.highlights.length, fadeMs]);

  if (mode === 'clean') {
    return null;
  }

  const isFollowFaded = mode === 'follow' && fadedSignature === overlay.highlightSignature;
  const addedCount = diffObjects.filter(o => o.status === 'added').length;
  const changedCount = diffObjects.filter(o => o.status === 'changed').length;
  const removedCount = diffObjects.filter(o => o.status === 'removed').length;

  if (
    !overlay.showBottomCapsule &&
    overlay.plannedRegions.length === 0 &&
    overlay.highlights.length === 0
  ) {
    return null;
  }

  return (
    <div
      className={`ghost-overlay-container mode-${mode}`}
      data-review-mode={mode}
      aria-label="草稿幽灵态审阅层"
    >
      {/* 1. 有计划尚无画布内容时的轻量虚线参考区域（只读且不拦截操作，绝不写入正式稿） */}
      {overlay.plannedRegions.map(region => {
        const b = region.bounds;
        return (
          <div
            key={`plan_${region.id}`}
            data-testid="planned-block-region"
            data-block-id={region.id}
            className={`block-plan-region ${region.isActive ? 'active' : ''}`}
            style={{
              left: `${b.x * scale}px`,
              top: `${b.y * scale}px`,
              width: `${b.width * scale}px`,
              height: `${b.height * scale}px`,
            }}
          >
            <span className="block-plan-tag">
              {region.title} · {blockStatusLabels[region.status]}
            </span>
          </div>
        );
      })}

      {/* 2. 高亮轮廓与短标签：创作跟随后至多 1 个且短暂后淡出；详细审阅保留逐项差异。只读不拦截画布操作 */}
      {overlay.highlights.map(item => {
        const g = item.geometry;
        const style = {
          left: `${g.x * scale}px`,
          top: `${g.y * scale}px`,
          width: `${g.width * scale}px`,
          height: `${g.height * scale}px`,
          transform: g.rotation ? `rotate(${g.rotation}deg)` : undefined,
          transformOrigin: 'center center',
        };

        return (
          <div
            key={item.id}
            data-testid="ghost-highlight-box"
            data-faded={isFollowFaded ? 'true' : 'false'}
            className={`ghost-element-highlight ${item.status} ${item.isSingleFollow ? 'follow-single' : 'detailed-item'} ${isFollowFaded ? 'faded' : ''}`}
            style={style}
          >
            <div className="ghost-badge" data-testid="ghost-highlight-badge">
              {item.status === 'added' && <Sparkles size={11} />}
              {item.status === 'changed' && <RefreshCw size={11} />}
              {item.status === 'removed' && <Trash2 size={11} />}
              <span>{item.badgeLabel}</span>
              {!item.isSingleFollow && item.name && (
                <small className="ghost-badge-name">{item.name}</small>
              )}
            </div>
          </div>
        );
      })}

      {/* 3. 详细审阅模式保留画布底部即时审阅胶囊 */}
      {overlay.showBottomCapsule && (
        <div className={`ghost-review-capsule ${minimized ? 'minimized' : ''}`} data-testid="ghost-review-capsule">
          <div className="capsule-header">
            <div className="capsule-icon-wrap" title={proposal.actor.name}>
              <Bot size={15} />
              {proposal.status === 'building' && <span className="sparkle-pulse" />}
            </div>
            <div className="capsule-info">
              <div className="capsule-title-row">
                <span className="capsule-author">{proposal.actor.name}</span>
                <span className="capsule-divider">·</span>
                <span className="capsule-title" title={proposal.title}>{proposal.title}</span>
              </div>
              <div className="capsule-meta-row">
                <span className={`capsule-mode-tag ${inPreview ? 'preview' : 'ghost'}`}>
                  {inPreview ? '全草稿预览' : '详细差异'}
                </span>
                <span className="capsule-stats">
                  本页{' '}
                  {[
                    addedCount ? `新增 ${addedCount}` : '',
                    changedCount ? `修改 ${changedCount}` : '',
                    removedCount ? `删除 ${removedCount}` : '',
                  ]
                    .filter(Boolean)
                    .join(' / ') || '无本页变更'}
                </span>
                <span className="capsule-live-label">{unified.headline}</span>
              </div>
            </div>
          </div>

          {!minimized && (
            <div className="capsule-actions">
              {proposal.status === 'building' ? (
                <button className="capsule-btn reject" disabled={!canStop || processing} onClick={onStop}>
                  <X size={13} />
                  <span>停止生成</span>
                </button>
              ) : (
                <button
                  className="capsule-btn apply"
                  disabled={
                    processing ||
                    !canApply ||
                    !proposal.operationCount ||
                    !['pending', 'stopped'].includes(proposal.status)
                  }
                  onClick={onApply}
                  title={applyDisabledReason || '采纳此提案并应用到正式文稿'}
                >
                  {processing ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />}
                  <span>{proposal.status === 'stopped' ? '采纳已完成部分' : '采纳修改'}</span>
                </button>
              )}

              {proposal.status !== 'building' && (
                <button
                  className="capsule-btn reject"
                  disabled={processing || !canApply || !['pending', 'stopped'].includes(proposal.status)}
                  onClick={onReject}
                  title="拒绝此提案"
                >
                  <X size={13} />
                  <span>拒绝</span>
                </button>
              )}

              <button
                className="capsule-btn toggle"
                disabled={processing}
                onClick={onTogglePreview}
                title={inPreview ? '退出预览，保留幽灵态' : '切换到全草稿真实渲染'}
              >
                <Eye size={13} />
                <span>{inPreview ? '切回幽灵' : '查看预览'}</span>
              </button>
            </div>
          )}

          <button
            className="capsule-minimize-btn"
            onClick={() => setMinimized(!minimized)}
            aria-label={minimized ? '展开审阅胶囊' : '折叠审阅胶囊'}
            title={minimized ? '展开' : '折叠'}
          >
            {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        </div>
      )}
    </div>
  );
}
