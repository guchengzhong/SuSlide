import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DESKTOP_THREE_COL_BREAKPOINT,
  KEY_RESIZE_FAST_STEP,
  KEY_RESIZE_STEP,
  LEFT_PANE_DEFAULT,
  LEFT_PANE_MAX,
  LEFT_PANE_MIN,
  RIGHT_PANE_DEFAULT,
  RIGHT_PANE_MAX,
  RIGHT_PANE_MIN,
  SPLITTER_WIDTH,
  applyKeyboardPaneResize,
  applyPointerPaneResize,
  clampLeftPaneWidth,
  clampRightPaneWidth,
  computeEffectiveWorkspaceWidths,
  computeLeftThumbnailMetrics,
  defaultLeftPaneWidth,
  defaultRightPaneWidth,
  loadWorkspaceLayoutPrefs,
  saveWorkspaceLayoutPrefs,
  workspaceLayoutStorageKey,
} from './WorkspaceLayout.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    raw: map,
  };
}

test('widescreen defaults follow ~15/60/25 proportions within 180~320 and 304~560 bounds', () => {
  assert.equal(LEFT_PANE_MIN, 180);
  assert.equal(LEFT_PANE_MAX, 320);
  assert.equal(RIGHT_PANE_MIN, 304);
  assert.equal(RIGHT_PANE_MAX, 560);

  const left1440 = defaultLeftPaneWidth(1440);
  const right1440 = defaultRightPaneWidth(1440);
  assert.equal(left1440, 216); // 15% of 1440
  assert.equal(right1440, 360); // 25% of 1440

  const eff = computeEffectiveWorkspaceWidths({
    viewportWidth: 1440,
    leftWidth: left1440,
    rightWidth: right1440,
    leftCollapsed: false,
    rightCollapsed: false,
  });
  assert.equal(eff.stackedCompact, false);
  assert.equal(eff.leftWidth, 216);
  assert.equal(eff.rightWidth, 360);
  const centerWidth = 1440 - eff.leftWidth - eff.rightWidth - SPLITTER_WIDTH * 2;
  assert.equal(centerWidth, 852); // ~60% centered PPT workspace

  assert.equal(clampLeftPaneWidth(90), LEFT_PANE_MIN);
  assert.equal(clampLeftPaneWidth(480), LEFT_PANE_MAX);
  assert.equal(clampLeftPaneWidth(Number.NaN), LEFT_PANE_DEFAULT);

  assert.equal(clampRightPaneWidth(180), RIGHT_PANE_MIN);
  assert.equal(clampRightPaneWidth(900), RIGHT_PANE_MAX);
  assert.equal(clampRightPaneWidth(Number.POSITIVE_INFINITY), RIGHT_PANE_DEFAULT);
});

test('narrow and zoomed viewports shrink sidebars so center PPT canvas never disappears', () => {
  // Zoomed desktop (e.g. 980px logical width) with maximum requested sidebars (320 + 560 = 880)
  const zoomed = computeEffectiveWorkspaceWidths({
    viewportWidth: 980,
    leftWidth: 320,
    rightWidth: 560,
    leftCollapsed: false,
    rightCollapsed: false,
  });
  assert.equal(zoomed.stackedCompact, false);
  const remainingCanvas = 980 - zoomed.leftWidth - zoomed.rightWidth - SPLITTER_WIDTH * 2;
  assert.ok(
    remainingCanvas >= zoomed.centerMinWidth,
    `expected remainingCanvas (${remainingCanvas}) >= centerMinWidth (${zoomed.centerMinWidth})`,
  );
  assert.ok(remainingCanvas >= 320);

  // Collapsed sidebars free 100% width to center canvas
  const bothCollapsed = computeEffectiveWorkspaceWidths({
    viewportWidth: 980,
    leftWidth: 280,
    rightWidth: 420,
    leftCollapsed: true,
    rightCollapsed: true,
  });
  assert.equal(bothCollapsed.leftWidth, 0);
  assert.equal(bothCollapsed.rightWidth, 0);

  // Compact viewport <= 900px switches to stacked grid mode with canvas on top
  const compact = computeEffectiveWorkspaceWidths({
    viewportWidth: DESKTOP_THREE_COL_BREAKPOINT,
    leftWidth: 220,
    rightWidth: 360,
    leftCollapsed: false,
    rightCollapsed: false,
  });
  assert.equal(compact.stackedCompact, true);
  assert.equal(compact.leftWidth, 220);
  assert.equal(compact.rightWidth, 360);
});

test('pointer drag and keyboard resize respect direction and bounds for left and right splitters', () => {
  // Left splitter: dragging right (+40) widens left pane; dragging left (-80) clamps at 180
  assert.equal(applyPointerPaneResize('left', 216, 216, 256), 256);
  assert.equal(applyPointerPaneResize('left', 216, 216, 50), LEFT_PANE_MIN);
  assert.equal(applyPointerPaneResize('left', 300, 300, 420), LEFT_PANE_MAX);

  // Right splitter: dragging left (-50) widens right pane; dragging right (+200) clamps at 304
  assert.equal(applyPointerPaneResize('right', 360, 1080, 1030), 410);
  assert.equal(applyPointerPaneResize('right', 360, 1080, 1280), RIGHT_PANE_MIN);
  assert.equal(applyPointerPaneResize('right', 500, 940, 800), RIGHT_PANE_MAX);

  // Keyboard resize on left splitter
  assert.equal(applyKeyboardPaneResize('left', 'ArrowRight', false, 200), 200 + KEY_RESIZE_STEP);
  assert.equal(applyKeyboardPaneResize('left', 'ArrowLeft', true, 240), 240 - KEY_RESIZE_FAST_STEP);
  assert.equal(applyKeyboardPaneResize('left', 'Home', false, 240), LEFT_PANE_MIN);
  assert.equal(applyKeyboardPaneResize('left', 'End', false, 240), LEFT_PANE_MAX);
  assert.equal(applyKeyboardPaneResize('left', 'Enter', false, 290, 1440), 216);
  assert.equal(applyKeyboardPaneResize('left', 'Tab', false, 240), null);

  // Keyboard resize on right splitter (ArrowLeft pulls splitter left -> widens right pane)
  assert.equal(applyKeyboardPaneResize('right', 'ArrowLeft', false, 360), 360 + KEY_RESIZE_STEP);
  assert.equal(applyKeyboardPaneResize('right', 'ArrowRight', true, 400), 400 - KEY_RESIZE_FAST_STEP);
  assert.equal(applyKeyboardPaneResize('right', 'Home', false, 400), RIGHT_PANE_MIN);
  assert.equal(applyKeyboardPaneResize('right', 'End', false, 400), RIGHT_PANE_MAX);
  assert.equal(applyKeyboardPaneResize('right', 'Enter', false, 480, 1440), 360);
  assert.equal(applyKeyboardPaneResize('right', 'Escape', false, 400), null);
});

test('thumbnail metrics scale down cleanly at 180px left width without clipping', () => {
  const narrow = computeLeftThumbnailMetrics(LEFT_PANE_MIN);
  assert.ok(narrow.scale < 1 && narrow.scale > 0.75);
  assert.ok(narrow.paperWidth <= LEFT_PANE_MIN - 36);
  assert.ok(narrow.paperHeight > 70);

  const wide = computeLeftThumbnailMetrics(240);
  assert.equal(wide.scale, 1);
  assert.equal(wide.paperWidth, 176);
  assert.equal(wide.paperHeight, 101);
});

test('layout preferences persist per user account and recover safely from corrupt data', () => {
  const storage = createMemoryStorage();

  saveWorkspaceLayoutPrefs(storage, 'user-alice', {
    leftWidth: 268,
    rightWidth: 440,
    leftCollapsed: false,
    rightCollapsed: true,
    leftTab: 'tasks',
  });

  saveWorkspaceLayoutPrefs(storage, 'user-bob', {
    leftWidth: 15, // out of range -> clamped to 180
    rightWidth: 999, // out of range -> clamped to 560
    leftCollapsed: true,
    rightCollapsed: false,
    leftTab: 'slides',
  });

  const alice = loadWorkspaceLayoutPrefs(storage, 'user-alice', 1440);
  assert.deepEqual(alice, {
    leftWidth: 268,
    rightWidth: 440,
    leftCollapsed: false,
    rightCollapsed: true,
    leftTab: 'tasks',
  });

  const bob = loadWorkspaceLayoutPrefs(storage, 'user-bob', 1440);
  assert.deepEqual(bob, {
    leftWidth: LEFT_PANE_MIN,
    rightWidth: RIGHT_PANE_MAX,
    leftCollapsed: true,
    rightCollapsed: false,
    leftTab: 'slides',
  });

  // Corrupt JSON falls back cleanly to 15/25 defaults
  storage.setItem(workspaceLayoutStorageKey('user-corrupt'), '{not-valid-json');
  const fallback = loadWorkspaceLayoutPrefs(storage, 'user-corrupt', 1440);
  assert.deepEqual(fallback, {
    leftWidth: 216,
    rightWidth: 360,
    leftCollapsed: false,
    rightCollapsed: false,
    leftTab: 'slides',
  });
});
