import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CloudCheck, Copy, Download, FileText, Layers, LoaderCircle, Maximize2, Plus, Presentation, Redo2, RefreshCw, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { makeElement, type Deck, type Element, type ElementInput, type Geometry, type Operation, type OperationDetail } from '@mappt/document';
import type { Proposal } from '../../api/src/store.ts';
import { SlideCanvas } from './Canvas.tsx';
import { PropertyPanel } from './PropertyPanel.tsx';
import { AgentPanel, copyCodexInstruction } from './AgentPanel.tsx';
import { Ribbon, type RibbonAction, type SlideLayout, type ViewOptions, type PagePalette } from './Ribbon.tsx';
import { CommitField, IconButton } from './ui.tsx';
import { api, editorToken } from './api.ts';
import { uid, useWorkspace } from './useWorkspace.ts';

type TextEdit = { element: Element; slideId: string; value: string; base: Deck };
export function App() {
  const workspace = useWorkspace();
  const { deck, deckRef, loading, proposals, events, pending, notify } = workspace;
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<'properties' | 'agent'>('properties');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [processing, setProcessing] = useState<string | null>(null);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [fitWidth, setFitWidth] = useState(800);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [view, setView] = useState<ViewOptions>({ grid: false, guides: false, rulers: false, thumbnails: true, inspector: true });
  const [clipboard, setClipboard] = useState<ElementInput | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const dragBase = useRef(new Map<string, Deck>());
  const editEnding = useRef(false);
  const latestFollowed = useRef<string | null>(null);
  const busy = useRef(false);
  const proposal = proposals.find(p => p.id === previewId);
  const viewDeck = proposal?.draft ?? deck;
  const slide = viewDeck?.slides.find(s => s.id === slideId) ?? viewDeck?.slides[0];
  const element = slide?.elements.find(item => item.id === selectedId);
  const readOnly = Boolean(proposal) || loading;
  const currentPending = pending.filter(item => item.deckId === deck?.id);
  const pendingCount = proposals.filter(p => p.status === 'pending').length;
  const agentTarget = proposal ? (selectedId && proposal.details.some(d => d.objectId === selectedId) ? selectedId : proposal.details.find(d => d.objectId)?.objectId) : undefined;
  const canvasWidth = zoom === 'fit' ? fitWidth : Math.round(1280 * zoom / 100);
  const openPanel = (panel: 'properties' | 'agent') => { setTab(panel); setView(current => ({ ...current, inspector: true })); };

  useEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setFitWidth(Math.max(240, Math.floor(Math.min(width - 72, (height - 130) * 16 / 9))));
    });
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [loading]);
  useEffect(() => {
    setSlideId(deck?.slides[0]?.id ?? null); setSelectedId(null); setPreviewId(null);
    setUndoStack([]); setRedoStack([]); setTextEdit(null); latestFollowed.current = null;
  }, [deck?.id]);
  function showProposal(value: Proposal, target?: OperationDetail) {
    setPreviewId(value.id); openPanel('agent'); setTextEdit(null);
    setSlideId(target?.slideId ?? value.details.find(d => d.slideId)?.slideId ?? value.draft.slides[0]?.id ?? null);
    setSelectedId(target?.objectId ?? value.details.find(d => d.objectId)?.objectId ?? null);
  }
  useEffect(() => {
    if (!follow || !proposals[0] || proposals[0].status !== 'pending' || latestFollowed.current === proposals[0].id) return;
    latestFollowed.current = proposals[0].id; showProposal(proposals[0]);
  }, [proposals, follow]);
  async function edit(ops: Operation[], base?: Deck) {
    if (readOnly) return null;
    setFollow(false);
    const operationId = await workspace.submit(ops, base);
    if (operationId) { setUndoStack(list => [...list, operationId]); setRedoStack([]); }
    return operationId;
  }
  function editText(value: Element) {
    if (!deck || readOnly || !slide) return;
    setFollow(false); setSelectedId(value.id); editEnding.current = false;
    setTextEdit({ element: structuredClone(value), slideId: slide.id, value: value.text, base: structuredClone(deck) });
  }
  function finishText(save: boolean) {
    if (!textEdit || editEnding.current) return;
    editEnding.current = true;
    const current = textEdit;
    setTextEdit(null);
    if (save && current.value !== current.element.text) void edit([{ type: 'setText', slideId: current.slideId, objectId: current.element.id, text: current.value }], current.base);
  }
  async function addElement(type: ElementInput['type']) {
    if (!slide || !deck || readOnly) return;
    const item = makeElement({ id: uid('object'), type,
      text: type === 'text' ? '输入文字' : '',
      geometry: { x: 160, y: Math.min(480, 120 + slide.elements.length * 54), width: type === 'text' ? 600 : 280, height: type === 'text' ? 96 : 180, rotation: 0 } });
    const result = await edit([{ type: 'addElement', slideId: slide.id, element: item }]);
    if (result) { setSelectedId(item.id); setTab('properties'); }
  }
  async function addSlide(duplicate = false, layout: SlideLayout = 'blank') {
    if (!deck || !slide || readOnly) return;
    const id = uid('slide');
    const template: ElementInput[] = [];
    function text(name: string, content: string, geometry: Geometry, size: number, bold = false) {
      const value = makeElement({ id: uid('object'), type: 'text', name, text: content, geometry });
      value.style = { ...value.style, fontSizePt: size, bold, color: bold ? '#17213B' : '#68748D' };
      template.push(value);
    }
    if (!duplicate && layout !== 'blank') {
      text('标题', '单击添加标题', { x: 90, y: layout === 'title' ? 220 : 65, width: 1100, height: 110, rotation: 0 }, layout === 'title' ? 44 : 34, true);
      if (layout === 'title') text('副标题', '单击添加副标题', { x: 95, y: 360, width: 1080, height: 80, rotation: 0 }, 22);
      else if (layout === 'content') text('正文', '在这里写下内容。\n用清晰的文字说明你的观点。', { x: 95, y: 205, width: 1090, height: 430, rotation: 0 }, 25);
      else {
        text('左栏正文', '在这里填写左侧内容。', { x: 95, y: 215, width: 510, height: 420, rotation: 0 }, 25);
        text('右栏正文', '在这里填写右侧内容。', { x: 675, y: 215, width: 510, height: 420, rotation: 0 }, 25);
      }
    }
    const result = await edit([{ type: 'addSlide', slideId: id, name: duplicate ? `${slide.name} 副本` : `第 ${deck.slides.length + 1} 页`,
      background: duplicate ? slide.background : '#FFFFFF',
      elements: duplicate ? slide.elements.map(item => makeElement({ ...structuredClone(item), id: uid('object') })) : template,
      index: deck.slides.findIndex(s => s.id === slide.id) + 1 }]);
    if (result) { setSlideId(id); setSelectedId(null); }
  }
  async function deleteSelection() {
    if (!slide || readOnly) return;
    if (element) { if (await edit([{ type: 'deleteElement', slideId: slide.id, objectId: element.id }])) setSelectedId(null); }
  }
  async function undo(redo = false) {
    if (busy.current || readOnly) return;
    const stack = redo ? redoStack : undoStack;
    const target = stack.at(-1);
    if (!target) return;
    busy.current = true; setProcessing('undo');
    try {
      const id = await workspace.undoOperation(target);
      if (id) {
        if (redo) { setRedoStack(list => list.slice(0, -1)); setUndoStack(list => [...list, id]); }
        else { setUndoStack(list => list.slice(0, -1)); setRedoStack(list => [...list, id]); }
      }
    } finally { busy.current = false; setProcessing(null); }
  }
  async function decide(value: Proposal, action: 'apply' | 'reject') {
    if (busy.current) return;
    busy.current = true; setProcessing(value.id);
    try {
      const operationId = await workspace.decide(value, action);
      if (operationId) { setUndoStack(list => [...list, operationId]); setRedoStack([]); }
      setPreviewId(null); setFollow(false);
    } finally { busy.current = false; setProcessing(null); }
  }
  async function uploadImage(file?: File) {
    if (!file || !slide || readOnly) return;
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) { notify('请选择 5 MB 以内的 PNG 或 JPEG 图片'); return; }
    const base = deckRef.current!;
    const targetSlide = slide.id;
    try {
      const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
      const image = new window.Image();
      const url = URL.createObjectURL(file);
      image.src = url;
      try { await image.decode(); } finally { URL.revokeObjectURL(url); }
      const asset = await api('/api/assets', { method: 'POST', body: JSON.stringify({ name: file.name, mime: file.type, data }) });
      const ratio = image.naturalWidth / image.naturalHeight;
      const width = Math.max(4, Math.min(600, 400 * ratio)), height = Math.max(4, width / ratio);
      const item = makeElement({ id: uid('image'), type: 'image', assetId: asset.id, name: file.name,
        geometry: { x: Math.round((1280 - width) / 2), y: Math.round((720 - height) / 2), width, height, rotation: 0 } });
      if (await edit([{ type: 'addElement', slideId: targetSlide, element: item }], base)) setSelectedId(item.id);
    } catch (error) { notify(error instanceof Error ? error.message : '图片上传失败'); }
    finally { if (imageInput.current) imageInput.current.value = ''; }
  }
  async function download() {
    if (!deck) return;
    setProcessing('export');
    try {
      const response = await fetch(`/api/decks/${deck.id}/export.pptx?revision=${deck.revision}`, { headers: { Authorization: `Bearer ${editorToken}` } });
      if (!response.ok) throw new Error((await response.json()).message);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = `${deck.title}.pptx`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (error) { notify(error instanceof Error ? error.message : '导出失败'); }
    finally { setProcessing(null); }
  }
  function reorder(direction: number) {
    if (!deck || !slide || readOnly) return;
    const ids = deck.slides.map(s => s.id), index = ids.indexOf(slide.id), next = index + direction;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    void edit([{ type: 'reorderSlides', slideIds: ids }]);
  }
  function changeStyle(style: Partial<Element['style']>, base = deck ?? undefined) {
    if (slide && element) void edit([{ type: 'setStyle', slideId: slide.id, objectId: element.id, style }], base);
  }
  function changeGeometry(geometry: Partial<Geometry>, base = deck ?? undefined) {
    if (slide && element) void edit([{ type: 'setGeometry', slideId: slide.id, objectId: element.id, geometry }], base);
  }
  function applyPalette(palette: PagePalette) {
    if (!slide || !deck || readOnly) return;
    const ops: Operation[] = [{ type: 'setBackground', slideId: slide.id, background: palette.background }];
    for (const object of slide.elements) {
      if (object.type === 'text') ops.push({ type: 'setStyle', slideId: slide.id, objectId: object.id, style: { color: object.style.bold || object.style.fontSizePt >= 30 ? palette.heading : palette.text } });
      else if (object.type === 'rect' || object.type === 'ellipse') ops.push({ type: 'setStyle', slideId: slide.id, objectId: object.id, style: { fill: palette.accent, stroke: palette.accent } });
    }
    void edit(ops, deck);
  }
  async function pasteObject(source = clipboard) {
    if (!source || !slide || !deck || readOnly) return;
    const geometry = { ...source.geometry, x: Math.min(1280 - source.geometry.width, source.geometry.x + 24), y: Math.min(720 - source.geometry.height, source.geometry.y + 24) };
    const copy = makeElement({ ...structuredClone(source), id: uid('object'), name: source.name.endsWith(' 副本') ? source.name : `${source.name} 副本`, geometry });
    if (await edit([{ type: 'addElement', slideId: slide.id, element: copy }], deck)) setSelectedId(copy.id);
  }
  function copyObject(cut = false) {
    if (!element || readOnly || textEdit) return;
    if (currentPending.some(item => item.status === 'sending')) { notify('请等待当前修改保存后再复制或剪切'); return; }
    setClipboard(makeElement(structuredClone(element)));
    if (cut) void deleteSelection();
    else notify('已复制对象，可在本次会话的页面中粘贴');
  }
  function changeLayer(action: 'front' | 'back' | 'forward' | 'backward') {
    if (!slide || !element || !deck || readOnly) return;
    const ids = slide.elements.map(item => item.id), index = ids.indexOf(element.id);
    const to = action === 'front' ? ids.length - 1 : action === 'back' ? 0 : Math.max(0, Math.min(ids.length - 1, index + (action === 'forward' ? 1 : -1)));
    if (to === index) return;
    ids.splice(index, 1); ids.splice(to, 0, element.id);
    void edit([{ type: 'reorderElements', slideId: slide.id, objectIds: ids }], deck);
  }
  function alignObject(action: RibbonAction) {
    if (!element || readOnly) return;
    const g = element.geometry, angle = g.rotation * Math.PI / 180;
    const visualWidth = Math.abs(g.width * Math.cos(angle)) + Math.abs(g.height * Math.sin(angle));
    const visualHeight = Math.abs(g.width * Math.sin(angle)) + Math.abs(g.height * Math.cos(angle));
    const patch: Partial<Geometry> = {};
    if (action === 'alignLeft') patch.x = (visualWidth - g.width) / 2;
    if (action === 'alignCenter') patch.x = (1280 - g.width) / 2;
    if (action === 'alignRight') patch.x = 1280 - (visualWidth + g.width) / 2;
    if (action === 'alignTop') patch.y = (visualHeight - g.height) / 2;
    if (action === 'alignMiddle') patch.y = (720 - g.height) / 2;
    if (action === 'alignBottom') patch.y = 720 - (visualHeight + g.height) / 2;
    changeGeometry(patch);
  }
  function perform(action: RibbonAction) {
    if (action === 'newDeck') { void workspace.create(); return; }
    if (action === 'openDecks') { setMenuOpen(true); return; }
    if (action === 'renameDeck') { const input = document.querySelector<HTMLInputElement>('.title-input'); input?.focus(); input?.select(); return; }
    if (action === 'save') {
      if (proposal) notify('当前为草稿预览，审阅并应用后保存到正式文稿');
      else if (textEdit) finishText(true);
      else if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) (document.activeElement as HTMLElement).blur();
      else if (currentPending.length) void workspace.retry();
      else notify('所有修改已自动保存');
      return;
    }
    if (action === 'export') { void download(); return; }
    if (action === 'undo' || action === 'redo') { void undo(action === 'redo'); return; }
    if (action === 'copy' || action === 'cut') { copyObject(action === 'cut'); return; }
    if (action === 'paste') { void pasteObject(); return; }
    if (action === 'duplicateObject') { if (element) void pasteObject(makeElement(structuredClone(element))); return; }
    if (action === 'deleteObject') { void deleteSelection(); return; }
    if (action === 'addSlide' || action === 'duplicateSlide') { void addSlide(action === 'duplicateSlide'); return; }
    if (action === 'deleteSlide') { if (slide && !readOnly) void edit([{ type: 'deleteSlide', slideId: slide.id }], deck ?? undefined); return; }
    if (action === 'addText' || action === 'addRect' || action === 'addEllipse') { void addElement(action === 'addText' ? 'text' : action === 'addRect' ? 'rect' : 'ellipse'); return; }
    if (action === 'addImage') { imageInput.current?.click(); return; }
    if (action === 'front' || action === 'back' || action === 'forward' || action === 'backward') { changeLayer(action); return; }
    if (action.startsWith('align')) { alignObject(action); return; }
    if (action === 'rotateLeft' || action === 'rotateRight' || action === 'resetRotation') { if (element) changeGeometry({ rotation: action === 'resetRotation' ? 0 : (element.geometry.rotation + (action === 'rotateLeft' ? -90 : 90) + 360) % 360 }); return; }
    if (action === 'presentStart' || action === 'presentCurrent') { if (action === 'presentStart' && viewDeck) setSlideId(viewDeck.slides[0].id); setPresenting(true); return; }
    if (action === 'openProperties' || action === 'openAgent') { openPanel(action === 'openAgent' ? 'agent' : 'properties'); return; }
    if (action === 'copyAgentPrompt') { if (deck) void copyCodexInstruction(deck, notify); return; }
    if (action === 'reviewProposal') { const next = proposals.find(item => item.status === 'pending') ?? proposals[0]; if (next) showProposal(next); else openPanel('agent'); return; }
    if (action === 'returnFormal') { setPreviewId(null); setFollow(false); setSelectedId(null); }
  }
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest('.workspace-menu,.brand')) setMenuOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menuOpen]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (presenting) {
        if (event.key === 'Escape') setPresenting(false);
        const index = viewDeck?.slides.findIndex(s => s.id === slide?.id) ?? 0;
        if (['ArrowRight', 'ArrowDown', ' '].includes(event.key) && viewDeck?.slides[index + 1]) setSlideId(viewDeck.slides[index + 1].id);
        if (['ArrowLeft', 'ArrowUp'].includes(event.key) && viewDeck?.slides[index - 1]) setSlideId(viewDeck.slides[index - 1].id);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); perform('save'); return; }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); void undo(event.shiftKey); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); void undo(true); }
      if ((event.ctrlKey || event.metaKey) && ['c', 'x'].includes(event.key.toLowerCase()) && element && !readOnly) { event.preventDefault(); copyObject(event.key.toLowerCase() === 'x'); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v' && clipboard && !readOnly) { event.preventDefault(); void pasteObject(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && element && !readOnly) { event.preventDefault(); void pasteObject(makeElement(structuredClone(element))); }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void deleteSelection(); }
      if (event.key === 'Escape') { setSelectedId(null); setPreviewId(null); setMenuOpen(false); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const scale = canvasWidth / 1280;
  return <div className="app-shell">
    <header className="app-header">
      <button className="brand" aria-label="Mappt 工作区" onClick={() => setMenuOpen(!menuOpen)}><span className="brand-mark"><Layers size={20} strokeWidth={2.2} /></span><strong>mappt</strong><ChevronDown size={13} /></button>
      <div className="header-divider" />
      <div className="quick-access"><IconButton label="保存文稿" disabled={loading} onClick={() => perform('save')}><CloudCheck size={15} /></IconButton><IconButton label="撤销" disabled={!undoStack.length || readOnly || Boolean(processing)} onClick={() => { void undo(); }}><Undo2 size={15} /></IconButton><IconButton label="重做" disabled={!redoStack.length || readOnly || Boolean(processing)} onClick={() => { void undo(true); }}><Redo2 size={15} /></IconButton></div>
      <div className="header-divider" />
      <div className="document-title" onFocusCapture={() => setFollow(false)}><FileText size={16} />{deck ? <CommitField label="文稿名称" className="title-input" value={deck.title} deck={deck} disabled={readOnly} onCommit={(title, base) => { void edit([{ type: 'renameDeck', title }], base); }} /> : <span>正在打开文稿…</span>}</div>
      <button className={`save-state ${currentPending.length ? 'unsaved' : ''}`} onClick={() => setPendingOpen(!pendingOpen)}><CloudCheck size={15} /><span>{currentPending.some(p => p.status === 'conflict') ? '有修改待处理' : currentPending.some(p => p.status === 'sending') ? '保存中…' : currentPending.length ? '待重新保存' : '已保存'}</span></button>
      <div className="header-spacer" />
      <button className={`agent-toggle ${tab === 'agent' ? 'active' : ''}`} onClick={() => openPanel('agent')}><Sparkles size={15} /><span>Agent 工作区</span>{pendingCount > 0 && <b>{pendingCount}</b>}</button>
      <button className="header-button" disabled={!deck || loading} onClick={() => setPresenting(true)}><Presentation size={15} /> 演示</button>
      <button className="primary-button" disabled={!deck || loading || processing === 'export' || Boolean(proposal)} onClick={() => { void download(); }}>{processing === 'export' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />} 导出 PPTX</button>
      <div className="user-avatar" title="本地工作区">我</div>
    </header>
    {menuOpen && <div className="workspace-menu"><div className="menu-heading">本地工作区</div>{workspace.deckList.map(item => <button key={item.id} onClick={() => { void workspace.loadDeck(item.id); setMenuOpen(false); }}><FileText size={14} /><span>{item.title}</span>{item.id === deck?.id && <Check size={14} />}</button>)}<button className="new-document" onClick={() => { void workspace.create(); setMenuOpen(false); }}><Plus size={15} /> 新建演示文稿</button></div>}
    {deck && slide && <Ribbon deck={deck} slide={slide} element={element} readOnly={readOnly} editingText={Boolean(textEdit)}
      canPaste={Boolean(clipboard)} processing={Boolean(processing)}
      onAction={perform} onStyle={changeStyle} onGeometry={changeGeometry} onNewSlide={layout => { void addSlide(false, layout); }}
      onPalette={applyPalette} onBackground={background => { if (slide) void edit([{ type: 'setBackground', slideId: slide.id, background }], deck); }}
      zoom={zoom} fitPercent={Math.round(fitWidth / 1280 * 100)} onZoom={setZoom} view={view}
      onView={(name, value) => { setView(current => ({ ...current, [name]: value })); if (name === 'inspector' && !value) setFollow(false); }}
      pendingCount={pendingCount} follow={follow} onFollow={setFollow} inPreview={Boolean(proposal)} />}
    <input ref={imageInput} type="file" accept="image/png,image/jpeg" hidden onChange={event => { void uploadImage(event.target.files?.[0]); }} />
    <main className="editor-body">
      {view.thumbnails && <aside className="slides-sidebar"><div className="slides-heading"><span>幻灯片</span><span>{viewDeck?.slides.length ?? 0}</span></div><div className="slide-list">
        {viewDeck?.slides.map((page, index) => <button key={page.id} className={`slide-thumbnail ${slide?.id === page.id ? 'selected' : ''}`} onClick={() => { setSlideId(page.id); setSelectedId(null); setTextEdit(null); if (!proposal) setFollow(false); }} aria-label={`选择第 ${index + 1} 页`}>
          <span className="slide-number">{index + 1}</span><span className="thumbnail-paper"><SlideCanvas slide={page} width={172} /></span><span className="slide-name">{page.name}</span>
        </button>)}
      </div><div className="slide-sidebar-actions"><IconButton label="上移页面" disabled={readOnly || !slide || viewDeck?.slides[0]?.id === slide.id} onClick={() => reorder(-1)}><ArrowUp size={15} /></IconButton><IconButton label="下移页面" disabled={readOnly || !slide || viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => reorder(1)}><ArrowDown size={15} /></IconButton><IconButton label="复制页面" disabled={readOnly} onClick={() => { void addSlide(true); }}><Copy size={14} /></IconButton><IconButton label="删除页面" disabled={readOnly || (deck?.slides.length ?? 0) < 2} onClick={() => { if (slide) void edit([{ type: 'deleteSlide', slideId: slide.id }]); }}><Trash2 size={14} /></IconButton></div><button className="add-page" disabled={readOnly} onClick={() => { void addSlide(); }}><Plus size={15} /> 添加页面</button></aside>}
      <div className="canvas-workspace" ref={area}>
        <div className="canvas-context"><span className={`canvas-mode ${proposal ? 'draft' : ''}`}><i aria-hidden="true" />{proposal ? <><Sparkles size={13} /> Agent 草稿预览</> : '正式文稿'}</span>{proposal && <button onClick={() => { setPreviewId(null); setFollow(false); setSelectedId(null); }}>返回正式稿 <ArrowLeft size={12} /></button>}</div>
        <div className="canvas-scroll-area"><div className="canvas-stage-area">{loading || !slide ? <div className="loading-state"><LoaderCircle size={24} className="spin" /><span>{loading ? '正在打开演示…' : '暂时无法打开文稿，请检查本地服务'}</span><button onClick={() => { void workspace.refresh(); }}>重新连接</button></div> : <div className={`slide-paper ${proposal ? 'draft-paper' : ''}`} style={{ width: canvasWidth, height: canvasWidth * 9 / 16 }}>
          {view.rulers && <><div className="canvas-ruler horizontal" aria-label="水平像素标尺">{Array.from({ length: 13 }, (_, index) => <span key={index} style={{ left: index * 100 * scale }}>{index * 100}</span>)}<b>px</b></div><div className="canvas-ruler vertical" aria-label="垂直像素标尺">{Array.from({ length: 8 }, (_, index) => <span key={index} style={{ top: index * 100 * scale }}>{index * 100}</span>)}</div></>}
          <SlideCanvas slide={slide} width={canvasWidth} selectedId={selectedId} agentTargetId={agentTarget} readOnly={readOnly} showGrid={view.grid} showGuides={view.guides}
            onSelect={id => { setSelectedId(id); if (!proposal) setFollow(false); }} onEditText={editText}
            onGeometryStart={id => { if (deckRef.current) dragBase.current.set(id, structuredClone(deckRef.current)); }}
            onGeometry={(id: string, geometry: Geometry) => { void edit([{ type: 'setGeometry', slideId: slide.id, objectId: id, geometry }], dragBase.current.get(id)); dragBase.current.delete(id); }} />
          {textEdit && <textarea autoFocus aria-label="画布文字编辑" className="canvas-text-input"
            style={{ left: textEdit.element.geometry.x * scale, top: textEdit.element.geometry.y * scale, width: textEdit.element.geometry.width * scale, height: textEdit.element.geometry.height * scale,
              fontSize: textEdit.element.style.fontSizePt * 96 / 72 * scale, fontFamily: textEdit.element.style.fontFamily, fontWeight: textEdit.element.style.bold ? 700 : 400, fontStyle: textEdit.element.style.italic ? 'italic' : 'normal', textDecoration: textEdit.element.style.underline ? 'underline' : 'none', lineHeight: textEdit.element.style.lineHeight ?? 1.2, textAlign: textEdit.element.style.align,
              color: textEdit.element.style.color, background: slide.background, transform: `rotate(${textEdit.element.geometry.rotation}deg)` }}
            value={textEdit.value} onChange={event => setTextEdit({ ...textEdit, value: event.target.value })}
            onBlur={() => finishText(true)} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Escape') { event.preventDefault(); finishText(false); } if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); finishText(true); } }} />}
        </div>}
        <div className="canvas-caption">{proposal ? '草稿修改尚未应用到正式文稿' : '双击文字编辑 · 拖动对象调整位置'}</div></div></div>
      </div>
      {view.inspector && <aside className={`right-sidebar ${tab === 'agent' ? 'agent-active' : ''}`}><div className="right-tabs"><button className={tab === 'properties' ? 'selected' : ''} onClick={() => setTab('properties')}>属性</button><button className={tab === 'agent' ? 'selected' : ''} onClick={() => setTab('agent')}><Sparkles size={13} /> Agent{pendingCount > 0 && <span>{pendingCount}</span>}</button></div>
        <div className="right-panel-content" onFocusCapture={() => { if (tab === 'properties') setFollow(false); }}>{deck && slide && (tab === 'properties' ? <PropertyPanel deck={deck} slide={slide} element={element} readOnly={readOnly}
          submit={(ops, base) => { void edit(ops, base); }} onSelect={setSelectedId} onEditText={editText} />
          : <AgentPanel deck={deck} proposals={proposals} events={events} follow={follow} previewId={previewId} processing={processing}
            onFollow={setFollow} onPreview={showProposal} onDecide={(p, action) => { void decide(p, action); }} refresh={() => { void workspace.refresh(); }} notify={notify} />)}</div>
      </aside>}
    </main>
    <footer className="status-bar"><span>第 {slide ? (viewDeck?.slides.findIndex(s => s.id === slide.id) ?? 0) + 1 : 0} 页 / 共 {viewDeck?.slides.length ?? 0} 页</span><span className="footer-divider" /><span>宽屏 16:9</span><div className="header-spacer" /><span className={`sync-status ${workspace.connected ? 'connected' : ''}`}><span />{workspace.connected ? '实时同步已连接' : '正在重新连接'}</span><span className="footer-divider" /><span>版本 {deck?.revision ?? '—'}</span><label className="zoom-label"><Maximize2 size={12} /><select aria-label="缩放比例" value={zoom} onChange={event => setZoom(event.target.value === 'fit' ? 'fit' : Number(event.target.value))}><option value="fit">适应窗口 · {Math.round(fitWidth / 1280 * 100)}%</option>{[...new Set([25, 50, 75, 100, 125, 150, 200, ...(typeof zoom === 'number' ? [zoom] : [])])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value}%</option>)}</select></label></footer>
    {workspace.message && <div className="toast" role="status"><AlertCircle size={17} /><span>{workspace.message}</span><button aria-label="关闭提示" onClick={() => notify('')}><X size={14} /></button></div>}
    {pendingOpen && <div className="pending-popover"><div className="section-title">本地待提交修改<IconButton label="关闭待提交面板" onClick={() => setPendingOpen(false)}><X size={14} /></IconButton></div>{!currentPending.length ? <p className="muted">所有修改已确认保存。</p> : <><p className="muted">候选内容保留在当前浏览器，未覆盖正式文稿。</p>{currentPending.map(item => <div className="pending-item" key={item.batch.idempotencyKey}><strong>{item.status === 'conflict' ? '版本冲突' : item.status === 'sending' ? '正在保存' : '等待重试'}</strong><p>{item.error}</p><pre>{item.batch.ops.map(op => op.type === 'setText' ? op.text : JSON.stringify(op)).join('\n')}</pre><button onClick={() => workspace.discardPending(item.batch.idempotencyKey)}>移除此候选</button></div>)}<button className="primary-button" onClick={() => { void workspace.retry(); }}><RefreshCw size={14} /> 重试未确认请求</button></>}</div>}
    {presenting && slide && <div className="presentation-overlay"><div className="presentation-top"><span>{deck?.title}</span><button onClick={() => setPresenting(false)}><X size={18} /> 退出演示</button></div><div className="presentation-slide"><SlideCanvas slide={slide} width={Math.min(innerWidth - 100, (innerHeight - 150) * 16 / 9)} /></div><div className="presentation-controls"><IconButton label="上一页" disabled={viewDeck?.slides[0]?.id === slide.id} onClick={() => { const index = viewDeck!.slides.indexOf(slide); if (index > 0) setSlideId(viewDeck!.slides[index - 1].id); }}><ChevronLeft size={20} /></IconButton><span>{viewDeck!.slides.indexOf(slide) + 1} / {viewDeck!.slides.length}</span><IconButton label="下一页" disabled={viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => { const index = viewDeck!.slides.indexOf(slide); if (viewDeck!.slides[index + 1]) setSlideId(viewDeck!.slides[index + 1].id); }}><ChevronRight size={20} /></IconButton></div></div>}
  </div>;
}
