import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySlideSelectionClick,
  canMoveSelectedSlides,
  computeAutoScrollDelta,
  moveSelectedSlidesByStep,
  normalizeSelectedSlideIds,
  preserveOrSelectSlide,
  reorderSlidesBeforeTarget,
  reorderSlidesToSlot,
  resolveSlideAfterBatchDelete,
} from './slideSelection.ts';

test('normalizeSelectedSlideIds enforces document order and guarantees at least one slide', () => {
  const slides = ['s1', 's2', 's3', 's4'];
  assert.deepEqual(normalizeSelectedSlideIds(slides, ['s4', 's2', 'ghost'], 's1'), ['s2', 's4']);
  assert.deepEqual(normalizeSelectedSlideIds(slides, ['ghost'], 's3'), ['s3']);
  assert.deepEqual(normalizeSelectedSlideIds(slides, [], null), ['s1']);
  assert.deepEqual(normalizeSelectedSlideIds([], ['s1'], 's1'), []);
});

test('Ctrl/Cmd+Click toggles single slide in document order and never empties selection', () => {
  const all = ['s1', 's2', 's3', 's4'];

  // Start on s2, Ctrl+Click s4 -> ['s2', 's4']
  const step1 = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: ['s2'],
    activeSlideId: 's2',
    anchorSlideId: 's2',
    clickedSlideId: 's4',
    toggle: true,
  });
  assert.deepEqual(step1.selectedSlideIds, ['s2', 's4']);
  assert.equal(step1.activeSlideId, 's4');
  assert.equal(step1.anchorSlideId, 's4');

  // Ctrl+Click s1 -> strictly ordered ['s1', 's2', 's4']
  const step2 = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: step1.selectedSlideIds,
    activeSlideId: step1.activeSlideId,
    anchorSlideId: step1.anchorSlideId,
    clickedSlideId: 's1',
    toggle: true,
  });
  assert.deepEqual(step2.selectedSlideIds, ['s1', 's2', 's4']);
  assert.equal(step2.activeSlideId, 's1');

  // Ctrl+Click s1 again -> removes s1, keeps ['s2', 's4'] and picks nearest remaining active slide
  const step3 = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: step2.selectedSlideIds,
    activeSlideId: step2.activeSlideId,
    anchorSlideId: step2.anchorSlideId,
    clickedSlideId: 's1',
    toggle: true,
  });
  assert.deepEqual(step3.selectedSlideIds, ['s2', 's4']);
  assert.equal(step3.activeSlideId, 's2');

  // When only one slide remains selected, Ctrl+Click on it does not empty selection
  const sole = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: ['s2'],
    activeSlideId: 's2',
    anchorSlideId: 's2',
    clickedSlideId: 's2',
    toggle: true,
  });
  assert.deepEqual(sole.selectedSlideIds, ['s2']);
  assert.equal(sole.activeSlideId, 's2');
});

test('Shift+Click keeps stable anchor across range expansion, contraction, and direction reversal', () => {
  const all = ['s1', 's2', 's3', 's4', 's5'];

  // Anchor at s3, Shift+Click s5 -> ['s3', 's4', 's5'], anchor stays s3
  const forward = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: ['s3'],
    activeSlideId: 's3',
    anchorSlideId: 's3',
    clickedSlideId: 's5',
    range: true,
  });
  assert.deepEqual(forward.selectedSlideIds, ['s3', 's4', 's5']);
  assert.equal(forward.activeSlideId, 's5');
  assert.equal(forward.anchorSlideId, 's3');

  // Shift+Click s4 -> shrinks to ['s3', 's4'], anchor still s3
  const shrink = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: forward.selectedSlideIds,
    activeSlideId: forward.activeSlideId,
    anchorSlideId: forward.anchorSlideId,
    clickedSlideId: 's4',
    range: true,
  });
  assert.deepEqual(shrink.selectedSlideIds, ['s3', 's4']);
  assert.equal(shrink.anchorSlideId, 's3');

  // Shift+Click s1 -> reverses range across anchor to ['s1', 's2', 's3'], anchor still s3
  const reverse = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: shrink.selectedSlideIds,
    activeSlideId: shrink.activeSlideId,
    anchorSlideId: shrink.anchorSlideId,
    clickedSlideId: 's1',
    range: true,
  });
  assert.deepEqual(reverse.selectedSlideIds, ['s1', 's2', 's3']);
  assert.equal(reverse.activeSlideId, 's1');
  assert.equal(reverse.anchorSlideId, 's3');

  // Plain click on s2 restores single selection and updates anchor to s2
  const plain = applySlideSelectionClick({
    allSlideIds: all,
    selectedSlideIds: reverse.selectedSlideIds,
    activeSlideId: reverse.activeSlideId,
    anchorSlideId: reverse.anchorSlideId,
    clickedSlideId: 's2',
  });
  assert.deepEqual(plain.selectedSlideIds, ['s2']);
  assert.equal(plain.activeSlideId, 's2');
  assert.equal(plain.anchorSlideId, 's2');
});

test('preserveOrSelectSlide preserves multi-selection when dragging or right-clicking a selected slide', () => {
  const all = ['s1', 's2', 's3', 's4'];

  const kept = preserveOrSelectSlide({
    allSlideIds: all,
    selectedSlideIds: ['s1', 's3'],
    activeSlideId: 's1',
    anchorSlideId: 's1',
    targetSlideId: 's3',
  });
  assert.deepEqual(kept.selectedSlideIds, ['s1', 's3']);
  assert.equal(kept.activeSlideId, 's3');
  assert.equal(kept.anchorSlideId, 's1');

  const switched = preserveOrSelectSlide({
    allSlideIds: all,
    selectedSlideIds: ['s1', 's3'],
    activeSlideId: 's1',
    anchorSlideId: 's1',
    targetSlideId: 's4',
  });
  assert.deepEqual(switched.selectedSlideIds, ['s4']);
  assert.equal(switched.activeSlideId, 's4');
  assert.equal(switched.anchorSlideId, 's4');
});

test('resolveSlideAfterBatchDelete chooses surviving slide at/after deleted block or previous surviving', () => {
  const all = ['s1', 's2', 's3', 's4', 's5'];
  assert.equal(resolveSlideAfterBatchDelete(all, ['s2', 's4']), 's3');
  assert.equal(resolveSlideAfterBatchDelete(all, ['s2', 's3']), 's4');
  assert.equal(resolveSlideAfterBatchDelete(all, ['s4', 's5']), 's3');
  assert.equal(resolveSlideAfterBatchDelete(all, ['s1', 's3', 's4', 's5']), 's2');
  // Refuses deleting all slides
  assert.equal(resolveSlideAfterBatchDelete(all, all), null);
});

test('moveSelectedSlidesByStep moves contiguous and non-contiguous selections and detects no-ops', () => {
  const all = ['s1', 's2', 's3', 's4', 's5'];

  // Non-contiguous ['s2', 's4'] moved up -> ['s2', 's1', 's4', 's3', 's5']? Wait: s2 swaps with s1 -> ['s2', 's1', 's3', 's4', 's5'], then s4 swaps with s3 -> ['s2', 's1', 's4', 's3', 's5']
  const upOnce = moveSelectedSlidesByStep(all, ['s2', 's4'], -1);
  assert.equal(upOnce.changed, true);
  assert.deepEqual(upOnce.slideIds, ['s2', 's1', 's4', 's3', 's5']);

  // Pinned top element s2 stays at 0 while trailing s4 still advances up by one step
  const upTwice = moveSelectedSlidesByStep(upOnce.slideIds, ['s2', 's4'], -1);
  assert.equal(upTwice.changed, true);
  assert.deepEqual(upTwice.slideIds, ['s2', 's4', 's1', 's3', 's5']);

  // Once packed at the top ['s2', 's4'], moving up again is a no-op (changed === false)
  const upNoop = moveSelectedSlidesByStep(upTwice.slideIds, ['s2', 's4'], -1);
  assert.equal(upNoop.changed, false);
  assert.equal(canMoveSelectedSlides(upTwice.slideIds, ['s2', 's4'], -1), false);
  assert.equal(canMoveSelectedSlides(upTwice.slideIds, ['s2', 's4'], 1), true);

  // Moving all slides is always a no-op
  assert.equal(moveSelectedSlidesByStep(all, all, -1).changed, false);
  assert.equal(moveSelectedSlidesByStep(all, all, 1).changed, false);
});

test('reorderSlidesToSlot and reorderSlidesBeforeTarget handle single/multi drag, no-op, and concurrent edits', () => {
  const all = ['s1', 's2', 's3', 's4', 's5'];

  // Dropping single slide s2 before s2 or before s3 keeps exact same order -> changed: false
  assert.equal(reorderSlidesToSlot(all, ['s2'], 1).changed, false);
  assert.equal(reorderSlidesToSlot(all, ['s2'], 2).changed, false);

  // Dropping multi-selection ['s1', 's3'] at end gathers them in document order
  const toEnd = reorderSlidesBeforeTarget(all, ['s3', 's1'], null);
  assert.equal(toEnd.changed, true);
  assert.deepEqual(toEnd.slideIds, ['s2', 's4', 's5', 's1', 's3']);

  // Concurrent structural change: collaborator inserted 's_collab' at top and deleted 's3' mid-drag
  const concurrentLatest = ['s_collab', 's1', 's2', 's4', 's5'];
  const concurrentDrop = reorderSlidesBeforeTarget(concurrentLatest, ['s1', 's3'], 's5', 4);
  assert.equal(concurrentDrop.changed, true);
  assert.deepEqual(concurrentDrop.slideIds, ['s_collab', 's2', 's4', 's1', 's5']);

  // Concurrent deletion of beforeSlideId falls back safely to clamped fallbackInsertIndex
  const targetDeleted = reorderSlidesBeforeTarget(['s1', 's2', 's5'], ['s1'], 's4_deleted', 2);
  assert.equal(targetDeleted.changed, true);
  assert.deepEqual(targetDeleted.slideIds, ['s2', 's1', 's5']);
});

test('computeAutoScrollDelta scrolls smoothly near container edges and stays 0 in middle', () => {
  assert.equal(computeAutoScrollDelta(200, 100, 500, 48, 16), 0);
  assert.ok(computeAutoScrollDelta(110, 100, 500, 48, 16) < 0);
  assert.ok(computeAutoScrollDelta(490, 100, 500, 48, 16) > 0);
  // Very tiny container disables jittery auto-scroll
  assert.equal(computeAutoScrollDelta(105, 100, 140, 48, 16), 0);
});
