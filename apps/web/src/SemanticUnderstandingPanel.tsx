import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Compass, Crosshair, Edit3, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { api, ApiError } from './api.ts';
import { uid } from './useWorkspace.ts';
import {
  buildSemanticsGetUrl,
  evaluateFrozenSemanticFormStatus,
  formatSemanticKind,
  needsSemanticConfirmation,
  normalizeSelectionKey,
  resolveLocateTargetsOnDeck,
  semanticKindOptions,
  semanticSourceLabels,
  semanticStatusLabels,
  shouldAcceptSemanticsResponse,
  validateSemanticUpsertInput,
  type DeckSemanticsResponse,
  type FrozenSemanticFormContext,
  type SemanticBlock,
} from './semanticsModel.ts';
import './SemanticUnderstandingPanel.css';

type Props = {
  deck: Deck;
  slideId: string;
  selectedIds: string[];
  userId: string;
  canEdit: boolean;
  inPreview: boolean;
  openSignal?: number;
  onLocate: (slideId: string, objectIds: string[]) => void;
  onWorkspaceRefresh?: () => void;
  notify: (text: string) => void;
};

type EditFormState = FrozenSemanticFormContext & {
  blockId: string;
  title: string;
  intent: string;
  kind: string;
};

export function SemanticUnderstandingPanel({
  deck,
  slideId,
  selectedIds,
  userId,
  canEdit,
  inPreview,
  openSignal = 0,
  onLocate,
  onWorkspaceRefresh,
  notify,
}: Props) {
  // Expand immediately on initial mount if triggered via openSignal (e.g. first click from Properties tab)
  const [expanded, setExpanded] = useState(() => openSignal > 0);
  const [viewScope, setViewScope] = useState<'slide' | 'deck'>('slide');
  const [searchInput, setSearchInput] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const [data, setData] = useState<DeckSemanticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [conflictNotice, setConflictNotice] = useState('');
  const [serverConflictRevision, setServerConflictRevision] = useState<number | null>(null);
  const [form, setForm] = useState<EditFormState | null>(null);

  const sectionRef = useRef<HTMLElement>(null);
  const reqSeqRef = useRef(0);
  const latestAppliedSeqRef = useRef(0);
  const activeKeyRef = useRef('');
  const lastOpenSignalRef = useRef(openSignal);

  const writable = canEdit && !inPreview;
  const currentSlide = deck.slides.find(s => s.id === slideId);
  const selectedOnCurrentSlide = useMemo(() => {
    if (!currentSlide) return [];
    const present = new Set(currentSlide.elements.map(e => e.id));
    return selectedIds.filter(id => present.has(id));
  }, [currentSlide, selectedIds]);

  const liveRevision = data?.revision ?? deck.revision;

  const effectiveScopeKey = useMemo(() => {
    const q = committedQuery.trim();
    const targetSlide = q ? 'all' : viewScope === 'slide' ? slideId : 'all';
    return `${deck.id}:${targetSlide}:${q}`;
  }, [deck.id, viewScope, slideId, committedQuery]);
  activeKeyRef.current = effectiveScopeKey;

  useEffect(() => {
    if (openSignal > 0) {
      if (openSignal !== lastOpenSignalRef.current || !expanded) {
        lastOpenSignalRef.current = openSignal;
        setExpanded(true);
      }
      requestAnimationFrame(() => {
        sectionRef.current?.scrollIntoView({ block: 'nearest' });
      });
    } else {
      lastOpenSignalRef.current = 0;
    }
  }, [openSignal]);

  // Reset cleanly on deck change to prevent cross-deck stale state
  useEffect(() => {
    reqSeqRef.current++;
    latestAppliedSeqRef.current = reqSeqRef.current;
    setData(null);
    setForm(null);
    setError('');
    setConflictNotice('');
    setServerConflictRevision(null);
    setSearchInput('');
    setCommittedQuery('');
  }, [deck.id]);

  // Clear stale slide blocks immediately on slide switch, while keeping open frozen form flagged via selectionChanged
  useEffect(() => {
    setError('');
    if (viewScope === 'slide' && !committedQuery.trim()) {
      setData(prev => {
        if (!prev) return null;
        if (prev.slides.every(s => s.slideId === slideId)) return prev;
        return { ...prev, slides: prev.slides.filter(s => s.slideId === slideId) };
      });
    }
  }, [slideId, viewScope, committedQuery]);

  const fetchSemantics = useCallback(
    async (keepConflictBanner = false): Promise<DeckSemanticsResponse | null> => {
      const q = committedQuery.trim();
      const requestSlideId = !q && viewScope === 'slide' ? slideId : undefined;
      const requestKey = `${deck.id}:${requestSlideId ?? 'all'}:${q}`;
      const requestSeq = ++reqSeqRef.current;
      setLoading(true);
      setError('');
      if (!keepConflictBanner) setConflictNotice('');
      try {
        const res = await api<DeckSemanticsResponse>(
          buildSemanticsGetUrl(deck.id, { slideId: requestSlideId, query: q || undefined }),
          { headers: { 'X-Mappt-User': userId } },
        );
        if (
          !shouldAcceptSemanticsResponse({
            requestSeq,
            latestAppliedSeq: latestAppliedSeqRef.current,
            requestKey,
            activeKey: activeKeyRef.current,
          })
        ) {
          return null;
        }
        latestAppliedSeqRef.current = requestSeq;
        setData(res);
        return res;
      } catch (err) {
        if (requestKey === activeKeyRef.current && requestSeq > latestAppliedSeqRef.current) {
          setError(err instanceof Error ? err.message : '暂时无法读取文稿语义结构');
        }
        return null;
      } finally {
        if (requestKey === activeKeyRef.current) {
          setLoading(false);
        }
      }
    },
    [deck.id, slideId, viewScope, committedQuery, userId],
  );

  // On-demand loading ONLY while expanded; refreshes on slide switch, search change, or WS deck revision update
  useEffect(() => {
    if (!expanded) return;
    void fetchSemantics(Boolean(form));
  }, [expanded, fetchSemantics, deck.revision]);

  const formStatus = useMemo(
    () =>
      form
        ? evaluateFrozenSemanticFormStatus(form, {
            activeDeckId: deck.id,
            activeSlideId: slideId,
            activeSelectedIdsOnSlide: selectedOnCurrentSlide,
            liveRevision,
            serverConflictRevision,
            presentObjectIdsOnFrozenSlide:
              deck.slides.find(s => s.id === form.frozenSlideId)?.elements.map(e => e.id) ?? [],
          })
        : null,
    [form, deck.id, deck.slides, slideId, selectedOnCurrentSlide, liveRevision, serverConflictRevision],
  );

  function objectLabel(targetSlideId: string, objectId: string): string {
    const page = deck.slides.find(s => s.id === targetSlideId);
    const el = page?.elements.find(e => e.id === objectId);
    if (el) return el.name;
    const grp = page?.groups?.find(g => g.id === objectId);
    if (grp) return grp.name;
    return objectId;
  }

  function handleLocateBlock(targetSlideId: string, objectIds: readonly string[]) {
    const resolved = resolveLocateTargetsOnDeck(deck, targetSlideId, objectIds);
    if (!resolved) {
      notify('该语义块所在页面已不存在，请刷新查看最新结构。');
      return;
    }
    if (!resolved.validObjectIds.length) {
      onLocate(resolved.slideId, []);
      notify('该语义块关联的对象已删除，已跳转到对应页面；可在正式稿重新选择对象并纠正标注。');
      return;
    }
    onLocate(resolved.slideId, resolved.validObjectIds);
  }

  async function submitUpsert(rawInput: {
    frozenDeckId: string;
    slideId: string;
    blockId: string;
    objectIds: readonly string[];
    expectedRevision: number;
    title: string;
    intent: string;
    kind: string;
    idempotencyKey: string;
  }) {
    if (!writable || savingId) return;
    if (rawInput.frozenDeckId !== deck.id) {
      setError('文稿已切换，已取消旧表单提交。');
      return;
    }
    const targetSlide = deck.slides.find(s => s.id === rawInput.slideId);
    const checked = validateSemanticUpsertInput(
      {
        slideId: rawInput.slideId,
        blockId: rawInput.blockId,
        objectIds: rawInput.objectIds,
        title: rawInput.title,
        intent: rawInput.intent,
        kind: rawInput.kind,
        expectedRevision: rawInput.expectedRevision,
        idempotencyKey: rawInput.idempotencyKey,
      },
      targetSlide,
    );
    if (!checked.ok) {
      setError(checked.error);
      return;
    }

    setSavingId(rawInput.blockId);
    setError('');
    setConflictNotice('');
    try {
      const res = await api<{ revision: number }>(`/api/decks/${encodeURIComponent(rawInput.frozenDeckId)}/semantics`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify(checked.payload),
      });
      setForm(null);
      setServerConflictRevision(null);
      notify(`已保存语义标注「${checked.payload.title}」（v${res.revision ?? checked.payload.expectedRevision}）。`);
      await fetchSemantics();
      onWorkspaceRefresh?.();
    } catch (err) {
      const errCode = err instanceof ApiError ? String(err.payload?.code ?? '') : '';
      if (err instanceof ApiError && (err.status === 409 || /CONFLICT|STALE|VERSION/i.test(errCode))) {
        const latest = await fetchSemantics(true);
        onWorkspaceRefresh?.();
        const nextKnownRev = Math.max(
          latest?.revision ?? 0,
          Number(err.payload?.details?.actualRevision ?? 0),
          deck.revision,
          rawInput.expectedRevision + 1,
        );
        setServerConflictRevision(nextKnownRev);
        // Preserve user's form draft AND original idempotencyKey; require explicit human re-confirmation
        setConflictNotice(
          `检测到版本冲突（打开时为 v${rawInput.expectedRevision}，最新为 v${nextKnownRev}），已保留你的草稿并重读最新结构；请核对下方最新内容后点击“已核对最新内容，更新基准”。`,
        );
      } else {
        setError(err instanceof Error ? err.message : '保存语义标注失败，可重试（幂等键已保留）');
      }
    } finally {
      setSavingId(null);
    }
  }

  function startCreateFromSelection() {
    if (!writable || !currentSlide || !selectedOnCurrentSlide.length) return;
    const frozenIds = [...selectedOnCurrentSlide];
    const firstEl = currentSlide.elements.find(e => e.id === frozenIds[0]);
    const frozenRev = data?.revision ?? deck.revision;
    setError('');
    setConflictNotice('');
    setServerConflictRevision(null);
    setForm({
      mode: 'create',
      frozenDeckId: deck.id,
      frozenSlideId: currentSlide.id,
      frozenObjectIds: frozenIds,
      frozenExpectedRevision: frozenRev,
      frozenSelectionKey: normalizeSelectionKey(currentSlide.id, frozenIds),
      selectionDriftAcknowledged: false,
      blockId: uid('sem_blk'),
      title: firstEl?.name?.slice(0, 40) || '新语义内容块',
      intent: '',
      kind: 'content',
      idempotencyKey: uid('sem_new'),
    });
  }

  function startEditBlock(block: SemanticBlock) {
    if (!writable) return;
    const frozenIds = [...block.objectIds];
    const frozenRev = data?.revision ?? deck.revision;
    setError('');
    setConflictNotice('');
    setServerConflictRevision(null);
    setForm({
      mode: 'edit',
      frozenDeckId: deck.id,
      frozenSlideId: block.slideId,
      frozenObjectIds: frozenIds,
      frozenExpectedRevision: frozenRev,
      frozenSelectionKey: normalizeSelectionKey(slideId, selectedOnCurrentSlide),
      selectionDriftAcknowledged: false,
      blockId: block.id,
      title: block.title,
      intent: block.intent,
      kind: block.kind || 'content',
      idempotencyKey: uid('sem_edit'),
    });
  }

  const allBlocks = useMemo(() => (data?.slides ?? []).flatMap(s => s.blocks), [data]);
  const pendingConfirmCount = useMemo(
    () => allBlocks.filter(needsSemanticConfirmation).length,
    [allBlocks],
  );

  return (
    <section ref={sectionRef} className="semantic-panel" data-testid="semantic-understanding-panel">
      <button
        type="button"
        className="semantic-panel-header"
        data-testid="semantic-panel-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
      >
        <span className="semantic-panel-title">
          <Compass size={14} />
          <span>Agent 理解</span>
          {expanded && pendingConfirmCount > 0 && (
            <span className="semantic-badge status-stale">{pendingConfirmCount} 待确认</span>
          )}
        </span>
        <span className="semantic-panel-sub">
          {expanded ? '收起' : '按需查看语义结构'} {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </button>

      {expanded && (
        <div className="semantic-panel-body" onKeyDown={e => e.stopPropagation()}>
          {data && (
            <div className="semantic-deck-box" data-testid="semantic-deck-summary">
              <div className="semantic-deck-box-top">
                <span>文稿：{data.deck.title || deck.title}</span>
                <span className="semantic-badge">v{data.revision}</span>
              </div>
              <div className="semantic-deck-meta">
                整稿意图：{data.deck.intent || '尚未标注整稿意图'}
                {data.deck.audience ? ` · 受众：${data.deck.audience}` : ''}
              </div>
            </div>
          )}

          <div className="semantic-toolbar">
            <div className="semantic-scope-row">
              <div className="semantic-scope-pills" role="group" aria-label="语义查看范围">
                <button
                  type="button"
                  className={!committedQuery && viewScope === 'slide' ? 'active' : ''}
                  onClick={() => {
                    setCommittedQuery('');
                    setSearchInput('');
                    setViewScope('slide');
                  }}
                >
                  当前页
                </button>
                <button
                  type="button"
                  className={!committedQuery && viewScope === 'deck' ? 'active' : ''}
                  onClick={() => {
                    setCommittedQuery('');
                    setSearchInput('');
                    setViewScope('deck');
                  }}
                >
                  整稿结构
                </button>
              </div>

              <div style={{ display: 'inline-flex', gap: '4px' }}>
                {writable && selectedOnCurrentSlide.length > 0 && (
                  <button
                    type="button"
                    className="semantic-btn primary"
                    data-testid="semantic-annotate-selection-btn"
                    onClick={startCreateFromSelection}
                  >
                    <Plus size={11} /> 标注当前选区 ({selectedOnCurrentSlide.length})
                  </button>
                )}
                <button
                  type="button"
                  className="semantic-btn"
                  aria-label="刷新语义理解"
                  disabled={loading}
                  onClick={() => void fetchSemantics(Boolean(form))}
                >
                  <RefreshCw size={11} />
                </button>
              </div>
            </div>

            <form
              className="semantic-search-row"
              onSubmit={e => {
                e.preventDefault();
                setCommittedQuery(searchInput.trim());
              }}
            >
              <input
                type="search"
                className="semantic-search-input"
                data-testid="semantic-search-input"
                aria-label="跨页搜索语义结构"
                maxLength={120}
                placeholder="跨页搜索关键词（标题、意图、元素角色）…"
                value={searchInput}
                onChange={e => {
                  const val = e.target.value;
                  setSearchInput(val);
                  if (!val.trim() && committedQuery) {
                    setCommittedQuery('');
                  }
                }}
              />
              <button type="submit" className="semantic-btn" disabled={loading}>
                <Search size={11} /> 搜索
              </button>
              {committedQuery && (
                <button
                  type="button"
                  className="semantic-btn"
                  aria-label="清除语义搜索"
                  onClick={() => {
                    setSearchInput('');
                    setCommittedQuery('');
                  }}
                >
                  <X size={11} />
                </button>
              )}
            </form>
          </div>

          {!writable && (
            <div className="semantic-deck-meta">
              {inPreview ? '当前处于草稿预览模式，语义结构为只读；返回正式稿后可确认或标注。' : '当前权限为只读，可搜索与点击定位对象。'}
            </div>
          )}

          {conflictNotice && (
            <div className="semantic-alert" role="alert" data-testid="semantic-conflict-notice">
              {conflictNotice}
            </div>
          )}

          {error && (
            <div className="semantic-error" role="alert">
              {error}
            </div>
          )}

          {writable && form && formStatus && (
            <form
              className="semantic-form"
              data-testid="semantic-upsert-form"
              onSubmit={e => {
                e.preventDefault();
                if (!formStatus.canSubmit) return;
                void submitUpsert({
                  frozenDeckId: form.frozenDeckId,
                  slideId: form.frozenSlideId,
                  blockId: form.blockId,
                  objectIds: form.frozenObjectIds,
                  expectedRevision: form.frozenExpectedRevision,
                  title: form.title,
                  intent: form.intent,
                  kind: form.kind,
                  idempotencyKey: form.idempotencyKey,
                });
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong>{form.mode === 'create' ? '标注已锁定选区语义' : '纠正 / 确认语义块'}</strong>
                <span className="semantic-badge" title={form.frozenObjectIds.join(', ')}>
                  锁定 {form.frozenObjectIds.length} 对象 · 基准 v{form.frozenExpectedRevision}
                </span>
              </div>
              <div className="semantic-deck-meta" data-testid="semantic-frozen-targets">
                锁定目标：{form.frozenObjectIds.map(id => objectLabel(form.frozenSlideId, id)).slice(0, 4).join('、')}
                {form.frozenObjectIds.length > 4 ? ` 等 ${form.frozenObjectIds.length} 项` : ''}
              </div>

              {formStatus.revisionStale && (
                <div className="semantic-alert" role="alert" data-testid="semantic-stale-revision-guard">
                  <div>
                    表单打开时基准为 v{form.frozenExpectedRevision}，文稿/语义现已更新至 v{formStatus.latestKnownRevision}。已阻止覆盖他人修改，草稿内容已保留。
                  </div>
                  <div className="semantic-card-actions" style={{ marginTop: 5 }}>
                    <button
                      type="button"
                      className="semantic-btn primary"
                      data-testid="semantic-reconfirm-revision-btn"
                      disabled={loading}
                      onClick={() => {
                        const targetRev = data?.revision ?? formStatus.latestKnownRevision;
                        setServerConflictRevision(null);
                        setConflictNotice('');
                        setForm(prev =>
                          prev
                            ? {
                                ...prev,
                                frozenExpectedRevision: targetRev,
                              }
                            : null,
                        );
                      }}
                    >
                      <Check size={11} /> 已核对最新 v{data?.revision ?? formStatus.latestKnownRevision}，更新基准
                    </button>
                    <button
                      type="button"
                      className="semantic-btn"
                      disabled={loading}
                      onClick={() => void fetchSemantics(true)}
                    >
                      重读最新结构
                    </button>
                  </div>
                </div>
              )}

              {formStatus.selectionChanged && (
                <div className="semantic-alert" role="alert" data-testid="semantic-selection-changed-guard">
                  <div>
                    {formStatus.objectsMissing
                      ? `原锁定的 ${form.frozenObjectIds.length} 个对象中已有 ${formStatus.missingObjectIds.length || 1} 项被删除或失效，禁止自动缩减范围提交；请重新选择有效对象后显式改用当前新选区，或取消重填。`
                      : `画布选区或页面已变更；为防止将标注误写入新点击对象，已锁定原 ${form.frozenObjectIds.length} 个对象并暂停提交。`}
                  </div>
                  <div className="semantic-card-actions" style={{ marginTop: 5 }}>
                    {formStatus.canKeepFrozenObjects && (
                      <button
                        type="button"
                        className="semantic-btn primary"
                        data-testid="semantic-keep-frozen-objects-btn"
                        onClick={() =>
                          setForm(prev =>
                            prev
                              ? {
                                  ...prev,
                                  frozenSelectionKey: normalizeSelectionKey(slideId, selectedOnCurrentSlide),
                                  selectionDriftAcknowledged: true,
                                }
                              : null,
                          )
                        }
                      >
                        继续标注原锁定对象 ({form.frozenObjectIds.length})
                      </button>
                    )}
                    {formStatus.canAdoptCurrentSelection && (
                      <button
                        type="button"
                        className="semantic-btn"
                        data-testid="semantic-adopt-new-selection-btn"
                        onClick={() => {
                          const nextIds = [...selectedOnCurrentSlide];
                          setForm(prev =>
                            prev
                              ? {
                                  ...prev,
                                  frozenObjectIds: nextIds,
                                  frozenSelectionKey: normalizeSelectionKey(slideId, nextIds),
                                  selectionDriftAcknowledged: false,
                                }
                              : null,
                          );
                        }}
                      >
                        改用当前新选区 ({selectedOnCurrentSlide.length})
                      </button>
                    )}
                  </div>
                </div>
              )}

              <input
                type="text"
                aria-label="语义块标题"
                maxLength={120}
                placeholder="语义块标题（如：核心结论与增长指标）"
                value={form.title}
                onChange={e => setForm({ ...form, title: e.target.value })}
              />
              <select
                aria-label="语义块类型"
                value={form.kind}
                onChange={e => setForm({ ...form, kind: e.target.value })}
              >
                {semanticKindOptions.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} ({opt.value})
                  </option>
                ))}
                {!semanticKindOptions.some(opt => opt.value === form.kind) && (
                  <option value={form.kind}>{form.kind}</option>
                )}
              </select>
              <textarea
                rows={2}
                aria-label="语义块意图说明"
                maxLength={600}
                placeholder="说明该内容块的表达意图与结构作用（1~600 字）"
                value={form.intent}
                onChange={e => setForm({ ...form, intent: e.target.value })}
              />
              {form.mode === 'edit' &&
                !formStatus.selectionChanged &&
                form.frozenSlideId === slideId &&
                selectedOnCurrentSlide.length > 0 &&
                normalizeSelectionKey(form.frozenSlideId, form.frozenObjectIds) !==
                  normalizeSelectionKey(slideId, selectedOnCurrentSlide) && (
                  <button
                    type="button"
                    className="semantic-btn"
                    data-testid="semantic-rebind-selection-btn"
                    onClick={() => {
                      const nextIds = [...selectedOnCurrentSlide];
                      setForm({
                        ...form,
                        frozenObjectIds: nextIds,
                        frozenSelectionKey: normalizeSelectionKey(slideId, nextIds),
                      });
                    }}
                  >
                    显式替换为当前画布选区（{selectedOnCurrentSlide.length} 项）
                  </button>
                )}
              <div className="semantic-card-actions">
                <button
                  type="submit"
                  className="semantic-btn primary"
                  data-testid="semantic-save-btn"
                  disabled={Boolean(savingId) || !formStatus.canSubmit}
                >
                  <Check size={11} /> {savingId ? '保存中…' : '保存标注'}
                </button>
                <button
                  type="button"
                  className="semantic-btn"
                  disabled={Boolean(savingId)}
                  onClick={() => {
                    setForm(null);
                    setServerConflictRevision(null);
                    setConflictNotice('');
                  }}
                >
                  取消
                </button>
              </div>
            </form>
          )}

          {loading && !data && <div className="semantic-empty">正在读取语义结构…</div>}

          {data && data.slides.length === 0 && !loading && (
            <div className="semantic-empty">
              {committedQuery ? `未找到匹配“${committedQuery}”的语义块。` : '当前范围暂无语义块标注。'}
            </div>
          )}

          {data?.slides.map(slideEntry => {
            const slideIdx = deck.slides.findIndex(s => s.id === slideEntry.slideId);
            const showSlideHeader = Boolean(committedQuery || viewScope === 'deck' || data.slides.length > 1 || slideEntry.intent);
            return (
              <div className="semantic-slide-group" key={slideEntry.slideId}>
                {showSlideHeader && (
                  <div className="semantic-slide-heading">
                    <span>
                      {slideIdx >= 0 ? `第 ${slideIdx + 1} 页 · ` : ''}
                      {slideEntry.title}
                      {slideEntry.intent ? ` — ${slideEntry.intent}` : ''}
                    </span>
                    <button
                      type="button"
                      className="semantic-btn"
                      onClick={() => onLocate(slideEntry.slideId, [])}
                    >
                      跳转页面
                    </button>
                  </div>
                )}

                {slideEntry.blocks.length === 0 ? (
                  <div className="semantic-empty">本页暂无语义块，可在画布选中对象后添加标注。</div>
                ) : (
                  slideEntry.blocks.map(block => {
                    const resolved = resolveLocateTargetsOnDeck(deck, block.slideId, block.objectIds);
                    const validCount = resolved?.validObjectIds.length ?? 0;
                    const snapshotMatchesDeck = data.revision === deck.revision;
                    const canQuickConfirm =
                      writable &&
                      validCount > 0 &&
                      validCount === block.objectIds.length &&
                      (block.source === 'inferred' || block.status === 'stale');

                    return (
                      <article
                        key={block.id}
                        className={`semantic-block-card ${block.status}`}
                        data-testid="semantic-block-card"
                        data-block-id={block.id}
                        data-block-status={block.status}
                      >
                        <div className="semantic-block-top">
                          <div className="semantic-block-title-row">
                            <strong>{block.title}</strong>
                            <span className="semantic-badge">{formatSemanticKind(block.kind)}</span>
                            <span className={`semantic-badge source-${block.source}`}>
                              {semanticSourceLabels[block.source]}
                            </span>
                            {(block.status !== 'valid' || block.source === 'inferred') && (
                              <span className={`semantic-badge status-${block.status === 'valid' ? 'stale' : block.status}`}>
                                <AlertTriangle size={10} style={{ verticalAlign: '-1px', marginRight: 2 }} />
                                {block.status === 'valid' ? '待确认' : semanticStatusLabels[block.status]}
                              </span>
                            )}
                          </div>
                          <span className="semantic-panel-sub">
                            {validCount}/{block.objectIds.length} 对象
                          </span>
                        </div>

                        <p className="semantic-intent">{block.intent}</p>

                        {block.roles && block.roles.length > 0 && (
                          <div className="semantic-roles" aria-label="元素角色">
                            {block.roles.map((r, idx) => (
                              <button
                                key={`${r.objectId}_${idx}`}
                                type="button"
                                className="semantic-role-chip"
                                title="点击定位并选中该对象"
                                onClick={() => handleLocateBlock(block.slideId, [r.objectId])}
                              >
                                {objectLabel(block.slideId, r.objectId)}：{r.role}
                              </button>
                            ))}
                          </div>
                        )}

                        {block.relations && block.relations.length > 0 && (
                          <ul className="semantic-relations" aria-label="语义关系">
                            {block.relations.map((rel, idx) => (
                              <li key={idx}>
                                {objectLabel(block.slideId, rel.from)} → {objectLabel(block.slideId, rel.to)}：{rel.meaning}
                              </li>
                            ))}
                          </ul>
                        )}

                        <div className="semantic-card-actions">
                          <button
                            type="button"
                            className="semantic-btn"
                            data-testid="semantic-locate-btn"
                            onClick={() => handleLocateBlock(block.slideId, block.objectIds)}
                          >
                            <Crosshair size={11} /> 定位选中
                          </button>
                          {canQuickConfirm && (
                            <button
                              type="button"
                              className="semantic-btn primary"
                              data-testid="semantic-confirm-btn"
                              disabled={Boolean(savingId) || loading || !snapshotMatchesDeck}
                              title={!snapshotMatchesDeck ? '正在同步最新文稿版本，请稍候确认' : undefined}
                              onClick={() =>
                                void submitUpsert({
                                  frozenDeckId: deck.id,
                                  slideId: block.slideId,
                                  blockId: block.id,
                                  objectIds: [...block.objectIds],
                                  expectedRevision: data.revision,
                                  title: block.title,
                                  intent: block.intent,
                                  kind: block.kind || 'content',
                                  idempotencyKey: uid('sem_confirm'),
                                })
                              }
                            >
                              <Check size={11} /> {savingId === block.id ? '确认中…' : '确认语义'}
                            </button>
                          )}
                          {writable && (
                            <button
                              type="button"
                              className="semantic-btn"
                              data-testid="semantic-edit-btn"
                              disabled={Boolean(savingId)}
                              onClick={() => startEditBlock(block)}
                            >
                              <Edit3 size={11} /> 纠正
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
