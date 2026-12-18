import { FormatBrushButton, type FormatBrushControls, type FormatSelection } from './formatBrush.tsx';
import { useEffect, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowDownToLine, ArrowLeftToLine,
  ArrowRightToLine, ArrowUp, ArrowUpToLine, ArrowLeftRight, ArrowUpDown, Bold, BringToFront, Check,
  ChevronDown, Circle, ClipboardPaste, Copy, Crop, Download, FileInput, FilePlus2, FileText, RefreshCw,
  FolderOpen, Grid2X2, Group as GroupIcon, Ungroup, Eye, EyeOff, Lock, LockOpen, ImagePlus, Italic, IndentDecrease, IndentIncrease, List, ListOrdered, Layers, Magnet, Maximize2, Minus, MousePointer2,
  PanelLeft, PanelRight, Monitor, Play, Plus, RotateCcw, RotateCw, Ruler, Save, Scissors,
  SendToBack, Sparkles, Square, TextCursorInput, Trash2, Type, Underline, ZoomIn,
  ZoomOut, Search, Replace, ShieldCheck, GalleryHorizontal, Link, Users, MessageSquare, History, ChartColumn, Table2, LayoutTemplate, Palette, Hash, Triangle, RectangleHorizontal, MoveUpRight, Cable, type LucideIcon,
} from 'lucide-react';
import type { Deck, Element, Geometry, Slide, Style } from '@suslide/document';
import { hasTextBody, layoutLabels, layoutSlots, attachedLine, imageOptions } from '@suslide/document';
import {
  isWorkerEffectivelyOnline,
  type HubWorker,
} from './agentHubModel.ts';
import { ColorInput, CommitField, IconButton } from './ui.tsx';
import './Ribbon.css';

export type RibbonAction =
  | 'versionHistory' | 'newDeck' | 'importPptx' | 'openDecks' | 'renameDeck' | 'save' | 'export' | 'exportPdf' | 'openShare' | 'undo' | 'redo'
  | 'cut' | 'copy' | 'paste' | 'duplicateObject' | 'deleteObject' | 'selectAll' | 'group' | 'ungroup' | 'toggleLock' | 'toggleVisibility'
  | 'addSlide' | 'duplicateSlide' | 'deleteSlide' | 'addChart' | 'editChart' | 'addTable' | 'editTable' | 'addText' | 'addImage' | 'addRect' | 'addEllipse' | 'addRoundRect' | 'addTriangle' | 'addLine' | 'addArrow' | 'connectObjects'
  | 'front' | 'back' | 'forward' | 'backward'
  | 'alignLeft' | 'alignCenter' | 'alignRight' | 'alignTop' | 'alignMiddle' | 'alignBottom'
  | 'distributeHorizontal' | 'distributeVertical'
  | 'rotateLeft' | 'rotateRight' | 'resetRotation'
  | 'listBullet' | 'listNumber' | 'indentText' | 'outdentText'
  | 'cropImage' | 'replaceImage' | 'clearImage' | 'resetImage' | 'imageContain' | 'imageCover' | 'imageStretch'
  | 'restoreThemeStyle' | 'themeBackground' | 'editLogo' | 'editLayout' | 'resetLayout' | 'detachPlaceholder' | 'editTheme' | 'editFooter'
  | 'presentStart' | 'presentCurrent' | 'presenter' | 'toggleNotes' | 'openProperties' | 'openAgent' | 'openTaskList' | 'openComments' | 'openCollaboration' | 'openDesignResources'
  | 'findText' | 'replaceText' | 'replaceFont' | 'checkCompatibility' | 'openCheck' | 'openLibrary' | 'browseSlides' | 'askPages'
  | 'connectAgent' | 'newAgentTask' | 'openAgentActivity' | 'copyAgentPrompt' | 'reviewProposal' | 'returnFormal';
export type SlideLayout = import('@suslide/document').LayoutName;
export type ViewOptions = { grid: boolean; guides: boolean; rulers: boolean; snap: boolean; thumbnails: boolean; inspector: boolean; notes: boolean };
export type PagePalette = { name: string; background: string; heading: string; text: string; accent: string };
export const pagePalettes: PagePalette[] = [
  { name: '清透蓝', background: '#FFFFFF', heading: '#17213B', text: '#68748D', accent: '#536FE7' },
  { name: '暖纸色', background: '#FBF7EF', heading: '#453E35', text: '#81776A', accent: '#C68D55' },
  { name: '森林绿', background: '#F1F7F4', heading: '#234C3B', text: '#658173', accent: '#4D9577' },
  { name: '午夜蓝', background: '#19243B', heading: '#F5F7FC', text: '#B6C4DE', accent: '#8AA5FF' },
];
type Props = {
  brush: FormatBrushControls;
  batchStyle?: FormatSelection;
  canCreateDocument: boolean; deck: Deck; slide: Slide; element?: Element; selectedCount: number; readOnly: boolean; editingText: boolean;
  selectedLabel?: string; canUngroup: boolean; locked: boolean; hidden: boolean;
  alignmentTarget: 'slide' | 'selection'; onAlignmentTarget: (value: 'slide' | 'selection') => void;
  canPaste: boolean; processing: boolean; canShare: boolean;
  onAction: (action: RibbonAction) => void;
  onStyle: (patch: Partial<Style>, base?: Deck) => void;
  onGeometry: (patch: Partial<Geometry>, base?: Deck) => void;
  onNewSlide: (layout: SlideLayout) => void;
  onPalette: (palette: PagePalette) => void;
  onBackground: (color: string) => void;
  zoom: 'fit' | number; fitPercent: number; onZoom: (zoom: 'fit' | number) => void;
  view: ViewOptions; onView: (name: keyof ViewOptions, value: boolean) => void;
  pendingCount: number; follow: boolean; onFollow: (value: boolean) => void; inPreview: boolean;
  canEdit?: boolean;
  workers?: HubWorker[];
  selectedPages: number;
  canDeletePages: boolean;
  overview: boolean;
};
const tabs = [
  ['home', '开始'], ['insert', '插入'], ['design', '设计'], ['arrange', '排列'],
  ['slideshow', '放映'], ['review', '审阅'], ['view', '视图'], ['agent', 'Agent'],
] as const;
type Tab = typeof tabs[number][0] | 'picture' | 'table' | 'chart';
function Group({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return <section className={`ribbon-group ${className}`} aria-label={title}>
    <div className="ribbon-group-controls">{children}</div><div className="ribbon-group-title">{title}</div>
  </section>;
}
function Button({ icon: Icon, children, large = false, active = false, className = '', ...props }: {
  icon: LucideIcon; children: ReactNode; large?: boolean; active?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`ribbon-button ${large ? 'large' : ''} ${active ? 'active' : ''} ${className}`}
    title={props.title ?? (typeof children === 'string' ? children : undefined)} {...props}>
    <Icon size={large ? 28 : 16} strokeWidth={1.8} /><span>{children}</span>
  </button>;
}
function Toggle({ icon, label, checked, onClick }: { icon: LucideIcon; label: string; checked: boolean; onClick: () => void }) {
  return <Button icon={icon} aria-pressed={checked} onClick={onClick} className="ribbon-toggle"><span className={`ribbon-checkbox ${checked ? 'checked' : ''}`}>{checked && <Check size={10} />}</span>{label}</Button>;
}
const isMacRibbon =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent ||
      '',
  );
const modKey = isMacRibbon ? '⌘' : 'Ctrl';

export function Ribbon(p: Props) {
  const [tab, setTab] = useState<Tab>('home');
  const [menu, setMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const visibleTabs: readonly (readonly [Tab, string])[] = p.element?.type === 'chart' ? [...tabs.slice(0, 3), ['chart', '图表工具'], ...tabs.slice(3)] : p.element?.type === 'table' ? [...tabs.slice(0, 3), ['table', '表格工具'], ...tabs.slice(3)] : p.element?.type === 'image' ? [...tabs.slice(0, 3), ['picture', '图片格式'], ...tabs.slice(3)] : tabs;
  useEffect(() => { if (p.element?.type === 'chart') setTab('chart'); else if (p.element?.type === 'table') setTab('table'); else if (p.element?.type === 'image') setTab('picture'); else if (tab === 'picture' || tab === 'table' || tab === 'chart') setTab('home'); }, [p.element?.id, p.element?.type]);
  const trigger = useRef<HTMLElement | null>(null);
  const multi = p.batchStyle;
  const mixed = multi?.mixed;
  const textDisabled = p.readOnly || (multi ? !multi.textCount : p.locked || !hasTextBody(p.element?.type));
  const objectDisabled = p.readOnly || !p.selectedCount || p.locked;
  const singleDisabled = p.readOnly || p.locked || !p.element || Boolean(p.element && attachedLine(p.element));
  const rotationDisabled = singleDisabled || p.element?.type === 'table' || p.element?.type === 'chart';
  const clipboardDisabled = p.readOnly || !p.selectedCount || p.editingText;
  const shapeDisabled = p.readOnly || p.locked || !p.element || !['rect', 'ellipse', 'roundRect', 'triangle', 'line', 'path'].includes(p.element.type);
  const fillDisabled = multi ? p.readOnly || !multi.fillCount : shapeDisabled;
  const strokeDisabled = multi ? p.readOnly || !multi.strokeCount : shapeDisabled;
  const style = multi?.style ?? p.element?.style;
  const fontSize = style?.fontSizePt ?? 24;
  const currentZoom = p.zoom === 'fit' ? p.fitPercent : p.zoom;
  const zoom = (delta: number) => p.onZoom(Math.max(25, Math.min(200, currentZoom + delta)));
  const canConnectOrDispatch = Boolean(p.canEdit ?? !p.readOnly);
  const workers = p.workers ?? [];
  const onlineWorkers = workers.filter(isWorkerEffectivelyOnline);
  function act(action: RibbonAction) { setMenu(null); p.onAction(action); }
  function toggleMenu(id: string, event: MouseEvent<HTMLElement>) {
    if (menu?.id === id) { setMenu(null); return; }
    const bounds = event.currentTarget.getBoundingClientRect();
    const parent = root.current!.getBoundingClientRect();
    trigger.current = event.currentTarget;
    setMenu({ id, left: Math.min(bounds.left - parent.left, parent.width - 280), top: bounds.bottom - parent.top + 4 });
  }
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setMenu(null); };
    const keyboard = (event: KeyboardEvent) => {
      const inInput = (event.target as HTMLElement | null)?.tagName === 'INPUT';
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
        trigger.current?.focus();
        return;
      }
      if (!inInput && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const items = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
        if (!items.length) return;
        event.preventDefault();
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keyboard); };
  }, [menu]);

  const action = (name: RibbonAction) => () => act(name);
  const menuItem = (label: string, Icon: LucideIcon, name: RibbonAction, disabled = false, shortcut?: string) =>
    <button role="menuitem" title={shortcut ? `${label} (${shortcut})` : undefined} disabled={disabled} onClick={action(name)}><Icon size={16} /><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</button>;
  const slideControls = <>
    <div className="ribbon-split">
      <Button icon={FilePlus2} large disabled={p.readOnly} title={`新建页面 (${modKey}+M)`} onClick={action('addSlide')}>新建页面</Button>
      <button className="ribbon-split-arrow" aria-label="选择新建页面版式" aria-haspopup="menu" aria-expanded={menu?.id === 'layouts'} disabled={p.readOnly} onClick={event => toggleMenu('layouts', event)}><ChevronDown size={12} /></button>
    </div>
    <div className="ribbon-stack"><Button icon={Copy} disabled={p.readOnly || p.selectedPages + p.deck.slides.length > 100} title={`复制所选页（缩略图聚焦时 ${modKey}+D）`} onClick={action('duplicateSlide')}>{p.selectedPages>1 ? `复制 ${p.selectedPages} 页` : '复制当前页'}</Button><Button icon={Trash2} disabled={p.readOnly || !p.canDeletePages} title="删除所选页（缩略图聚焦时 Delete / Backspace）" onClick={action('deleteSlide')}>{p.selectedPages>1 ? `删除 ${p.selectedPages} 页` : '删除当前页'}</Button></div><div className="ribbon-stack"><Button icon={LayoutTemplate} disabled={p.readOnly} onClick={action('editLayout')}>{p.selectedPages>1 ? '所选页版式' : '更改版式'}</Button><Button icon={RefreshCw} disabled={p.readOnly || !p.slide.layout} onClick={action('resetLayout')}>重置版式</Button></div>
  </>;
  const textControls = <div className="ribbon-font-controls">
    <div className="ribbon-font-row"><select aria-label="功能区字体" disabled={textDisabled} value={mixed?.has('fontFamily') ? '' : style?.fontFamily ?? 'Noto Sans CJK SC'} onChange={event => p.onStyle({ fontFamily: event.target.value })}>{mixed?.has('fontFamily') && <option value="" disabled>多种字体</option>}<option value="Noto Sans CJK SC">Noto 简体中文</option><option value="Arial">Arial</option>{style?.fontFamily && !['Arial', 'Noto Sans CJK SC'].includes(style.fontFamily) && <option value={style.fontFamily}>{style.fontFamily}</option>}</select>
      <CommitField label="功能区字号" type="number" className="ribbon-font-size" placeholder="多种" value={mixed?.has('fontSizePt') ? '' : fontSize} min={6} max={144} deck={p.deck} disabled={textDisabled} onCommit={(value, base) => { if (Number(value) >= 6 && Number(value) <= 144) p.onStyle({ fontSizePt: Number(value) }, base); }} />
      <IconButton label="增大字号" disabled={textDisabled || fontSize >= 144} onClick={() => p.onStyle({ fontSizePt: Math.min(144, fontSize + 2) })}><span className="font-grow">A<sup>+</sup></span></IconButton>
      <IconButton label="减小字号" disabled={textDisabled || fontSize <= 6} onClick={() => p.onStyle({ fontSizePt: Math.max(6, fontSize - 2) })}><span className="font-grow small">A<sup>−</sup></span></IconButton>
    </div>
    <div className="ribbon-font-row"><IconButton label="加粗" title={`加粗 (${modKey}+B)`} active={style?.bold} aria-pressed={mixed?.has('bold') ? 'mixed' : Boolean(style?.bold)} disabled={textDisabled} onClick={() => p.onStyle({ bold: !style?.bold })}><Bold size={16} /></IconButton><IconButton label="斜体" title={`斜体 (${modKey}+I)`} active={style?.italic} aria-pressed={mixed?.has('italic') ? 'mixed' : Boolean(style?.italic)} disabled={textDisabled} onClick={() => p.onStyle({ italic: !style?.italic })}><Italic size={16} /></IconButton><IconButton label="下划线" title={`下划线 (${modKey}+U)`} active={style?.underline} aria-pressed={mixed?.has('underline') ? 'mixed' : Boolean(style?.underline)} disabled={textDisabled} onClick={() => p.onStyle({ underline: !style?.underline })}><Underline size={16} /></IconButton>
      <div className="ribbon-inline-divider" /><label className={`ribbon-color ${textDisabled ? 'disabled' : ''}`} title={mixed?.has('color') ? '多种文字颜色' : '文字颜色'} data-mixed={mixed?.has('color')}><span style={{ borderBottomColor: style?.color ?? '#17213B' }}>A</span><ColorInput key={p.element?.id} aria-label="功能区文字颜色" disabled={textDisabled} value={style?.color ?? '#17213B'} onChange={event => p.onStyle({ color: event.target.value })} /></label>
      <Button icon={TextCursorInput} disabled={textDisabled} onClick={action('openProperties')}>文字属性</Button>
    </div>
  </div>;
  const alignControls = <><div className="ribbon-stack">
    <div className="ribbon-font-row">{(['left', 'center', 'right'] as const).map((align, i) => {
      const Icon = [AlignLeft, AlignCenter, AlignRight][i];
      const alignLabel = ['文字左对齐', '文字居中', '文字右对齐'][i];
      return <IconButton key={align} label={alignLabel} title={`${alignLabel}（文字编辑时 ${modKey}+${['L', 'E', 'R'][i]}）`} active={style?.align === align} disabled={textDisabled} onClick={() => p.onStyle({ align })}><Icon size={16} /></IconButton>;
    })}</div>
    <label className="ribbon-spacing"><span>行距</span><select aria-label="功能区行距" disabled={textDisabled} value={mixed?.has('lineHeight') ? '' : style?.lineHeight ?? 1.2} onChange={event => p.onStyle({ lineHeight: Number(event.target.value) })}>{mixed?.has('lineHeight') && <option value="" disabled>多种</option>}{[...new Set([1, 1.2, 1.5, 2, style?.lineHeight ?? 1.2])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value} 倍</option>)}</select></label>
  </div><div className="ribbon-stack"><div className="ribbon-font-row"><IconButton label="项目符号" disabled={textDisabled || !!multi} onClick={action('listBullet')}><List size={17} /></IconButton><IconButton label="编号列表" disabled={textDisabled || !!multi} onClick={action('listNumber')}><ListOrdered size={17} /></IconButton></div><div className="ribbon-font-row"><IconButton label="减少缩进" disabled={textDisabled || !!multi} onClick={action('outdentText')}><IndentDecrease size={17} /></IconButton><IconButton label="增加缩进" disabled={textDisabled || !!multi} onClick={action('indentText')}><IndentIncrease size={17} /></IconButton></div></div><label className="ribbon-vertical-align">垂直对齐<select aria-label="文字垂直对齐" disabled={textDisabled} value={mixed?.has('valign') ? '' : style?.valign ?? 'top'} onChange={event => p.onStyle({ valign: event.target.value as Style['valign'] })}>{mixed?.has('valign') && <option value="" disabled>多种</option>}<option value="top">顶端对齐</option><option value="middle">垂直居中</option><option value="bottom">底端对齐</option></select></label></>;
  const shapeControls = <div className="ribbon-stack"><Button icon={Square} disabled={p.readOnly} aria-haspopup="menu" aria-expanded={menu?.id === 'shapes'} onClick={event => toggleMenu('shapes', event)}>形状 <ChevronDown size={11} /></Button>
    <div className="ribbon-font-row"><label className={`ribbon-color fill-color ${fillDisabled ? 'disabled' : ''}`} data-mixed={mixed?.has('fill')} title="形状填充"><span style={{ background: style?.fill ?? '#E7EEFF' }} /><ColorInput key={p.element?.id} aria-label="功能区形状填充" disabled={fillDisabled} value={style?.fill ?? '#E7EEFF'} onChange={event => p.onStyle({ fill: event.target.value, fillOpacity: 1 })} /></label><span className="ribbon-small-label">填充</span><label className={`ribbon-color fill-color ${strokeDisabled ? 'disabled' : ''}`} data-mixed={mixed?.has('stroke')} title="形状描边"><span style={{ border: `2px solid ${style?.stroke ?? '#536FE7'}`, background: '#FFFFFF' }} /><ColorInput key={p.element?.id} aria-label="功能区形状描边" disabled={strokeDisabled} value={style?.stroke ?? '#536FE7'} onChange={event => p.onStyle({ stroke: event.target.value, strokeOpacity: 1, ...(multi ? {} : {strokeWidth: Math.max(1, style?.strokeWidth ?? 0)}) })} /></label><span className="ribbon-small-label">描边</span></div>
  </div>;
  return <div className="office-ribbon" ref={root} onPointerDown={event => { if (p.editingText && (event.target as HTMLElement).closest('button')) event.preventDefault(); }}>
    <nav className="ribbon-navigation" aria-label="演示文稿菜单">
      <button className={`ribbon-file-tab ${menu?.id === 'file' ? 'selected' : ''}`} aria-haspopup="menu" aria-expanded={menu?.id === 'file'} onClick={event => toggleMenu('file', event)}>文件</button>
      <div className="ribbon-tablist" role="tablist" aria-label="功能区选项卡" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const focused = (event.target as HTMLElement).closest('[role="tab"]')?.id;
        const focusedIndex = visibleTabs.findIndex(item => `ribbon-tab-${item[0]}` === focused);
        const current = focusedIndex >= 0 ? focusedIndex : visibleTabs.findIndex(item => item[0] === tab);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? visibleTabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + visibleTabs.length) % visibleTabs.length;
        setTab(visibleTabs[index][0]); setMenu(null);
        if (visibleTabs[index][0] === 'agent') p.onAction('openAgent');
        root.current?.querySelector<HTMLButtonElement>(`#ribbon-tab-${visibleTabs[index][0]}`)?.focus();
      }}>
        {visibleTabs.map(([id, label]) => <button key={id} id={`ribbon-tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="ribbon-panel" tabIndex={tab === id ? 0 : -1} className={tab === id ? 'selected' : ''} onClick={() => { setTab(id); setMenu(null); if (id === 'agent') p.onAction('openAgent'); }}>{id === 'agent' && <Sparkles size={13} />}{label}{id === 'agent' && p.pendingCount > 0 && <span className="ribbon-tab-count">{p.pendingCount}</span>}</button>)}
      </div>
      <div className="ribbon-context-label">{p.inPreview ? '正在审阅 Agent 草稿' : p.selectedLabel ? `已选择 · ${p.selectedLabel}` : p.selectedCount > 1 ? `已选择 ${p.selectedCount} 个对象` : p.element ? `已选择 · ${p.element.name}` : '选择对象以使用格式工具'}</div>
    </nav>
    <div className="ribbon-panel" id="ribbon-panel" role="tabpanel" aria-labelledby={`ribbon-tab-${tab}`}>
      {tab === 'home' && <>
        <Group title="剪贴板"><FormatBrushButton brush={p.brush} /><Button icon={ClipboardPaste} large disabled={p.readOnly || !p.canPaste} title={`粘贴 (${modKey}+V)`} onClick={action('paste')}>粘贴</Button><div className="ribbon-stack"><Button icon={Scissors} disabled={clipboardDisabled || p.locked} title={`剪切 (${modKey}+X)`} onClick={action('cut')}>剪切</Button><Button icon={Copy} disabled={clipboardDisabled} title={`复制对象 (${modKey}+C)`} onClick={action('copy')}>复制对象</Button></div></Group>
        <Group title="幻灯片">{slideControls}</Group>
        <Group title="字体">{textControls}</Group>
        <Group title="段落">{alignControls}</Group>
        <Group title="绘图">{shapeControls}</Group>
        <Group title="文字"><div className="ribbon-stack">
          <Button icon={Search} title={`查找 (${modKey}+F)`} onClick={action('findText')}>查找</Button>
          <Button icon={Replace} title={`替换 (${modKey}+H)`} disabled={p.readOnly} onClick={action('replaceText')}>替换</Button>
        </div></Group>
        <Group title="编辑"><div className="ribbon-stack"><Button icon={Copy} disabled={clipboardDisabled} title={`创建副本 (${modKey}+D)`} onClick={action('duplicateObject')}>创建副本</Button><Button icon={Trash2} disabled={objectDisabled} title="删除对象 (Delete / Backspace)" onClick={action('deleteObject')}>删除对象</Button></div></Group>
      </>}
      {tab === 'insert' && <>
        <Group title="页面">{slideControls}</Group>
        <Group title="文字与图片"><Button icon={Type} large disabled={p.readOnly} onClick={action('addText')}>文本</Button><Button icon={ImagePlus} large disabled={p.readOnly} onClick={action('addImage')}>图片</Button></Group>
        <Group title="表格"><Button icon={Table2} large disabled={p.readOnly} onClick={action('addTable')}>表格</Button></Group>
        <Group title="数据图表"><Button icon={ChartColumn} large disabled={p.readOnly} onClick={action('addChart')}>图表</Button></Group>
        <Group title="素材"><Button icon={Layers} large onClick={action('openLibrary')}>素材库</Button></Group>
        <Group title="基础形状"><div className="ribbon-stack"><Button icon={Square} disabled={p.readOnly} onClick={action('addRect')}>矩形</Button><Button icon={RectangleHorizontal} disabled={p.readOnly} onClick={action('addRoundRect')}>圆角矩形</Button></div><div className="ribbon-stack"><Button icon={Circle} disabled={p.readOnly} onClick={action('addEllipse')}>椭圆</Button><Button icon={Triangle} disabled={p.readOnly} onClick={action('addTriangle')}>三角形</Button></div></Group>
        <Group title="线条与连接"><div className="ribbon-stack"><Button icon={Minus} disabled={p.readOnly} onClick={action('addLine')}>直线</Button><Button icon={MoveUpRight} disabled={p.readOnly} onClick={action('addArrow')}>箭头</Button></div><Button icon={Cable} large disabled={p.readOnly || p.selectedCount !== 2} onClick={action('connectObjects')}>连接所选对象</Button></Group>
        <Group title="页眉与页脚"><Button icon={Hash} large disabled={p.readOnly} onClick={action('editFooter')}>页码与页脚</Button></Group>
      </>}
      {tab === 'design' && <>
        <Group title="版式与字体"><div className="ribbon-stack">
          <Button icon={LayoutTemplate} disabled={p.readOnly} onClick={action('editLayout')}>{p.selectedPages>1 ? '所选页版式' : '更改版式'}</Button>
          <Button icon={Type} disabled={p.readOnly} onClick={action('replaceFont')}>替换字体</Button>
        </div></Group>
        <Group title="整稿样式"><Button icon={Palette} large disabled={p.readOnly} onClick={action('editTheme')}>整稿主题</Button><Button icon={ImagePlus} large disabled={p.readOnly} onClick={action('editLogo')}>整稿 Logo</Button></Group>
        <Group title={p.selectedPages > 1 ? `所选 ${p.selectedPages} 页配色` : '当前页配色'} className="palette-gallery">{pagePalettes.map(palette => <button key={palette.name} aria-label={palette.name} disabled={p.readOnly} className="palette-choice" onClick={() => p.onPalette(palette)} title={`应用${palette.name}到${p.selectedPages>1 ? '所选页面' : '当前页'}，保留内容与位置`}><span className="palette-mini" aria-hidden="true" style={{ background: palette.background }}><b style={{ color: palette.heading }}>Aa</b><i style={{ background: palette.accent }} /><i style={{ background: palette.text }} /></span><span>{palette.name}</span></button>)}</Group>
        <Group title="背景"><div className="ribbon-stack"><label className={`ribbon-background-control ${p.readOnly ? 'disabled' : ''}`}><span style={{ background: p.slide.background }} /><span>{p.selectedPages > 1 ? `${p.selectedPages} 页背景` : '背景颜色'}</span><ColorInput key={p.slide.id} aria-label="功能区页面背景" disabled={p.readOnly} value={p.slide.background} onChange={event => p.onBackground(event.target.value)} /></label><Button icon={Square} disabled={p.readOnly} onClick={() => p.onBackground('#FFFFFF')}>恢复白色</Button><Button icon={Palette} disabled={p.readOnly || !p.deck.theme} onClick={action('themeBackground')}>使用主题背景</Button></div></Group>
        <Group title="页面"><div className="ribbon-page-ratio"><span /><div>宽屏<br /><strong>16:9</strong></div></div></Group>
      </>}
      {tab === 'arrange' && <>
        <Group title="选择"><Button icon={MousePointer2} large disabled={p.editingText} title={`全选对象 (${modKey}+A)`} onClick={action('selectAll')}>全选对象</Button></Group>
        <Group title="组合"><div className="ribbon-stack"><Button icon={GroupIcon} disabled={p.readOnly || p.locked || p.selectedCount < 2} title={`组合对象 (${modKey}+G)`} onClick={action('group')}>组合对象</Button><Button icon={Ungroup} disabled={p.readOnly || p.locked || !p.canUngroup} title={`取消组合 (${modKey}+Shift+G)`} onClick={action('ungroup')}>取消组合</Button></div></Group>
        <Group title="对象状态"><div className="ribbon-stack"><Button icon={p.locked ? LockOpen : Lock} disabled={p.readOnly || !p.selectedCount} onClick={action('toggleLock')}>{p.locked ? '解锁对象' : '锁定对象'}</Button><Button icon={p.hidden ? Eye : EyeOff} disabled={objectDisabled} onClick={action('toggleVisibility')}>{p.hidden ? '显示对象' : '隐藏对象'}</Button></div></Group>
        <Group title="对象层级"><div className="ribbon-stack"><Button icon={BringToFront} disabled={objectDisabled} onClick={action('front')}>置于顶层</Button><Button icon={SendToBack} disabled={objectDisabled} onClick={action('back')}>置于底层</Button></div><div className="ribbon-stack"><Button icon={ArrowUp} disabled={objectDisabled} onClick={action('forward')}>上移一层</Button><Button icon={ArrowDown} disabled={objectDisabled} onClick={action('backward')}>下移一层</Button></div></Group>
        <Group title="对齐与分布"><div className="ribbon-stack"><select className="ribbon-alignment-target" aria-label="对齐参照" value={p.alignmentTarget} disabled={p.readOnly || p.selectedCount < 2} onChange={event => p.onAlignmentTarget(event.target.value as 'slide' | 'selection')}><option value="selection">对齐到所选对象</option><option value="slide">对齐到幻灯片</option></select><div className="ribbon-font-row"><Button icon={ArrowLeftRight} disabled={p.readOnly || p.locked || p.selectedCount < 3} onClick={action('distributeHorizontal')}>水平等距</Button><Button icon={ArrowUpDown} disabled={p.readOnly || p.locked || p.selectedCount < 3} onClick={action('distributeVertical')}>垂直等距</Button></div></div><div className="ribbon-alignment-grid">{([
          ['alignLeft', '页面左对齐', ArrowLeftToLine], ['alignCenter', '页面水平居中', AlignCenter], ['alignRight', '页面右对齐', ArrowRightToLine],
          ['alignTop', '页面顶端对齐', ArrowUpToLine], ['alignMiddle', '页面垂直居中', Minus], ['alignBottom', '页面底端对齐', ArrowDownToLine],
        ] as [RibbonAction, string, LucideIcon][]).map(([name, label, Icon]) => <IconButton key={name} label={p.alignmentTarget === 'selection' ? label.replace('页面', '对象') : label} disabled={objectDisabled} onClick={action(name)}><Icon size={17} /></IconButton>)}</div></Group>
        <Group title="旋转"><div className="ribbon-stack"><Button icon={RotateCcw} disabled={rotationDisabled} onClick={action('rotateLeft')}>向左旋转 90°</Button><Button icon={RotateCw} disabled={rotationDisabled} onClick={action('rotateRight')}>向右旋转 90°</Button></div><Button icon={MousePointer2} disabled={rotationDisabled} onClick={action('resetRotation')}>重置角度</Button></Group>
        <Group title="位置与大小"><div className="ribbon-geometry-grid">{(['x', 'y', 'width', 'height'] as const).map((field, i) => <label key={field}><span>{['X', 'Y', '宽', '高'][i]}</span><CommitField label={`功能区${field}`} type="number" value={p.element ? Math.round(p.element.geometry[field]) : ''} placeholder="—" className="ribbon-geometry-input" deck={p.deck} disabled={singleDisabled || (p.element?.type === 'line' && field === 'height')} onCommit={(value, base) => p.onGeometry({ [field]: Number(value) }, base)} /></label>)}</div></Group>
      </>}
      {tab === 'chart' && <><Group title="图表数据"><Button icon={ChartColumn} large disabled={objectDisabled} onClick={action('editChart')}>编辑图表</Button><Button icon={ChartColumn} large disabled={p.readOnly} onClick={action('addChart')}>插入图表</Button></Group><Group title="图表操作"><div className="ribbon-stack"><Button icon={Copy} disabled={clipboardDisabled} title={`创建副本 (${modKey}+D)`} onClick={action('duplicateObject')}>创建副本</Button><Button icon={Trash2} disabled={objectDisabled} title="删除图表 (Delete / Backspace)" onClick={action('deleteObject')}>删除图表</Button></div></Group><Group title="提示"><div className="ribbon-shortcut-guide"><span>双击图表编辑数据、类型和图例</span><span>支持柱状、水平条形、折线、饼图与 Excel 数据粘贴</span></div></Group></>}
      {tab === 'table' && <><Group title="表格数据"><Button icon={Table2} large disabled={objectDisabled} onClick={action('editTable')}>编辑表格</Button><Button icon={Table2} large disabled={p.readOnly} onClick={action('addTable')}>插入表格</Button></Group><Group title="表格操作"><div className="ribbon-stack"><Button icon={Copy} disabled={clipboardDisabled} title={`创建副本 (${modKey}+D)`} onClick={action('duplicateObject')}>创建副本</Button><Button icon={Trash2} disabled={objectDisabled} title="删除表格 (Delete / Backspace)" onClick={action('deleteObject')}>删除表格</Button></div></Group><Group title="提示"><div className="ribbon-shortcut-guide"><span>双击表格可编辑指定单元格</span><span>在数据编辑器中粘贴 Excel 数据、增删行列</span></div></Group></>}
      {tab === 'picture' && <>
        <Group title="图片调整"><Button icon={Crop} large disabled={objectDisabled || !p.element?.assetId} onClick={action('cropImage')}>裁剪图片</Button><div className="ribbon-stack"><Button icon={ImagePlus} disabled={objectDisabled} onClick={action('replaceImage')}>{p.element?.assetId ? '替换图片' : '添加图片'}</Button><Button icon={RefreshCw} disabled={objectDisabled || !p.element?.assetId} onClick={action('resetImage')}>恢复完整原图</Button></div></Group>
        <Group title="图框内容"><Button icon={Trash2} large disabled={objectDisabled || !p.element?.assetId} onClick={action('clearImage')}>清空图框</Button></Group>
        <Group title="图框显示"><Button icon={Maximize2} large active={Boolean(p.element && imageOptions(p.element).fit === 'contain')} disabled={objectDisabled} onClick={action('imageContain')}>适应</Button><Button icon={Square} large active={Boolean(p.element && imageOptions(p.element).fit === 'cover')} disabled={objectDisabled} onClick={action('imageCover')}>填充</Button><Button icon={ArrowLeftRight} large active={Boolean(p.element && imageOptions(p.element).fit === 'stretch')} disabled={objectDisabled} onClick={action('imageStretch')}>拉伸</Button></Group>
        <Group title="图片层级"><div className="ribbon-stack"><Button icon={BringToFront} disabled={objectDisabled} onClick={action('front')}>置于顶层</Button><Button icon={SendToBack} disabled={objectDisabled} onClick={action('back')}>置于底层</Button></div></Group>
      </>}
      {tab === 'slideshow' && <>
        <Group title="开始放映"><Button icon={Play} large onClick={action('presentStart')}>从头开始</Button><Button icon={Play} large title="从当前页开始放映 (Shift+F5)" onClick={action('presentCurrent')}>从当前页开始</Button></Group>
        <Group title="演讲准备"><Button icon={Monitor} large disabled={p.inPreview} onClick={action('presenter')}>演讲者视图</Button><Button icon={FileText} large active={p.view.notes} onClick={action('toggleNotes')}>演讲者备注</Button></Group>
        <Group title="放映提示"><div className="ribbon-shortcut-guide"><span><kbd>←</kbd><kbd>→</kbd> 切换页面</span><span><kbd>Esc</kbd> 退出放映</span></div></Group>
        <Group title="交付"><Button icon={Download} large disabled={p.inPreview || p.processing} onClick={action('export')}>导出 PPTX</Button><Button icon={FileText} large disabled={p.inPreview || p.processing} onClick={action('exportPdf')}>导出 PDF</Button><Button icon={Link} large disabled={!p.canShare || p.inPreview || p.processing} onClick={action('openShare')}>固定版本分享</Button></Group>
      </>}
      {tab === 'review' && <><Group title="检查"><Button icon={ShieldCheck} large disabled={p.inPreview} onClick={action('openCheck')}>检查文稿</Button><Button icon={FileText} large disabled={p.inPreview} onClick={action('checkCompatibility')}>兼容性检查</Button></Group><Group title="页面讨论"><Button icon={MessageSquare} large onClick={action('openComments')}>页面评论</Button></Group><Group title="成员与权限"><Button icon={Users} large onClick={action('openCollaboration')}>协作与权限</Button></Group><Group title="文稿历史"><Button icon={History} large disabled={p.processing} onClick={action('versionHistory')}>版本记录</Button></Group></>}
      {tab === 'view' && <>
        <Group title="演讲准备"><Button icon={FileText} large active={p.view.notes} onClick={action('toggleNotes')}>演讲者备注</Button><Button icon={Monitor} large disabled={p.inPreview} onClick={action('presenter')}>演讲者视图</Button></Group>
        <Group title="浏览"><Button icon={GalleryHorizontal} large active={p.overview} onClick={action('browseSlides')}>幻灯片浏览</Button></Group>
        <Group title="文稿历史"><Button icon={History} large disabled={p.processing} onClick={action('versionHistory')}>版本记录</Button></Group>
        <Group title="显示辅助"><div className="ribbon-stack"><Toggle icon={Grid2X2} label="页面网格" checked={p.view.grid} onClick={() => p.onView('grid', !p.view.grid)} /><Toggle icon={Ruler} label="像素标尺" checked={p.view.rulers} onClick={() => p.onView('rulers', !p.view.rulers)} /></div><div className="ribbon-stack"><Toggle icon={Plus} label="中心参考线" checked={p.view.guides} onClick={() => p.onView('guides', !p.view.guides)} /><Toggle icon={PanelLeft} label="页面缩略图" checked={p.view.thumbnails} onClick={() => p.onView('thumbnails', !p.view.thumbnails)} /></div><div className="ribbon-stack"><Toggle icon={Magnet} label="智能吸附" checked={p.view.snap} onClick={() => p.onView('snap', !p.view.snap)} /></div></Group>
        <Group title="显示比例"><Button icon={Maximize2} large active={p.zoom === 'fit'} onClick={() => p.onZoom('fit')}>适应窗口</Button><Button icon={ZoomIn} large active={p.zoom === 100} onClick={() => p.onZoom(100)}>100%</Button><div className="ribbon-stack"><Button icon={ZoomIn} disabled={currentZoom >= 200} onClick={() => zoom(10)}>放大</Button><Button icon={ZoomOut} disabled={currentZoom <= 25} onClick={() => zoom(-10)}>缩小</Button></div></Group>
        <Group title="工作面板"><div className="ribbon-stack"><Toggle icon={PanelRight} label="右侧面板" checked={p.view.inspector} onClick={() => p.onView('inspector', !p.view.inspector)} /><Button icon={List} onClick={action('openTaskList')}>任务列表</Button><Button icon={Sparkles} onClick={action('openAgent')}>Agent 对话</Button></div></Group>
      </>}
      {tab === 'agent' && <>
        <Group title="Agent 管理">
          <Button icon={Link} large disabled={!canConnectOrDispatch} onClick={action('connectAgent')}
            aria-label="接入 Agent" title={`接入、改名或退出连接（${onlineWorkers.length} 在线）`}>{onlineWorkers.length ? `管理 Agent (${onlineWorkers.length})` : '接入 Agent'}</Button>
        </Group>
        <Group title="任务对话">
          <Button icon={Plus} large disabled={!canConnectOrDispatch} onClick={action('newAgentTask')}>新建任务</Button>
          {p.selectedPages > 1 && <Button icon={Sparkles} large disabled={p.readOnly} onClick={action('askPages')}>处理所选 {p.selectedPages} 页</Button>}
          <div className="ribbon-stack">
            <Button icon={List} onClick={action('openTaskList')}>任务列表</Button>
            <Button icon={History} onClick={action('openAgentActivity')}>操作记录</Button>
          </div>
        </Group>
        <Group title="检查"><Button icon={ShieldCheck} large disabled={p.inPreview} onClick={action('openCheck')}>检查文稿</Button></Group>
        <Group title="修改审阅"><Button icon={Layers} large onClick={action('reviewProposal')}>查看修改{p.pendingCount > 0 && `（${p.pendingCount}）`}</Button><Button icon={FileText} large disabled={!p.inPreview} onClick={action('returnFormal')}>返回正式稿</Button></Group>
        <Group title="跟随与接管"><div className="ribbon-agent-follow"><Toggle icon={MousePointer2} label="跟随 Agent" checked={p.follow} onClick={() => p.onFollow(!p.follow)} /><span>手工编辑时停止跟随</span></div></Group>
      </>}
    </div>
    {menu && <div className={`ribbon-popup ${menu.id === 'file' ? 'file-popup' : ''}`} style={{ left: menu.left, top: menu.top }} role="menu" aria-label={menu.id === 'file' ? '文件菜单' : menu.id === 'layouts' ? '新建页面版式' : '形状菜单'}>
      {menu.id === 'file' && <><div className="ribbon-popup-heading">演示文稿</div>{menuItem('新建演示文稿', FilePlus2, 'newDeck', !p.canCreateDocument)}{menuItem('导入 PPT（.pptx）…', FileInput, 'importPptx', !p.canCreateDocument || p.processing)}{menuItem('打开工作区文稿', FolderOpen, 'openDecks')}{menuItem('重命名文稿', TextCursorInput, 'renameDeck', p.readOnly)}<div className="ribbon-menu-divider" />{menuItem('立即保存', Save, 'save', false, `${modKey}+S`)}{menuItem('版本记录', History, 'versionHistory', p.processing)}{menuItem('PPTX 兼容性检查', ShieldCheck, 'checkCompatibility', p.inPreview || p.processing)}{menuItem('导出 PPTX', Download, 'export', p.inPreview || p.processing)}{menuItem('导出 PDF', FileText, 'exportPdf', p.inPreview || p.processing)}{menuItem('固定版本分享', Link, 'openShare', !p.canShare || p.inPreview || p.processing)}</>}
      {menu.id === 'layouts' && <><div className="ribbon-popup-heading">新建幻灯片</div>{(Object.keys(layoutSlots) as SlideLayout[]).map(layout => <button role="menuitem" key={layout} onClick={() => { setMenu(null); p.onNewSlide(layout); }}><FilePlus2 size={15} /><span>{layoutLabels[layout]}</span></button>)}</>}
      {menu.id === 'shapes' && <>{menuItem('矩形', Square, 'addRect', p.readOnly)}{menuItem('椭圆', Circle, 'addEllipse', p.readOnly)}{menuItem('圆角矩形', RectangleHorizontal, 'addRoundRect', p.readOnly)}{menuItem('三角形', Triangle, 'addTriangle', p.readOnly)}{menuItem('直线', Minus, 'addLine', p.readOnly)}{menuItem('箭头', MoveUpRight, 'addArrow', p.readOnly)}{menuItem('连接所选对象', Cable, 'connectObjects', p.readOnly || p.selectedCount !== 2)}<div className="ribbon-menu-divider" />{menuItem('设计资源（图标与科研图示）…', Layers, 'openDesignResources', p.readOnly)}</>}
    </div>}
  </div>;
}
