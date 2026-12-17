import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  GitCompareArrows,
  History,
  Layers,
  Lock,
  LockOpen,
  MessageSquarePlus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Target,
  WifiOff,
} from 'lucide-react';
import type { Deck } from '@suslide/document';
import type { EventRecord, ProposalSummary } from '../../api/src/store.ts';
import type { VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import {
  blockStatusLabels,
  buildBlockWorkbenchScopeKey,
  buildVariantImageCacheKey,
  canAdoptCandidateFromSlots,
  classifyBlockActionError,
  deriveUnifiedDraftProgress,
  evaluateBlockPermissions,
  getCopyableVariantSources,
  prepareIdempotentBlockRequest,
  resolveActivePlanAndBlock,
  shouldCommitVariantImageLoad,
  shouldRetainPreviousDecodedVariantFrame,
  type BlockActionPayloadCore,
  type BlockActionResponse,
  type BlockPlan,
  type BlockState,
  type ClassifiedBlockError,
  type ResolvedSlideCandidate,
  type RetainedActionAttempt,
  type ReviewViewMode,
  type SlideCandidatesState,
  type VariantImageSizeTier,
  type VariantImageSlotState,
} from './designBlocks.ts';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';
import './BlockWorkbenchPanel.css';

export async function postDesignBlockAction(
  deckId: string,
  draftId: string,
  userId: string,
  payload: RetainedActionAttempt['payload'],
): Promise<BlockState> {
  const res = await api<BlockActionResponse>(
    `/api/decks/${encodeURIComponent(deckId)}/visual-workflows/${encodeURIComponent(draftId)}/blocks`,
    {
      method: 'POST',
      headers: { 'X-Mappt-User': userId },
      body: JSON.stringify(payload),
    },
  );
  return res.blocks;
}

type CachedDecodedVariantFrame = {
  cacheKey: string;
  deckId: string;
  draftId: string;
  slideId: string;
  variantId: string;
  size: VariantImageSizeTier;
  version: number;
  url: string;
};

/**
 * Double-buffered candidate PNG renderer:
 * - Cache key strictly includes `deckId + draftId + slideId + variantId + size`
 * - Same-branch incremental updates retain old pixels smoothly without flashing white
 * - Cross-branch switches (`A -> B`) show an unmistakable mask `"正在加载 B…"` over retained pixels until B's frame finishes decoding
 * - Emits exact `VariantImageSlotState` so all adopt buttons remain disabled until the target branch's current version succeeds
 */
function BufferedVariantImage({
  slotId,
  deckId,
  draftId,
  slideId,
  variantId,
  size,
  version,
  src,
  alt,
  connected,
  retiredVariantIds = [],
  dismissedToFormal = false,
  onSlotStatusChange,
  onSlotUnmount,
  className,
  testId,
}: {
  slotId: string;
  deckId: string;
  draftId: string;
  slideId: string;
  variantId: string;
  size: VariantImageSizeTier;
  version: number;
  src: string;
  alt: string;
  connected: boolean;
  retiredVariantIds?: readonly string[];
  dismissedToFormal?: boolean;
  onSlotStatusChange?: (status: VariantImageSlotState) => void;
  onSlotUnmount?: (slotId: string) => void;
  className?: string;
  testId?: string;
}) {
  const [displayed, setDisplayed] = useState<CachedDecodedVariantFrame | null>(null);
  const [loadingNext, setLoadingNext] = useState(false);
  const [failedPending, setFailedPending] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const cacheKey = useMemo(
    () => buildVariantImageCacheKey({ deckId, draftId, slideId, variantId, size }),
    [deckId, draftId, slideId, variantId, size],
  );

  const cacheByKeyRef = useRef(new Map<string, CachedDecodedVariantFrame>());
  const targetRef = useRef({
    cacheKey,
    deckId,
    draftId,
    slideId,
    variantId,
    size,
    version,
    src,
    retiredVariantIds,
    dismissedToFormal,
  });
  targetRef.current = {
    cacheKey,
    deckId,
    draftId,
    slideId,
    variantId,
    size,
    version,
    src,
    retiredVariantIds,
    dismissedToFormal,
  };
  const displayedRef = useRef(displayed);
  displayedRef.current = displayed;
  const prevConnectedRef = useRef(connected);
  const onStatusRef = useRef(onSlotStatusChange);
  onStatusRef.current = onSlotStatusChange;
  const onUnmountRef = useRef(onSlotUnmount);
  onUnmountRef.current = onSlotUnmount;
  const lastEmittedSigRef = useRef('');

  const retiredKey = retiredVariantIds.join('|');

  const canRetainDisplayed = Boolean(
    displayed &&
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: displayed.variantId,
        displayedDeckId: displayed.deckId,
        displayedDraftId: displayed.draftId,
        displayedSlideId: displayed.slideId,
        displayedSize: displayed.size,
        targetDeckId: deckId,
        targetDraftId: draftId,
        targetSlideId: slideId,
        targetSize: size,
        retiredVariantIds,
        dismissedToFormal,
      }),
  );
  const effectiveDisplayed = canRetainDisplayed ? displayed : null;
  const isCrossBranchPlaceholder = Boolean(
    effectiveDisplayed && effectiveDisplayed.variantId !== variantId,
  );
  const isSameBranchVersionLag = Boolean(
    effectiveDisplayed &&
      effectiveDisplayed.variantId === variantId &&
      effectiveDisplayed.version < version,
  );

  useEffect(() => {
    const retiredSet = new Set(targetRef.current.retiredVariantIds);
    if (retiredSet.size > 0) {
      for (const [k, entry] of cacheByKeyRef.current) {
        if (
          entry.deckId === deckId &&
          entry.draftId === draftId &&
          entry.slideId === slideId &&
          retiredSet.has(entry.variantId)
        ) {
          cacheByKeyRef.current.delete(k);
        }
      }
    }
    if (dismissedToFormal) {
      cacheByKeyRef.current.clear();
    }
    if (
      displayedRef.current &&
      !shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: displayedRef.current.variantId,
        displayedDeckId: displayedRef.current.deckId,
        displayedDraftId: displayedRef.current.draftId,
        displayedSlideId: displayedRef.current.slideId,
        displayedSize: displayedRef.current.size,
        targetDeckId: deckId,
        targetDraftId: draftId,
        targetSlideId: slideId,
        targetSize: size,
        retiredVariantIds: targetRef.current.retiredVariantIds,
        dismissedToFormal,
      })
    ) {
      setDisplayed(null);
    }
  }, [deckId, draftId, slideId, size, retiredKey, dismissedToFormal]);

  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = connected;
    if (!wasConnected && connected) {
      setRetryNonce(n => n + 1);
    }
  }, [connected]);

  useEffect(() => {
    const onOnline = () => setRetryNonce(n => n + 1);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  useEffect(() => {
    return () => {
      onUnmountRef.current?.(slotId);
    };
  }, [slotId]);

  useEffect(() => {
    if (dismissedToFormal || targetRef.current.retiredVariantIds.includes(variantId)) {
      setLoadingNext(false);
      return;
    }

    // If we already cached an >= version for this exact `(deckId, draftId, slideId, variantId, size)`, swap immediately
    const cached = cacheByKeyRef.current.get(cacheKey);
    if (cached && cached.version >= version) {
      if (
        !displayedRef.current ||
        displayedRef.current.cacheKey !== cacheKey ||
        displayedRef.current.version < cached.version
      ) {
        setDisplayed(cached);
      }
      setLoadingNext(false);
      setFailedPending(false);
      return;
    }

    // If switching to another active variant that has an older cached frame for this exact `(deckId, draftId, slideId, variantId, size)`,
    // show that variant's last good frame while loading its latest version; otherwise retain the previous active frame under the loading mask.
    if (cached && displayedRef.current?.cacheKey !== cacheKey) {
      setDisplayed(cached);
    }

    let cancelled = false;
    setLoadingNext(true);
    setFailedPending(false);

    const requestUrl = retryNonce > 0 ? `${src}${src.includes('?') ? '&' : '?'}retry=${retryNonce}` : src;
    const loader = new window.Image();
    loader.onload = () => {
      if (cancelled) return;
      const finishCommit = () => {
        if (cancelled) return;
        const curTarget = targetRef.current;
        if (curTarget.dismissedToFormal || curTarget.retiredVariantIds.includes(variantId)) {
          return;
        }
        const entry: CachedDecodedVariantFrame = {
          cacheKey,
          deckId,
          draftId,
          slideId,
          variantId,
          size,
          version,
          url: requestUrl,
        };
        const existingCache = cacheByKeyRef.current.get(cacheKey);
        if (!existingCache || version >= existingCache.version) {
          cacheByKeyRef.current.set(cacheKey, entry);
        }
        const curDisp = displayedRef.current;
        if (
          shouldCommitVariantImageLoad({
            targetVariantId: curTarget.variantId,
            targetVersion: curTarget.version,
            targetCacheKey: curTarget.cacheKey,
            displayedVariantId: curDisp?.variantId,
            displayedVersion: curDisp?.version,
            displayedCacheKey: curDisp?.cacheKey,
            loadedVariantId: variantId,
            loadedVersion: version,
            loadedCacheKey: cacheKey,
            retiredVariantIds: curTarget.retiredVariantIds,
            dismissedToFormal: curTarget.dismissedToFormal,
          })
        ) {
          setDisplayed(entry);
          setLoadingNext(false);
          setFailedPending(false);
        }
      };
      if (typeof loader.decode === 'function') {
        void loader.decode().catch(() => {}).then(finishCommit);
      } else {
        finishCommit();
      }
    };
    loader.onerror = () => {
      if (cancelled) return;
      if (targetRef.current.cacheKey === cacheKey && targetRef.current.version === version) {
        setLoadingNext(false);
        setFailedPending(true);
      }
    };
    loader.src = requestUrl;

    return () => {
      cancelled = true;
    };
  }, [cacheKey, deckId, draftId, slideId, variantId, size, version, src, retryNonce, dismissedToFormal, retiredKey]);

  const effectiveLoading =
    loadingNext ||
    (!failedPending &&
      !dismissedToFormal &&
      (!effectiveDisplayed ||
        effectiveDisplayed.cacheKey !== cacheKey ||
        effectiveDisplayed.version < version));

  useEffect(() => {
    const nextStatus: VariantImageSlotState = {
      slotId,
      cacheKey,
      deckId,
      draftId,
      slideId,
      size,
      targetVariantId: variantId,
      targetVersion: version,
      displayedVariantId: effectiveDisplayed?.variantId,
      displayedVersion: effectiveDisplayed?.version,
      loading: effectiveLoading,
      failed: failedPending,
    };
    const sig = JSON.stringify(nextStatus);
    if (lastEmittedSigRef.current === sig) return;
    lastEmittedSigRef.current = sig;
    onStatusRef.current?.(nextStatus);
  }, [
    slotId,
    cacheKey,
    deckId,
    draftId,
    slideId,
    size,
    variantId,
    version,
    effectiveDisplayed?.variantId,
    effectiveDisplayed?.version,
    effectiveLoading,
    failedPending,
  ]);

  const triggerRetry = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setRetryNonce(n => n + 1);
  };

  return (
    <>
      {effectiveDisplayed ? (
        <img
          data-testid={testId}
          data-displayed-variant={effectiveDisplayed.variantId}
          data-displayed-version={effectiveDisplayed.version}
          data-target-variant={variantId}
          data-target-version={version}
          className={className}
          src={effectiveDisplayed.url}
          alt={alt}
        />
      ) : failedPending ? (
        <div className="variant-preview-fallback" role="status">
          <span>加载 {alt} 失败</span>
          <button type="button" data-testid="variant-image-retry-btn" onClick={triggerRetry}>
            重试加载
          </button>
        </div>
      ) : (
        <div className="variant-preview-fallback" role="status">
          <span>正在加载 {alt}…</span>
        </div>
      )}
      {effectiveDisplayed && isCrossBranchPlaceholder && (
        <div className="variant-switching-mask" data-testid="variant-switching-mask" role="status">
          {failedPending ? (
            <>
              <strong>加载 {alt} 失败</strong>
              <button type="button" data-testid="variant-image-retry-btn" onClick={triggerRetry}>
                重试加载
              </button>
            </>
          ) : (
            <strong>正在加载 {alt}…</strong>
          )}
        </div>
      )}
      {effectiveDisplayed && !isCrossBranchPlaceholder && (loadingNext || isSameBranchVersionLag || failedPending) && (
        <span className="variant-buffer-badge" role="status">
          {failedPending ? (
            <button type="button" data-testid="variant-image-retry-btn" onClick={triggerRetry}>
              加载失败 · 点击重试
            </button>
          ) : (
            '新版本图像同步中…'
          )}
        </span>
      )}
    </>
  );
}

type CanvasVariantStageProps = {
  deckId: string;
  draftId: string;
  width: number;
  reviewMode: ReviewViewMode;
  connected?: boolean;
  candidateState: SlideCandidatesState;
  compareOpen: boolean;
  canAdopt: boolean;
  adoptingVariantId: string | null;
  imageSlots: Record<string, VariantImageSlotState>;
  onSlotStatusChange: (status: VariantImageSlotState) => void;
  onSlotUnmount: (slotId: string) => void;
  onToggleCompare: (open: boolean) => void;
  onStepCandidate: (delta: -1 | 1) => void;
  onSelectCandidate: (variantId: string) => void;
  onAdoptCandidate: (candidate: ResolvedSlideCandidate) => void;
  onExitCandidatePreview: () => void;
};

export function CanvasVariantStage({
  deckId,
  draftId,
  width,
  reviewMode,
  connected = true,
  candidateState,
  compareOpen,
  canAdopt,
  adoptingVariantId,
  imageSlots,
  onSlotStatusChange,
  onSlotUnmount,
  onToggleCompare,
  onStepCandidate,
  onSelectCandidate,
  onAdoptCandidate,
  onExitCandidatePreview,
}: CanvasVariantStageProps) {
  const { readyCandidates, activeCandidate, activeIndex } = candidateState;
  if (!activeCandidate) return null;

  const height = Math.round((width * 9) / 16);
  const multiple = readyCandidates.length > 1;
  const inCompareView = compareOpen && readyCandidates.length >= 2;
  const activeRequiredSlot = inCompareView
    ? imageSlots[`compare:${activeCandidate.variantId}`]
    : imageSlots['canvas_main'];
  const canAdoptActiveOnCanvas = canAdoptCandidateFromSlots({
    canAdopt,
    adoptingVariantId,
    deckId,
    draftId,
    candidate: activeCandidate,
    requiredSlots: [activeRequiredSlot],
  });

  return (
    <div className="canvas-variant-wrapper" data-testid="canvas-variant-stage">
      <div className="canvas-variant-toolbar" role="region" aria-label="平行候选方案切换与对比">
        <div className="variant-nav-group">
          <button
            type="button"
            className="variant-step-btn"
            aria-label="上一候选方案"
            disabled={!multiple}
            onClick={() => onStepCandidate(-1)}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="variant-current-title" data-testid="active-variant-indicator">
            <Layers size={12} />
            <strong>
              候选 {activeIndex + 1}/{readyCandidates.length} · {activeCandidate.label}
            </strong>
            {activeCandidate.totalBlocks > 0 && (
              <small>
                （{activeCandidate.doneBlocks}/{activeCandidate.totalBlocks} 块）
              </small>
            )}
          </span>
          <button
            type="button"
            className="variant-step-btn"
            aria-label="下一候选方案"
            disabled={!multiple}
            onClick={() => onStepCandidate(1)}
          >
            <ChevronRight size={14} />
          </button>
        </div>

        <div className="variant-toolbar-actions">
          {readyCandidates.length >= 2 && (
            <button
              type="button"
              className={`variant-compare-toggle ${compareOpen ? 'active' : ''}`}
              aria-pressed={compareOpen}
              onClick={() => onToggleCompare(!compareOpen)}
            >
              <GitCompareArrows size={12} />
              <span>{compareOpen ? '单方案大图' : '并排对比'}</span>
            </button>
          )}
          <button
            type="button"
            className="variant-adopt-btn"
            data-testid="canvas-adopt-variant-btn"
            disabled={!canAdoptActiveOnCanvas}
            title={
              !canAdoptActiveOnCanvas && canAdopt && !adoptingVariantId && !activeCandidate.retired
                ? `正在加载《${activeCandidate.label}》当前版本图像，图像就绪后方可采用`
                : '采用此候选将停止本页其他候选方向，并仅写入待审草稿（不直接改动正式稿）'
            }
            onClick={() => onAdoptCandidate(activeCandidate)}
          >
            <Check size={12} />
            <span>
              {adoptingVariantId === activeCandidate.variantId
                ? '正在写入草稿…'
                : '采用此候选'}
            </span>
          </button>
          <button
            type="button"
            className="variant-exit-btn"
            onClick={onExitCandidatePreview}
            title="暂时退出候选图像层，直接查看或编辑底稿画布"
          >
            <Eye size={12} />
            <span>查看底稿画布</span>
          </button>
        </div>
      </div>

      {compareOpen && readyCandidates.length >= 2 ? (
        <div
          className="canvas-variant-compare-grid"
          data-testid="canvas-variant-compare-grid"
          style={{ width: Math.max(width, 320) }}
        >
          {readyCandidates.map((cand, idx) => {
            const isCurrent = cand.variantId === activeCandidate.variantId;
            const compareSlotId = `compare:${cand.variantId}`;
            const canAdoptThisCard = canAdoptCandidateFromSlots({
              canAdopt,
              adoptingVariantId,
              deckId,
              draftId,
              candidate: cand,
              requiredSlots: [imageSlots[compareSlotId]],
            });
            return (
              <div
                key={cand.variantId}
                data-testid="canvas-compare-card"
                data-variant-id={cand.variantId}
                className={`canvas-compare-card ${isCurrent ? 'selected' : ''}`}
              >
                <div
                  className="canvas-compare-thumb"
                  onClick={() => {
                    onSelectCandidate(cand.variantId);
                    onToggleCompare(false);
                  }}
                >
                  <BufferedVariantImage
                    slotId={compareSlotId}
                    deckId={deckId}
                    draftId={draftId}
                    slideId={cand.slideId}
                    variantId={cand.variantId}
                    size="thumb"
                    version={cand.version}
                    src={cand.previewUrl}
                    alt={cand.label}
                    connected={connected}
                    retiredVariantIds={candidateState.retiredVariantIds}
                    onSlotStatusChange={onSlotStatusChange}
                    onSlotUnmount={onSlotUnmount}
                  />
                </div>
                <div className="canvas-compare-meta">
                  <div>
                    <strong>
                      候选 {idx + 1} · {cand.label}
                    </strong>
                    {cand.totalBlocks > 0 && (
                      <span>
                        已完成 {cand.doneBlocks}/{cand.totalBlocks} 块
                      </span>
                    )}
                  </div>
                  {cand.rationale && <p>{cand.rationale}</p>}
                  <div className="canvas-compare-card-actions">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectCandidate(cand.variantId);
                        onToggleCompare(false);
                      }}
                    >
                      主画布查看
                    </button>
                    <button
                      type="button"
                      className="adopt"
                      disabled={!canAdoptThisCard}
                      title={
                        !canAdoptThisCard && canAdopt && !adoptingVariantId && !cand.retired
                          ? `正在加载《${cand.label}》当前版本图像，图像就绪后方可采用`
                          : undefined
                      }
                      onClick={() => onAdoptCandidate(cand)}
                    >
                      <Check size={11} />
                      <span>
                        {adoptingVariantId === cand.variantId ? '采用中…' : '采用此候选'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className={`slide-paper draft-paper variant-preview-paper ${reviewMode === 'clean' ? 'clean-paper' : ''}`}
          style={{ width, height }}
        >
          <BufferedVariantImage
            slotId="canvas_main"
            deckId={deckId}
            draftId={draftId}
            slideId={activeCandidate.slideId}
            variantId={activeCandidate.variantId}
            size="canvas_1280"
            version={activeCandidate.version}
            src={activeCandidate.canvasPreviewUrl}
            alt={activeCandidate.label}
            connected={connected}
            retiredVariantIds={candidateState.retiredVariantIds}
            onSlotStatusChange={onSlotStatusChange}
            onSlotUnmount={onSlotUnmount}
            className="canvas-variant-preview-img"
            testId="canvas-variant-preview-img"
          />
        </div>
      )}
    </div>
  );
}

type ScopedPlanRetryState = {
  classifiedError: ClassifiedBlockError | null;
  pendingRetryCore: Omit<BlockActionPayloadCore, 'expectedVersion'> | null;
};

type WorkbenchProps = {
  deck: Deck;
  slideId: string;
  userId: string;
  canEdit: boolean;
  canManage: boolean;
  connected: boolean;
  proposal: ProposalSummary;
  blocks?: BlockState;
  workflow?: VisualWorkflowSummary | null;
  events: EventRecord[];
  candidateState: SlideCandidatesState;
  selectedVariantId: string | null;
  adoptingVariantId: string | null;
  compareOpen?: boolean;
  imageSlots?: Record<string, VariantImageSlotState>;
  onSlotStatusChange?: (status: VariantImageSlotState) => void;
  onSlotUnmount?: (slotId: string) => void;
  requestedFeedbackBlock?: { nonce: number; blockId: string } | null;
  onSelectVariant: (slideId: string, variantId: string | null) => void;
  onAdoptCandidate: (candidate: ResolvedSlideCandidate) => Promise<void>;
  onBlocksUpdated: (draftId: string, blocks: BlockState) => void;
  onRefreshLatestDraft: (draftId: string) => Promise<BlockState | undefined>;
  onLocateInDraft: (
    draftId: string,
    slideId: string,
    objectIds: string[],
    variantId?: string | null,
  ) => void;
  onInspectProperties: (slideId: string, objectIds: string[]) => void;
  onScopeToTask: (slideId: string, objectIds: string[], blockId?: string) => void;
  notify: (text: string) => void;
};

export function BlockWorkbenchPanel({
  deck,
  slideId,
  userId,
  canEdit,
  canManage,
  connected,
  proposal,
  blocks,
  workflow,
  events,
  candidateState,
  selectedVariantId,
  adoptingVariantId,
  compareOpen = false,
  imageSlots,
  onSlotStatusChange,
  onSlotUnmount,
  requestedFeedbackBlock,
  onSelectVariant: _onSelectVariant,
  onAdoptCandidate,
  onBlocksUpdated,
  onRefreshLatestDraft,
  onLocateInDraft,
  onInspectProperties,
  onScopeToTask,
  notify,
}: WorkbenchProps) {
  const [busyScopeKey, setBusyScopeKey] = useState<string | null>(null);
  const [openFeedbackScopeKey, setOpenFeedbackScopeKey] = useState<string | null>(null);
  const [commentsByScope, setCommentsByScope] = useState<Record<string, string>>({});
  const [copySourceByScope, setCopySourceByScope] = useState<Record<string, string>>({});
  const [retryByPlanScope, setRetryByPlanScope] = useState<Record<string, ScopedPlanRetryState>>({});
  const [localWbSlots, setLocalWbSlots] = useState<Record<string, VariantImageSlotState>>({});
  const retainedAttemptsByScopeRef = useRef<Record<string, RetainedActionAttempt | null>>({});
  const prevConnectedRef = useRef(connected);
  const latestBlocksRef = useRef<BlockState | undefined>(blocks);
  latestBlocksRef.current = blocks;

  const effectiveSlots = imageSlots ?? localWbSlots;
  const handleWbSlotStatus = (status: VariantImageSlotState) => {
    if (onSlotStatusChange) {
      onSlotStatusChange(status);
      return;
    }
    setLocalWbSlots(prev => {
      const cur = prev[status.slotId];
      if (cur && JSON.stringify(cur) === JSON.stringify(status)) return prev;
      return { ...prev, [status.slotId]: status };
    });
  };
  const handleWbSlotUnmount = (slotId: string) => {
    if (onSlotUnmount) {
      onSlotUnmount(slotId);
      return;
    }
    setLocalWbSlots(prev => {
      if (!(slotId in prev)) return prev;
      const next = { ...prev };
      delete next[slotId];
      return next;
    });
  };

  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = connected;
    if (!wasConnected && connected) {
      void onRefreshLatestDraft(proposal.id);
    }
  }, [connected, proposal.id, onRefreshLatestDraft]);

  const permissions = useMemo(
    () =>
      evaluateBlockPermissions({
        canEdit,
        canManage,
        userId,
        ownerId: proposal.stream?.ownerId ?? workflow?.ownerId,
        proposalStatus: proposal.status,
      }),
    [canEdit, canManage, userId, proposal.stream?.ownerId, workflow?.ownerId, proposal.status],
  );

  const unified = useMemo(
    () =>
      deriveUnifiedDraftProgress({
        proposal,
        blocks,
        workflow,
        events,
        currentSlideId: slideId,
        selectedVariantId,
      }),
    [proposal, blocks, workflow, events, slideId, selectedVariantId],
  );

  const activePlan: BlockPlan | undefined = useMemo(
    () => resolveActivePlanAndBlock(blocks, slideId, selectedVariantId).plan,
    [blocks, slideId, selectedVariantId],
  );

  const currentPlanScopeKey = useMemo(
    () =>
      buildBlockWorkbenchScopeKey({
        proposalId: proposal.id,
        slideId: activePlan?.slideId ?? slideId,
        variantId: activePlan?.variantId,
      }),
    [proposal.id, activePlan?.slideId, activePlan?.variantId, slideId],
  );

  useEffect(() => {
    if (requestedFeedbackBlock?.blockId) {
      const scopedBlockKey = buildBlockWorkbenchScopeKey({
        proposalId: proposal.id,
        slideId: activePlan?.slideId ?? slideId,
        variantId: activePlan?.variantId,
        blockId: requestedFeedbackBlock.blockId,
      });
      setOpenFeedbackScopeKey(scopedBlockKey);
    }
  }, [requestedFeedbackBlock, proposal.id, activePlan?.slideId, activePlan?.variantId, slideId]);

  const currentRetryState = retryByPlanScope[currentPlanScopeKey];
  const classifiedError = currentRetryState?.classifiedError ?? null;
  const pendingRetryCore = currentRetryState?.pendingRetryCore ?? null;
  const busyInCurrentPlan = Boolean(
    busyScopeKey && busyScopeKey.startsWith(`${currentPlanScopeKey}::`),
  );

  const isStoppedOrPaused =
    proposal.status === 'stopped' ||
    workflow?.control.state === 'paused' ||
    workflow?.control.state === 'human_takeover';

  async function executeBlockAction(
    coreWithoutVersion: Omit<BlockActionPayloadCore, 'expectedVersion'>,
    expectedVersionOverride?: number,
  ) {
    const targetProposalId = proposal.id;
    const targetDeckId = deck.id;
    const actionPlanScope = buildBlockWorkbenchScopeKey({
      proposalId: targetProposalId,
      slideId: coreWithoutVersion.slideId,
      variantId: coreWithoutVersion.variantId,
    });
    const actionBlockScope = buildBlockWorkbenchScopeKey({
      proposalId: targetProposalId,
      slideId: coreWithoutVersion.slideId,
      variantId: coreWithoutVersion.variantId,
      blockId: coreWithoutVersion.blockId,
    });
    if (!blocks || busyScopeKey) return;
    const expectedVersion = expectedVersionOverride ?? blocks.version;
    const core: BlockActionPayloadCore = {
      ...coreWithoutVersion,
      expectedVersion,
    };
    const attempt = prepareIdempotentBlockRequest(
      core,
      retainedAttemptsByScopeRef.current[actionPlanScope],
      uid,
    );
    retainedAttemptsByScopeRef.current[actionPlanScope] = attempt;
    const thisBusyKey = `${actionPlanScope}::${core.action}:${core.blockId}`;
    setBusyScopeKey(thisBusyKey);
    setRetryByPlanScope(prev => ({
      ...prev,
      [actionPlanScope]: {
        classifiedError: null,
        pendingRetryCore: coreWithoutVersion,
      },
    }));

    try {
      const updatedBlocks = await postDesignBlockAction(targetDeckId, targetProposalId, userId, attempt.payload);
      retainedAttemptsByScopeRef.current[actionPlanScope] = null;
      setRetryByPlanScope(prev => {
        if (!(actionPlanScope in prev)) return prev;
        const next = { ...prev };
        delete next[actionPlanScope];
        return next;
      });
      onBlocksUpdated(targetProposalId, updatedBlocks);

      if (core.action === 'feedback') {
        setCommentsByScope(prev => ({ ...prev, [actionBlockScope]: '' }));
        setOpenFeedbackScopeKey(prev => (prev === actionBlockScope ? null : prev));
        notify('已记录该内容块的修改意见。');
      } else if (core.action === 'lock' || core.action === 'unlock') {
        notify(core.action === 'lock' ? '已锁定该内容块，后续自动重绘将保留它。' : '已解锁该内容块。');
      } else if (core.action === 'redesign') {
        notify('已提交该内容块的重做请求。');
      } else if (core.action === 'restore') {
        notify('已将该内容块恢复到上一历史版本（仅更新草稿）。');
        void onRefreshLatestDraft(targetProposalId);
      } else if (core.action === 'copyFromVariant') {
        notify('已将同页候选内容块复制到当前方案（仅更新草稿）。');
        void onRefreshLatestDraft(targetProposalId);
      } else if (core.action === 'adoptVariant') {
        notify('已采用该候选方案并停止其他方向，正在同步待审草稿。');
        await onRefreshLatestDraft(targetProposalId);
      }
    } catch (err) {
      const classified = classifyBlockActionError(err);
      setRetryByPlanScope(prev => ({
        ...prev,
        [actionPlanScope]: {
          classifiedError: classified,
          pendingRetryCore: coreWithoutVersion,
        },
      }));
      if (classified.latestBlocks) {
        onBlocksUpdated(targetProposalId, classified.latestBlocks);
      }
      if (!classified.canRetrySameKey) {
        retainedAttemptsByScopeRef.current[actionPlanScope] = null;
      }
      if (classified.kind === 'stale_version') {
        void onRefreshLatestDraft(targetProposalId);
      }
    } finally {
      setBusyScopeKey(prev => (prev === thisBusyKey ? null : prev));
    }
  }

  const copyOptionsForActivePlan = useMemo(
    () => (activePlan ? getCopyableVariantSources(blocks, activePlan.slideId, activePlan.variantId) : []),
    [blocks, activePlan],
  );

  // Include both v0.4 `blocks.plans` slides and v0.3 `workflow.variantsBySlide` / `workflow.slides`
  const distinctPlanSlides = useMemo(() => {
    const ids = new Set<string>();
    for (const p of blocks?.plans ?? []) ids.add(p.slideId);
    for (const s of workflow?.slides ?? []) {
      if (s.boundSlideId) ids.add(s.boundSlideId);
    }
    for (const sId of Object.keys(workflow?.variantsBySlide ?? {})) {
      if ((workflow?.variantsBySlide?.[sId]?.length ?? 0) > 0) ids.add(sId);
    }
    return [...ids];
  }, [blocks, workflow]);

  const otherSlideVariantsHint = useMemo(() => {
    if (candidateState.candidates.length > 0 || !workflow) return null;
    for (const [sId, list] of Object.entries(workflow.variantsBySlide)) {
      if (sId !== slideId && list.length > 0) {
        return { slideId: sId, count: list.length, firstVariantId: list[0].variantId };
      }
    }
    return null;
  }, [candidateState.candidates.length, workflow, slideId]);

  return (
    <section className="block-workbench-panel" data-testid="block-workbench-panel">
      <div className="block-wb-header">
        <div className="block-wb-title-row">
          <span className="block-wb-title">
            <Sparkles size={13} />
            <strong>内容块与候选进度</strong>
          </span>
          {blocks && <span className="block-version-pill">块 v{blocks.version}</span>}
          <button
            type="button"
            className="block-refresh-icon"
            title="刷新最新草稿与内容块状态"
            onClick={() => void onRefreshLatestDraft(proposal.id)}
          >
            <RefreshCw size={12} />
          </button>
        </div>
        <div className="block-wb-headline" data-testid="workbench-unified-progress">
          <span className={`status-pill ${proposal.status}`}>{unified.phaseLabel}</span>
          <strong>{unified.headline}</strong>
        </div>
      </div>

      {!connected && (
        <div className="block-wb-banner warn" data-testid="blocks-disconnect-banner" role="status">
          <WifiOff size={13} />
          <span>实时连接已中断，正在自动重连；未确认的操作编号已保留，恢复连接后自动同步并可安全幂等重试。</span>
        </div>
      )}

      {isStoppedOrPaused && (
        <div className="block-wb-banner neutral" data-testid="blocks-stopped-banner" role="status">
          <AlertCircle size={13} />
          <span>
            {proposal.status === 'stopped'
              ? '草稿生成已停止：已完成的内容块保留在待审草稿中，正式文稿未被修改。'
              : workflow?.control.state === 'human_takeover'
                ? '已由人工接管：后台自动改写已停止，当前内容块保留在待审草稿中。'
                : '视觉工作流已暂停：可检查内容块、锁定重点区域或提交意见后继续。'}
          </span>
        </div>
      )}

      {permissions.reason && (
        <div className="block-wb-banner info" data-testid="blocks-permission-banner" role="status">
          <span>{permissions.reason}</span>
        </div>
      )}

      {classifiedError && (
        <div
          className={`block-wb-banner ${classifiedError.kind === 'stale_version' ? 'stale' : 'error'}`}
          data-testid={classifiedError.kind === 'stale_version' ? 'blocks-stale-banner' : 'blocks-error-banner'}
          role="alert"
        >
          <AlertCircle size={13} />
          <div className="block-wb-banner-body">
            <span>{classifiedError.message}</span>
            <div className="block-wb-banner-actions">
              {classifiedError.kind === 'stale_version' && pendingRetryCore && blocks && (
                <button
                  type="button"
                  data-testid="blocks-stale-refresh-retry"
                  disabled={Boolean(busyScopeKey)}
                  onClick={async () => {
                    const refreshed = await onRefreshLatestDraft(proposal.id);
                    const nextVer = Math.max(refreshed?.version ?? 0, latestBlocksRef.current?.version ?? 0);
                    if (nextVer > 0) {
                      void executeBlockAction(pendingRetryCore, nextVer);
                    }
                  }}
                >
                  以最新版 (v{blocks.version}) 重新执行
                </button>
              )}
              {classifiedError.canRetrySameKey && pendingRetryCore && (
                <button
                  type="button"
                  data-testid="blocks-idempotent-retry"
                  disabled={Boolean(busyScopeKey)}
                  onClick={() => void executeBlockAction(pendingRetryCore)}
                >
                  幂等重试（同请求编号）
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setRetryByPlanScope(prev => {
                    if (!(currentPlanScopeKey in prev)) return prev;
                    const next = { ...prev };
                    delete next[currentPlanScopeKey];
                    return next;
                  })
                }
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {unified.activeBlock ? (
        <div className="active-block-spotlight" data-testid="active-block-spotlight">
          <div className="spotlight-top">
            <span className="spotlight-tag">当前活动块</span>
            <strong>{unified.activeBlock.title}</strong>
            <span className={`block-status-tag ${unified.activeBlock.status}`}>
              {blockStatusLabels[unified.activeBlock.status]}
            </span>
            {unified.activePlan && (
              <button
                type="button"
                className="spotlight-locate-btn"
                onClick={() =>
                  onLocateInDraft(
                    proposal.id,
                    unified.activePlan!.slideId,
                    unified.activeBlock!.objectIds,
                    unified.activePlan!.variantId,
                  )
                }
              >
                定位草稿块
              </button>
            )}
          </div>
          <p className="spotlight-intent">{unified.activeBlock.intent}</p>
        </div>
      ) : (
        <div className="active-block-spotlight fallback" data-testid="active-status-spotlight">
          <p className="spotlight-intent">{unified.detailLabel}</p>
        </div>
      )}

      {/* 跨页计划快速切换：保持在当前草稿内定位，绝不丢失 draftId 或跳回正式稿 */}
      {distinctPlanSlides.length > 1 && (
        <div className="block-slide-pills" role="tablist" aria-label="内容块页面切换">
          {distinctPlanSlides.map((sId, i) => {
            const idx = deck.slides.findIndex(s => s.id === sId);
            return (
              <button
                key={sId}
                type="button"
                role="tab"
                aria-selected={sId === slideId}
                className={sId === slideId ? 'active' : ''}
                onClick={() => onLocateInDraft(proposal.id, sId, [])}
              >
                {idx >= 0 ? `第 ${idx + 1} 页` : `草稿页 ${i + 1}`}
              </button>
            );
          })}
        </div>
      )}

      {otherSlideVariantsHint && (
        <div className="block-wb-banner info">
          <span>另一草稿页已生成 {otherSlideVariantsHint.count} 套候选方案。</span>
          <button
            type="button"
            style={{ marginLeft: 'auto', textDecoration: 'underline', fontWeight: 600 }}
            onClick={() =>
              onLocateInDraft(
                proposal.id,
                otherSlideVariantsHint.slideId,
                [],
                otherSlideVariantsHint.firstVariantId,
              )
            }
          >
            前往预览候选
          </button>
        </div>
      )}

      {candidateState.candidates.length > 0 && (
        <div className="block-candidates-box" data-testid="workbench-candidates-box">
          <div className="block-candidates-tabs">
            {candidateState.candidates.map((cand, idx) => {
              const active =
                (selectedVariantId ?? candidateState.activeCandidate?.variantId) === cand.variantId;
              return (
                <button
                  key={cand.variantId}
                  type="button"
                  data-testid="workbench-variant-tab"
                  data-variant-id={cand.variantId}
                  disabled={cand.retired}
                  className={`variant-tab-pill ${active ? 'active' : ''} ${cand.retired ? 'retired' : ''}`}
                  onClick={() => {
                    if (!cand.retired) {
                      onLocateInDraft(proposal.id, cand.slideId, [], cand.variantId);
                    }
                  }}
                >
                  <span>
                    候选 {idx + 1} · {cand.label}
                  </span>
                  {cand.retired && <small>已淘汰</small>}
                </button>
              );
            })}
          </div>

          {candidateState.activeCandidate && (
            <div className="wb-candidate-preview-card">
              <BufferedVariantImage
                slotId="workbench_thumb"
                deckId={deck.id}
                draftId={proposal.id}
                slideId={candidateState.activeCandidate.slideId}
                variantId={candidateState.activeCandidate.variantId}
                size="thumb"
                version={candidateState.activeCandidate.version}
                src={candidateState.activeCandidate.previewUrl}
                alt={candidateState.activeCandidate.label}
                connected={connected}
                retiredVariantIds={candidateState.retiredVariantIds}
                onSlotStatusChange={handleWbSlotStatus}
                onSlotUnmount={handleWbSlotUnmount}
                className="wb-candidate-preview-img"
                testId="workbench-variant-preview-img"
              />
            </div>
          )}

          {candidateState.activeCandidate && !candidateState.activeCandidate.retired && (() => {
            const activeCand = candidateState.activeCandidate!;
            const requiredSlots: (VariantImageSlotState | undefined)[] = [
              effectiveSlots['workbench_thumb'],
            ];
            if (imageSlots && candidateState.showMainCanvasCandidatePreview) {
              const inCompare = compareOpen && candidateState.readyCandidates.length >= 2;
              requiredSlots.push(
                inCompare
                  ? effectiveSlots[`compare:${activeCand.variantId}`]
                  : effectiveSlots['canvas_main'],
              );
            }
            const canAdoptFromWb = canAdoptCandidateFromSlots({
              canAdopt: permissions.canMutateBlocks,
              adoptingVariantId,
              busy: Boolean(busyScopeKey),
              deckId: deck.id,
              draftId: proposal.id,
              candidate: activeCand,
              requiredSlots,
            });
            return (
              <div className="block-candidate-adopt-row">
                <span className="tiny-label">
                  采用候选将停止其他候选方向，并仅写入待审草稿（不直接改正式稿）
                </span>
                <button
                  type="button"
                  className="wb-adopt-btn"
                  data-testid="workbench-adopt-variant-btn"
                  disabled={!canAdoptFromWb}
                  title={
                    !canAdoptFromWb && permissions.canMutateBlocks && !adoptingVariantId && !busyScopeKey
                      ? `正在加载《${activeCand.label}》当前版本图像，图像就绪后方可采用`
                      : undefined
                  }
                  onClick={() => void onAdoptCandidate(activeCand)}
                >
                  <Check size={11} />
                  <span>
                    {adoptingVariantId === activeCand.variantId
                      ? '采用中…'
                      : `提前采用《${activeCand.label}》`}
                  </span>
                </button>
              </div>
            );
          })()}
        </div>
      )}

      {activePlan && (
        <div className="block-plan-list" data-testid="block-plan-list">
          {activePlan.retired && (
            <div className="block-retired-note">
              该候选方向已在采用其他候选后停止，以下内容块仅供对照查看。
            </div>
          )}
          {activePlan.blocks.map(block => {
            const blockScopeKey = buildBlockWorkbenchScopeKey({
              proposalId: proposal.id,
              slideId: activePlan.slideId,
              variantId: activePlan.variantId,
              blockId: block.id,
            });
            const isCurrent = unified.activeBlock?.id === block.id;
            const feedbackOpen = openFeedbackScopeKey === blockScopeKey;
            const commentValue = commentsByScope[blockScopeKey] ?? '';
            const savedCopySource = copySourceByScope[blockScopeKey];
            const validSavedCopySource =
              savedCopySource &&
              copyOptionsForActivePlan.some(
                opt => `${opt.sourceVariantId}::${opt.sourceBlockId}` === savedCopySource,
              )
                ? savedCopySource
                : undefined;
            const selectedCopySource =
              validSavedCopySource ??
              (copyOptionsForActivePlan[0]
                ? `${copyOptionsForActivePlan[0].sourceVariantId}::${copyOptionsForActivePlan[0].sourceBlockId}`
                : '');
            const blockDisabled =
              !permissions.canMutateBlocks ||
              Boolean(activePlan.retired) ||
              busyInCurrentPlan ||
              Boolean(busyScopeKey);

            return (
              <article
                key={block.id}
                data-testid="design-block-card"
                data-block-id={block.id}
                data-block-status={block.status}
                className={`design-block-card ${isCurrent ? 'current' : ''} ${block.locked ? 'locked' : ''}`}
              >
                <div className="block-card-top">
                  <button
                    type="button"
                    className="block-card-locate-title"
                    title="在当前草稿中定位此内容块（保持当前草稿预览）"
                    onClick={() =>
                      onLocateInDraft(proposal.id, activePlan.slideId, block.objectIds, activePlan.variantId)
                    }
                  >
                    <strong>{block.title}</strong>
                  </button>
                  <span className={`block-status-tag ${block.status}`}>
                    {blockStatusLabels[block.status]}
                  </span>
                  {block.locked && (
                    <span className="block-lock-badge" data-testid="block-locked-badge">
                      <Lock size={10} /> 已锁定
                    </span>
                  )}
                  {(block.historyCount ?? 0) > 0 && (
                    <span className="block-history-badge">历史 {block.historyCount} 版</span>
                  )}
                </div>

                <p className="block-card-intent">{block.intent}</p>

                {block.review && (
                  <p className="block-card-review">
                    <strong>审查：</strong>
                    {block.review}
                  </p>
                )}

                {block.feedback && block.feedback.length > 0 && (
                  <ul className="block-feedback-list" data-testid="block-feedback-list">
                    {block.feedback.slice(-3).map((item, idx) => (
                      <li key={idx}>意见：{item}</li>
                    ))}
                  </ul>
                )}

                <div className="block-card-actions">
                  <button
                    type="button"
                    data-testid={`block-lock-btn-${block.id}`}
                    disabled={blockDisabled}
                    onClick={() =>
                      void executeBlockAction({
                        slideId: activePlan.slideId,
                        ...(activePlan.variantId ? { variantId: activePlan.variantId } : {}),
                        blockId: block.id,
                        action: block.locked ? 'unlock' : 'lock',
                      })
                    }
                  >
                    {block.locked ? <LockOpen size={11} /> : <Lock size={11} />}
                    <span>{block.locked ? '解锁' : '锁定'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid={`block-feedback-toggle-${block.id}`}
                    disabled={!permissions.canFeedback || Boolean(activePlan.retired)}
                    onClick={() => setOpenFeedbackScopeKey(feedbackOpen ? null : blockScopeKey)}
                  >
                    <MessageSquarePlus size={11} />
                    <span>意见</span>
                  </button>

                  <button
                    type="button"
                    data-testid={`block-redesign-btn-${block.id}`}
                    disabled={
                      blockDisabled ||
                      Boolean(block.locked) ||
                      proposal.status === 'stopped'
                    }
                    title={
                      block.locked
                        ? '内容块已锁定，请先解锁后再请求重做'
                        : proposal.status === 'stopped'
                          ? '草稿生成已停止，无法继续自动重做'
                          : '请求重新制作此内容块'
                    }
                    onClick={() =>
                      void executeBlockAction({
                        slideId: activePlan.slideId,
                        ...(activePlan.variantId ? { variantId: activePlan.variantId } : {}),
                        blockId: block.id,
                        action: 'redesign',
                        ...(commentValue.trim() ? { comment: commentValue.trim() } : {}),
                      })
                    }
                  >
                    <RefreshCw size={11} />
                    <span>重做</span>
                  </button>

                  <button
                    type="button"
                    data-testid={`block-restore-btn-${block.id}`}
                    disabled={blockDisabled || Boolean(block.locked) || !(block.historyCount && block.historyCount > 0)}
                    title={
                      block.locked
                        ? '内容块已锁定，请先解锁后再恢复历史版本'
                        : !(block.historyCount && block.historyCount > 0)
                          ? '暂无可恢复的历史版本'
                          : `恢复该内容块上一历史版本（共 ${block.historyCount} 版）`
                    }
                    onClick={() =>
                      void executeBlockAction({
                        slideId: activePlan.slideId,
                        ...(activePlan.variantId ? { variantId: activePlan.variantId } : {}),
                        blockId: block.id,
                        action: 'restore',
                      })
                    }
                  >
                    <History size={11} />
                    <span>恢复</span>
                  </button>

                  <button
                    type="button"
                    title="选中该内容块对象并切换到属性面板"
                    onClick={() => onInspectProperties(activePlan.slideId, block.objectIds)}
                  >
                    <SlidersHorizontal size={11} />
                    <span>属性</span>
                  </button>

                  <button
                    type="button"
                    data-testid={`block-scope-task-${block.id}`}
                    title="将该内容块已在正式稿中的对象设为局部任务范围；若对象仅在候选/草稿中则引导使用块反馈"
                    onClick={() => onScopeToTask(activePlan.slideId, block.objectIds, block.id)}
                  >
                    <Target size={11} />
                    <span>设为任务范围</span>
                  </button>
                </div>

                {copyOptionsForActivePlan.length > 0 && !activePlan.retired && (
                  <div className="block-copy-variant-row" data-testid={`block-copy-row-${block.id}`}>
                    <select
                      aria-label={`选择复制到「${block.title}」的同页其他候选块`}
                      value={selectedCopySource}
                      disabled={blockDisabled || Boolean(block.locked)}
                      onChange={e =>
                        setCopySourceByScope(prev => ({ ...prev, [blockScopeKey]: e.target.value }))
                      }
                    >
                      {copyOptionsForActivePlan.map(opt => (
                        <option
                          key={`${opt.sourceVariantId}::${opt.sourceBlockId}`}
                          value={`${opt.sourceVariantId}::${opt.sourceBlockId}`}
                        >
                          {opt.sourceVariantLabel} · {opt.sourceBlockTitle}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid={`block-copy-btn-${block.id}`}
                      disabled={blockDisabled || Boolean(block.locked) || !selectedCopySource}
                      onClick={() => {
                        const [sourceVariantId, sourceBlockId] = selectedCopySource.split('::');
                        if (!sourceVariantId || !sourceBlockId) return;
                        void executeBlockAction({
                          slideId: activePlan.slideId,
                          ...(activePlan.variantId ? { variantId: activePlan.variantId } : {}),
                          blockId: block.id,
                          action: 'copyFromVariant',
                          sourceVariantId,
                          sourceBlockId,
                        });
                      }}
                    >
                      <Copy size={11} />
                      <span>跨候选复制</span>
                    </button>
                  </div>
                )}

                {feedbackOpen && (
                  <div className="block-feedback-compose">
                    <textarea
                      aria-label={`针对内容块「${block.title}」的意见`}
                      placeholder="输入针对该内容块的排版、文案或视觉修改建议…"
                      maxLength={800}
                      value={commentValue}
                      onChange={e =>
                        setCommentsByScope(prev => ({ ...prev, [blockScopeKey]: e.target.value }))
                      }
                    />
                    <div className="block-feedback-compose-actions">
                      <button
                        type="button"
                        className="primary"
                        data-testid={`block-feedback-submit-${block.id}`}
                        disabled={!commentValue.trim() || Boolean(busyScopeKey)}
                        onClick={() =>
                          void executeBlockAction({
                            slideId: activePlan.slideId,
                            ...(activePlan.variantId ? { variantId: activePlan.variantId } : {}),
                            blockId: block.id,
                            action: 'feedback',
                            comment: commentValue.trim(),
                          })
                        }
                      >
                        提交意见
                      </button>
                      <button type="button" onClick={() => setOpenFeedbackScopeKey(null)}>
                        收起
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
