export const LEFT_PANE_MIN = 180;
export const LEFT_PANE_MAX = 320;
export const LEFT_PANE_DEFAULT = 216;

export const RIGHT_PANE_MIN = 304;
export const RIGHT_PANE_MAX = 560;
export const RIGHT_PANE_DEFAULT = 360;

export const SPLITTER_WIDTH = 6;
export const MIN_CENTER_CANVAS_WIDTH = 320;
export const DESKTOP_THREE_COL_BREAKPOINT = 900;

export const KEY_RESIZE_STEP = 12;
export const KEY_RESIZE_FAST_STEP = 32;

export type LeftSidebarTab = 'slides' | 'tasks';
export type RightSidebarTab = 'properties' | 'agent' | 'comments';
export type AgentWorkspaceView = 'conversation' | 'tools';
export type AgentToolCategory = 'review' | 'visual' | 'semantics' | 'quality' | 'library';

export type WorkspaceTaskBridgeProps = {
  taskListHost?: HTMLElement | null;
  onOpenTaskList?: () => void;
  onOpenConversation?: () => void;
  onOpenAgentTools?: () => void;
};

export type WorkspaceLayoutPrefs = {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftTab: LeftSidebarTab;
};

export function clampLeftPaneWidth(width: number): number {
  if (!Number.isFinite(width)) return LEFT_PANE_DEFAULT;
  return Math.min(LEFT_PANE_MAX, Math.max(LEFT_PANE_MIN, Math.round(width)));
}

export function clampRightPaneWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_PANE_DEFAULT;
  return Math.min(RIGHT_PANE_MAX, Math.max(RIGHT_PANE_MIN, Math.round(width)));
}

export function defaultLeftPaneWidth(viewportWidth = 1440): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return LEFT_PANE_DEFAULT;
  return clampLeftPaneWidth(Math.round(viewportWidth * 0.15));
}

export function defaultRightPaneWidth(viewportWidth = 1440): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return RIGHT_PANE_DEFAULT;
  return clampRightPaneWidth(Math.round(viewportWidth * 0.25));
}

export function computeEffectiveWorkspaceWidths(input: {
  viewportWidth: number;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}): {
  leftWidth: number;
  rightWidth: number;
  centerMinWidth: number;
  stackedCompact: boolean;
} {
  const vw = Number.isFinite(input.viewportWidth) && input.viewportWidth > 0 ? input.viewportWidth : 1440;
  const clampedLeft = clampLeftPaneWidth(input.leftWidth);
  const clampedRight = clampRightPaneWidth(input.rightWidth);

  if (vw <= DESKTOP_THREE_COL_BREAKPOINT) {
    return {
      leftWidth: input.leftCollapsed ? 0 : clampedLeft,
      rightWidth: input.rightCollapsed ? 0 : clampedRight,
      centerMinWidth: Math.max(220, vw),
      stackedCompact: true,
    };
  }

  let left = input.leftCollapsed ? 0 : clampedLeft;
  let right = input.rightCollapsed ? 0 : clampedRight;
  const splitters = (input.leftCollapsed ? 0 : SPLITTER_WIDTH) + (input.rightCollapsed ? 0 : SPLITTER_WIDTH);
  const centerMinWidth = Math.min(MIN_CENTER_CANVAS_WIDTH, Math.max(240, Math.floor(vw * 0.34)));
  const maxSidebars = Math.max(0, vw - centerMinWidth - splitters);

  if (left + right > maxSidebars) {
    let overflow = left + right - maxSidebars;
    if (right > 0) {
      const shrinkRightToMin = Math.min(overflow, Math.max(0, right - RIGHT_PANE_MIN));
      right -= shrinkRightToMin;
      overflow -= shrinkRightToMin;
    }
    if (overflow > 0 && left > 0) {
      const shrinkLeftToMin = Math.min(overflow, Math.max(0, left - LEFT_PANE_MIN));
      left -= shrinkLeftToMin;
      overflow -= shrinkLeftToMin;
    }
    if (overflow > 0 && left + right > 0) {
      const ratio = maxSidebars / (left + right);
      left = Math.max(left > 0 ? 140 : 0, Math.floor(left * ratio));
      right = Math.max(right > 0 ? 220 : 0, Math.min(right, Math.max(0, maxSidebars - left)));
    }
  }

  return {
    leftWidth: left,
    rightWidth: right,
    centerMinWidth,
    stackedCompact: false,
  };
}

export function applyPointerPaneResize(
  side: 'left' | 'right',
  startWidth: number,
  startClientX: number,
  currentClientX: number,
): number {
  const delta = currentClientX - startClientX;
  return side === 'left'
    ? clampLeftPaneWidth(startWidth + delta)
    : clampRightPaneWidth(startWidth - delta);
}

export function applyKeyboardPaneResize(
  side: 'left' | 'right',
  key: string,
  shiftKey: boolean,
  currentWidth: number,
  viewportWidth = 1440,
): number | null {
  const step = shiftKey ? KEY_RESIZE_FAST_STEP : KEY_RESIZE_STEP;
  if (side === 'left') {
    if (key === 'ArrowRight') return clampLeftPaneWidth(currentWidth + step);
    if (key === 'ArrowLeft') return clampLeftPaneWidth(currentWidth - step);
    if (key === 'Home') return LEFT_PANE_MIN;
    if (key === 'End') return LEFT_PANE_MAX;
    if (key === 'Enter') return defaultLeftPaneWidth(viewportWidth);
    return null;
  }
  if (key === 'ArrowLeft') return clampRightPaneWidth(currentWidth + step);
  if (key === 'ArrowRight') return clampRightPaneWidth(currentWidth - step);
  if (key === 'Home') return RIGHT_PANE_MIN;
  if (key === 'End') return RIGHT_PANE_MAX;
  if (key === 'Enter') return defaultRightPaneWidth(viewportWidth);
  return null;
}

export function computeLeftThumbnailMetrics(effectiveLeftWidth: number): {
  scale: number;
  paperWidth: number;
  paperHeight: number;
} {
  const w = effectiveLeftWidth > 0 ? effectiveLeftWidth : LEFT_PANE_DEFAULT;
  const availablePaperW = Math.max(128, w - 44);
  const scale = Math.min(1, availablePaperW / 176);
  return {
    scale: Math.round(scale * 10000) / 10000,
    paperWidth: Math.round(176 * scale),
    paperHeight: Math.round(101 * scale),
  };
}

export function workspaceLayoutStorageKey(userId: string): string {
  return `suslide:workspace-layout:v1:${userId || 'anonymous'}`;
}

export function loadWorkspaceLayoutPrefs(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  userId: string,
  viewportWidth = 1440,
): WorkspaceLayoutPrefs {
  const fallback: WorkspaceLayoutPrefs = {
    leftWidth: defaultLeftPaneWidth(viewportWidth),
    rightWidth: defaultRightPaneWidth(viewportWidth),
    leftCollapsed: false,
    rightCollapsed: false,
    leftTab: 'slides',
  };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(workspaceLayoutStorageKey(userId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayoutPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      leftWidth:
        typeof parsed.leftWidth === 'number' ? clampLeftPaneWidth(parsed.leftWidth) : fallback.leftWidth,
      rightWidth:
        typeof parsed.rightWidth === 'number' ? clampRightPaneWidth(parsed.rightWidth) : fallback.rightWidth,
      leftCollapsed: typeof parsed.leftCollapsed === 'boolean' ? parsed.leftCollapsed : false,
      rightCollapsed: typeof parsed.rightCollapsed === 'boolean' ? parsed.rightCollapsed : false,
      leftTab: parsed.leftTab === 'tasks' ? 'tasks' : 'slides',
    };
  } catch {
    return fallback;
  }
}

export function saveWorkspaceLayoutPrefs(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  userId: string,
  prefs: WorkspaceLayoutPrefs,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      workspaceLayoutStorageKey(userId),
      JSON.stringify({
        leftWidth: clampLeftPaneWidth(prefs.leftWidth),
        rightWidth: clampRightPaneWidth(prefs.rightWidth),
        leftCollapsed: Boolean(prefs.leftCollapsed),
        rightCollapsed: Boolean(prefs.rightCollapsed),
        leftTab: prefs.leftTab === 'tasks' ? 'tasks' : 'slides',
      }),
    );
  } catch {
    // Ignore quota or restricted storage errors
  }
}
