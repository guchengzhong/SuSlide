import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronUp,
  Lock,
  Maximize2,
  Minimize2,
  Replace,
  Search,
  Type,
  X,
} from 'lucide-react';
import type { Deck, Operation } from '@suslide/document';
import {
  BUILTIN_FONT_OPTIONS,
  collectFontUsages,
  createFrozenScopeAnchor,
  DEFAULT_SEARCH_TARGETS,
  findDeckMatches,
  nextMatchIndexAfterSingleReplace,
  planFontReplacement,
  planReplaceAll,
  planSingleReplace,
  resolveScopedSlides,
  type FindMatch,
  type FindReplaceMode,
  type FrozenScopeAnchor,
  type SearchScopeMode,
  type SearchTargets,
} from './findReplace.ts';

export type FindReplaceDialogProps = {
  deck: Deck;
  currentSlideId: string;
  selectedSlideIds: readonly string[];
  initialMode?: FindReplaceMode;
  readOnly: boolean;
  onClose: () => void;
  onLocate: (slideId: string, objectIds: string[]) => void;
  onApply: (ops: Operation[], base: Deck) => Promise<boolean> | boolean;
};

type BannerState = {
  kind: 'info' | 'error';
  text: string;
} | null;

const OBJECT_TYPE_LABELS: Record<string, string> = {
  text: '文本',
  rect: '矩形',
  roundRect: '圆角矩形',
  triangle: '三角形',
  ellipse: '椭圆',
  table: '表格',
  chart: '图表',
};

export function FindReplaceDialog({
  deck,
  currentSlideId,
  selectedSlideIds,
  initialMode = 'find',
  readOnly,
  onClose,
  onLocate,
  onApply,
}: FindReplaceDialogProps) {
  const [mode, setMode] = useState<FindReplaceMode>(initialMode);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [textScope, setTextScope] = useState<SearchScopeMode>('deck');
  const [fontScope, setFontScope] = useState<SearchScopeMode>('deck');
  const [targets, setTargets] = useState<SearchTargets>({ ...DEFAULT_SEARCH_TARGETS });
  const [matchCase, setMatchCase] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedFromFont, setSelectedFromFont] = useState('');
  const [targetFont, setTargetFont] = useState('');
  const [targetFontTouched, setTargetFontTouched] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState>(null);
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);

  const [scopeAnchor, setScopeAnchor] = useState<FrozenScopeAnchor>(() =>
    createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds),
  );

  const panelRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const fontTargetInputRef = useRef<HTMLInputElement>(null);
  const resultsListRef = useRef<HTMLUListElement>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const prevDeckIdRef = useRef(deck.id);
  const locatedByDialogSlideRef = useRef<string | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const pendingNextAfterSingleRef = useRef<{
    previousIndex: number;
    replacement: string;
    query: string;
    matchCase: boolean;
  } | null>(null);
  const fontListId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (prevDeckIdRef.current !== deck.id) {
      prevDeckIdRef.current = deck.id;
      locatedByDialogSlideRef.current = null;
      pendingNextAfterSingleRef.current = null;
      setScopeAnchor(createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds));
      setActiveIndex(0);
      setBanner(null);
    }
  }, [deck, currentSlideId, selectedSlideIds]);

  useEffect(() => {
    if (mode === 'font') {
      fontTargetInputRef.current?.focus({ preventScroll: true });
    } else {
      findInputRef.current?.focus({ preventScroll: true });
      findInputRef.current?.select();
    }
  }, [mode]);

  const effectiveAnchor = useMemo(
    () =>
      scopeAnchor.deckId === deck.id
        ? scopeAnchor
        : createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds),
    [scopeAnchor, deck, currentSlideId, selectedSlideIds],
  );

  const activeScope = mode === 'font' ? fontScope : textScope;
  const setActiveScope = (next: SearchScopeMode) => {
    setBanner(null);
    if (mode === 'font') setFontScope(next);
    else {
      setTextScope(next);
      setActiveIndex(0);
    }
  };

  const pinnedCurrentSlides = useMemo(
    () => resolveScopedSlides(deck, 'current', currentSlideId, selectedSlideIds, effectiveAnchor),
    [deck, currentSlideId, selectedSlideIds, effectiveAnchor],
  );
  const pinnedSelectedSlides = useMemo(
    () => resolveScopedSlides(deck, 'selected', currentSlideId, selectedSlideIds, effectiveAnchor),
    [deck, currentSlideId, selectedSlideIds, effectiveAnchor],
  );

  const pinnedCurrentNumber = useMemo(() => {
    const id = pinnedCurrentSlides[0]?.id;
    const idx = id ? deck.slides.findIndex(s => s.id === id) : -1;
    return idx >= 0 ? idx + 1 : 1;
  }, [deck.slides, pinnedCurrentSlides]);

  const canResyncScope = useMemo(() => {
    if (activeScope === 'deck') return false;
    const live = createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds);
    if (activeScope === 'current') {
      return (
        live.initialCurrentSlideId !== effectiveAnchor.initialCurrentSlideId &&
        live.initialCurrentSlideId !== locatedByDialogSlideRef.current
      );
    }
    if (
      live.initialSelectedSlideIds.length === 1 &&
      live.initialSelectedSlideIds[0] === locatedByDialogSlideRef.current
    ) {
      return false;
    }
    return (
      live.initialSelectedSlideIds.join(',') !== effectiveAnchor.initialSelectedSlideIds.join(',')
    );
  }, [activeScope, deck, currentSlideId, selectedSlideIds, effectiveAnchor]);

  const searchResult = useMemo(
    () =>
      findDeckMatches(deck, {
        query,
        scope: textScope,
        currentSlideId,
        selectedSlideIds,
        anchor: effectiveAnchor,
        targets,
        matchCase,
      }),
    [deck, query, textScope, currentSlideId, selectedSlideIds, effectiveAnchor, targets, matchCase],
  );

  const matches = searchResult.matches;
  const clampedIndex = matches.length > 0 ? Math.min(activeIndex, matches.length - 1) : 0;
  const activeMatch: FindMatch | undefined = matches[clampedIndex];

  const locateMatch = useCallback(
    (match: FindMatch) => {
      locatedByDialogSlideRef.current = match.slideId;
      onLocate(match.slideId, match.objectId ? [match.objectId] : []);
    },
    [onLocate],
  );

  useEffect(() => {
    const pending = pendingNextAfterSingleRef.current;
    if (!pending) return;
    pendingNextAfterSingleRef.current = null;
    if (!matches.length) {
      setActiveIndex(0);
      return;
    }
    const nextIdx = nextMatchIndexAfterSingleReplace(
      pending.previousIndex,
      matches.length,
      pending.replacement,
      pending.query,
      pending.matchCase,
    );
    setActiveIndex(nextIdx);
    const nextMatch = matches[nextIdx];
    if (nextMatch) {
      locateMatch(nextMatch);
    }
  }, [deck, matches, locateMatch]);

  const scrollResultRowIntoView = useCallback((index: number) => {
    const list = resultsListRef.current;
    if (!list) return;
    const item = list.children[index] as HTMLElement | undefined;
    item?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const stepMatch = useCallback(
    (delta: 1 | -1) => {
      if (!matches.length) return;
      const next = (clampedIndex + delta + matches.length) % matches.length;
      setActiveIndex(next);
      setBanner(null);
      locateMatch(matches[next]);
      queueMicrotask(() => scrollResultRowIntoView(next));
    },
    [matches, clampedIndex, locateMatch, scrollResultRowIntoView],
  );

  const fontUsages = useMemo(
    () =>
      collectFontUsages(deck, {
        scope: fontScope,
        currentSlideId,
        selectedSlideIds,
        anchor: effectiveAnchor,
      }),
    [deck, fontScope, currentSlideId, selectedSlideIds, effectiveAnchor],
  );

  const allDeckFonts = useMemo(() => collectFontUsages(deck, { scope: 'deck' }), [deck]);

  const effectiveFromFont = useMemo(() => {
    if (selectedFromFont && fontUsages.some(item => item.fontFamily === selectedFromFont)) {
      return selectedFromFont;
    }
    return fontUsages[0]?.fontFamily ?? '';
  }, [selectedFromFont, fontUsages]);

  useEffect(() => {
    if (targetFontTouched) return;
    const defaultTarget =
      effectiveFromFont === 'Noto Sans CJK SC' ? 'Arial' : 'Noto Sans CJK SC';
    setTargetFont(defaultTarget);
  }, [effectiveFromFont, targetFontTouched]);

  const candidateFontNames = useMemo(() => {
    const names = new Set<string>(BUILTIN_FONT_OPTIONS.map(item => item.value));
    for (const item of allDeckFonts) names.add(item.fontFamily);
    return [...names];
  }, [allDeckFonts]);

  const activeFontSummary = useMemo(
    () => fontUsages.find(item => item.fontFamily === effectiveFromFont),
    [fontUsages, effectiveFromFont],
  );

  const fontPlanPreview = useMemo(() => {
    if (mode !== 'font' || !effectiveFromFont || !targetFont.trim()) return null;
    return planFontReplacement(deck, {
      fromFont: effectiveFromFont,
      toFont: targetFont,
      scope: fontScope,
      currentSlideId,
      selectedSlideIds,
      anchor: effectiveAnchor,
    });
  }, [
    mode,
    deck,
    effectiveFromFont,
    targetFont,
    fontScope,
    currentSlideId,
    selectedSlideIds,
    effectiveAnchor,
  ]);

  const handleSingleReplace = async () => {
    if (readOnly || busyRef.current || !query || !activeMatch) return;
    if (activeMatch.locked) {
      const nextUnlockedOffset = matches.findIndex(
        (_, i) => i > 0 && !matches[(clampedIndex + i) % matches.length].locked,
      );
      if (nextUnlockedOffset > 0) {
        const nextIdx = (clampedIndex + nextUnlockedOffset) % matches.length;
        setActiveIndex(nextIdx);
        locateMatch(matches[nextIdx]);
        setBanner({ kind: 'info', text: '当前命中对象已锁定，已跳至下一处可编辑内容。' });
      } else {
        setBanner({ kind: 'info', text: '命中对象均已锁定，请先解锁后再替换。' });
      }
      return;
    }

    const baseDeck = deck;
    const plan = planSingleReplace(baseDeck, activeMatch, replacement);
    if (plan.error) {
      setBanner({ kind: 'error', text: plan.error });
      return;
    }
    if (!plan.ops.length) {
      if (plan.skippedLockedCount > 0) {
        setBanner({ kind: 'info', text: '该对象已锁定，跳过替换。' });
      } else {
        stepMatch(1);
      }
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setBanner(null);
    try {
      const ok = await onApply(plan.ops, baseDeck);
      if (!mountedRef.current) return;
      if (!ok) {
        setBanner({
          kind: 'error',
          text: '文稿内容已变更或无编辑权限，匹配结果已刷新，请重试。',
        });
        return;
      }
      pendingNextAfterSingleRef.current = {
        previousIndex: clampedIndex,
        replacement,
        query,
        matchCase,
      };
      setBanner({ kind: 'info', text: '已替换 1 处（可按 Ctrl+Z 撤销）。' });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '替换保存失败，请稍后重试。',
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleReplaceAll = async () => {
    if (readOnly || busyRef.current || !query) return;
    const baseDeck = deck;
    const plan = planReplaceAll(baseDeck, {
      query,
      replacement,
      scope: textScope,
      currentSlideId,
      selectedSlideIds,
      anchor: effectiveAnchor,
      targets,
      matchCase,
    });
    if (plan.error) {
      setBanner({ kind: 'error', text: plan.error });
      return;
    }
    if (!plan.ops.length) {
      setBanner({
        kind: 'info',
        text:
          plan.skippedLockedCount > 0
            ? `未执行替换（跳过 ${plan.skippedLockedCount} 处已锁定内容）。`
            : '当前范围内没有可替换的变化。',
      });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setBanner(null);
    try {
      const ok = await onApply(plan.ops, baseDeck);
      if (!mountedRef.current) return;
      if (!ok) {
        setBanner({
          kind: 'error',
          text: '文稿内容已变更或无编辑权限，匹配结果已刷新，请重试。',
        });
        return;
      }
      setActiveIndex(0);
      setBanner({
        kind: 'info',
        text: `已替换 ${plan.replacedCount} 处（涉及 ${plan.affectedSlidesCount} 页，可一次撤销）${
          plan.skippedLockedCount > 0 ? `，跳过 ${plan.skippedLockedCount} 处锁定内容` : ''
        }。`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '全部替换失败，请稍后重试。',
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleFontReplace = async () => {
    if (readOnly || busyRef.current || !effectiveFromFont || !targetFont.trim()) return;
    const baseDeck = deck;
    const plan = planFontReplacement(baseDeck, {
      fromFont: effectiveFromFont,
      toFont: targetFont,
      scope: fontScope,
      currentSlideId,
      selectedSlideIds,
      anchor: effectiveAnchor,
    });
    if (plan.error) {
      setBanner({ kind: 'error', text: plan.error });
      return;
    }
    if (!plan.ops.length) {
      setBanner({
        kind: 'info',
        text:
          plan.skippedLockedCount > 0
            ? `未执行替换（跳过 ${plan.skippedLockedCount} 个已锁定对象）。`
            : '原字体与目标字体相同，或当前范围内无可替换对象。',
      });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setBanner(null);
    try {
      const ok = await onApply(plan.ops, baseDeck);
      if (!mountedRef.current) return;
      if (!ok) {
        setBanner({
          kind: 'error',
          text: '文稿内容已变更或无编辑权限，字体统计已刷新，请重试。',
        });
        return;
      }
      setBanner({
        kind: 'info',
        text: `已替换 ${plan.replacedObjectsCount} 个对象（共 ${plan.replacedOccurrencesCount} 处字体，涉及 ${plan.affectedSlidesCount} 页，可一次撤销）${
          plan.skippedLockedCount > 0 ? `，跳过 ${plan.skippedLockedCount} 个锁定对象` : ''
        }。`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '字体替换失败，请稍后重试。',
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || typeof window === 'undefined' || window.innerWidth <= 640) return;
    if ((event.target as HTMLElement).closest('button,input,select,label')) return;
    const panel = panelRef.current;
    if (!panel) return;
    event.preventDefault();
    dragCleanupRef.current?.();
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const baseLeft = rect.left;
    const baseTop = rect.top;

    const onMove = (moveEv: PointerEvent) => {
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - 56);
      const nextX = Math.min(maxLeft, Math.max(8, Math.round(baseLeft + moveEv.clientX - startX)));
      const nextY = Math.min(maxTop, Math.max(8, Math.round(baseTop + moveEv.clientY - startY)));
      setOffset({ x: nextX, y: nextY });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const positionStyle: CSSProperties | undefined = offset
    ? { left: `${offset.x}px`, top: `${offset.y}px`, right: 'auto' }
    : undefined;

  const noTargetsChecked = !targets.body && !targets.table && !targets.notes;

  const content = (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label="查找与替换"
      data-testid="find-replace-dialog"
      className={`find-replace-panel ${collapsed ? 'is-collapsed' : ''}`}
      style={positionStyle}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && !busyRef.current) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="find-replace-header" onPointerDown={startDrag}>
        <div className="find-replace-tabs" role="tablist" aria-label="查找与替换模式">
          {(
            [
              ['find', '查找'],
              ['replace', '替换'],
              ['font', '字体替换'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-testid={`find-replace-tab-${id}`}
              aria-selected={mode === id}
              className={`find-replace-tab ${mode === id ? 'selected' : ''}`}
              onClick={() => {
                setMode(id);
                setBanner(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="find-replace-header-actions">
          <button
            type="button"
            className="find-replace-icon-btn"
            aria-label={collapsed ? '展开结果列表' : '收起结果列表'}
            title={collapsed ? '展开面板' : '收起面板以查看画布'}
            onClick={() => setCollapsed(v => !v)}
          >
            {collapsed ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
          </button>
          <button
            type="button"
            className="find-replace-icon-btn"
            data-testid="find-replace-close"
            aria-label="关闭查找与替换"
            title="关闭 (Esc)"
            disabled={busy}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {readOnly && (
        <div className="find-replace-banner readonly" role="status">
          当前为只读模式，支持查找与定位，替换功能已禁用。
        </div>
      )}

      {mode !== 'font' ? (
        <div className="find-replace-controls">
          <div className="find-replace-input-row">
            <div className="find-replace-input-wrap">
              <Search size={13} />
              <input
                ref={findInputRef}
                type="text"
                className="find-replace-input"
                data-testid="find-input"
                aria-label="查找内容"
                placeholder="输入查找文字…"
                maxLength={500}
                value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                  setBanner(null);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    stepMatch(event.shiftKey ? -1 : 1);
                  }
                }}
              />
              {query.length > 0 && (
                <span className="find-replace-counter" data-testid="find-match-counter">
                  {matches.length > 0 ? `${clampedIndex + 1}/${matches.length}` : '0/0'}
                </span>
              )}
            </div>
            <div className="find-replace-step-group">
              <button
                type="button"
                className="find-replace-step-btn"
                data-testid="find-prev-btn"
                aria-label="上一个匹配"
                title="上一个 (Shift+Enter)"
                disabled={matches.length === 0}
                onClick={() => stepMatch(-1)}
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="find-replace-step-btn"
                data-testid="find-next-btn"
                aria-label="下一个匹配"
                title="下一个 (Enter)"
                disabled={matches.length === 0}
                onClick={() => stepMatch(1)}
              >
                <ChevronDown size={14} />
              </button>
            </div>
          </div>

          {mode === 'replace' && (
            <div className="find-replace-input-row">
              <div className="find-replace-input-wrap">
                <Replace size={13} />
                <input
                  type="text"
                  className="find-replace-input no-count"
                  data-testid="replace-input"
                  aria-label="替换为"
                  placeholder="替换为（留空则删除匹配文字）"
                  maxLength={2000}
                  disabled={readOnly || busy}
                  value={replacement}
                  onChange={event => {
                    setReplacement(event.target.value);
                    setBanner(null);
                  }}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      void handleSingleReplace();
                    }
                  }}
                />
              </div>
            </div>
          )}

          {!collapsed && (
            <>
              <div className="find-replace-scope-row">
                <div className="find-replace-segmented" role="group" aria-label="页面范围">
                  <button
                    type="button"
                    data-testid="scope-deck"
                    aria-pressed={textScope === 'deck'}
                    className={textScope === 'deck' ? 'active' : ''}
                    onClick={() => setActiveScope('deck')}
                  >
                    全稿 ({deck.slides.length})
                  </button>
                  <button
                    type="button"
                    data-testid="scope-current"
                    aria-pressed={textScope === 'current'}
                    className={textScope === 'current' ? 'active' : ''}
                    title={`固定初始页：第 ${pinnedCurrentNumber} 页`}
                    onClick={() => setActiveScope('current')}
                  >
                    当前页 (第{pinnedCurrentNumber}页)
                  </button>
                  <button
                    type="button"
                    data-testid="scope-selected"
                    aria-pressed={textScope === 'selected'}
                    className={textScope === 'selected' ? 'active' : ''}
                    title={`固定初始所选页面（共 ${pinnedSelectedSlides.length} 页）`}
                    onClick={() => setActiveScope('selected')}
                  >
                    选定多页 ({pinnedSelectedSlides.length})
                  </button>
                </div>
                {canResyncScope && (
                  <button
                    type="button"
                    className="find-replace-resync-btn"
                    data-testid="scope-resync-btn"
                    title="将固定范围更新为当前画布选定的页面"
                    onClick={() => {
                      locatedByDialogSlideRef.current = null;
                      setScopeAnchor(createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds));
                      setActiveIndex(0);
                    }}
                  >
                    更新范围
                  </button>
                )}
              </div>

              <div className="find-replace-toggles" role="group" aria-label="查找内容类型">
                <label className="find-replace-check">
                  <input
                    type="checkbox"
                    data-testid="target-body"
                    checked={targets.body}
                    onChange={event => {
                      setTargets(prev => ({ ...prev, body: event.target.checked }));
                      setActiveIndex(0);
                    }}
                  />
                  <span>正文</span>
                </label>
                <label className="find-replace-check">
                  <input
                    type="checkbox"
                    data-testid="target-table"
                    checked={targets.table}
                    onChange={event => {
                      setTargets(prev => ({ ...prev, table: event.target.checked }));
                      setActiveIndex(0);
                    }}
                  />
                  <span>表格</span>
                </label>
                <label className="find-replace-check">
                  <input
                    type="checkbox"
                    data-testid="target-notes"
                    checked={targets.notes}
                    onChange={event => {
                      setTargets(prev => ({ ...prev, notes: event.target.checked }));
                      setActiveIndex(0);
                    }}
                  />
                  <span>备注</span>
                </label>
                <label className="find-replace-check">
                  <input
                    type="checkbox"
                    data-testid="toggle-match-case"
                    checked={matchCase}
                    onChange={event => {
                      setMatchCase(event.target.checked);
                      setActiveIndex(0);
                    }}
                  />
                  <span>区分大小写</span>
                </label>
              </div>
            </>
          )}

          {mode === 'replace' && (
            <div className="find-replace-actions">
              <button
                type="button"
                className="find-replace-btn"
                data-testid="replace-one-btn"
                disabled={
                  readOnly ||
                  busy ||
                  !query ||
                  matches.length === 0 ||
                  Boolean(activeMatch?.locked && searchResult.replaceableMatches === 0)
                }
                onClick={() => void handleSingleReplace()}
              >
                替换
              </button>
              <button
                type="button"
                className="find-replace-btn primary"
                data-testid="replace-all-btn"
                disabled={readOnly || busy || !query || searchResult.replaceableMatches === 0}
                onClick={() => void handleReplaceAll()}
              >
                {busy
                  ? '正在替换…'
                  : `全部替换${
                      searchResult.replaceableMatches > 0
                        ? ` (${searchResult.replaceableMatches})`
                        : ''
                    }`}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="find-replace-controls">
          {!collapsed && (
            <div className="find-replace-scope-row">
              <div className="find-replace-segmented" role="group" aria-label="字体替换范围">
                <button
                  type="button"
                  data-testid="font-scope-deck"
                  aria-pressed={fontScope === 'deck'}
                  className={fontScope === 'deck' ? 'active' : ''}
                  onClick={() => setActiveScope('deck')}
                >
                  全稿 ({deck.slides.length})
                </button>
                <button
                  type="button"
                  data-testid="font-scope-current"
                  aria-pressed={fontScope === 'current'}
                  className={fontScope === 'current' ? 'active' : ''}
                  onClick={() => setActiveScope('current')}
                >
                  当前页 (第{pinnedCurrentNumber}页)
                </button>
                <button
                  type="button"
                  data-testid="font-scope-selected"
                  aria-pressed={fontScope === 'selected'}
                  className={fontScope === 'selected' ? 'active' : ''}
                  onClick={() => setActiveScope('selected')}
                >
                  选定多页 ({pinnedSelectedSlides.length})
                </button>
              </div>
              {canResyncScope && (
                <button
                  type="button"
                  className="find-replace-resync-btn"
                  onClick={() => {
                    locatedByDialogSlideRef.current = null;
                    setScopeAnchor(createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds));
                  }}
                >
                  更新范围
                </button>
              )}
            </div>
          )}

          {!collapsed && fontUsages.length > 0 && (
            <div className="find-replace-field">
              <span className="find-replace-field-label">
                当前使用字体（共 {fontUsages.length} 种）
              </span>
              <div className="find-replace-font-presets">
                {fontUsages.map(item => (
                  <button
                    key={item.fontFamily}
                    type="button"
                    className={`find-replace-chip ${
                      item.fontFamily === effectiveFromFont ? 'active' : ''
                    }`}
                    title={`${item.fontFamily}：${item.totalOccurrences} 处（涉及 ${item.slideCount} 页）`}
                    onClick={() => {
                      setSelectedFromFont(item.fontFamily);
                      setBanner(null);
                    }}
                  >
                    <span>{item.fontFamily}</span>
                    <small>{item.totalOccurrences}处</small>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="find-replace-field">
            <label className="find-replace-field-label" htmlFor="find-replace-font-from">
              原字体
            </label>
            <select
              id="find-replace-font-from"
              className="find-replace-select"
              data-testid="font-from-select"
              aria-label="原字体"
              disabled={busy || fontUsages.length === 0}
              value={effectiveFromFont}
              onChange={event => {
                setSelectedFromFont(event.target.value);
                setBanner(null);
              }}
            >
              {fontUsages.length === 0 ? (
                <option value="">当前范围内无文字或图表对象</option>
              ) : (
                fontUsages.map(item => (
                  <option key={item.fontFamily} value={item.fontFamily}>
                    {item.fontFamily}（{item.editableObjects} 个可改对象
                    {item.lockedObjects > 0 ? `，${item.lockedObjects} 个锁定` : ''}）
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="find-replace-field">
            <label className="find-replace-field-label" htmlFor="find-replace-font-to">
              替换为字体
            </label>
            <div className="find-replace-input-wrap">
              <Type size={13} />
              <input
                id="find-replace-font-to"
                ref={fontTargetInputRef}
                type="text"
                list={fontListId}
                className="find-replace-input no-count"
                data-testid="font-to-input"
                aria-label="替换为字体"
                placeholder="选择或输入目标字体名称"
                maxLength={100}
                disabled={readOnly || busy}
                value={targetFont}
                onChange={event => {
                  setTargetFontTouched(true);
                  setTargetFont(event.target.value);
                  setBanner(null);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleFontReplace();
                  }
                }}
              />
              <datalist id={fontListId}>
                {candidateFontNames.map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
            {!collapsed && (
              <div className="find-replace-font-presets">
                {BUILTIN_FONT_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`find-replace-chip ${targetFont.trim() === opt.value ? 'active' : ''}`}
                    disabled={readOnly || busy}
                    onClick={() => {
                      setTargetFontTouched(true);
                      setTargetFont(opt.value);
                      setBanner(null);
                    }}
                  >
                    <span>{opt.value === 'Noto Sans CJK SC' ? 'Noto 简体中文' : opt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="find-replace-actions">
            <button
              type="button"
              className="find-replace-btn primary"
              data-testid="font-replace-btn"
              disabled={
                readOnly ||
                busy ||
                !effectiveFromFont ||
                !targetFont.trim() ||
                effectiveFromFont.trim() === targetFont.trim() ||
                !fontPlanPreview ||
                fontPlanPreview.ops.length === 0
              }
              onClick={() => void handleFontReplace()}
            >
              {busy
                ? '正在替换…'
                : fontScope === 'deck'
                  ? `替换全稿字体${
                      fontPlanPreview && fontPlanPreview.replacedObjectsCount > 0
                        ? ` (${fontPlanPreview.replacedObjectsCount})`
                        : ''
                    }`
                  : `替换所选范围字体${
                      fontPlanPreview && fontPlanPreview.replacedObjectsCount > 0
                        ? ` (${fontPlanPreview.replacedObjectsCount})`
                        : ''
                    }`}
            </button>
          </div>
        </div>
      )}

      {banner && (
        <div
          className={`find-replace-banner ${banner.kind === 'error' ? 'error' : ''}`}
          role={banner.kind === 'error' ? 'alert' : 'status'}
          data-testid="find-replace-banner"
        >
          {banner.text}
        </div>
      )}

      {!collapsed && mode !== 'font' && (
        <>
          {query.length > 0 && (
            <div className="find-replace-status" data-testid="find-summary-stats">
              {noTargetsChecked
                ? '请至少勾选“正文”“表格”或“备注”中的一项。'
                : matches.length === 0
                  ? '未找到匹配内容。'
                  : `共 ${searchResult.totalMatches} 处匹配（涉及 ${searchResult.slideMatchCount} 页 · 正文 ${searchResult.byKind.body} · 表格 ${searchResult.byKind.table} · 备注 ${searchResult.byKind.notes}${
                      searchResult.lockedMatches > 0
                        ? ` · ${searchResult.lockedMatches} 处已锁定将跳过替换`
                        : ''
                    }）`}
            </div>
          )}

          {query.length > 0 && matches.length > 0 && (
            <ul
              ref={resultsListRef}
              className="find-replace-results"
              data-testid="find-results-list"
              aria-label="查找结果列表"
            >
              {matches.map((match, idx) => {
                const isActive = idx === clampedIndex;
                const targetTitle =
                  match.kind === 'notes'
                    ? '演讲者备注'
                    : match.kind === 'table'
                      ? `表格 · ${match.objectName ?? '表格'} (${match.cellLabel})`
                      : `正文 · ${match.objectName ?? '文本框'}`;
                return (
                  <li key={match.id}>
                    <button
                      type="button"
                      data-testid="find-result-item"
                      aria-current={isActive ? 'true' : undefined}
                      className={`find-replace-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        setActiveIndex(idx);
                        setBanner(null);
                        locateMatch(match);
                      }}
                    >
                      <span className="find-replace-item-meta">
                        <span className="find-replace-page-tag">第 {match.slideIndex + 1} 页</span>
                        <span className="find-replace-target-name">{targetTitle}</span>
                        {match.locked && (
                          <span className="find-replace-lock-tag">
                            <Lock size={9} style={{ verticalAlign: 'middle', marginRight: 2 }} />
                            已锁定
                          </span>
                        )}
                      </span>
                      <span className="find-replace-snippet">
                        <span>{match.previewBefore}</span>
                        <mark>{match.previewMatch}</mark>
                        <span>{match.previewAfter}</span>
                        {mode === 'replace' && !match.locked && isActive && (
                          <span className="find-replace-arrow-preview">
                            → {replacement ? `「${replacement}」` : '（删除）'}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {query.length === 0 && (
            <div className="find-replace-empty">
              输入关键词即可定位正文、表格单元格与演讲者备注。
            </div>
          )}
        </>
      )}

      {!collapsed && mode === 'font' && (
        <>
          <div className="find-replace-status" data-testid="font-summary-stats">
            {!activeFontSummary
              ? '当前范围内没有使用字体的对象。'
              : effectiveFromFont.trim() === targetFont.trim()
                ? `「${effectiveFromFont}」共用于 ${activeFontSummary.editableObjects} 个可编辑对象（涉及 ${activeFontSummary.slideCount} 页），请选择不同的目标字体。`
                : fontPlanPreview?.error
                  ? fontPlanPreview.error
                  : `预计更新 ${fontPlanPreview?.replacedObjectsCount ?? 0} 个对象（共 ${
                      fontPlanPreview?.replacedOccurrencesCount ?? 0
                    } 处字体，涉及 ${fontPlanPreview?.affectedSlidesCount ?? 0} 页）${
                      (fontPlanPreview?.skippedLockedCount ?? 0) > 0
                        ? `，跳过 ${fontPlanPreview!.skippedLockedCount} 个已锁定对象`
                        : ''
                    }。`}
          </div>

          {activeFontSummary && activeFontSummary.locations.length > 0 && (
            <ul
              className="find-replace-results"
              data-testid="font-results-list"
              aria-label="字体分布预览"
            >
              {activeFontSummary.locations.map(loc => (
                <li key={`${loc.slideId}:${loc.objectId}`}>
                  <button
                    type="button"
                    data-testid="font-result-item"
                    className="find-replace-item"
                    onClick={() => {
                      locatedByDialogSlideRef.current = loc.slideId;
                      onLocate(loc.slideId, [loc.objectId]);
                    }}
                  >
                    <span className="find-replace-item-meta">
                      <span className="find-replace-page-tag">第 {loc.slideIndex + 1} 页</span>
                      <span className="find-replace-target-name">
                        {OBJECT_TYPE_LABELS[loc.objectType] ?? '对象'} · {loc.objectName}
                      </span>
                      {loc.locked ? (
                        <span className="find-replace-lock-tag">已锁定 · 跳过</span>
                      ) : (
                        <span>{loc.occurrences} 处</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
}
