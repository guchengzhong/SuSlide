import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { MessageSquare, Sparkles } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { SlideThumbnailPreview } from './Canvas.tsx';
import { computeAutoScrollDelta, reorderSlidesToSlot } from './slideSelection.ts';

export type ThumbnailFocusRequest = {
  slideId: string;
  nonce: number;
  surface?: 'sidebar' | 'overview';
};

type Props = {
  deck: Deck | null;
  selectedId?: string;
  selectedSlideIds?: readonly string[];
  allSelected?: boolean;
  readOnly?: boolean;
  variant: string;
  activeIds: Set<string>;
  comments: Record<string, { open: number }>;
  focusRequest?: ThumbnailFocusRequest | null;
  onSelect: (id: string, modifiers?: { toggle: boolean; range: boolean }) => void;
  onDragPrepare?: (id: string) => string[];
  onReorderDrop?: (draggedIds: string[], beforeSlideId: string | null, fallbackIndex: number) => void;
  onMenu: (id: string, point: { x: number; y: number }) => void;
  onPresent: (id: string) => void;
};

type DragVisualState = {
  draggedIds: string[];
  indicatorY: number;
  noop: boolean;
  clientX: number;
  clientY: number;
};

type DragGesture = {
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

const DRAG_THRESHOLD_PX = 6;

function getSlideButtons(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLButtonElement>('.slide-thumbnail[data-slide-id]'));
}

function findSlideButton(root: HTMLElement | null, slideId: string | undefined): HTMLButtonElement | null {
  if (!root || !slideId) return null;
  for (const el of getSlideButtons(root)) {
    if (el.dataset.slideId === slideId) return el;
  }
  return null;
}

function scrollThumbnailIntoList(root: HTMLElement, button: HTMLElement) {
  const rootRect = root.getBoundingClientRect();
  const btnRect = button.getBoundingClientRect();
  if (rootRect.height > 0 && btnRect.height > 0) {
    if (btnRect.top < rootRect.top + 6) {
      root.scrollTop -= rootRect.top + 6 - btnRect.top;
    } else if (btnRect.bottom > rootRect.bottom - 6) {
      root.scrollTop += btnRect.bottom - (rootRect.bottom - 6);
    }
  } else {
    button.scrollIntoView?.({ block: 'nearest' });
  }
}

function computeVerticalDropTarget(
  root: HTMLElement,
  slideIds: readonly string[],
  draggedIds: readonly string[],
  clientY: number,
): { slot: number; beforeSlideId: string | null; indicatorY: number; noop: boolean } {
  const buttons = getSlideButtons(root);
  if (!buttons.length || !slideIds.length) {
    return { slot: 0, beforeSlideId: null, indicatorY: 4, noop: true };
  }
  let slot = buttons.length;
  for (let i = 0; i < buttons.length; i++) {
    const rect = buttons[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      slot = i;
      break;
    }
  }
  slot = Math.max(0, Math.min(slideIds.length, slot));

  let indicatorY: number;
  if (slot <= 0) {
    indicatorY = Math.max(2, buttons[0].offsetTop - 3);
  } else if (slot >= buttons.length) {
    const last = buttons[buttons.length - 1];
    indicatorY = last.offsetTop + last.offsetHeight + 1;
  } else {
    const prev = buttons[slot - 1];
    const curr = buttons[slot];
    indicatorY = Math.round((prev.offsetTop + prev.offsetHeight + curr.offsetTop) / 2);
  }

  const draggedSet = new Set(draggedIds);
  const beforeSlideId = slideIds.slice(slot).find(id => !draggedSet.has(id)) ?? null;
  const { changed } = reorderSlidesToSlot(slideIds, draggedIds, slot);

  return {
    slot,
    beforeSlideId,
    indicatorY,
    noop: !changed,
  };
}

export function SlideThumbnailList({
  deck,
  selectedId,
  selectedSlideIds,
  allSelected = false,
  readOnly = false,
  variant,
  activeIds,
  comments,
  focusRequest = null,
  onSelect,
  onDragPrepare,
  onReorderDrop,
  onMenu,
  onPresent,
}: Props) {
  const list = useRef<HTMLDivElement>(null);
  const lastFocusedNonce = useRef(0);
  const contextTarget = useRef<string | null>(null);
  const suppressClickUntilRef = useRef(0);
  const gestureRef = useRef<DragGesture | null>(null);
  const [visible, setVisible] = useState(() => new Set<string>());
  const [dragVisual, setDragVisual] = useState<DragVisualState | null>(null);

  const slides = deck?.slides;
  const slideIds = useMemo(() => slides?.map(page => page.id) ?? [], [slides]);
  const slideOrderKey = slideIds.join(',');

  const selectedSet = useMemo(() => {
    if (allSelected) return new Set(slideIds);
    if (selectedSlideIds && selectedSlideIds.length > 0) return new Set(selectedSlideIds);
    return selectedId ? new Set([selectedId]) : new Set<string>();
  }, [allSelected, selectedSlideIds, selectedId, slideIds]);
  const isMultiSelected = selectedSet.size > 1;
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
    const root = list.current;
    if (!root || !slides) return;
    const observer = new IntersectionObserver(
      entries => {
        setVisible(previous => {
          const next = new Set(previous);
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset?.slideId;
            if (!id) continue;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { root, rootMargin: '160px 0px' },
    );
    for (const button of getSlideButtons(root)) observer.observe(button);
    return () => observer.disconnect();
  }, [slides]);

  useEffect(() => {
    const root = list.current;
    // A right-click can select a partially visible thumbnail. Scrolling it here
    // would immediately dismiss its newly opened menu.
    const fromMenu = contextTarget.current === selectedId;
    contextTarget.current = null;
    if (fromMenu) return;
    const button = findSlideButton(root, selectedId);
    if (root && button) {
      scrollThumbnailIntoList(root, button);
    }
  }, [selectedId, slideOrderKey]);

  useLayoutEffect(() => {
    if (!focusRequest || focusRequest.nonce === 0) {
      lastFocusedNonce.current = 0;
      return;
    }
    if (focusRequest.nonce === lastFocusedNonce.current) return;
    const root = list.current;
    const button = findSlideButton(root, focusRequest.slideId);
    if (!root || !button) return;
    lastFocusedNonce.current = focusRequest.nonce;
    scrollThumbnailIntoList(root, button);
    if (focusRequest.surface === 'overview') return;
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
        active.isContentEditable ||
        Boolean(active.closest('[contenteditable="true"],dialog,[role="dialog"],[role="menu"]')))
    ) {
      return;
    }
    button.focus({ preventScroll: true });
  }, [focusRequest, slideOrderKey]);

  function startPointerGesture(event: ReactPointerEvent<HTMLButtonElement>, originSlideId: string) {
    if (
      event.button !== 0 ||
      readOnly ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !onReorderDrop ||
      slideIds.length < 2
    ) {
      return;
    }

    gestureRef.current?.cleanup();

    let rafId = 0;
    const updateDropPreview = (g: DragGesture) => {
      const root = list.current;
      if (!root || !g.active) return;
      const target = computeVerticalDropTarget(
        root,
        latestRef.current.slideIds,
        g.draggedIds,
        g.lastY,
      );
      g.slot = target.slot;
      g.beforeSlideId = target.beforeSlideId;
      setDragVisual({
        draggedIds: g.draggedIds,
        indicatorY: target.indicatorY,
        noop: target.noop,
        clientX: g.lastX,
        clientY: g.lastY,
      });
    };

    const autoScrollLoop = () => {
      const g = gestureRef.current;
      const root = list.current;
      if (!g || !g.active || !root) return;
      const rect = root.getBoundingClientRect();
      const delta = computeAutoScrollDelta(g.lastY, rect.top, rect.bottom, 44, 14);
      if (delta !== 0) {
        const prev = root.scrollTop;
        root.scrollTop += delta;
        if (root.scrollTop !== prev) {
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
        const prepared = latestRef.current.onDragPrepare
          ? latestRef.current.onDragPrepare(gesture.originSlideId)
          : [gesture.originSlideId];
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
      const root = list.current;
      if (root) {
        const finalTarget = computeVerticalDropTarget(
          root,
          latestRef.current.slideIds,
          gesture.draggedIds,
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
        latestRef.current.onReorderDrop?.(dragged, beforeId, fallbackSlot);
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

    const gesture: DragGesture = {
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

  return (
    <div
      className="slide-list"
      ref={list}
      onContextMenu={event => {
        if (!selectedId || event.target !== event.currentTarget) return;
        event.preventDefault();
        onMenu(selectedId, { x: event.clientX, y: event.clientY });
      }}
    >
      {deck?.slides.map((page, index) => {
        const active = activeIds.has(page.id);
        const count = comments[page.id]?.open ?? 0;
        const isSelected = selectedSet.has(page.id);
        const isPrimary = selectedId === page.id;
        const isDragging = draggingSet.has(page.id);
        return (
          <button
            key={page.id}
            type="button"
            data-slide-id={page.id}
            aria-current={isPrimary ? 'true' : undefined}
            aria-pressed={isSelected}
            aria-keyshortcuts="Enter Delete Backspace Control+d Meta+d Control+a Meta+a"
            title={
              active
                ? 'Agent 正在此页操作'
                : '单击选页 · Ctrl/Shift 多选 · 拖动排序 · 双击从此页放映'
            }
            className={[
              'slide-thumbnail',
              isSelected ? 'selected' : '',
              isSelected && isMultiSelected ? 'multi-selected' : '',
              isPrimary ? 'is-primary-selected' : '',
              isDragging ? 'is-dragging' : '',
              active ? 'agent-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-haspopup="menu"
            onPointerDown={event => startPointerGesture(event, page.id)}
            onContextMenu={event => {
              event.preventDefault();
              event.stopPropagation();
              contextTarget.current = !isSelected ? page.id : null;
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
            onDoubleClick={() => onPresent(page.id)}
            aria-label={`选择第 ${index + 1} 页`}
          >
            <span className="slide-number">{index + 1}</span>
            {count > 0 && (
              <span className="slide-comment-count" title={`${count} 条未解决讨论`}>
                <MessageSquare size={10} />
                {count}
              </span>
            )}
            {active && (
              <span className="slide-agent-badge" title="Agent 活跃页面">
                <Sparkles size={10} />
              </span>
            )}
            <span className="thumbnail-paper">
              {visible.has(page.id) && (
                <SlideThumbnailPreview
                  deck={deck}
                  slide={page}
                  width={172}
                  index={index}
                  variant={variant}
                />
              )}
            </span>
            <span className="slide-name">{page.name}</span>
          </button>
        );
      })}
      {dragVisual && (
        <div
          className={`slide-drop-indicator ${dragVisual.noop ? 'is-noop' : ''}`}
          style={{ top: `${dragVisual.indicatorY}px` }}
          data-testid="slide-drop-indicator"
          aria-hidden="true"
        />
      )}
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
    </div>
  );
}
