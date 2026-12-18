import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, Search, X } from 'lucide-react';
import './ShortcutHelp.css';

export type ShortcutCombo =
  | { kind: 'chord'; keys: string[] }
  | { kind: 'keys'; prefix?: string[]; keys: string[] };

export type ShortcutItem = {
  id: string;
  label: string;
  combos: ShortcutCombo[];
  keywords?: string;
};

export type ShortcutGroup = {
  id: string;
  title: string;
  items: ShortcutItem[];
};

const BLOCKING_OVERLAY_SELECTOR = [
  'dialog[open]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '[role="listbox"]',
  '.image-crop-backdrop',
  '.presentation-overlay',
  '.presenter-view',
  '.workspace-menu',
  '.pending-popover',
  '.canvas-menu',
  '.ribbon-popup',
  '.hub-dropdown-menu',
  '.codex-settings-popover',
].join(', ');

export function detectMacPlatform(nav?: {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}): boolean {
  const source =
    nav ??
    (typeof navigator !== 'undefined'
      ? (navigator as Navigator & { userAgentData?: { platform?: string } })
      : undefined);
  if (!source) return false;
  const text = source.userAgentData?.platform || source.platform || source.userAgent || '';
  return /Mac|iPhone|iPad|iPod/i.test(text);
}

const chord = (...keys: string[]): ShortcutCombo => ({ kind: 'chord', keys });
const keySet = (keys: string[], prefix?: string[]): ShortcutCombo => ({ kind: 'keys', prefix, keys });

export function buildShortcutGroups(isMac: boolean): ShortcutGroup[] {
  const mod = isMac ? '⌘' : 'Ctrl';
  return [
    {
      id: 'slides',
      title: '页面与缩略图',
      items: [
        {
          id: 'slide-insert-enter',
          label: '在当前页后插入空白页',
          combos: [chord('Enter')],
          keywords: '缩略图 新页 插入 回车',
        },
        {
          id: 'slide-new',
          label: '新建页面',
          combos: [chord(mod, 'M')],
          keywords: '缩略图 新页 新增 幻灯片 ctrl cmd m',
        },
        {
          id: 'slide-clipboard',
          label: '复制 / 粘贴幻灯片（插在当前页后）',
          combos: [chord(mod, 'C'), chord(mod, 'V')],
          keywords: '复制 粘贴 页面 slide clipboard paste',
        },
        {
          id: 'slide-duplicate',
          label: '直接创建所选页的副本',
          combos: [chord(mod, 'D')],
          keywords: '缩略图 复制页 副本 ctrl cmd d',
        },
        {
          id: 'slide-page-range', label: '连续 / 不连续选择幻灯片',
          combos: [chord('Shift', '单击'), chord(mod, '单击')], keywords: '多页 选区 拖动 调整顺序',
        },
        {
          id: 'slide-select-all',
          label: '全选幻灯片（Esc 退出）',
          combos: [chord(mod, 'A')],
          keywords: '全选所有页面 幻灯片 缩略图 ctrl cmd a',
        },
        {
          id: 'slide-delete',
          label: '删除所选页（至少保留一页）',
          combos: [chord('Delete'), chord('Backspace')],
          keywords: '缩略图 删本页 删除页面 退格',
        },
        {
          id: 'slide-navigate',
          label: '切换页面',
          combos: [
            keySet(['↑', '↓', '←', '→']),
            chord('PageUp'),
            chord('PageDown'),
            chord('Home'),
            chord('End'),
          ],
          keywords: '缩略图 换页 翻页 方向键 上一页 下一页 首尾',
        },
        {
          id: 'slide-reorder',
          label: '上移 / 下移所选页',
          combos: [chord(mod, '↑'), chord(mod, '↓')],
          keywords: '缩略图 移动页面 调整顺序 排序 ctrl cmd 方向键',
        },
      ],
    },
    {
      id: 'canvas',
      title: '画布对象',
      items: [
        {
          id: 'object-select-all',
          label: '全选当前页对象',
          combos: [chord(mod, 'A')],
          keywords: '画布 全选 选择全部 ctrl cmd a',
        },
        {
          id: 'object-cycle',
          label: '选择下一个 / 上一个对象',
          combos: [chord('Tab'), chord('Shift', 'Tab')],
          keywords: '画布 切换选中 遍历 图层',
        },
        {
          id: 'object-duplicate',
          label: '复制所选对象（创建副本）',
          combos: [chord(mod, 'D')],
          keywords: '画布 复制对象 克隆 ctrl cmd d',
        },
        {
          id: 'object-clipboard',
          label: '复制 / 剪切 / 粘贴对象',
          combos: [chord(mod, 'C'), chord(mod, 'X'), chord(mod, 'V')],
          keywords: '画布 剪贴板 ctrl cmd c x v',
        },
        {
          id: 'object-delete',
          label: '删除所选对象',
          combos: [chord('Delete'), chord('Backspace')],
          keywords: '画布 删除元素 移除 退格',
        },
        {
          id: 'object-nudge-1',
          label: '微调移动对象 1 px',
          combos: [keySet(['↑', '↓', '←', '→'])],
          keywords: '画布 方向键 移动 1 像素 微调',
        },
        {
          id: 'object-nudge-10',
          label: '快速移动对象 10 px',
          combos: [keySet(['↑', '↓', '←', '→'], ['Shift'])],
          keywords: '画布 shift 方向键 移动 10 像素',
        },
        {
          id: 'object-group',
          label: '组合 / 取消组合',
          combos: [chord(mod, 'G'), chord('Shift', mod, 'G')],
          keywords: '画布 编组 解组 ctrl cmd shift g',
        },
        {
          id: 'object-edit-text',
          label: '编辑单个选中文本对象',
          combos: [chord('Enter'), chord('F2')],
          keywords: '画布 单文本 进入文字编辑 回车',
        },
      ],
    },
    {
      id: 'text',
      title: '文字编辑',
      items: [
        {
          id: 'text-finish',
          label: '完成文字编辑',
          combos: [chord(mod, 'Enter')],
          keywords: '文本 确认 提交 ctrl cmd enter 回车',
        },
        {
          id: 'text-cancel',
          label: '取消文字编辑',
          combos: [chord('Esc')],
          keywords: '文本 退出 放弃 escape',
        },
        {
          id: 'text-inline-style',
          label: '加粗 / 斜体 / 下划线（文字选区）',
          combos: [chord(mod, 'B'), chord(mod, 'I'), chord(mod, 'U')],
          keywords: '文本 富文本 样式 bold italic underline ctrl cmd b i u',
        },
        {
          id: 'text-align',
          label: '段落左 / 中 / 右对齐',
          combos: [chord(mod, 'L'), chord(mod, 'E'), chord(mod, 'R')],
          keywords: '文本 富文本 段落对齐 左对齐 居中 右对齐 ctrl cmd l e r',
        },
      ],
    },
    {
      id: 'general',
      title: '通用、放映与 Agent',
      items: [
        {
          id: 'find-and-replace', label: '查找 / 替换文稿',
          combos: [chord(mod, 'F'), chord(mod, 'H')], keywords: '查找 搜索 替换 字体 Ctrl F H',
        },
        {
          id: 'general-save',
          label: '保存文稿',
          combos: [chord(mod, 'S')],
          keywords: '立即保存 同步 ctrl cmd s',
        },
        {
          id: 'general-undo-redo',
          label: '撤销 / 重做',
          combos: [chord(mod, 'Z'), chord(mod, 'Y'), chord(mod, 'Shift', 'Z')],
          keywords: '历史 恢复 undo redo ctrl cmd shift z y',
        },
        {
          id: 'present-current',
          label: '从当前页开始放映',
          combos: [chord('Shift', 'F5')],
          keywords: '演示 幻灯片放映 全屏',
        },
        {
          id: 'present-controls',
          label: '放映与演示翻页 / 退出',
          combos: [
            keySet(['←', '→', '↑', '↓']),
            chord('PageUp'),
            chord('PageDown'),
            chord('Home'),
            chord('End'),
            chord('Esc'),
          ],
          keywords: '演示 放映 切换页面 换页 退出放映 方向键 escape',
        },
        {
          id: 'agent-send',
          label: 'Agent 发送消息',
          combos: [chord(mod, 'Enter')],
          keywords: '对话 提交任务 聊天 ctrl cmd enter 回车',
        },
        {
          id: 'help-toggle',
          label: '打开快捷键帮助',
          combos: [chord('?')],
          keywords: '键盘 帮助 说明 shift /',
        },
      ],
    },
  ];
}

function isEditableTarget(node: EventTarget | Element | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  const tag = node.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (node.isContentEditable) return true;
  return Boolean(
    node.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"], .rich-text-editor, .rich-text-shell',
    ),
  );
}

function hasBlockingOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector(BLOCKING_OVERLAY_SELECTOR));
}

function comboSearchText(combo: ShortcutCombo): string {
  if (combo.kind === 'chord') {
    return `${combo.keys.join('+')} ${combo.keys.join(' ')}`;
  }
  const prefix = combo.prefix ? `${combo.prefix.join('+')}+` : '';
  return `${prefix}${combo.keys.join(' ')} ${(combo.prefix ?? []).join(' ')}`;
}

export function filterShortcutGroups(groups: ShortcutGroup[], rawQuery: string): ShortcutGroup[] {
  const terms = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return groups;
  return groups
    .map(group => {
      const items = group.items.filter(item => {
        const haystack = [
          group.title,
          item.label,
          item.keywords ?? '',
          ...item.combos.map(comboSearchText),
        ]
          .join(' ')
          .toLowerCase();
        return terms.every(term => haystack.includes(term));
      });
      return { ...group, items };
    })
    .filter(group => group.items.length > 0);
}

export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const titleId = useId();
  const noticeId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const backdropPointerDownRef = useRef(false);
  const openRef = useRef(false);
  openRef.current = open;

  const isMac = useMemo(() => detectMacPlatform(), []);
  const groups = useMemo(() => buildShortcutGroups(isMac), [isMac]);
  const filteredGroups = useMemo(() => filterShortcutGroups(groups, query), [groups, query]);

  const restoreFocus = useCallback(() => {
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous && previous.isConnected && typeof previous.focus === 'function') {
      previous.focus({ preventScroll: true });
    } else {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const closeDialog = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    const dialog = dialogRef.current;
    if (dialog?.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    }
    setOpen(false);
    restoreFocus();
  }, [restoreFocus]);

  const openDialog = useCallback(() => {
    if (openRef.current) return;
    previousFocusRef.current =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : triggerRef.current;
    setQuery('');
    setOpen(true);
  }, []);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (openRef.current) return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const isQuestionMark = event.key === '?' || (event.key === '/' && event.shiftKey);
      if (!isQuestionMark) return;
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      if (hasBlockingOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      openDialog();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [openDialog]);

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    }
    searchInputRef.current?.focus({ preventScroll: true });

    const onCancel = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      closeDialog();
    };

    const onNativeClose = () => {
      if (openRef.current) {
        openRef.current = false;
        setOpen(false);
        restoreFocus();
      }
    };

    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (!openRef.current) return;
      if (event.isComposing || event.keyCode === 229) {
        event.stopPropagation();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
        return;
      }
      if (event.key === 'Tab') {
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'input:not(:disabled), button:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length > 0) {
          const index = focusables.indexOf(document.activeElement as HTMLElement);
          if (event.shiftKey && index <= 0) {
            event.preventDefault();
            focusables[focusables.length - 1]?.focus();
          } else if (!event.shiftKey && (index === -1 || index === focusables.length - 1)) {
            event.preventDefault();
            focusables[0]?.focus();
          }
        }
        event.stopPropagation();
        return;
      }
      event.stopPropagation();
    };

    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onNativeClose);
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onNativeClose);
      document.removeEventListener('keydown', onDocumentKeyDown);
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      }
    };
  }, [open, closeDialog, restoreFocus]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="shortcut-help-trigger"
        data-testid="shortcut-help-trigger"
        aria-label="快捷键"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="键盘快捷键 (?)"
        onClick={openDialog}
      >
        <Keyboard size={12} strokeWidth={1.8} />
        <span className="shortcut-help-trigger-label">快捷键</span>
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <dialog
            ref={dialogRef}
            className="shortcut-help-dialog"
            data-testid="shortcut-help-dialog"
            aria-labelledby={titleId}
            aria-describedby={noticeId}
            onPointerDown={event => {
              event.stopPropagation();
              backdropPointerDownRef.current = event.target === dialogRef.current;
            }}
            onClick={event => {
              event.stopPropagation();
              if (event.target === dialogRef.current && backdropPointerDownRef.current) {
                closeDialog();
              }
              backdropPointerDownRef.current = false;
            }}
          >
            <div className="shortcut-help-surface">
              <header className="shortcut-help-header">
                <h2 id={titleId} className="shortcut-help-title">
                  <Keyboard size={15} strokeWidth={1.8} />
                  <span>键盘快捷键</span>
                </h2>
                <button
                  type="button"
                  className="shortcut-help-close"
                  data-testid="shortcut-help-close"
                  aria-label="关闭快捷键帮助"
                  title="关闭 (Esc)"
                  onClick={closeDialog}
                >
                  <X size={15} />
                </button>
              </header>
              <div className="shortcut-help-toolbar">
                <div className="shortcut-help-search">
                  <Search size={13} />
                  <input
                    ref={searchInputRef}
                    type="text"
                    role="searchbox"
                    className="shortcut-help-search-input"
                    data-testid="shortcut-help-search"
                    aria-label="搜索快捷键"
                    placeholder="搜索功能或按键…"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="shortcut-help-search-clear"
                      aria-label="清空搜索"
                      title="清空搜索"
                      onClick={() => {
                        setQuery('');
                        searchInputRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <p id={noticeId} className="shortcut-help-notice">
                  先点击左侧缩略图，页面操作只影响该页
                </p>
              </div>
              <div className="shortcut-help-body" tabIndex={-1}>
                {filteredGroups.length === 0 ? (
                  <div className="shortcut-help-empty">未找到匹配的快捷键</div>
                ) : (
                  filteredGroups.map(group => (
                    <section key={group.id} className="shortcut-help-group" aria-label={group.title}>
                      <h3 className="shortcut-help-group-title">{group.title}</h3>
                      <ul className="shortcut-help-list">
                        {group.items.map(item => (
                          <li key={item.id} className="shortcut-help-row">
                            <span className="shortcut-help-action">{item.label}</span>
                            <span className="shortcut-help-combos">
                              {item.combos.map((combo, comboIdx) => (
                                <span key={comboIdx} className="shortcut-help-combo">
                                  {comboIdx > 0 && (
                                    <span className="shortcut-help-sep" aria-hidden="true">
                                      /
                                    </span>
                                  )}
                                  {combo.kind === 'chord' ? (
                                    combo.keys.map((keyLabel, keyIdx) => (
                                      <span key={keyIdx} className="shortcut-help-combo">
                                        {keyIdx > 0 && (
                                          <span className="shortcut-help-plus" aria-hidden="true">
                                            +
                                          </span>
                                        )}
                                        <kbd className="shortcut-help-kbd">{keyLabel}</kbd>
                                      </span>
                                    ))
                                  ) : (
                                    <>
                                      {combo.prefix?.map((prefixKey, pIdx) => (
                                        <span key={`p-${pIdx}`} className="shortcut-help-combo">
                                          {pIdx > 0 && (
                                            <span className="shortcut-help-plus" aria-hidden="true">
                                              +
                                            </span>
                                          )}
                                          <kbd className="shortcut-help-kbd">{prefixKey}</kbd>
                                          <span className="shortcut-help-plus" aria-hidden="true">
                                            +
                                          </span>
                                        </span>
                                      ))}
                                      {combo.keys.map((keyLabel, keyIdx) => (
                                        <kbd key={keyIdx} className="shortcut-help-kbd">
                                          {keyLabel}
                                        </kbd>
                                      ))}
                                    </>
                                  )}
                                </span>
                              ))}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))
                )}
              </div>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
