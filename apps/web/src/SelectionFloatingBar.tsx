import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, LayoutGrid, Play, Sparkles, Wand2, X } from 'lucide-react';
import type { Deck, Slide } from '@suslide/document';
import type { TaskScope } from '../../api/src/tasks.ts';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';
import { buildSelectionExternalTaskPayload, type HubTurn } from './agentHubModel.ts';
import type { ExternalTaskScopeRequest } from './TaskPanel.tsx';
import {
  buildSelectionContextSignature,
  buildSemanticsGetUrl,
  computeFloatingSelectionBarPlacement,
  evaluateFrozenFloatingTaskStatus,
  evaluateSelectionRestructureEligibility,
  quickSelectionPresets,
  shouldAcceptSemanticsResponse,
  summarizeSelectionSemantics,
  type DeckSemanticsResponse,
  type FrozenFloatingTaskContext,
  type SemanticBlock,
} from './semanticsModel.ts';
import './SelectionFloatingBar.css';

type Props = {
  deck: Deck;
  slide: Slide;
  userId: string;
  selectedIds: string[];
  rawSelectedIds?: string[];
  canvasWidth: number;
  readOnly: boolean;
  inPreview: boolean;
  showingCandidateStage: boolean;
  editingText: boolean;
  presenting: boolean;
  canRun: boolean;
  targetThreadId?: string | null;
  targetWorkerId?: string | null;
  onTaskCreated: (task: HubTurn) => void;
  refreshTasks: () => Promise<void>;
  onOpenInTaskPanel: (req: Omit<ExternalTaskScopeRequest, 'nonce'>) => void;
  onOpenSemanticPanel?: () => void;
  onRestoreCanvasFocus?: () => void;
  notify: (text: string) => void;
};

export function SelectionFloatingBar({
  deck,
  slide,
  userId,
  selectedIds,
  rawSelectedIds,
  canvasWidth,
  readOnly,
  inPreview,
  showingCandidateStage,
  editingText,
  presenting,
  canRun,
  targetThreadId,
  targetWorkerId,
  onTaskCreated,
  refreshTasks,
  onOpenInTaskPanel,
  onOpenSemanticPanel,
  onRestoreCanvasFocus,
  notify,
}: Props) {
  const effectiveRawSelectedIds = rawSelectedIds ?? selectedIds;

  const validSelectedIds = useMemo(() => {
    const present = new Set(slide.elements.map(e => e.id));
    return [...new Set(effectiveRawSelectedIds)].filter(id => present.has(id));
  }, [slide.elements, effectiveRawSelectedIds]);

  const selectionHasLocked = useMemo(() => {
    const selectedSet = new Set(validSelectedIds);
    return slide.elements.some(e => selectedSet.has(e.id) && Boolean(e.locked));
  }, [slide.elements, validSelectedIds]);

  const placement = useMemo(
    () =>
      computeFloatingSelectionBarPlacement({
        slide,
        selectedIds: validSelectedIds,
        canvasWidth,
        readOnly,
        inPreview,
        showingCandidateStage,
        editingText,
        presenting,
      }),
    [slide, validSelectedIds, canvasWidth, readOnly, inPreview, showingCandidateStage, editingText, presenting],
  );

  const selectionSignature = useMemo(
    () => buildSelectionContextSignature(deck.id, slide, validSelectedIds),
    [deck.id, slide, validSelectedIds],
  );

  const [composeOpen, setComposeOpen] = useState(false);
  const [frozenContext, setFrozenContext] = useState<FrozenFloatingTaskContext | null>(null);
  const [activePreset, setActivePreset] = useState<'modify' | 'beautify' | 'rearrange' | null>(null);
  const [prompt, setPrompt] = useState('');
  const [scopeMode, setScopeMode] = useState<'objects' | 'current'>('objects');
  const [restructure, setRestructure] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [slideBlocks, setSlideBlocks] = useState<SemanticBlock[] | undefined>(undefined);

  const targetIdsForEligibility = frozenContext ? frozenContext.frozenObjectIds : validSelectedIds;
  const restructureEligibility = useMemo(
    () => evaluateSelectionRestructureEligibility(slide, targetIdsForEligibility),
    [slide, targetIdsForEligibility],
  );

  const floatingStatus = useMemo(
    () =>
      composeOpen && frozenContext
        ? evaluateFrozenFloatingTaskStatus(frozenContext, {
            canRun,
            readOnly,
            inPreview,
            activeDeckId: deck.id,
            activeSlide: slide,
            rawSelectedIds: effectiveRawSelectedIds,
            scopeMode,
          })
        : null,
    [composeOpen, frozenContext, canRun, readOnly, inPreview, deck.id, slide, effectiveRawSelectedIds, scopeMode],
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const activeSignatureRef = useRef<string>(selectionSignature);
  activeSignatureRef.current = selectionSignature;
  const activeRawIdsRef = useRef<readonly string[]>(effectiveRawSelectedIds);
  activeRawIdsRef.current = effectiveRawSelectedIds;
  const submitKeyRef = useRef<string | null>(null);
  const semReqSeqRef = useRef(0);
  const semAppliedSeqRef = useRef(0);
  const semCacheRef = useRef<{ key: string; blocks: SemanticBlock[] } | null>(null);

  function closeCompose() {
    submitKeyRef.current = null;
    setComposeOpen(false);
    setFrozenContext(null);
    setActivePreset(null);
    setPrompt('');
    setScopeMode('objects');
    setRestructure(false);
    setError('');
  }

  // Immediately close open compose form on deck/slide switch or loss of write authorization.
  // When selection changes on the same slide (including partial deletion of one original object),
  // keep `frozenContext` locked so the form can NEVER silently switch target or shrink to a subset!
  useEffect(() => {
    if (!composeOpen || !frozenContext) return;
    if (
      !canRun ||
      readOnly ||
      inPreview ||
      deck.id !== frozenContext.frozenDeckId ||
      slide.id !== frozenContext.frozenSlideId
    ) {
      closeCompose();
    }
  }, [composeOpen, frozenContext, canRun, readOnly, inPreview, deck.id, slide.id]);

  // If selection drifted while open, automatically turn off restructure so stale bounds cannot be assumed
  useEffect(() => {
    if (floatingStatus?.targetDrifted) {
      submitKeyRef.current = null;
      if (restructure) setRestructure(false);
    }
  }, [floatingStatus?.targetDrifted, restructure]);

  useEffect(() => {
    if (restructure && !restructureEligibility.allowed) {
      setRestructure(false);
    }
  }, [restructure, restructureEligibility.allowed]);

  // Lightweight on-demand fetch of current slide semantics ONLY when authorized and visible
  useEffect(() => {
    if (!placement.visible || !canRun || readOnly || inPreview) return;
    const cacheKey = `${deck.id}:${deck.revision}:${slide.id}`;
    if (semCacheRef.current?.key === cacheKey) {
      setSlideBlocks(semCacheRef.current.blocks);
      return;
    }
    setSlideBlocks(undefined);
    const reqSeq = ++semReqSeqRef.current;
    const url = buildSemanticsGetUrl(deck.id, { slideId: slide.id });
    void api<DeckSemanticsResponse>(url, { headers: { 'X-Mappt-User': userId } })
      .then(res => {
        const currentKey = `${deck.id}:${deck.revision}:${slide.id}`;
        if (
          !shouldAcceptSemanticsResponse({
            requestSeq: reqSeq,
            latestAppliedSeq: semAppliedSeqRef.current,
            requestKey: cacheKey,
            activeKey: currentKey,
          })
        ) {
          return;
        }
        semAppliedSeqRef.current = reqSeq;
        const entry = res.slides.find(s => s.slideId === slide.id);
        const blocks = entry?.blocks ?? [];
        semCacheRef.current = { key: cacheKey, blocks };
        setSlideBlocks(blocks);
      })
      .catch(() => {
        // Optional semantic summary; fallback object count/name still renders cleanly
      });
  }, [placement.visible, canRun, readOnly, inPreview, deck.id, deck.revision, slide.id, userId]);

  const semanticSummary = useMemo(
    () => summarizeSelectionSemantics(slide, validSelectedIds, slideBlocks),
    [slide, validSelectedIds, slideBlocks],
  );

  // If neither active selection nor a drifted open compose form exists on this authorized slide, hide bar
  const keepBarForDriftedForm =
    composeOpen &&
    Boolean(frozenContext) &&
    canRun &&
    !readOnly &&
    !inPreview &&
    !showingCandidateStage &&
    !editingText &&
    !presenting &&
    frozenContext?.frozenDeckId === deck.id &&
    frozenContext?.frozenSlideId === slide.id;

  if ((!placement.visible && !keepBarForDriftedForm) || !canRun || readOnly || inPreview) {
    return null;
  }

  function openPreset(kind: 'modify' | 'beautify' | 'rearrange') {
    if (!canRun || readOnly || inPreview || !validSelectedIds.length || selectionHasLocked) return;
    const hasMissingRaw = [...new Set(effectiveRawSelectedIds)].some(
      id => !slide.elements.some(e => e.id === id),
    );
    if (hasMissingRaw) {
      notify('部分原选中对象已被删除，请重新在画布选择目标对象。');
      return;
    }
    setFrozenContext({
      frozenDeckId: deck.id,
      frozenSlideId: slide.id,
      frozenObjectIds: [...validSelectedIds],
      frozenSignature: selectionSignature,
    });
    submitKeyRef.current = null;
    setError('');
    setComposeOpen(true);
    setActivePreset(kind);
    setScopeMode('objects');
    setRestructure(false);
    if (kind !== 'modify') {
      setPrompt(quickSelectionPresets[kind]);
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }

  function syncToTaskPanel(
    openSidebar: boolean,
    customPrompt = prompt,
    customMode = scopeMode,
    customRestructure = restructure,
  ) {
    if (openSidebar && floatingStatus?.targetDrifted) {
      setError(floatingStatus.driftReason ?? '选区已变更，请先确认当前选区后再同步到任务面板。');
      return;
    }
    onOpenInTaskPanel({
      mode: customMode,
      slideId: slide.id,
      objectIds:
        customMode === 'objects'
          ? [...(frozenContext?.frozenObjectIds ?? validSelectedIds)]
          : undefined,
      restructure: customMode === 'objects' && customRestructure && restructureEligibility.allowed,
      prompt: customPrompt,
    });
    if (openSidebar) {
      closeCompose();
    }
  }

  async function runInlineTask() {
    const trimmed = prompt.trim();
    if (!trimmed || submitting || !canRun || readOnly || inPreview || !frozenContext || !floatingStatus) {
      return;
    }

    if (!floatingStatus.authorized || floatingStatus.targetDrifted || !floatingStatus.canSubmit) {
      setError(
        floatingStatus.driftReason ??
          floatingStatus.lockedReason ??
          '选区或授权状态已变更，请重新确认有效选区后再启动任务。',
      );
      return;
    }

    const lockedIds = [...frozenContext.frozenObjectIds].sort();
    if (scopeMode === 'objects' && !lockedIds.length) {
      setError('当前没有有效授权对象，请重新选择。');
      return;
    }
    if (scopeMode === 'objects' && restructure && !restructureEligibility.allowed) {
      setError(restructureEligibility.reason ?? '当前选区不支持开启选区内重构');
      return;
    }

    const expectedSig = frozenContext.frozenSignature;
    const scope: TaskScope =
      scopeMode === 'objects'
        ? {
            kind: 'objects',
            slideId: frozenContext.frozenSlideId,
            objectIds: lockedIds,
            ...(restructure && restructureEligibility.allowed ? { restructure: true } : {}),
          }
        : { kind: 'pages', slideIds: [frozenContext.frozenSlideId] };

    const idempotencyKey = submitKeyRef.current ?? uid('sel_task');
    submitKeyRef.current = idempotencyKey;
    setSubmitting(true);
    setError('');
    try {
      // Re-verify live selection & versions haven't mutated or lost any frozen object right before dispatch
      const rightBeforeDispatch = evaluateFrozenFloatingTaskStatus(frozenContext, {
        canRun,
        readOnly,
        inPreview,
        activeDeckId: deck.id,
        activeSlide: slide,
        rawSelectedIds: activeRawIdsRef.current,
        scopeMode,
      });
      if (!rightBeforeDispatch.canSubmit || activeSignatureRef.current !== expectedSig) {
        submitKeyRef.current = null;
        setError(rightBeforeDispatch.driftReason ?? '提交前检测到选区已变更，已拦截旧请求。');
        return;
      }

      const task = await api<HubTurn>(`/api/decks/${frozenContext.frozenDeckId}/tasks`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify(
          buildSelectionExternalTaskPayload({
            idempotencyKey,
            threadId: targetThreadId,
            workerId: targetWorkerId,
            prompt: trimmed,
            scope,
          }),
        ),
      });
      closeCompose();
      onTaskCreated(task);
      await refreshTasks();
      notify(
        scope.kind === 'objects' && scope.restructure
          ? `已启动选区内重构任务（${lockedIds.length} 项，完成后需审核合入）。`
          : scope.kind === 'objects'
            ? `已启动所选对象修改任务（仅限 ${lockedIds.length} 项已选对象）。`
            : '已启动当前页面修改任务。',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '任务启动失败，已保留输入内容';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  const staleNotice = floatingStatus?.targetDrifted
    ? floatingStatus.driftReason ?? '选区或对象版本已变更，已暂停旧提交；请核对后确认当前选区。'
    : '';
  const lockBlockedReason =
    !composeOpen && selectionHasLocked
      ? '所选对象包含已锁定项，请先解锁或取消选中锁定项后再交由 Agent 修改'
      : floatingStatus?.hasLockedObject
        ? floatingStatus.lockedReason
        : undefined;

  return (
    <div
      className={`selection-floating-bar ${placement.visible ? placement.placement : 'dock-top'}`}
      data-testid="selection-floating-bar"
      data-placement={placement.visible ? placement.placement : 'dock-top'}
      role="toolbar"
      aria-label="所选对象 Agent 快捷操作条"
      style={{
        left: placement.visible ? placement.leftPx : Math.round(canvasWidth / 2),
        top: placement.visible ? placement.topPx : -10,
      }}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
    >
      <div className="selection-bar-top-row">
        <span
          className={`selection-bar-summary ${onOpenSemanticPanel ? 'clickable' : ''}`}
          data-testid="selection-bar-summary"
          title={
            semanticSummary.intentHint
              ? `${semanticSummary.headline}：${semanticSummary.intentHint}`
              : `已选 ${validSelectedIds.length} 个对象 · ${semanticSummary.headline}`
          }
          onClick={() => onOpenSemanticPanel?.()}
        >
          <span>
            {frozenContext && composeOpen
              ? `锁定 ${frozenContext.frozenObjectIds.length} 项`
              : `已选 ${validSelectedIds.length} 项`}
          </span>
          {semanticSummary.headline && (
            <>
              <span>·</span>
              <span
                className={`selection-bar-semantic-tag ${semanticSummary.needsConfirm || semanticSummary.hasInvalid ? 'warn' : ''}`}
                data-testid="selection-bar-semantic-summary"
              >
                {semanticSummary.headline}
              </span>
            </>
          )}
        </span>

        <div className="selection-bar-actions">
          <button
            type="button"
            className={`selection-bar-btn ${composeOpen && activePreset === 'modify' ? 'active' : ''}`}
            data-testid="selection-bar-modify-btn"
            disabled={submitting || !validSelectedIds.length || selectionHasLocked}
            title={lockBlockedReason}
            onClick={() => openPreset('modify')}
          >
            <Sparkles size={12} /> Agent修改
          </button>
          <button
            type="button"
            className={`selection-bar-btn ${composeOpen && activePreset === 'beautify' ? 'active' : ''}`}
            data-testid="selection-bar-beautify-btn"
            disabled={submitting || !validSelectedIds.length || selectionHasLocked}
            title={lockBlockedReason}
            onClick={() => openPreset('beautify')}
          >
            <Wand2 size={12} /> 美化
          </button>
          <button
            type="button"
            className={`selection-bar-btn ${composeOpen && activePreset === 'rearrange' ? 'active' : ''}`}
            data-testid="selection-bar-rearrange-btn"
            disabled={submitting || !validSelectedIds.length || selectionHasLocked}
            title={lockBlockedReason}
            onClick={() => openPreset('rearrange')}
          >
            <LayoutGrid size={12} /> 重排
          </button>
        </div>
      </div>

      {composeOpen && frozenContext && floatingStatus && (
        <div
          className="selection-bar-compose"
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              closeCompose();
              onRestoreCanvasFocus?.();
            }
          }}
        >
          <div className="selection-bar-input-row">
            <input
              ref={inputRef}
              type="text"
              className="selection-bar-input"
              data-testid="selection-bar-input"
              aria-label="选区 Agent 修改指令"
              maxLength={2000}
              disabled={submitting}
              placeholder={
                scopeMode === 'objects'
                  ? restructure
                    ? '输入选区内重构要求（仅在已锁定选区边界内增删/替换/重排）…'
                    : '输入修改要求（默认仅修改已锁定所选对象）…'
                  : '输入对当前整页的修改要求…'
              }
              value={prompt}
              onChange={e => {
                // Never overwrite frozenContext or clear targetDrifted on keystroke!
                submitKeyRef.current = null;
                setError('');
                setPrompt(e.target.value);
              }}
              onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void runInlineTask();
                }
              }}
            />
            <button
              type="button"
              className="selection-bar-btn primary"
              data-testid="selection-bar-run-btn"
              disabled={submitting || !prompt.trim() || !floatingStatus.canSubmit}
              title={staleNotice || lockBlockedReason}
              onClick={() => void runInlineTask()}
            >
              <Play size={11} /> {submitting ? '启动中…' : '执行'}
            </button>
            <button
              type="button"
              className="selection-bar-btn"
              data-testid="selection-bar-open-panel-btn"
              disabled={submitting || floatingStatus.targetDrifted}
              title={
                floatingStatus.targetDrifted
                  ? '选区已变化，请先确认当前选区后再同步到任务面板'
                  : '将当前指令与范围同步到右侧任务面板进行更多设置'
              }
              onClick={() => syncToTaskPanel(true)}
            >
              <ArrowUpRight size={12} /> 任务面板
            </button>
            <button
              type="button"
              className="selection-bar-btn"
              aria-label="收起选区输入"
              disabled={submitting}
              onClick={() => {
                closeCompose();
                onRestoreCanvasFocus?.();
              }}
            >
              <X size={12} />
            </button>
          </div>

          <div className="selection-bar-options-row">
            <div className="selection-bar-scope-group">
              <label>
                范围{' '}
                <select
                  className="selection-bar-scope-select"
                  data-testid="selection-bar-scope-select"
                  aria-label="选区任务作用范围"
                  disabled={submitting || floatingStatus.targetDrifted || selectionHasLocked}
                  value={scopeMode}
                  onChange={e => {
                    if (floatingStatus.targetDrifted || selectionHasLocked) return;
                    const nextMode = e.target.value as 'objects' | 'current';
                    submitKeyRef.current = null;
                    setScopeMode(nextMode);
                    if (nextMode !== 'objects') setRestructure(false);
                  }}
                >
                  <option value="objects">仅所选对象（{frozenContext.frozenObjectIds.length} 项）</option>
                  <option value="current">当前整页</option>
                </select>
              </label>

              {scopeMode === 'objects' && (
                <label
                  className={`selection-bar-restructure-toggle ${!restructureEligibility.allowed || floatingStatus.targetDrifted ? 'disabled' : ''}`}
                  title={
                    restructureEligibility.reason ??
                    '允许在创建任务时的选区边界框内受控新增、替换、删除或重排对象；完成后需人工审核合入，支持一键撤销'
                  }
                >
                  <input
                    type="checkbox"
                    data-testid="selection-restructure-checkbox"
                    disabled={submitting || !restructureEligibility.allowed || floatingStatus.targetDrifted}
                    checked={Boolean(restructure && restructureEligibility.allowed && !floatingStatus.targetDrifted)}
                    onChange={e => {
                      if (floatingStatus.targetDrifted) return;
                      submitKeyRef.current = null;
                      setRestructure(e.target.checked);
                    }}
                  />
                  <span>允许选区内重构</span>
                </label>
              )}
            </div>

            <span>
              {scopeMode === 'objects'
                ? restructure
                  ? '限定原选区边界内重构 · 需审核'
                  : '仅改所选对象，不新增或越界'
                : '允许调整当前整页'}
            </span>
          </div>

          {staleNotice && (
            <div className="selection-bar-notice" role="status" data-testid="selection-bar-stale-notice">
              <span>{staleNotice}</span>
              {floatingStatus.canRebindToCurrentSelection && (
                <button
                  type="button"
                  className="selection-bar-btn"
                  data-testid="selection-bar-rebind-btn"
                  onClick={() => {
                    setFrozenContext({
                      frozenDeckId: deck.id,
                      frozenSlideId: slide.id,
                      frozenObjectIds: [...validSelectedIds],
                      frozenSignature: selectionSignature,
                    });
                    submitKeyRef.current = null;
                    setRestructure(false);
                    setError('');
                  }}
                >
                  确认当前选区 ({validSelectedIds.length})
                </button>
              )}
            </div>
          )}

          {lockBlockedReason && !staleNotice && (
            <div className="selection-bar-error" role="alert">
              {lockBlockedReason}
            </div>
          )}

          {error && (
            <div className="selection-bar-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
