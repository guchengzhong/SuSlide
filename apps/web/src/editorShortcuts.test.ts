import test from 'node:test';
import assert from 'node:assert/strict';
import { makeElement, type Slide, type Element } from '@suslide/document';
import {
  classifyDomShortcutZone,
  cyclableObjectUnits,
  isSingleElementEditableText,
  resolveEditorShortcut,
  resolveNextCycledObjectIds,
  resolveSlideAfterDelete,
  resolveSlideStepTarget,
  shouldRestoreThumbnailFocus,
  type ShortcutContextState,
} from './editorShortcuts.ts';

function storedElement(input: Parameters<typeof makeElement>[0]): Element {
  return { ...makeElement(input), version: 1, fieldVersions: { text: 1, geometry: 1, style: 1 } };
}

function baseState(overrides: Partial<ShortcutContextState> = {}): ShortcutContextState {
  return {
    zone: 'thumbnails',
    slides: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
    selectedSlideId: 's2',
    focusedThumbnailSlideId: 's2',
    selectedObjectIds: [],
    singleSelectedEditableText: false,
    cyclableUnits: [],
    canvasCycleArmed: false,
    allowCanvasObjectSelection: true,
    readOnly: false,
    slideMutationBusy: false,
    inPreview: false,
    showingCandidatePreview: false,
    hasOpenMenu: false,
    ...overrides,
  };
}

test('thumbnail Delete/Backspace deletes current slide, picks next or previous, and guards edge cases', () => {
  // Deleting middle slide s2 selects s3 (next slide at original position) and keeps thumbnail focus
  const delMiddle = resolveEditorShortcut({ key: 'Delete' }, baseState());
  assert.equal(delMiddle.preventDefault, true);
  assert.deepEqual(delMiddle.command, {
    type: 'deleteSlide',
    slideId: 's2',
    nextSlideId: 's3',
    focusThumbnail: true,
  });

  // Deleting last slide s3 selects s2 (previous slide when no next exists)
  const delTail = resolveEditorShortcut(
    { key: 'Backspace' },
    baseState({ selectedSlideId: 's3', focusedThumbnailSlideId: 's3' }),
  );
  assert.equal(delTail.preventDefault, true);
  assert.deepEqual(delTail.command, {
    type: 'deleteSlide',
    slideId: 's3',
    nextSlideId: 's2',
    focusThumbnail: true,
  });

  // Protects the sole remaining slide
  const lastOnly = resolveEditorShortcut(
    { key: 'Delete' },
    baseState({
      slides: [{ id: 's1' }],
      selectedSlideId: 's1',
      focusedThumbnailSlideId: 's1',
    }),
  );
  assert.equal(lastOnly.preventDefault, true);
  assert.deepEqual(lastOnly.command, { type: 'blockedSlideDelete', reason: 'last_slide' });

  // Protects slide with locked elements
  const lockedSlide = resolveEditorShortcut(
    { key: 'Delete' },
    baseState({
      slides: [{ id: 's1' }, { id: 's2', hasLockedElements: true }],
      selectedSlideId: 's2',
      focusedThumbnailSlideId: 's2',
    }),
  );
  assert.deepEqual(lockedSlide.command, { type: 'blockedSlideDelete', reason: 'locked_elements' });

  // Protects read-only / preview / loading state
  const ro = resolveEditorShortcut({ key: 'Delete' }, baseState({ readOnly: true }));
  assert.deepEqual(ro.command, { type: 'blockedSlideDelete', reason: 'readonly' });

  // Protects against focus !== selection mis-deletion while keeping Space for button activation
  const mismatch = resolveEditorShortcut(
    { key: 'Delete' },
    baseState({ selectedSlideId: 's2', focusedThumbnailSlideId: 's3' }),
  );
  assert.equal(mismatch.preventDefault, true);
  assert.deepEqual(mismatch.command, { type: 'blockedSlideDelete', reason: 'focus_mismatch' });

  const spaceActivate = resolveEditorShortcut(
    { key: ' ' },
    baseState({ selectedSlideId: 's2', focusedThumbnailSlideId: 's3' }),
  );
  assert.equal(spaceActivate.preventDefault, false);
  assert.equal(spaceActivate.command, null);

  // Blocks key auto-repeat and in-flight rapid double-tap
  const repeated = resolveEditorShortcut({ key: 'Delete', repeat: true }, baseState());
  assert.deepEqual(repeated.command, { type: 'blockedSlideDelete', reason: 'busy' });
  const busy = resolveEditorShortcut({ key: 'Delete' }, baseState({ slideMutationBusy: true }));
  assert.deepEqual(busy.command, { type: 'blockedSlideDelete', reason: 'busy' });

  assert.equal(resolveSlideAfterDelete(['s1'], 's1'), null);
  assert.equal(resolveSlideAfterDelete(['s1', 's2', 's3'], 's1'), 's2');
  assert.equal(resolveSlideAfterDelete(['s1', 's2', 's3'], 's3'), 's2');
});

test('thumbnail Enter (including NumpadEnter), Ctrl/Cmd+M, Ctrl/Cmd+D, navigation, reorder, and Shift+F5', () => {
  for (const keyInput of [
    { key: 'Enter', code: 'Enter' },
    { key: 'Enter', code: 'NumpadEnter' },
    { key: 'm', ctrlKey: true },
    { key: 'M', metaKey: true },
  ]) {
    const res = resolveEditorShortcut(keyInput, baseState());
    assert.equal(res.preventDefault, true);
    assert.deepEqual(res.command, { type: 'insertBlankSlide', focusThumbnail: true });
  }

  // Enter repeat or readOnly consumes event without inserting duplicate slides
  assert.deepEqual(
    resolveEditorShortcut({ key: 'Enter', repeat: true }, baseState()).command,
    { type: 'noop' },
  );
  assert.deepEqual(
    resolveEditorShortcut({ key: 'Enter' }, baseState({ readOnly: true })).command,
    { type: 'noop' },
  );

  // Ctrl/Cmd+D duplicates current slide and always prevents browser bookmark dialog
  const dup = resolveEditorShortcut({ key: 'd', ctrlKey: true }, baseState());
  assert.equal(dup.preventDefault, true);
  assert.deepEqual(dup.command, { type: 'duplicateSlide', focusThumbnail: true });

  const dupReadOnly = resolveEditorShortcut(
    { key: 'd', metaKey: true },
    baseState({ readOnly: true }),
  );
  assert.equal(dupReadOnly.preventDefault, true);
  assert.deepEqual(dupReadOnly.command, { type: 'noop' });

  // Browsing: Up/Left/PageUp, Down/Right/PageDown, Home, End
  for (const k of ['ArrowUp', 'ArrowLeft', 'PageUp']) {
    assert.deepEqual(resolveEditorShortcut({ key: k }, baseState()).command, {
      type: 'selectSlide',
      slideId: 's1',
      focusThumbnail: true,
    });
  }
  for (const k of ['ArrowDown', 'ArrowRight', 'PageDown']) {
    assert.deepEqual(resolveEditorShortcut({ key: k }, baseState()).command, {
      type: 'selectSlide',
      slideId: 's3',
      focusThumbnail: true,
    });
  }
  assert.deepEqual(resolveEditorShortcut({ key: 'Home' }, baseState()).command, {
    type: 'selectSlide',
    slideId: 's1',
    focusThumbnail: true,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'End' }, baseState()).command, {
    type: 'selectSlide',
    slideId: 's3',
    focusThumbnail: true,
  });

  // Ctrl/Cmd + ArrowUp / ArrowDown reorders slide and clamps at boundaries
  assert.deepEqual(
    resolveEditorShortcut({ key: 'ArrowUp', ctrlKey: true }, baseState()).command,
    { type: 'reorderSlide', direction: -1, slideId: 's2', focusThumbnail: true },
  );
  assert.deepEqual(
    resolveEditorShortcut({ key: 'ArrowDown', metaKey: true }, baseState()).command,
    { type: 'reorderSlide', direction: 1, slideId: 's2', focusThumbnail: true },
  );
  assert.deepEqual(
    resolveEditorShortcut(
      { key: 'ArrowUp', ctrlKey: true },
      baseState({ selectedSlideId: 's1', focusedThumbnailSlideId: 's1' }),
    ).command,
    { type: 'noop' },
  );

  // Shift+F5 starts presentation from current slide and NEVER lets browser hard-reload
  const presentThumb = resolveEditorShortcut({ key: 'F5', shiftKey: true }, baseState());
  assert.equal(presentThumb.preventDefault, true);
  assert.deepEqual(presentThumb.command, { type: 'presentCurrent' });

  const presentBlocked = resolveEditorShortcut(
    { key: 'F5', shiftKey: true },
    baseState({ zone: 'blocked' }),
  );
  assert.equal(presentBlocked.preventDefault, true);
  assert.deepEqual(presentBlocked.command, { type: 'noop' });
});

test('canvas selection shortcuts: Enter/F2 text edit, Tab/Shift+Tab visible unit cycle, Escape exit to normal Tab', () => {
  const textEl = storedElement({
    id: 'txt1',
    type: 'text',
    name: '标题',
    text: 'Hello',
    geometry: { x: 80, y: 80, width: 400, height: 80, rotation: 0 },
  });
  const shapeEl = storedElement({
    id: 'rect1',
    type: 'roundRect',
    name: '卡片',
    text: 'Card',
    geometry: { x: 80, y: 200, width: 300, height: 120, rotation: 0 },
  });
  const hiddenEl = storedElement({
    id: 'hid1',
    type: 'text',
    name: '隐藏文本',
    text: 'Hidden',
    hidden: true,
    geometry: { x: 80, y: 340, width: 300, height: 60, rotation: 0 },
  });
  const grpA = storedElement({
    id: 'g_a',
    type: 'rect',
    name: '组内A',
    geometry: { x: 500, y: 200, width: 120, height: 80, rotation: 0 },
  });
  const grpB = storedElement({
    id: 'g_b',
    type: 'ellipse',
    name: '组内B',
    geometry: { x: 640, y: 200, width: 120, height: 80, rotation: 0 },
  });
  const imageEl = storedElement({
    id: 'img1',
    type: 'image',
    name: '插图',
    geometry: { x: 500, y: 340, width: 240, height: 160, rotation: 0 },
  });

  const slide: Slide = {
    id: 's1',
    name: '第 1 页',
    background: '#FFFFFF',
    version: 1,
    fieldVersions: { name: 1, elements: 1, background: 1, groups: 1, layout: 1, notes: 1 },
    elements: [textEl, shapeEl, hiddenEl, grpA, grpB, imageEl],
    groups: [{ id: 'grp_1', name: '组合 1', objectIds: ['g_a', 'g_b'], version: 1 }],
  };

  assert.equal(isSingleElementEditableText(textEl, false), true);
  assert.equal(isSingleElementEditableText(shapeEl, false), true);
  assert.equal(isSingleElementEditableText(hiddenEl, false), false);
  assert.equal(isSingleElementEditableText(imageEl, false), false);
  assert.equal(isSingleElementEditableText({ ...textEl, locked: true }, false), false);
  assert.equal(isSingleElementEditableText(textEl, true), false);

  // Cyclable units skip hiddenEl and treat grp_1 as a single stop
  const units = cyclableObjectUnits(slide);
  assert.deepEqual(
    units.map(u => u.objectIds),
    [['txt1'], ['rect1'], ['g_a', 'g_b'], ['img1']],
  );

  // Forward Tab cycle wraps around cleanly
  assert.deepEqual(resolveNextCycledObjectIds(units, [], false), ['txt1']);
  assert.deepEqual(resolveNextCycledObjectIds(units, ['txt1'], false), ['rect1']);
  assert.deepEqual(resolveNextCycledObjectIds(units, ['rect1'], false), ['g_a', 'g_b']);
  assert.deepEqual(resolveNextCycledObjectIds(units, ['g_a', 'g_b'], false), ['img1']);
  assert.deepEqual(resolveNextCycledObjectIds(units, ['img1'], false), ['txt1']);

  // Reverse Shift+Tab cycle wraps backward cleanly
  assert.deepEqual(resolveNextCycledObjectIds(units, ['txt1'], true), ['img1']);
  assert.deepEqual(resolveNextCycledObjectIds(units, ['img1'], true), ['g_a', 'g_b']);

  const canvasWithText = baseState({
    zone: 'canvas',
    selectedObjectIds: ['txt1'],
    singleSelectedEditableText: true,
    cyclableUnits: units,
    canvasCycleArmed: true,
  });

  // Enter and F2 start text editing on editable text/shape object
  assert.deepEqual(resolveEditorShortcut({ key: 'Enter' }, canvasWithText).command, {
    type: 'startTextEdit',
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'F2' }, canvasWithText).command, {
    type: 'startTextEdit',
  });

  // Non-text object (e.g. image) does NOT start text edit on Enter/F2
  assert.equal(
    resolveEditorShortcut(
      { key: 'F2' },
      { ...canvasWithText, selectedObjectIds: ['img1'], singleSelectedEditableText: false },
    ).command,
    null,
  );

  // Tab cycles to next visible object while selected
  const tabNext = resolveEditorShortcut({ key: 'Tab' }, canvasWithText);
  assert.equal(tabNext.preventDefault, true);
  assert.deepEqual(tabNext.command, { type: 'cycleCanvasObject', objectIds: ['rect1'] });

  // Escape exits selection; subsequent Tab passes through for normal browser Tab navigation
  const esc = resolveEditorShortcut({ key: 'Escape' }, canvasWithText);
  assert.equal(esc.preventDefault, true);
  assert.deepEqual(esc.command, { type: 'clearCanvasSelection' });

  const normalTabAfterEsc = resolveEditorShortcut(
    { key: 'Tab' },
    {
      ...canvasWithText,
      selectedObjectIds: [],
      singleSelectedEditableText: false,
      canvasCycleArmed: false,
    },
  );
  assert.equal(normalTabAfterEsc.preventDefault, false);
  assert.equal(normalTabAfterEsc.command, null);

  // Nudge with Arrow & Shift+Arrow, Duplicate, Delete, Group/Ungroup, SelectAll
  assert.deepEqual(resolveEditorShortcut({ key: 'ArrowRight' }, canvasWithText).command, {
    type: 'nudgeObjects',
    dx: 1,
    dy: 0,
  });
  assert.deepEqual(
    resolveEditorShortcut({ key: 'ArrowDown', shiftKey: true }, canvasWithText).command,
    { type: 'nudgeObjects', dx: 0, dy: 10 },
  );
  assert.deepEqual(resolveEditorShortcut({ key: 'd', ctrlKey: true }, canvasWithText).command, {
    type: 'duplicateObjects',
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'Delete' }, canvasWithText).command, {
    type: 'deleteObjects',
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'g', ctrlKey: true }, canvasWithText).command, {
    type: 'groupObjects',
    ungroup: false,
  });
  assert.deepEqual(
    resolveEditorShortcut({ key: 'G', ctrlKey: true, shiftKey: true }, canvasWithText).command,
    { type: 'groupObjects', ungroup: true },
  );
  assert.deepEqual(resolveEditorShortcut({ key: 'a', ctrlKey: true }, canvasWithText).command, {
    type: 'selectAllObjects',
  });
});

test('blank canvas flips slides and inserts blank slide with Ctrl/Cmd+M without stealing canvas focus', () => {
  const blankCanvas = baseState({
    zone: 'canvas',
    selectedSlideId: 's2',
    selectedObjectIds: [],
  });

  assert.deepEqual(resolveEditorShortcut({ key: 'ArrowRight' }, blankCanvas).command, {
    type: 'selectSlide',
    slideId: 's3',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'PageUp' }, blankCanvas).command, {
    type: 'selectSlide',
    slideId: 's1',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'Home' }, blankCanvas).command, {
    type: 'selectSlide',
    slideId: 's1',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'End' }, blankCanvas).command, {
    type: 'selectSlide',
    slideId: 's3',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'm', ctrlKey: true }, blankCanvas).command, {
    type: 'insertBlankSlide',
    focusThumbnail: false,
  });
});

test('slideshow, inputs, sidebars, IME composition, ? help hotkey, and focus-follow guards', () => {
  // Slideshow supports PageUp/PageDown, Home/End, Arrows, Space, Escape
  const show = baseState({ zone: 'presenting', selectedSlideId: 's2' });
  assert.deepEqual(resolveEditorShortcut({ key: 'PageDown' }, show).command, {
    type: 'selectSlide',
    slideId: 's3',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'PageUp' }, show).command, {
    type: 'selectSlide',
    slideId: 's1',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'Home' }, show).command, {
    type: 'selectSlide',
    slideId: 's1',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'End' }, show).command, {
    type: 'selectSlide',
    slideId: 's3',
    focusThumbnail: false,
  });
  assert.deepEqual(resolveEditorShortcut({ key: 'Escape' }, show).command, {
    type: 'exitPresentation',
  });

  // Sidebar / Agent chat ('other') & inputs ('editableInput') prevent accidental global Delete or Ctrl+A
  const sidebarWithCanvasSelection = baseState({
    zone: 'other',
    selectedObjectIds: ['txt1'],
  });
  assert.equal(resolveEditorShortcut({ key: 'Delete' }, sidebarWithCanvasSelection).command, null);
  assert.equal(
    resolveEditorShortcut({ key: 'Backspace' }, sidebarWithCanvasSelection).command,
    null,
  );
  assert.equal(
    resolveEditorShortcut({ key: 'a', ctrlKey: true }, sidebarWithCanvasSelection).command,
    null,
  );

  const chatInput = baseState({
    zone: 'editableInput',
    selectedObjectIds: ['txt1'],
  });
  assert.equal(resolveEditorShortcut({ key: 'Delete' }, chatInput).command, null);
  assert.equal(resolveEditorShortcut({ key: 'Enter' }, chatInput).command, null);
  assert.equal(resolveEditorShortcut({ key: 'z', ctrlKey: true }, chatInput).command, null);
  assert.deepEqual(resolveEditorShortcut({ key: 's', ctrlKey: true }, chatInput).command, {
    type: 'save',
  });

  // IME composition and '?' help hotkey pass through untouched
  assert.equal(
    resolveEditorShortcut({ key: 'Enter', isComposing: true }, baseState()).command,
    null,
  );
  assert.equal(resolveEditorShortcut({ key: 'Enter', keyCode: 229 }, baseState()).command, null);
  assert.equal(resolveEditorShortcut({ key: '?', shiftKey: true }, baseState()).command, null);
  assert.equal(
    resolveEditorShortcut({ key: '?', shiftKey: true }, baseState({ zone: 'canvas' })).command,
    null,
  );

  // Focus restoration policy: follows thumbnail operations unless user moved focus elsewhere
  assert.equal(
    shouldRestoreThumbnailFocus({
      originWasThumbnail: true,
      activeIsBody: true,
      activeIsSameOrigin: false,
      activeInThumbnailList: false,
    }),
    true,
  );
  assert.equal(
    shouldRestoreThumbnailFocus({
      originWasThumbnail: true,
      activeIsBody: false,
      activeIsSameOrigin: false,
      activeInThumbnailList: false,
    }),
    false,
  );
  assert.equal(
    shouldRestoreThumbnailFocus({
      originWasThumbnail: false,
      originWasSidebarSlideAction: true,
      activeIsBody: true,
      activeIsSameOrigin: false,
      activeInThumbnailList: false,
    }),
    true,
  );

  // Zone classification with body target respects lastPointerZone and DOM text selection
  assert.equal(
    classifyDomShortcutZone({
      target: null,
      presenting: false,
      hasBlockingModal: false,
      textEdit: false,
      lastPointerZone: 'canvas',
      hasDomTextSelection: false,
    }).zone,
    'canvas',
  );
  assert.equal(
    classifyDomShortcutZone({
      target: null,
      presenting: false,
      hasBlockingModal: false,
      textEdit: false,
      lastPointerZone: 'other',
      hasDomTextSelection: false,
    }).zone,
    'other',
  );
  assert.equal(
    classifyDomShortcutZone({
      target: null,
      presenting: false,
      hasBlockingModal: false,
      textEdit: false,
      lastPointerZone: 'canvas',
      hasDomTextSelection: true,
    }).zone,
    'other',
  );

  assert.equal(resolveSlideStepTarget(['s1', 's2'], 's1', 'prev'), 's1');
  assert.equal(resolveSlideStepTarget(['s1', 's2'], 's2', 'next'), 's2');
});

test('multi-slide batch shortcuts: Delete, Ctrl+D, Ctrl+Arrow, Shift+Arrow, and Escape', () => {
  const fiveSlides = [
    { id: 's1' },
    { id: 's2' },
    { id: 's3' },
    { id: 's4' },
    { id: 's5' },
  ];

  // Multi-slide Delete when focused thumbnail belongs to selection -> single deleteSlides batch command
  const batchDel = resolveEditorShortcut(
    { key: 'Delete' },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's4',
      selectedSlideIds: ['s2', 's4'],
      focusedThumbnailSlideId: 's2',
    }),
  );
  assert.equal(batchDel.preventDefault, true);
  assert.deepEqual(batchDel.command, {
    type: 'deleteSlides',
    slideIds: ['s2', 's4'],
    nextSlideId: 's3',
    focusThumbnail: true,
  });

  // Blocks batch delete if all slides are selected (must leave >= 1 slide)
  const delAllBlocked = resolveEditorShortcut(
    { key: 'Backspace' },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's5',
      selectedSlideIds: ['s1', 's2', 's3', 's4', 's5'],
      focusedThumbnailSlideId: 's5',
    }),
  );
  assert.deepEqual(delAllBlocked.command, { type: 'blockedSlideDelete', reason: 'last_slide' });

  // Blocks batch delete if ANY selected slide contains a locked element
  const delLockedBlocked = resolveEditorShortcut(
    { key: 'Delete' },
    baseState({
      slides: [{ id: 's1' }, { id: 's2' }, { id: 's3', hasLockedElements: true }, { id: 's4' }],
      selectedSlideId: 's2',
      selectedSlideIds: ['s2', 's3'],
      focusedThumbnailSlideId: 's2',
    }),
  );
  assert.deepEqual(delLockedBlocked.command, {
    type: 'blockedSlideDelete',
    reason: 'locked_elements',
  });

  // Multi-slide Ctrl+D duplicates selection when focus is inside selection
  const batchDup = resolveEditorShortcut(
    { key: 'd', ctrlKey: true },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's4',
      selectedSlideIds: ['s2', 's4'],
      focusedThumbnailSlideId: 's2',
    }),
  );
  assert.deepEqual(batchDup.command, { type: 'duplicateSlide', focusThumbnail: true });

  // Multi-slide Ctrl+ArrowUp moves selection when movable, and no-ops when packed at top
  const batchMoveUp = resolveEditorShortcut(
    { key: 'ArrowUp', ctrlKey: true },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's3',
      selectedSlideIds: ['s1', 's3'],
      focusedThumbnailSlideId: 's3',
    }),
  );
  assert.deepEqual(batchMoveUp.command, {
    type: 'reorderSlide',
    direction: -1,
    slideId: 's3',
    focusThumbnail: true,
  });

  const packedAtTopNoop = resolveEditorShortcut(
    { key: 'ArrowUp', ctrlKey: true },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's2',
      selectedSlideIds: ['s1', 's2'],
      focusedThumbnailSlideId: 's2',
    }),
  );
  assert.equal(packedAtTopNoop.command?.type, 'noop');

  // Shift+ArrowDown extends selection; 2D overview gridColumns steps vertically by row
  const shiftGridDown = resolveEditorShortcut(
    { key: 'ArrowDown', shiftKey: true },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's2',
      selectedSlideIds: ['s2'],
      focusedThumbnailSlideId: 's2',
      overviewOpen: true,
      gridColumns: 3,
    }),
  );
  assert.deepEqual(shiftGridDown.command, {
    type: 'extendSlideSelection',
    slideId: 's5',
    focusThumbnail: true,
  });

  // Escape collapses multi-selection first, then closes overview when single-selected
  const escCollapse = resolveEditorShortcut(
    { key: 'Escape' },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's3',
      selectedSlideIds: ['s2', 's3'],
      focusedThumbnailSlideId: 's3',
      overviewOpen: true,
    }),
  );
  assert.deepEqual(escCollapse.command, { type: 'collapseSlideSelection' });

  const escCloseOverview = resolveEditorShortcut(
    { key: 'Escape' },
    baseState({
      slides: fiveSlides,
      selectedSlideId: 's3',
      selectedSlideIds: ['s3'],
      focusedThumbnailSlideId: 's3',
      overviewOpen: true,
    }),
  );
  assert.deepEqual(escCloseOverview.command, { type: 'closeOverview' });
});

test('Enter activates a focused but unselected thumbnail without inserting a page', () => {
  const ctx = baseState({ focusedThumbnailSlideId: 's3', selectedSlideId: 's2' });
  const result = resolveEditorShortcut({ key: 'Enter' }, ctx);
  assert.equal(result.preventDefault, false);
  assert.equal(result.command, null);
  assert.equal(resolveEditorShortcut({ key: 'Enter', repeat: true }, ctx).command?.type, 'noop');
});

test('Ctrl+A and Cmd+A select only the scope with keyboard focus', () => {
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const key = { key: 'a', ...modifier };
    for (const zone of ['thumbnails', 'canvas', 'editableInput', 'textEdit', 'other', 'blocked'] as const) {
      const result = resolveEditorShortcut(key, baseState({ zone, selectedObjectIds: ['text'] }));
      const expected = zone === 'thumbnails' ? 'selectAllSlides' : zone === 'canvas' ? 'selectAllObjects' : undefined;
      assert.equal(result.command?.type, expected);
      assert.equal(result.preventDefault, Boolean(expected));
    }
    assert.equal(resolveEditorShortcut({ ...key, shiftKey: true }, baseState()).preventDefault, false);
  }
});
