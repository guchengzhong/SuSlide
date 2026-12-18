import { ArrowDown, ArrowUp, ClipboardPaste, Copy, Files, FilePlus2, MonitorPlay, MousePointer2, Sparkles, Trash2, type LucideIcon } from 'lucide-react';
import { ContextMenu } from './CanvasMenu.tsx';

export type SlideMenuAction = 'askPages' | 'copySlides' | 'pasteSlides' | 'duplicateSlide' | 'addSlide' | 'up' | 'down' | 'presentCurrent' | 'deleteSlide';
type Props = {
  point: { x: number; y: number };
  count: number;
  index: number;
  all: boolean;
  selectedCount?: number;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  locked: boolean;
  readOnly: boolean;
  canPaste: boolean;
  canvas?: { onPaste: () => void; onSelectAll: () => void };
  onAction: (action: SlideMenuAction) => void;
  onClose: () => void;
};

export function SlideMenu({
  point,
  count,
  index,
  all,
  selectedCount,
  canMoveUp,
  canMoveDown,
  locked,
  readOnly,
  canPaste,
  canvas,
  onAction,
  onClose,
}: Props) {
  const selCount = Math.max(1, selectedCount ?? (all ? count : 1));
  const isMulti = selCount > 1;
  const moveUpEnabled = !readOnly && (canMoveUp ?? (!all && index > 0));
  const moveDownEnabled = !readOnly && (canMoveDown ?? (!all && index < count - 1));
  const duplicateDisabled = readOnly || count + selCount > 100;
  const addDisabled = readOnly || count >= 100;
  const deleteDisabled = readOnly || locked || count - selCount < 1;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  function item(label: string, Icon: LucideIcon, action: SlideMenuAction, disabled: boolean, keys?: string) {
    return <button type="button" role="menuitem" disabled={disabled} onClick={() => onAction(action)} aria-label={label}>
      <Icon size={15}/><span>{label}</span>{keys && <kbd>{keys}</kbd>}
    </button>;
  }
  return <ContextMenu label={canvas ? '画布右键菜单' : '幻灯片右键菜单'} point={point} onClose={onClose}>
    {canvas && <>
      <button type="button" role="menuitem" disabled={readOnly || !navigator.clipboard?.read} onClick={canvas.onPaste}>
        <ClipboardPaste size={15}/><span>粘贴</span><kbd>{mod}V</kbd>
      </button>
      <button type="button" role="menuitem" onClick={canvas.onSelectAll}>
        <MousePointer2 size={15}/><span>全选对象</span><kbd>{mod}A</kbd>
      </button>
      <div className="canvas-menu-divider" />
    </>}
    {item(all ? '复制全部幻灯片' : isMulti ? `复制 ${selCount} 张幻灯片` : '复制幻灯片', Copy, 'copySlides', readOnly, mod + 'C')}
    {item('粘贴幻灯片', ClipboardPaste, 'pasteSlides', readOnly || !canPaste, mod + 'V')}
    {item(isMulti ? `创建 ${selCount} 张副本` : '创建副本', Files, 'duplicateSlide', duplicateDisabled, mod + 'D')}
    <div className="canvas-menu-divider" />
    {item('新建空白页', FilePlus2, 'addSlide', addDisabled, 'Enter')}
    {item(isMulti ? '上移所选页' : '上移一页', ArrowUp, 'up', !moveUpEnabled, mod + '↑')}
    {item(isMulti ? '下移所选页' : '下移一页', ArrowDown, 'down', !moveDownEnabled, mod + '↓')}
    {isMulti && item(`将 ${selCount} 页交给 Agent`, Sparkles, 'askPages', readOnly)}
    {item('从当前页放映', MonitorPlay, 'presentCurrent', false, 'Shift+F5')}
    <div className="canvas-menu-divider" />
    {item(isMulti ? `删除 ${selCount} 张幻灯片` : '删除幻灯片', Trash2, 'deleteSlide', deleteDisabled, 'Delete')}
  </ContextMenu>;
}
