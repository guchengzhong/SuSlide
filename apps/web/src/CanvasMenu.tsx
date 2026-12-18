import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, ArrowLeftRight, ArrowUpDown, ArrowUpToLine, BringToFront, ClipboardPaste, Copy, Group, Ungroup, Eye, EyeOff, Lock, LockOpen, Minus, MousePointer2, Scissors, SendToBack, Trash2, type LucideIcon } from 'lucide-react';
import type { RibbonAction } from './Ribbon.tsx';

type Props = { point: { x: number; y: number }; selectedCount: number; canUngroup: boolean; locked: boolean; hidden: boolean; readOnly: boolean; canPaste: boolean;
  onAction: (action: RibbonAction) => void; onClose: () => void };
export function ContextMenu({ label, point, onClose, children }: {
  label: string; point: Props['point']; onClose: () => void; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(point);
  useLayoutEffect(() => {
    const bounds = root.current!.getBoundingClientRect();
    setPosition({ x: Math.max(8, Math.min(point.x, innerWidth - bounds.width - 8)), y: Math.max(8, Math.min(point.y, innerHeight - bounds.height - 8)) });
    root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [point]);
  useEffect(() => {
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) onClose(); };
    // A thumbnail can scroll into view before the browser delivers contextmenu.
    // Dismiss on the next user gesture, not a delayed scroll from that selection.
    document.addEventListener('pointerdown', outside);
    document.addEventListener('wheel', outside, { capture: true, passive: true });
    document.addEventListener('touchmove', outside, { capture: true, passive: true });
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('wheel', outside, true);
      document.removeEventListener('touchmove', outside, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return <div ref={root} className="canvas-menu" role="menu" aria-label={label} style={{ left: position.x, top: position.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const buttons = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }}>
    {children}
  </div>;
}

export function CanvasMenu({ point, selectedCount, canUngroup, locked, hidden, readOnly, canPaste, onAction, onClose }: Props) {
  const disabled = readOnly || !selectedCount || locked;
  const copyDisabled = readOnly || !selectedCount;
  function item(label: string, Icon: LucideIcon, action: RibbonAction, unavailable = disabled, shortcut?: string) {
    return <button type="button" role="menuitem" aria-label={label} aria-keyshortcuts={shortcut?.replace('Ctrl', 'Control')} disabled={unavailable} onClick={() => { onAction(action); onClose(); }}><Icon size={15} /><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</button>;
  }
  return <ContextMenu label="画布右键菜单" point={point} onClose={onClose}>
    {item('复制', Copy, 'copy', copyDisabled, 'Ctrl+C')}{item('剪切', Scissors, 'cut', disabled, 'Ctrl+X')}
    {item('粘贴', ClipboardPaste, 'paste', readOnly || !canPaste, 'Ctrl+V')}{item('创建副本', Copy, 'duplicateObject', copyDisabled, 'Ctrl+D')}
    <div className="canvas-menu-divider" />
    {item('组合对象', Group, 'group', readOnly || locked || selectedCount < 2, 'Ctrl+G')}{item('取消组合', Ungroup, 'ungroup', readOnly || locked || !canUngroup, 'Ctrl+Shift+G')}
    {item(locked ? '解锁对象' : '锁定对象', locked ? LockOpen : Lock, 'toggleLock', copyDisabled)}{item(hidden ? '显示对象' : '隐藏对象', hidden ? Eye : EyeOff, 'toggleVisibility')}
    <div className="canvas-menu-divider" />
    {item('置于顶层', BringToFront, 'front')}{item('置于底层', SendToBack, 'back')}
    <div className="canvas-menu-divider" />
    {item('左对齐', AlignLeft, 'alignLeft')}{item('水平居中', AlignCenter, 'alignCenter')}
    {item('顶端对齐', ArrowUpToLine, 'alignTop')}{item('垂直居中', Minus, 'alignMiddle')}
    {item('水平等距', ArrowLeftRight, 'distributeHorizontal', readOnly || locked || selectedCount < 3)}{item('垂直等距', ArrowUpDown, 'distributeVertical', readOnly || locked || selectedCount < 3)}
    <div className="canvas-menu-divider" />
    {item('全选对象', MousePointer2, 'selectAll', false, 'Ctrl+A')}{item('删除对象', Trash2, 'deleteObject', disabled, 'Delete')}
  </ContextMenu>;
}
