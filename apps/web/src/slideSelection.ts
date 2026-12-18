export type SlideSelectionResult = {
  selectedSlideIds: string[];
  activeSlideId: string;
  anchorSlideId: string;
};

export function sameSlideOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Normalize selected slide IDs strictly into current `allSlideIds` document order.
 * Always contains at least `[fallbackSlideId]` when `allSlideIds` is non-empty.
 */
export function normalizeSelectedSlideIds(
  allSlideIds: readonly string[],
  rawSelectedIds: readonly string[],
  fallbackSlideId: string | null | undefined,
): string[] {
  if (!allSlideIds.length) return [];
  const rawSet = new Set(rawSelectedIds);
  const ordered = allSlideIds.filter(id => rawSet.has(id));
  if (ordered.length > 0) return ordered;
  if (fallbackSlideId && allSlideIds.includes(fallbackSlideId)) return [fallbackSlideId];
  return [allSlideIds[0]];
}

export function applySlideSelectionClick(input: {
  allSlideIds: readonly string[];
  selectedSlideIds: readonly string[];
  activeSlideId: string | null | undefined;
  anchorSlideId: string | null | undefined;
  clickedSlideId: string;
  toggle?: boolean;
  range?: boolean;
}): SlideSelectionResult {
  const { allSlideIds, clickedSlideId } = input;
  const toggle = Boolean(input.toggle);
  const range = Boolean(input.range);

  if (!allSlideIds.includes(clickedSlideId)) {
    const fallback = normalizeSelectedSlideIds(allSlideIds, input.selectedSlideIds, input.activeSlideId);
    const active = fallback[0] ?? clickedSlideId;
    return {
      selectedSlideIds: fallback,
      activeSlideId: active,
      anchorSlideId:
        input.anchorSlideId && allSlideIds.includes(input.anchorSlideId) ? input.anchorSlideId : active,
    };
  }

  const current = normalizeSelectedSlideIds(allSlideIds, input.selectedSlideIds, input.activeSlideId);

  // Shift+Click (or Ctrl/Cmd+Shift+Click): contiguous range from stable anchor
  if (range) {
    const anchor =
      input.anchorSlideId && allSlideIds.includes(input.anchorSlideId)
        ? input.anchorSlideId
        : input.activeSlideId && allSlideIds.includes(input.activeSlideId)
          ? input.activeSlideId
          : clickedSlideId;
    const anchorIndex = allSlideIds.indexOf(anchor);
    const clickIndex = allSlideIds.indexOf(clickedSlideId);
    const start = Math.min(anchorIndex, clickIndex);
    const end = Math.max(anchorIndex, clickIndex);
    const slice = allSlideIds.slice(start, end + 1);
    const combinedSet = toggle ? new Set([...current, ...slice]) : new Set(slice);
    return {
      selectedSlideIds: allSlideIds.filter(id => combinedSet.has(id)),
      activeSlideId: clickedSlideId,
      anchorSlideId: anchor,
    };
  }

  // Ctrl/Cmd+Click: toggle single slide without losing remaining selection
  if (toggle) {
    const currentSet = new Set(current);
    if (!currentSet.has(clickedSlideId)) {
      currentSet.add(clickedSlideId);
      return {
        selectedSlideIds: allSlideIds.filter(id => currentSet.has(id)),
        activeSlideId: clickedSlideId,
        anchorSlideId: clickedSlideId,
      };
    }
    if (current.length <= 1) {
      return {
        selectedSlideIds: [clickedSlideId],
        activeSlideId: clickedSlideId,
        anchorSlideId: clickedSlideId,
      };
    }
    currentSet.delete(clickedSlideId);
    const remaining = allSlideIds.filter(id => currentSet.has(id));
    let nextActive =
      input.activeSlideId && currentSet.has(input.activeSlideId) ? input.activeSlideId : '';
    if (!nextActive) {
      const removedIndex = allSlideIds.indexOf(clickedSlideId);
      const after = allSlideIds.slice(removedIndex + 1).find(id => currentSet.has(id));
      const before = [...allSlideIds.slice(0, removedIndex)].reverse().find(id => currentSet.has(id));
      nextActive = after ?? before ?? remaining[0];
    }
    const nextAnchor =
      input.anchorSlideId && currentSet.has(input.anchorSlideId) ? input.anchorSlideId : nextActive;
    return {
      selectedSlideIds: remaining,
      activeSlideId: nextActive,
      anchorSlideId: nextAnchor,
    };
  }

  // Plain click: restore single-slide selection and update anchor
  return {
    selectedSlideIds: [clickedSlideId],
    activeSlideId: clickedSlideId,
    anchorSlideId: clickedSlideId,
  };
}

/**
 * Right-click or drag-start on a slide: keep existing multi-selection if the target
 * slide is already part of it; otherwise switch selection to `[targetSlideId]`.
 */
export function preserveOrSelectSlide(input: {
  allSlideIds: readonly string[];
  selectedSlideIds: readonly string[];
  activeSlideId: string | null | undefined;
  anchorSlideId: string | null | undefined;
  targetSlideId: string;
}): SlideSelectionResult {
  const current = normalizeSelectedSlideIds(
    input.allSlideIds,
    input.selectedSlideIds,
    input.activeSlideId,
  );
  if (current.includes(input.targetSlideId)) {
    const anchor =
      input.anchorSlideId && current.includes(input.anchorSlideId)
        ? input.anchorSlideId
        : input.targetSlideId;
    return {
      selectedSlideIds: current,
      activeSlideId: input.targetSlideId,
      anchorSlideId: anchor,
    };
  }
  return {
    selectedSlideIds: [input.targetSlideId],
    activeSlideId: input.targetSlideId,
    anchorSlideId: input.targetSlideId,
  };
}

/**
 * Determine which surviving slide becomes active after deleting one or multiple slides.
 * Returns `null` if deleting `deletedIds` would leave 0 slides.
 */
export function resolveSlideAfterBatchDelete(
  allSlideIds: readonly string[],
  deletedIds: readonly string[],
): string | null {
  if (!allSlideIds.length || !deletedIds.length) return null;
  const deletedSet = new Set(deletedIds.filter(id => allSlideIds.includes(id)));
  if (!deletedSet.size || allSlideIds.length - deletedSet.size < 1) return null;
  const firstDeletedIndex = allSlideIds.findIndex(id => deletedSet.has(id));
  for (let i = firstDeletedIndex + 1; i < allSlideIds.length; i++) {
    if (!deletedSet.has(allSlideIds[i])) return allSlideIds[i];
  }
  for (let i = firstDeletedIndex - 1; i >= 0; i--) {
    if (!deletedSet.has(allSlideIds[i])) return allSlideIds[i];
  }
  return null;
}

export function moveSelectedSlidesByStep(
  allSlideIds: readonly string[],
  selectedIds: readonly string[],
  direction: -1 | 1,
): { slideIds: string[]; changed: boolean } {
  const result = [...allSlideIds];
  if (result.length < 2 || !selectedIds.length) {
    return { slideIds: result, changed: false };
  }
  const selectedSet = new Set(selectedIds);
  if (direction === -1) {
    for (let i = 1; i < result.length; i++) {
      if (selectedSet.has(result[i]) && !selectedSet.has(result[i - 1])) {
        [result[i - 1], result[i]] = [result[i], result[i - 1]];
      }
    }
  } else {
    for (let i = result.length - 2; i >= 0; i--) {
      if (selectedSet.has(result[i]) && !selectedSet.has(result[i + 1])) {
        [result[i], result[i + 1]] = [result[i + 1], result[i]];
      }
    }
  }
  return {
    slideIds: result,
    changed: !sameSlideOrder(allSlideIds, result),
  };
}

export function canMoveSelectedSlides(
  allSlideIds: readonly string[],
  selectedIds: readonly string[],
  direction: -1 | 1,
): boolean {
  return moveSelectedSlidesByStep(allSlideIds, selectedIds, direction).changed;
}

export function reorderSlidesToSlot(
  allSlideIds: readonly string[],
  draggedIds: readonly string[],
  insertIndex: number,
): { slideIds: string[]; changed: boolean } {
  const clamped = Math.max(0, Math.min(allSlideIds.length, insertIndex));
  const draggedSet = new Set(draggedIds.filter(id => allSlideIds.includes(id)));
  if (!draggedSet.size || draggedSet.size >= allSlideIds.length) {
    return { slideIds: [...allSlideIds], changed: false };
  }
  const moving = allSlideIds.filter(id => draggedSet.has(id));
  const before = allSlideIds.slice(0, clamped).filter(id => !draggedSet.has(id));
  const after = allSlideIds.slice(clamped).filter(id => !draggedSet.has(id));
  const next = [...before, ...moving, ...after];
  return {
    slideIds: next,
    changed: !sameSlideOrder(allSlideIds, next),
  };
}

/**
 * Resolve drag drop against the latest deck slide order using a stable `beforeSlideId`
 * target (`null` = append at end). If `beforeSlideId` was concurrently deleted by another
 * user, falls back to `fallbackInsertIndex` clamped to the current deck length.
 */
export function reorderSlidesBeforeTarget(
  latestSlideIds: readonly string[],
  draggedIds: readonly string[],
  beforeSlideId: string | null,
  fallbackInsertIndex?: number,
): { slideIds: string[]; changed: boolean } {
  let slot: number;
  if (beforeSlideId === null) {
    slot = latestSlideIds.length;
  } else {
    const found = latestSlideIds.indexOf(beforeSlideId);
    if (found >= 0) {
      slot = found;
    } else if (typeof fallbackInsertIndex === 'number') {
      slot = Math.max(0, Math.min(latestSlideIds.length, fallbackInsertIndex));
    } else {
      return { slideIds: [...latestSlideIds], changed: false };
    }
  }
  return reorderSlidesToSlot(latestSlideIds, draggedIds, slot);
}

export function computeAutoScrollDelta(
  pointerCoord: number,
  containerStart: number,
  containerEnd: number,
  edgeZone = 48,
  maxSpeed = 16,
): number {
  if (containerEnd - containerStart <= edgeZone * 1.5) return 0;
  if (pointerCoord < containerStart + edgeZone) {
    const ratio = Math.min(1, (containerStart + edgeZone - pointerCoord) / edgeZone);
    return -Math.max(2, Math.round(ratio * maxSpeed));
  }
  if (pointerCoord > containerEnd - edgeZone) {
    const ratio = Math.min(1, (pointerCoord - (containerEnd - edgeZone)) / edgeZone);
    return Math.max(2, Math.round(ratio * maxSpeed));
  }
  return 0;
}
