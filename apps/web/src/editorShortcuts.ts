import { expandSelection, hasTextBody, type Element, type Slide } from '@suslide/document';
import {
  canMoveSelectedSlides,
  normalizeSelectedSlideIds,
  resolveSlideAfterBatchDelete,
} from './slideSelection.ts';

export type ShortcutZone =
  | 'blocked'
  | 'presenting'
  | 'textEdit'
  | 'editableInput'
  | 'thumbnails'
  | 'canvas'
  | 'other';

export type LastEditorPointerZone = 'thumbnails' | 'canvas' | 'other';

export type ShortcutKeyInput = {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

export type ShortcutSlideItem = {
  id: string;
  hasLockedElements?: boolean;
};

export type CyclableObjectUnit = {
  unitId: string;
  objectIds: string[];
};

export type ShortcutContextState = {
  zone: ShortcutZone;
  slides: readonly ShortcutSlideItem[];
  selectedSlideId: string | null;
  selectedSlideIds?: readonly string[];
  focusedThumbnailSlideId?: string | null;
  selectedObjectIds: readonly string[];
  singleSelectedEditableText: boolean;
  cyclableUnits: readonly CyclableObjectUnit[];
  canvasCycleArmed: boolean;
  allowCanvasObjectSelection: boolean;
  readOnly: boolean;
  slideMutationBusy?: boolean;
  inPreview?: boolean;
  showingCandidatePreview?: boolean;
  hasOpenMenu?: boolean;
  overviewOpen?: boolean;
  gridColumns?: number;
};

export type BlockedSlideDeleteReason =
  | 'last_slide'
  | 'locked_elements'
  | 'focus_mismatch'
  | 'readonly'
  | 'busy';

export type EditorShortcutCommand =
  | { type: 'save' }
  | { type: 'finishTextEdit'; save: boolean }
  | { type: 'undo'; redo: boolean }
  | { type: 'presentCurrent' }
  | { type: 'exitPresentation' }
  | { type: 'selectSlide'; slideId: string; focusThumbnail: boolean }
  | { type: 'extendSlideSelection'; slideId: string; focusThumbnail: boolean }
  | { type: 'collapseSlideSelection' }
  | { type: 'closeOverview' }
  | { type: 'insertBlankSlide'; focusThumbnail: boolean }
  | { type: 'duplicateSlide'; focusThumbnail: boolean }
  | { type: 'deleteSlide'; slideId: string; nextSlideId: string; focusThumbnail: boolean }
  | { type: 'deleteSlides'; slideIds: string[]; nextSlideId: string; focusThumbnail: boolean }
  | { type: 'blockedSlideDelete'; reason: BlockedSlideDeleteReason }
  | { type: 'reorderSlide'; direction: -1 | 1; slideId: string; focusThumbnail: boolean }
  | { type: 'selectAllSlides' }
  | { type: 'selectAllObjects' }
  | { type: 'groupObjects'; ungroup: boolean }
  | { type: 'duplicateObjects' }
  | { type: 'deleteObjects' }
  | { type: 'nudgeObjects'; dx: number; dy: number }
  | { type: 'startTextEdit' }
  | { type: 'cycleCanvasObject'; objectIds: string[] }
  | { type: 'returnFormal' }
  | { type: 'clearCanvasSelection' }
  | { type: 'noop' };

export type EditorShortcutResolution = {
  preventDefault: boolean;
  stopPropagation?: boolean;
  command: EditorShortcutCommand | null;
};

const PASS_THROUGH: EditorShortcutResolution = {
  preventDefault: false,
  command: null,
};

const CONSUME_NOOP: EditorShortcutResolution = {
  preventDefault: true,
  command: { type: 'noop' },
};

export function isEnterKey(input: Pick<ShortcutKeyInput, 'key' | 'code'>): boolean {
  return input.key === 'Enter' || input.code === 'NumpadEnter';
}

export function isSingleElementEditableText(element: Element | undefined | null, readOnly: boolean): boolean {
  if (!element || readOnly || element.locked || element.hidden) return false;
  return hasTextBody(element.type);
}

export function resolveSlideStepTarget(
  slideIds: readonly string[],
  anchorSlideId: string | null | undefined,
  step: 'prev' | 'next' | 'first' | 'last',
): string | null {
  if (!slideIds.length) return null;
  if (step === 'first') return slideIds[0];
  if (step === 'last') return slideIds[slideIds.length - 1];
  const rawIndex = anchorSlideId ? slideIds.indexOf(anchorSlideId) : -1;
  const index = rawIndex >= 0 ? rawIndex : 0;
  if (step === 'prev') return slideIds[Math.max(0, index - 1)];
  return slideIds[Math.min(slideIds.length - 1, index + 1)];
}

export function resolveSlideGridNavTarget(
  slideIds: readonly string[],
  anchorSlideId: string | null | undefined,
  key: string,
  gridColumns = 1,
): string | null {
  if (!slideIds.length) return null;
  const cols = Math.max(1, Math.floor(gridColumns || 1));
  if (key === 'Home') return slideIds[0];
  if (key === 'End') return slideIds[slideIds.length - 1];
  const rawIndex = anchorSlideId ? slideIds.indexOf(anchorSlideId) : -1;
  const index = rawIndex >= 0 ? rawIndex : 0;
  if (key === 'ArrowLeft' || key === 'PageUp') {
    return slideIds[Math.max(0, index - 1)];
  }
  if (key === 'ArrowRight' || key === 'PageDown') {
    return slideIds[Math.min(slideIds.length - 1, index + 1)];
  }
  if (key === 'ArrowUp') {
    const currentRow = Math.floor(index / cols);
    if (currentRow <= 0) return slideIds[index];
    return slideIds[Math.max(0, index - cols)];
  }
  if (key === 'ArrowDown') {
    const currentRow = Math.floor(index / cols);
    const lastRow = Math.floor((slideIds.length - 1) / cols);
    if (currentRow >= lastRow) return slideIds[index];
    return slideIds[Math.min(slideIds.length - 1, index + cols)];
  }
  return null;
}

export function resolveSlideAfterDelete(
  slideIds: readonly string[],
  deletedSlideId: string | null | undefined,
): string | null {
  if (slideIds.length < 2 || !deletedSlideId) return null;
  const index = slideIds.indexOf(deletedSlideId);
  if (index < 0) return null;
  if (index + 1 < slideIds.length) return slideIds[index + 1];
  return slideIds[index - 1];
}

export function cyclableObjectUnits(slide: Slide | undefined | null): CyclableObjectUnit[] {
  if (!slide || !slide.elements.length) return [];
  const emittedGroups = new Set<string>();
  const units: CyclableObjectUnit[] = [];
  for (const element of slide.elements) {
    if (element.hidden) continue;
    const group = slide.groups?.find(g => g.objectIds.includes(element.id));
    if (group) {
      if (emittedGroups.has(group.id)) continue;
      emittedGroups.add(group.id);
      const members = expandSelection(slide, [group.id]);
      if (members.length > 0) {
        units.push({ unitId: group.id, objectIds: members });
      }
    } else {
      units.push({ unitId: element.id, objectIds: [element.id] });
    }
  }
  return units;
}

export function resolveNextCycledObjectIds(
  units: readonly CyclableObjectUnit[],
  selectedObjectIds: readonly string[],
  reverse: boolean,
): string[] | null {
  if (!units.length) return null;
  const selectedSet = new Set(selectedObjectIds);
  const matchingIndices: number[] = [];
  for (let i = 0; i < units.length; i++) {
    if (units[i].objectIds.some(id => selectedSet.has(id))) {
      matchingIndices.push(i);
    }
  }
  if (!matchingIndices.length) {
    return [...(reverse ? units[units.length - 1].objectIds : units[0].objectIds)];
  }
  const nextIndex = reverse
    ? (matchingIndices[0] - 1 + units.length) % units.length
    : (matchingIndices[matchingIndices.length - 1] + 1) % units.length;
  return [...units[nextIndex].objectIds];
}

export function shouldRestoreThumbnailFocus(input: {
  originWasThumbnail: boolean;
  originWasSidebarSlideAction?: boolean;
  activeIsBody: boolean;
  activeIsSameOrigin: boolean;
  activeInThumbnailList: boolean;
}): boolean {
  if (input.originWasThumbnail) {
    return input.activeIsSameOrigin || input.activeIsBody || input.activeInThumbnailList;
  }
  if (input.originWasSidebarSlideAction) {
    return input.activeIsBody;
  }
  return false;
}

export function classifyDomShortcutZone(options: {
  target: HTMLElement | null;
  presenting: boolean;
  hasBlockingModal: boolean;
  hasOpenModalDialog?: boolean;
  textEdit: boolean;
  lastPointerZone?: LastEditorPointerZone;
  hasDomTextSelection?: boolean;
}): { zone: ShortcutZone; focusedThumbnailSlideId: string | null } {
  const { target } = options;

  if (options.hasBlockingModal || options.hasOpenModalDialog) {
    return { zone: 'blocked', focusedThumbnailSlideId: null };
  }

  if (
    target?.closest(
      'dialog,[role="dialog"],[role="alertdialog"],[role="menu"],.workspace-menu,.pending-popover,.workspace-splitter,[role="separator"]',
    )
  ) {
    return { zone: 'blocked', focusedThumbnailSlideId: null };
  }

  if (options.presenting) {
    return { zone: 'presenting', focusedThumbnailSlideId: null };
  }

  if (options.textEdit) {
    return { zone: 'textEdit', focusedThumbnailSlideId: null };
  }

  if (
    target &&
    (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
      target.isContentEditable ||
      Boolean(target.closest('[contenteditable="true"]')))
  ) {
    return { zone: 'editableInput', focusedThumbnailSlideId: null };
  }

  const thumbBtn = target?.closest<HTMLElement>('.slide-thumbnail[data-slide-id]');
  if (thumbBtn) {
    return {
      zone: 'thumbnails',
      focusedThumbnailSlideId: thumbBtn.dataset.slideId || null,
    };
  }

  if (target?.closest('.slide-overview')) {
    if (
      target.closest(
        '.slide-overview-header,button,a,label,summary,[role="button"],[role="tab"]',
      )
    ) {
      return { zone: 'other', focusedThumbnailSlideId: null };
    }
    return { zone: 'thumbnails', focusedThumbnailSlideId: null };
  }

  if (target?.closest('.canvas-workspace')) {
    if (
      target.closest(
        '.notes-panel,.canvas-top-bar,button,a,label,summary,[role="button"],[role="tab"]',
      )
    ) {
      return { zone: 'other', focusedThumbnailSlideId: null };
    }
    return { zone: 'canvas', focusedThumbnailSlideId: null };
  }

  if (!target || target.tagName === 'BODY' || target.tagName === 'HTML') {
    if ((options.lastPointerZone ?? 'canvas') === 'canvas' && !options.hasDomTextSelection) {
      return { zone: 'canvas', focusedThumbnailSlideId: null };
    }
    return { zone: 'other', focusedThumbnailSlideId: null };
  }

  return { zone: 'other', focusedThumbnailSlideId: null };
}

export function resolveEditorShortcut(
  input: ShortcutKeyInput,
  state: ShortcutContextState,
): EditorShortcutResolution {
  if (input.defaultPrevented || input.isComposing || input.keyCode === 229) {
    return PASS_THROUGH;
  }

  const mod = Boolean(input.ctrlKey || input.metaKey);
  const shift = Boolean(input.shiftKey);
  const alt = Boolean(input.altKey);
  const repeat = Boolean(input.repeat);
  const lowerKey = input.key.toLowerCase();
  const slideIds = state.slides.map(s => s.id);

  // Shift+F5 must NEVER trigger browser hard-reload anywhere in the editor
  if (!mod && !alt && shift && input.key === 'F5') {
    if (
      state.zone === 'blocked' ||
      state.zone === 'presenting' ||
      state.zone === 'textEdit' ||
      state.zone === 'editableInput' ||
      repeat ||
      !slideIds.length ||
      !state.selectedSlideId
    ) {
      return CONSUME_NOOP;
    }
    return {
      preventDefault: true,
      command: { type: 'presentCurrent' },
    };
  }

  if (state.zone === 'blocked') {
    return PASS_THROUGH;
  }

  // Fullscreen Slideshow navigation
  if (state.zone === 'presenting') {
    if (!mod && !alt && input.key === 'Escape') {
      return { preventDefault: true, command: { type: 'exitPresentation' } };
    }
    if (!mod && !alt) {
      let step: 'prev' | 'next' | 'first' | 'last' | null = null;
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(input.key)) step = 'next';
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(input.key)) step = 'prev';
      else if (input.key === 'Home') step = 'first';
      else if (input.key === 'End') step = 'last';
      if (step) {
        const targetId = resolveSlideStepTarget(slideIds, state.selectedSlideId, step);
        if (targetId && targetId !== state.selectedSlideId) {
          return {
            preventDefault: true,
            command: { type: 'selectSlide', slideId: targetId, focusThumbnail: false },
          };
        }
        return CONSUME_NOOP;
      }
    }
    return PASS_THROUGH;
  }

  // Global Ctrl/Cmd+S save across non-modal editor surfaces
  if (mod && !alt && !shift && lowerKey === 's') {
    return repeat ? CONSUME_NOOP : { preventDefault: true, command: { type: 'save' } };
  }

  // Inline canvas rich-text editing: preserve text keys; only handle Ctrl/Cmd+Enter commit
  if (state.zone === 'textEdit') {
    if (mod && !alt && isEnterKey(input)) {
      return repeat
        ? CONSUME_NOOP
        : { preventDefault: true, command: { type: 'finishTextEdit', save: true } };
    }
    return PASS_THROUGH;
  }

  // Native inputs, textareas (Agent chat, speaker notes, comments, fields): do not hijack any other keys
  if (state.zone === 'editableInput') {
    return PASS_THROUGH;
  }

  // Document Undo / Redo outside text inputs
  if (mod && !alt && lowerKey === 'z') {
    return {
      preventDefault: true,
      command: { type: 'undo', redo: shift },
    };
  }
  if (mod && !alt && !shift && lowerKey === 'y') {
    return {
      preventDefault: true,
      command: { type: 'undo', redo: true },
    };
  }

  // 1. Slide Thumbnail & Overview Grid Context
  const effectiveSelectedSlides = normalizeSelectedSlideIds(
    slideIds,
    state.selectedSlideIds && state.selectedSlideIds.length > 0
      ? state.selectedSlideIds
      : state.selectedSlideId
        ? [state.selectedSlideId]
        : [],
    state.selectedSlideId,
  );
  const selectedSlideSet = new Set(effectiveSelectedSlides);
  const hasMultiSlideSelection = effectiveSelectedSlides.length > 1;

  if (state.zone === 'thumbnails') {
    if (mod && !alt && !shift && lowerKey === 'a') {
      return { preventDefault: true, command: { type: 'selectAllSlides' } };
    }
    const focusedId = state.focusedThumbnailSlideId ?? null;
    const selectedId = state.selectedSlideId;
    const focusMatchesSelection = hasMultiSlideSelection
      ? Boolean(focusedId && selectedSlideSet.has(focusedId))
      : Boolean(focusedId && selectedId && focusedId === selectedId);

    // Keep Space for native <button> activation so keyboard users who Tab to another thumbnail can select it
    if (!mod && !alt && !shift && input.key === ' ') {
      return PASS_THROUGH;
    }

    // Delete / Backspace: delete selected slide(s) (strictly require focus in selection to prevent mis-deletion)
    if (!mod && !alt && !shift && (input.key === 'Delete' || input.key === 'Backspace')) {
      if (repeat || state.slideMutationBusy) {
        return { preventDefault: true, command: { type: 'blockedSlideDelete', reason: 'busy' } };
      }
      if (!focusMatchesSelection || !effectiveSelectedSlides.length) {
        return {
          preventDefault: true,
          command: { type: 'blockedSlideDelete', reason: 'focus_mismatch' },
        };
      }
      if (state.readOnly) {
        return {
          preventDefault: true,
          command: { type: 'blockedSlideDelete', reason: 'readonly' },
        };
      }
      if (state.slides.length - effectiveSelectedSlides.length < 1) {
        return {
          preventDefault: true,
          command: { type: 'blockedSlideDelete', reason: 'last_slide' },
        };
      }
      const hasLockedInBatch = state.slides.some(
        s => selectedSlideSet.has(s.id) && s.hasLockedElements,
      );
      if (hasLockedInBatch) {
        return {
          preventDefault: true,
          command: { type: 'blockedSlideDelete', reason: 'locked_elements' },
        };
      }
      const nextSlideId = resolveSlideAfterBatchDelete(slideIds, effectiveSelectedSlides);
      if (!nextSlideId) {
        return {
          preventDefault: true,
          command: { type: 'blockedSlideDelete', reason: 'last_slide' },
        };
      }
      if (effectiveSelectedSlides.length === 1) {
        return {
          preventDefault: true,
          command: {
            type: 'deleteSlide',
            slideId: effectiveSelectedSlides[0],
            nextSlideId,
            focusThumbnail: true,
          },
        };
      }
      return {
        preventDefault: true,
        command: {
          type: 'deleteSlides',
          slideIds: [...effectiveSelectedSlides],
          nextSlideId,
          focusThumbnail: true,
        },
      };
    }

    // Tab can move focus to a different, unselected thumbnail. Let Enter
    // activate that button first instead of inserting after an unrelated page.
    if (!focusMatchesSelection && !mod && !alt && !shift && isEnterKey(input)) {
      return repeat ? CONSUME_NOOP : PASS_THROUGH;
    }

    // Enter (including NumpadEnter) or Ctrl/Cmd+M: insert truly blank slide right after selected slide(s)
    if (
      (!mod && !alt && !shift && isEnterKey(input) && Boolean(focusedId)) ||
      (mod && !alt && !shift && lowerKey === 'm')
    ) {
      if (repeat || state.readOnly || state.slideMutationBusy || !effectiveSelectedSlides.length) {
        return CONSUME_NOOP;
      }
      return {
        preventDefault: true,
        command: { type: 'insertBlankSlide', focusThumbnail: true },
      };
    }

    // Ctrl/Cmd+D: duplicate selected slide(s) right after selection (always prevent browser bookmark dialog)
    if (mod && !alt && !shift && lowerKey === 'd') {
      if (repeat || state.readOnly || state.slideMutationBusy || !focusMatchesSelection) {
        return CONSUME_NOOP;
      }
      return {
        preventDefault: true,
        command: { type: 'duplicateSlide', focusThumbnail: true },
      };
    }

    // Ctrl/Cmd + ArrowUp / ArrowDown: move selected slide(s) up or down by one step
    if (mod && !alt && !shift && (input.key === 'ArrowUp' || input.key === 'ArrowDown')) {
      if (
        repeat ||
        state.readOnly ||
        state.slideMutationBusy ||
        !focusMatchesSelection ||
        !effectiveSelectedSlides.length
      ) {
        return CONSUME_NOOP;
      }
      const direction: -1 | 1 = input.key === 'ArrowUp' ? -1 : 1;
      if (!canMoveSelectedSlides(slideIds, effectiveSelectedSlides, direction)) {
        return CONSUME_NOOP;
      }
      const focusTargetId = focusedId ?? selectedId ?? effectiveSelectedSlides[0];
      return {
        preventDefault: true,
        command: {
          type: 'reorderSlide',
          direction,
          slideId: focusTargetId,
          focusThumbnail: true,
        },
      };
    }

    // Shift + ArrowUp/Down/Left/Right, PageUp/PageDown, Home/End: extend contiguous selection from stable anchor
    if (!mod && !alt && shift) {
      const head = focusedId ?? selectedId;
      const targetId = resolveSlideGridNavTarget(
        slideIds,
        head,
        input.key,
        state.gridColumns ?? 1,
      );
      if (targetId) {
        return {
          preventDefault: true,
          command: { type: 'extendSlideSelection', slideId: targetId, focusThumbnail: true },
        };
      }
    }

    // ArrowUp/Down/Left/Right, PageUp/PageDown, Home/End: browse slides & restore single selection
    if (!mod && !alt && !shift) {
      const anchor = focusedId ?? selectedId;
      const targetId = resolveSlideGridNavTarget(
        slideIds,
        anchor,
        input.key,
        state.gridColumns ?? 1,
      );
      if (targetId) {
        return {
          preventDefault: true,
          command: { type: 'selectSlide', slideId: targetId, focusThumbnail: true },
        };
      }
    }

    // Escape in thumbnail / overview context: exit preview -> close menu -> collapse multi-select -> close overview
    if (!mod && !alt && !shift && input.key === 'Escape') {
      if (state.inPreview || state.showingCandidatePreview) {
        return { preventDefault: true, command: { type: 'returnFormal' } };
      }
      if (state.hasOpenMenu) {
        return { preventDefault: true, command: { type: 'clearCanvasSelection' } };
      }
      if (hasMultiSlideSelection) {
        return { preventDefault: true, command: { type: 'collapseSlideSelection' } };
      }
      if (state.overviewOpen) {
        return { preventDefault: true, command: { type: 'closeOverview' } };
      }
    }

    return PASS_THROUGH;
  }

  // 2. Central Canvas Context
  if (state.zone === 'canvas') {
    const hasSelection = state.selectedObjectIds.length > 0;

    // Ctrl/Cmd+M on canvas: insert truly blank slide after current slide
    if (mod && !alt && !shift && lowerKey === 'm') {
      if (repeat || state.readOnly || state.slideMutationBusy || !state.selectedSlideId) {
        return CONSUME_NOOP;
      }
      return {
        preventDefault: true,
        command: { type: 'insertBlankSlide', focusThumbnail: false },
      };
    }

    // Ctrl/Cmd+A on canvas (or select all slides when overview is open)
    if (mod && !alt && !shift && lowerKey === 'a') {
      if (state.overviewOpen) {
        return { preventDefault: true, command: { type: 'selectAllSlides' } };
      }
      if (!state.allowCanvasObjectSelection) return PASS_THROUGH;
      return { preventDefault: true, command: { type: 'selectAllObjects' } };
    }

    // Ctrl/Cmd+G / Ctrl/Cmd+Shift+G: group / ungroup selected objects
    if (mod && !alt && lowerKey === 'g') {
      if (repeat || state.readOnly || !hasSelection) return CONSUME_NOOP;
      return {
        preventDefault: true,
        command: { type: 'groupObjects', ungroup: shift },
      };
    }

    // Ctrl/Cmd+D on canvas with selection: duplicate selected objects
    if (mod && !alt && !shift && lowerKey === 'd') {
      if (!hasSelection) return PASS_THROUGH;
      if (repeat || state.readOnly) return CONSUME_NOOP;
      return { preventDefault: true, command: { type: 'duplicateObjects' } };
    }

    // Delete / Backspace on canvas with selection: delete selected objects
    if (!mod && !alt && !shift && (input.key === 'Delete' || input.key === 'Backspace')) {
      if (!hasSelection) return CONSUME_NOOP;
      if (repeat || state.readOnly) return CONSUME_NOOP;
      return { preventDefault: true, command: { type: 'deleteObjects' } };
    }

    // Enter or F2 on a single editable text/shape object: start inline text editing
    if (
      !mod &&
      !alt &&
      !shift &&
      (isEnterKey(input) || input.key === 'F2') &&
      state.selectedObjectIds.length === 1 &&
      state.singleSelectedEditableText &&
      !state.readOnly
    ) {
      if (repeat) return CONSUME_NOOP;
      return { preventDefault: true, command: { type: 'startTextEdit' } };
    }

    // Tab / Shift+Tab: cycle visible objects/groups when selection active or canvas stage pointer-armed;
    // after Escape (or keyboard-only Tab traversal with no selection), preserve normal browser Tab navigation.
    if (!mod && !alt && input.key === 'Tab') {
      if (
        state.allowCanvasObjectSelection &&
        state.cyclableUnits.length > 0 &&
        (hasSelection || state.canvasCycleArmed)
      ) {
        const nextIds = resolveNextCycledObjectIds(
          state.cyclableUnits,
          state.selectedObjectIds,
          shift,
        );
        if (nextIds && nextIds.length > 0) {
          return {
            preventDefault: true,
            command: { type: 'cycleCanvasObject', objectIds: nextIds },
          };
        }
      }
      return PASS_THROUGH;
    }

    // Arrow keys WITH selection: nudge objects (Shift accelerates 10px)
    if (
      !mod &&
      !alt &&
      hasSelection &&
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(input.key)
    ) {
      if (state.readOnly) return CONSUME_NOOP;
      const step = shift ? 10 : 1;
      const dx = input.key === 'ArrowLeft' ? -step : input.key === 'ArrowRight' ? step : 0;
      const dy = input.key === 'ArrowUp' ? -step : input.key === 'ArrowDown' ? step : 0;
      return {
        preventDefault: true,
        command: { type: 'nudgeObjects', dx, dy },
      };
    }

    // Blank canvas WITHOUT selection: Arrow keys, PageUp/PageDown, Home/End flip slides
    if (!mod && !alt && !shift && !hasSelection) {
      let step: 'prev' | 'next' | 'first' | 'last' | null = null;
      if (input.key === 'ArrowLeft' || input.key === 'ArrowUp' || input.key === 'PageUp') {
        step = 'prev';
      } else if (
        input.key === 'ArrowRight' ||
        input.key === 'ArrowDown' ||
        input.key === 'PageDown'
      ) {
        step = 'next';
      } else if (input.key === 'Home') {
        step = 'first';
      } else if (input.key === 'End') {
        step = 'last';
      }
      if (step) {
        const targetId = resolveSlideStepTarget(slideIds, state.selectedSlideId, step);
        if (targetId && targetId !== state.selectedSlideId) {
          return {
            preventDefault: true,
            command: { type: 'selectSlide', slideId: targetId, focusThumbnail: false },
          };
        }
        return CONSUME_NOOP;
      }
    }

    // Escape on canvas: return from draft preview, exit object selection, collapse multi-slide selection, or close overview
    if (!mod && !alt && !shift && input.key === 'Escape') {
      if (state.inPreview || state.showingCandidatePreview) {
        return { preventDefault: true, command: { type: 'returnFormal' } };
      }
      if (hasSelection || state.canvasCycleArmed || state.hasOpenMenu) {
        return { preventDefault: true, command: { type: 'clearCanvasSelection' } };
      }
      if (hasMultiSlideSelection) {
        return { preventDefault: true, command: { type: 'collapseSlideSelection' } };
      }
      if (state.overviewOpen) {
        return { preventDefault: true, command: { type: 'closeOverview' } };
      }
    }

    return PASS_THROUGH;
  }

  // 3. Other non-input editor areas (Ribbon, sidebars, toolbars): Escape for preview/menu/multi-select/overview exit
  if (!mod && !alt && !shift && input.key === 'Escape') {
    if (state.inPreview || state.showingCandidatePreview) {
      return { preventDefault: true, command: { type: 'returnFormal' } };
    }
    if (state.hasOpenMenu) {
      return { preventDefault: true, command: { type: 'clearCanvasSelection' } };
    }
    if (hasMultiSlideSelection) {
      return { preventDefault: true, command: { type: 'collapseSlideSelection' } };
    }
    if (state.overviewOpen) {
      return { preventDefault: true, command: { type: 'closeOverview' } };
    }
  }

  return PASS_THROUGH;
}
