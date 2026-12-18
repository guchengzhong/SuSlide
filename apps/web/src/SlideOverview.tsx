import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Files,
  LayoutGrid,
  Lock,
  MessageSquare,
  Minus,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Deck } from '@suslide/document';
import { SlideThumbnailPreview } from './Canvas.tsx';
import type { ThumbnailFocusRequest } from './SlideThumbnailList.tsx';
import { computeAutoScrollDelta, reorderSlidesToSlot } from './slideSelection.ts';

const OVERVIEW_CARD_MIN = 148;
const OVERVIEW_CARD_MAX = 360;
const OVERVIEW_CARD_DEFAULT = 224;
const OVERVIEW_PREVIEW_BASE_W = 288;
const OVERVIEW_GRID_GAP = 16;
const OVERVIEW_CARD_CHROME_W = 20;
const OVERVIEW_ZOOM_STORAGE_KEY = 'suslide.overviewCardWidth.v16';
const DRAG_THRESHOLD_PX = 6;

type Props = {
  deck: Deck;
  selectedId?: string;
  selectedSlideIds: readonly string[];
  readOnly: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canDeleteSelection: boolean;
  variant: string;
  activeIds: Set<string>;
  comments: Record<string, { open: number }>;
  focusRequest?: ThumbnailFocusRequest | null;
  onSelect: (id: string, modifiers?: { toggle: boolean; range: boolean }) => void;
  onCollapseSelection: () => void;
  onLocateSlide: (id: string) => void;
  onCloseOverview: () => void;
  onAddSlide: () => void;
  onDuplicateSlides: () => void;
  onMoveSlides: (direction: -1 | 1) => void;
  onDeleteSlides: () => void;
  onDragPrepare: (id: string) => string[];
  onReorderDrop: (draggedIds: string[], beforeSlideId: string | null, fallbackIndex: number) => void;
  onMenu: (id: string, point: { x: number; y: number }) => void;
  onGridColumnsChange?: (columns: number) => void;
};

type GridDropVisual = {
  draggedIds: string[];
  x: number;
  y: number;
  height: number;
  noop: boolean;
  clientX: number;
  clientY: number;
};

type GridDragGesture = {
  pointerId: number;
  originSlideId: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  draggedIds: string[];
  slot: number;
  beforeSlideId: string | null;
  cleanup: () => void;
};

function readStoredOverviewCardWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(OVERVIEW_ZOOM_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= OVERVIEW_CARD_MIN && raw <= OVERVIEW_CARD_MAX) {
      return Math.round(raw);
    }
  } catch {
    // Ignore storage errors
  }
  return OVERVIEW_CARD_DEFAULT;
}

function clampOverviewCardWidth(width: number): number {
  return Math.max(OVERVIEW_CARD_MIN, Math.min(OVERVIEW_CARD_MAX, Math.round(width)));
}

function getOverviewButtons(gridRoot: HTMLElement | null): HTMLButtonElement[] {
  if (!gridRoot) return [];
  return Array.from(gridRoot.querySelectorAll<HTMLButtonElement>('.overview-slide-card[data-slide-id]'));
}

function scrollOverviewCardIntoView(scrollRoot: HTMLElement, button: HTMLElement) {
  const rootRect = scrollRoot.getBoundingClientRect();
  const btnRect = button.getBoundingClientRect();
  if (rootRect.height > 0 && btnRect.height > 0) {
    if (btnRect.top < rootRect.top + 12) {
      scrollRoot.scrollTop -= rootRect.top + 12 - btnRect.top;
    } else if (btnRect.bottom > rootRect.bottom - 12) {
      scrollRoot.scrollTop += btnRect.bottom - (rootRect.bottom - 12);
    }
  } else {
    button.scrollIntoView?.({ block: 'nearest' });
  }
}

function computeGridDropTarget(
  gridRoot: HTMLElement,
  slideIds: readonly string[],
  draggedIds: readonly string[],
  clientX: number,
  clientY: number,
): {
  slot: number;
  beforeSlideId: string | null;
  x: number;
  y: number;
  height: number;
  noop: boolean;
} {
  const buttons = getOverviewButtons(gridRoot);
  if (!buttons.length || !slideIds.length) {
    return { slot: 0, beforeSlideId: null, x: 0, y: 0, height: 100, noop: true };
  }

  type CardMetric = {
    index: number;
    el: HTMLButtonElement;
    rect: DOMRect;
  };
  type CardRow = {
    top: number;
    bottom: number;
    items: CardMetric[];
  };

  const rows: CardRow[] = [];
  for (let i = 0; i < buttons.length; i++) {
    const el = buttons[i];
    const rect = el.getBoundingClientRect();
    const lastRow = rows[rows.length - 1];
    if (!lastRow || Math.abs(rect.top - lastRow.top) > Math.max(24, rect.height * 0.45)) {
      rows.push({
        top: rect.top,
        bottom: rect.bottom,
        items: [{ index: i, el, rect }],
      });
    } else {
      lastRow.top = Math.min(lastRow.top, rect.top);
      lastRow.bottom = Math.max(lastRow.bottom, rect.bottom);
      lastRow.items.push({ index: i, el, rect });
    }
  }

  let targetRow = rows[0];
  if (clientY <= rows[0].top) {
    targetRow = rows[0];
  } else if (clientY >= rows[rows.length - 1].bottom) {
    targetRow = rows[rows.length - 1];
  } else {
    let bestDist = Number.POSITIVE_INFINITY;
    for (const row of rows) {
      const center = (row.top + row.bottom) / 2;
      const dist =
        clientY >= row.top && clientY <= row.bottom ? 0 : Math.abs(clientY - center);
      if (dist < bestDist) {
        bestDist = dist;
        targetRow = row;
      }
    }
  }

  let slot = targetRow.items[targetRow.items.length - 1].index + 1;
  let withinRowIdx = targetRow.items.length;
  for (let k = 0; k < targetRow.items.length; k++) {
    const item = targetRow.items[k];
    if (clientX < item.rect.left + item.rect.width / 2) {
      slot = item.index;
      withinRowIdx = k;
      break;
    }
  }
  slot = Math.max(0, Math.min(slideIds.length, slot));

  let x: number;
  let y: number;
  let height: number;
  if (withinRowIdx === 0) {
    const first = targetRow.items[0].el;
    x = Math.max(0, first.offsetLeft - 8);
    y = first.offsetTop + 4;
    height = Math.max(32, first.offsetHeight - 8);
  } else if (withinRowIdx >= targetRow.items.length) {
    const last = targetRow.items[targetRow.items.length - 1].el;
    x = last.offsetLeft + last.offsetWidth + 6;
    y = last.offsetTop + 4;
    height = Math.max(32, last.offsetHeight - 8);
  } else {
    const prev = targetRow.items[withinRowIdx - 1].el;
    const curr = targetRow.items[withinRowIdx].el;
    x = Math.round((prev.offsetLeft + prev.offsetWidth + curr.offsetLeft) / 2) - 1;
    y = curr.offsetTop + 4;
    height = Math.max(32, curr.offsetHeight - 8);
  }

  const draggedSet = new Set(draggedIds);
  const beforeSlideId = slideIds.slice(slot).find(id => !draggedSet.has(id)) ?? null;
  const { changed } = reorderSlidesToSlot(slideIds, draggedIds, slot);

  return {
    slot,
    beforeSlideId,
    x,
    y,
    height,
    noop: !changed,
  };
}

export function SlideOverview({
  deck,
  selectedId,
  selectedSlideIds,
  readOnly,
  canMoveUp,
  canMoveDown,
  canDeleteSelection,
  variant,
  activeIds,
  comments,
  focusRequest = null,
  onSelect,
  onCollapseSelection,
  onLocateSlide,
  onCloseOverview,
  onAddSlide,
  onDuplicateSlides,
  onMoveSlides,
  onDeleteSlides,
  onDragPrepare,
  onReorderDrop,
  onMenu,
  onGridColumnsChange,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const lastFocusedNonce = useRef(0);
  const didInitialFocusRef = useRef(false);
  const suppressClickUntilRef = useRef(0);
  const gestureRef = useRef<GridDragGesture | null>(null);

  const [cardMinWidth, setCardMinWidth] = useState(readStoredOverviewCardWidth);
  const [gridWidth, setGridWidth] = useState(0);
  const [visible, setVisible] = useState(() => new Set<string>());
  const [dragVisual, setDragVisual] = useState<GridDropVisual | null>(null);

  const slideIds = useMemo(() => deck.slides.map(s => s.id), [deck.slides]);
  const slideOrderKey = slideIds.join(',');
  const selectedSet = useMemo(() => new Set(selectedSlideIds), [selectedSlideIds]);
  const isMulti = selectedSet.size > 1;
  const draggingSet = useMemo(() => new Set(dragVisual?.draggedIds ?? []), [dragVisual]);

  const latestRef = useRef({
    readOnly,
    slideIds,
    onDragPrepare,
    onReorderDrop,
  });
  latestRef.current = {
    readOnly,
    slideIds,
    onDragPrepare,
    onReorderDrop,
  };

  function updateCardWidth(next: number) {
    const clamped = clampOverviewCardWidth(next);
    setCardMinWidth(clamped);
    try {
      window.localStorage.setItem(OVERVIEW_ZOOM_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }

  useEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const measure = () => {
      setGridWidth(gridEl.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(gridEl);
    return () => observer.disconnect();
  }, []);

  const gridMetrics = useMemo(() => {
    const usable = gridWidth > 0 ? gridWidth : 960;
    const cols = Math.max(
      1,
      Math.floor((usable + OVERVIEW_GRID_GAP) / (cardMinWidth + OVERVIEW_GRID_GAP)),
    );
    const trackWidth = Math.min(usable, cardMinWidth);
    const stageWidth = Math.max(112, Math.floor(trackWidth - OVERVIEW_CARD_CHROME_W));
    const stageHeight = Math.round((stageWidth * 9) / 16);
    const scale = Number((stageWidth / OVERVIEW_PREVIEW_BASE_W).toFixed(4));
    return { cols, stageWidth, stageHeight, scale };
  }, [gridWidth, cardMinWidth]);

  useEffect(() => {
    onGridColumnsChange?.(gridMetrics.cols);
  }, [gridMetrics.cols, onGridColumnsChange]);

  useEffect(() => {
    if (readOnly && gestureRef.current) {
      gestureRef.current.cleanup();
    }
  }, [readOnly]);

  useEffect(() => {
    return () => {
      gestureRef.current?.cleanup();
    };
  }, []);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    const gridEl = gridRef.current;
    if (!scrollEl || !gridEl) return;
    const observer = new IntersectionObserver(
      entries => {
        setVisible(prev => {
          const next = new Set(prev);
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset?.slideId;
            if (!id) continue;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { root: scrollEl, rootMargin: '280px 0px' },
    );
    for (const btn of getOverviewButtons(gridEl)) observer.observe(btn);
    return () => observer.disconnect();
  }, [deck.slides]);

  // Focus active slide card when overview opens so keyboard navigation works immediately
  useLayoutEffect(() => {
    if (didInitialFocusRef.current) return;
    const scrollEl = scrollRef.current;
    const gridEl = gridRef.current;
    if (!scrollEl || !gridEl || !selectedId) return;
    const targetBtn = getOverviewButtons(gridEl).find(b => b.dataset.slideId === selectedId);
    if (!targetBtn) return;
    didInitialFocusRef.current = true;
    scrollOverviewCardIntoView(scrollEl, targetBtn);
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
        active.isContentEditable ||
        Boolean(active.closest('[contenteditable="true"],dialog,[role="dialog"],[role="menu"]')))
    ) {
      return;
    }
    targetBtn.focus({ preventScroll: true });
  }, [selectedId]);

  useLayoutEffect(() => {
    if (!focusRequest || focusRequest.nonce === 0) {
      lastFocusedNonce.current = 0;
      return;
    }
    if (focusRequest.nonce === lastFocusedNonce.current) return;
    const scrollEl = scrollRef.current;
    const gridEl = gridRef.current;
    if (!scrollEl || !gridEl) return;
    const targetBtn = getOverviewButtons(gridEl).find(
      b => b.dataset.slideId === focusRequest.slideId,
    );
    if (!targetBtn) return;
    lastFocusedNonce.current = focusRequest.nonce;
    scrollOverviewCardIntoView(scrollEl, targetBtn);
    if (focusRequest.surface === 'sidebar') return;
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
        active.isContentEditable ||
        Boolean(active.closest('[contenteditable="true"],dialog,[role="dialog"],[role="menu"]')))
    ) {
      return;
    }
    targetBtn.focus({ preventScroll: true });
  }, [focusRequest, slideOrderKey]);

  function startPointerGesture(event: ReactPointerEvent<HTMLButtonElement>, originSlideId: string) {
    if (
      event.button !== 0 ||
      readOnly ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      slideIds.length < 2
    ) {
      return;
    }

    gestureRef.current?.cleanup();

    let rafId = 0;
    const updateDropPreview = (g: GridDragGesture) => {
      const gridEl = gridRef.current;
      if (!gridEl || !g.active) return;
      const target = computeGridDropTarget(
        gridEl,
        latestRef.current.slideIds,
        g.draggedIds,
        g.lastX,
        g.lastY,
      );
      g.slot = target.slot;
      g.beforeSlideId = target.beforeSlideId;
      setDragVisual({
        draggedIds: g.draggedIds,
        x: target.x,
        y: target.y,
        height: target.height,
        noop: target.noop,
        clientX: g.lastX,
        clientY: g.lastY,
      });
    };

    const autoScrollLoop = () => {
      const g = gestureRef.current;
      const scrollEl = scrollRef.current;
      if (!g || !g.active || !scrollEl) return;
      const rect = scrollEl.getBoundingClientRect();
      const delta = computeAutoScrollDelta(g.lastY, rect.top, rect.bottom, 52, 16);
      if (delta !== 0) {
        const prev = scrollEl.scrollTop;
        scrollEl.scrollTop += delta;
        if (scrollEl.scrollTop !== prev) {
          updateDropPreview(g);
        }
      }
      rafId = window.requestAnimationFrame(autoScrollLoop);
    };

    const cleanup = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onPointerCancel);
      if (gestureRef.current === gesture) {
        gestureRef.current = null;
      }
      setDragVisual(null);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== gesture.pointerId) return;
      gesture.lastX = ev.clientX;
      gesture.lastY = ev.clientY;

      if (!gesture.active) {
        if (Math.hypot(ev.clientX - gesture.startX, ev.clientY - gesture.startY) < DRAG_THRESHOLD_PX) {
          return;
        }
        if (latestRef.current.readOnly || latestRef.current.slideIds.length < 2) {
          cleanup();
          return;
        }
        gesture.active = true;
        const prepared = latestRef.current.onDragPrepare(gesture.originSlideId);
        gesture.draggedIds = prepared.length > 0 ? prepared : [gesture.originSlideId];
        rafId = window.requestAnimationFrame(autoScrollLoop);
      }

      ev.preventDefault();
      updateDropPreview(gesture);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.pointerId !== gesture.pointerId) return;
      if (!gesture.active) {
        cleanup();
        return;
      }
      gesture.lastX = ev.clientX;
      gesture.lastY = ev.clientY;
      const gridEl = gridRef.current;
      if (gridEl) {
        const finalTarget = computeGridDropTarget(
          gridEl,
          latestRef.current.slideIds,
          gesture.draggedIds,
          ev.clientX,
          ev.clientY,
        );
        gesture.slot = finalTarget.slot;
        gesture.beforeSlideId = finalTarget.beforeSlideId;
      }
      const dragged = [...gesture.draggedIds];
      const beforeId = gesture.beforeSlideId;
      const fallbackSlot = gesture.slot;
      const canCommit = !latestRef.current.readOnly;
      suppressClickUntilRef.current = Date.now() + 100;
      cleanup();
      if (canCommit) {
        latestRef.current.onReorderDrop(dragged, beforeId, fallbackSlot);
      }
    };

    const onPointerCancel = () => {
      if (gesture.active) {
        suppressClickUntilRef.current = Date.now() + 100;
      }
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && gesture.active) {
        ev.preventDefault();
        ev.stopPropagation();
        suppressClickUntilRef.current = Date.now() + 100;
        cleanup();
      }
    };

    const gesture: GridDragGesture = {
      pointerId: event.pointerId,
      originSlideId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
      draggedIds: [],
      slot: 0,
      beforeSlideId: null,
      cleanup,
    };

    gestureRef.current = gesture;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onPointerCancel);
  }

  const zoomPercent = Math.round((cardMinWidth / OVERVIEW_CARD_DEFAULT) * 100);
  const gridStyle = {
    '--overview-card-w': `${cardMinWidth}px`,
    '--overview-stage-w': `${gridMetrics.stageWidth}px`,
    '--overview-stage-h': `${gridMetrics.stageHeight}px`,
    '--overview-thumb-scale': String(gridMetrics.scale),
  } as CSSProperties;

  return (
    <section
      className="slide-overview"
      data-testid="slide-overview"
      aria-label="幻灯片浏览视图"
    >
      <header className="slide-overview-header">
        <div className="slide-overview-title-group">
          <span className="slide-overview-title">
            <LayoutGrid size={15} />
            <span>幻灯片浏览</span>
          </span>
          <span className="slide-overview-meta">共 {deck.slides.length} 页 · 双击进入编辑</span>
          {isMulti && (
            <span className="slide-overview-selection-chip" data-testid="overview-selection-count">
              已选 {selectedSet.size} 页
            </span>
          )}
        </div>

        <div className="slide-overview-toolbar">
          <div className="slide-overview-actions">
            <button
              type="button"
              className="slide-overview-btn"
              disabled={readOnly || deck.slides.length >= 100}
              onClick={onAddSlide}
              title="在所选页后新建空白页 (Enter / Ctrl+M)"
            >
              <Plus size={14} />
              <span>新建页</span>
            </button>
            <button
              type="button"
              className="slide-overview-btn"
              disabled={readOnly || deck.slides.length + selectedSet.size > 100}
              onClick={onDuplicateSlides}
              title="复制所选页 (Ctrl+D)"
            >
              <Files size={14} />
              <span>{isMulti ? `复制 (${selectedSet.size})` : '复制'}</span>
            </button>
            <button
              type="button"
              className="slide-overview-btn"
              disabled={readOnly || !canMoveUp}
              onClick={() => onMoveSlides(-1)}
              title="前移所选页 (Ctrl+↑)"
            >
              <ArrowUp size={14} />
              <span>前移</span>
            </button>
            <button
              type="button"
              className="slide-overview-btn"
              disabled={readOnly || !canMoveDown}
              onClick={() => onMoveSlides(1)}
              title="后移所选页 (Ctrl+↓)"
            >
              <ArrowDown size={14} />
              <span>后移</span>
            </button>
            <button
              type="button"
              className="slide-overview-btn is-danger"
              disabled={readOnly || !canDeleteSelection}
              onClick={onDeleteSlides}
              title="删除所选页 (Delete)"
            >
              <Trash2 size={14} />
              <span>{isMulti ? `删除 (${selectedSet.size})` : '删除'}</span>
            </button>
          </div>

          <span className="slide-overview-divider" aria-hidden="true" />

          <div className="slide-overview-zoom" aria-label="浏览缩略图缩放">
            <button
              type="button"
              disabled={cardMinWidth <= OVERVIEW_CARD_MIN}
              onClick={() => updateCardWidth(cardMinWidth - 24)}
              aria-label="缩小缩略图"
              title="缩小缩略图"
            >
              <Minus size={13} />
            </button>
            <input
              type="range"
              min={OVERVIEW_CARD_MIN}
              max={OVERVIEW_CARD_MAX}
              step={8}
              value={cardMinWidth}
              onChange={event => updateCardWidth(Number(event.target.value))}
              aria-label="浏览缩放滑块"
              data-testid="overview-zoom-slider"
            />
            <button
              type="button"
              disabled={cardMinWidth >= OVERVIEW_CARD_MAX}
              onClick={() => updateCardWidth(cardMinWidth + 24)}
              aria-label="放大缩略图"
              title="放大缩略图"
            >
              <Plus size={13} />
            </button>
            <span
              className="slide-overview-zoom-label"
              onDoubleClick={() => updateCardWidth(OVERVIEW_CARD_DEFAULT)}
              title="双击恢复默认大小"
            >
              {zoomPercent}%
            </span>
          </div>

          <button
            type="button"
            className="slide-overview-btn is-primary"
            onClick={onCloseOverview}
            data-testid="overview-return-edit"
            title="返回单页编辑 (Esc)"
          >
            <ArrowLeft size={14} />
            <span>返回编辑</span>
          </button>
        </div>
      </header>

      <div
        className="slide-overview-scroll"
        ref={scrollRef}
        onClick={event => {
          if (
            isMulti &&
            (event.target === event.currentTarget || event.target === gridRef.current)
          ) {
            onCollapseSelection();
          }
        }}
        onContextMenu={event => {
          if (
            !selectedId ||
            (event.target !== event.currentTarget && event.target !== gridRef.current)
          ) {
            return;
          }
          event.preventDefault();
          onMenu(selectedId, { x: event.clientX, y: event.clientY });
        }}
      >
        <div className="slide-overview-grid" ref={gridRef} style={gridStyle}>
          {deck.slides.map((page, index) => {
            const active = activeIds.has(page.id);
            const commentCount = comments[page.id]?.open ?? 0;
            const hasLocked = page.elements.some(e => e.locked);
            const isSelected = selectedSet.has(page.id);
            const isPrimary = selectedId === page.id;
            const isDragging = draggingSet.has(page.id);
            return (
              <button
                key={page.id}
                type="button"
                data-slide-id={page.id}
                data-testid={`overview-slide-${page.id}`}
                aria-current={isPrimary ? 'true' : undefined}
                aria-pressed={isSelected}
                aria-haspopup="menu"
                aria-label={`浏览第 ${index + 1} 页 ${page.name}`}
                title="单击选页 · Ctrl/Shift 多选 · 拖动排序 · 双击定位回编辑"
                className={[
                  'slide-thumbnail',
                  'overview-slide-card',
                  isSelected ? 'selected' : '',
                  isSelected && isMulti ? 'multi-selected' : '',
                  isPrimary ? 'is-primary-selected' : '',
                  isDragging ? 'is-dragging' : '',
                  active ? 'agent-active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onPointerDown={event => startPointerGesture(event, page.id)}
                onContextMenu={event => {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.focus({ preventScroll: true });
                  const rect = event.currentTarget.getBoundingClientRect();
                  const keyboard = !event.clientX && !event.clientY;
                  onMenu(
                    page.id,
                    keyboard
                      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
                      : { x: event.clientX, y: event.clientY },
                  );
                }}
                onClick={event => {
                  if (Date.now() < suppressClickUntilRef.current) {
                    suppressClickUntilRef.current = 0;
                    event.preventDefault();
                    return;
                  }
                  onSelect(page.id, {
                    toggle: event.ctrlKey || event.metaKey,
                    range: event.shiftKey,
                  });
                }}
                onDoubleClick={event => {
                  event.preventDefault();
                  onLocateSlide(page.id);
                }}
              >
                <div className="overview-card-stage-wrap">
                  <div className="overview-thumbnail-paper">
                    {(visible.has(page.id) || deck.slides.length <= 24) && (
                      <SlideThumbnailPreview
                        deck={deck}
                        slide={page}
                        width={OVERVIEW_PREVIEW_BASE_W}
                        index={index}
                        variant={variant}
                      />
                    )}
                  </div>
                  {(active || commentCount > 0 || hasLocked) && (
                    <span className="overview-card-badges">
                      {hasLocked && (
                        <span className="overview-card-badge is-locked" title="此页含锁定元素">
                          <Lock size={10} />
                        </span>
                      )}
                      {commentCount > 0 && (
                        <span
                          className="overview-card-badge"
                          title={`${commentCount} 条未解决讨论`}
                        >
                          <MessageSquare size={10} />
                          {commentCount}
                        </span>
                      )}
                      {active && (
                        <span className="overview-card-badge is-agent" title="Agent 正在此页操作">
                          <Sparkles size={10} />
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <div className="overview-card-footer">
                  <span className="overview-card-number">{index + 1}</span>
                  <span className="overview-card-name">{page.name}</span>
                </div>
              </button>
            );
          })}

          {dragVisual && (
            <div
              className={`overview-drop-indicator ${dragVisual.noop ? 'is-noop' : ''}`}
              style={{
                left: `${dragVisual.x}px`,
                top: `${dragVisual.y}px`,
                height: `${dragVisual.height}px`,
              }}
              data-testid="overview-drop-indicator"
              aria-hidden="true"
            />
          )}
        </div>
      </div>

      {dragVisual && dragVisual.draggedIds.length > 1 && (
        <div
          className="slide-drag-ghost-pill"
          style={{ left: `${dragVisual.clientX}px`, top: `${dragVisual.clientY}px` }}
          aria-hidden="true"
        >
          <span>移动幻灯片</span>
          <b>{dragVisual.draggedIds.length}</b>
        </div>
      )}
    </section>
  );
}
