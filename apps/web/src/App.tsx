import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, Circle, CloudCheck, Copy, Download, FileText, ImagePlus, Layers, LoaderCircle, Maximize2, MousePointer2, Plus, Presentation, Redo2, RefreshCw, Sparkles, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import { makeElement, type Deck, type Element, type ElementInput, type Geometry, type Operation, type OperationDetail } from '@mappt/document';
import type { Proposal } from '../../api/src/store.ts';
import { SlideCanvas } from './Canvas.tsx';
import { PropertyPanel } from './PropertyPanel.tsx';
import { AgentPanel } from './AgentPanel.tsx';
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
  const [canvasWidth, setCanvasWidth] = useState(800);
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

  useEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setCanvasWidth(Math.max(240, Math.floor(Math.min(width - 72, (height - 90) * 16 / 9))));
    });
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [loading]);
  useEffect(() => {
    setSlideId(deck?.slides[0]?.id ?? null); setSelectedId(null); setPreviewId(null);
    setUndoStack([]); setRedoStack([]); setTextEdit(null); latestFollowed.current = null;
  }, [deck?.id]);
  function showProposal(value: Proposal, target?: OperationDetail) {
    setPreviewId(value.id); setTab('agent'); setTextEdit(null);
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
  async function addSlide(duplicate = false) {
    if (!deck || !slide || readOnly) return;
    const id = uid('slide');
    const result = await edit([{ type: 'addSlide', slideId: id, name: duplicate ? `${slide.name} 副本` : `第 ${deck.slides.length + 1} 页`,
      background: duplicate ? slide.background : '#FFFFFF',
      elements: duplicate ? slide.elements.map(item => makeElement({ ...structuredClone(item), id: uid('object') })) : [],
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
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (textEdit) finishText(true); else if (currentPending.length) void workspace.retry(); else notify('所有修改已自动保存'); return; }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); void undo(event.shiftKey); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); void undo(true); }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void deleteSelection(); }
      if (event.key === 'Escape') { setSelectedId(null); setPreviewId(null); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const scale = canvasWidth / 1280;
  return <div className="app-shell">
    <header className="app-header">
      <button className="brand" aria-label="Mappt 工作区" onClick={() => setMenuOpen(!menuOpen)}><span className="brand-mark"><Layers size={20} strokeWidth={2.2} /></span><strong>mappt</strong><ChevronDown size={13} /></button>
      <div className="header-divider" />
      <div className="document-title" onFocusCapture={() => setFollow(false)}><FileText size={16} />{deck ? <CommitField label="文稿名称" className="title-input" value={deck.title} deck={deck} disabled={readOnly} onCommit={(title, base) => { void edit([{ type: 'renameDeck', title }], base); }} /> : <span>正在打开文稿…</span>}</div>
      <button className={`save-state ${currentPending.length ? 'unsaved' : ''}`} onClick={() => setPendingOpen(!pendingOpen)}><CloudCheck size={15} /><span>{currentPending.some(p => p.status === 'conflict') ? '有修改待处理' : currentPending.some(p => p.status === 'sending') ? '保存中…' : currentPending.length ? '待重新保存' : '已保存'}</span></button>
      <div className="header-spacer" />
      <button className={`agent-toggle ${tab === 'agent' ? 'active' : ''}`} onClick={() => setTab('agent')}><Sparkles size={15} /><span>Agent 工作区</span>{pendingCount > 0 && <b>{pendingCount}</b>}</button>
      <button className="header-button" disabled={!deck || loading} onClick={() => setPresenting(true)}><Presentation size={15} /> 演示</button>
      <button className="primary-button" disabled={!deck || loading || processing === 'export' || Boolean(proposal)} onClick={() => { void download(); }}>{processing === 'export' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />} 导出 PPTX</button>
      <div className="user-avatar" title="本地工作区">我</div>
    </header>
    {menuOpen && <div className="workspace-menu"><div className="menu-heading">本地工作区</div>{workspace.deckList.map(item => <button key={item.id} onClick={() => { void workspace.loadDeck(item.id); setMenuOpen(false); }}><FileText size={14} /><span>{item.title}</span>{item.id === deck?.id && <Check size={14} />}</button>)}<button className="new-document" onClick={() => { void workspace.create(); setMenuOpen(false); }}><Plus size={15} /> 新建演示文稿</button></div>}
    <div className="editor-toolbar">
      <div className="toolbar-group"><IconButton label="撤销" disabled={!undoStack.length || readOnly || Boolean(processing)} onClick={() => { void undo(); }}><Undo2 size={17} /></IconButton><IconButton label="重做" disabled={!redoStack.length || readOnly || Boolean(processing)} onClick={() => { void undo(true); }}><Redo2 size={17} /></IconButton></div>
      <div className="toolbar-group"><button className="tool-button" disabled={readOnly} onClick={() => { void addSlide(); }}><Plus size={18} /><span>新建页面</span></button></div>
      <div className="toolbar-group insert-tools"><button className="tool-button" disabled={readOnly} onClick={() => { void addElement('text'); }}><Type size={18} /><span>文本</span></button><button className="tool-button" disabled={readOnly} onClick={() => imageInput.current?.click()}><ImagePlus size={18} /><span>图片</span></button><button className="tool-button" disabled={readOnly} onClick={() => { void addElement('rect'); }}><Square size={17} /><span>矩形</span></button><button className="tool-button" disabled={readOnly} onClick={() => { void addElement('ellipse'); }}><Circle size={17} /><span>椭圆</span></button></div>
      <div className="toolbar-group"><IconButton label="删除选中对象" disabled={!element || readOnly} onClick={() => { void deleteSelection(); }}><Trash2 size={16} /></IconButton></div>
      <div className="toolbar-spacer" />
      <span className="canvas-hint"><MousePointer2 size={13} /> 双击文字编辑 · 拖动对象排版</span>
      <input ref={imageInput} type="file" accept="image/png,image/jpeg" hidden onChange={event => { void uploadImage(event.target.files?.[0]); }} />
    </div>
    <main className="editor-body">
      <aside className="slides-sidebar"><div className="slides-heading"><span>页面</span><span>{viewDeck?.slides.length ?? 0}</span></div><div className="slide-list">
        {viewDeck?.slides.map((page, index) => <button key={page.id} className={`slide-thumbnail ${slide?.id === page.id ? 'selected' : ''}`} onClick={() => { setSlideId(page.id); setSelectedId(null); setTextEdit(null); if (!proposal) setFollow(false); }} aria-label={`选择第 ${index + 1} 页`}>
          <span className="slide-number">{index + 1}</span><span className="thumbnail-paper"><SlideCanvas slide={page} width={148} /></span><span className="slide-name">{page.name}</span>
        </button>)}
      </div><div className="slide-sidebar-actions"><IconButton label="上移页面" disabled={readOnly || !slide || viewDeck?.slides[0]?.id === slide.id} onClick={() => reorder(-1)}><ArrowUp size={15} /></IconButton><IconButton label="下移页面" disabled={readOnly || !slide || viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => reorder(1)}><ArrowDown size={15} /></IconButton><IconButton label="复制页面" disabled={readOnly} onClick={() => { void addSlide(true); }}><Copy size={14} /></IconButton><IconButton label="删除页面" disabled={readOnly || (deck?.slides.length ?? 0) < 2} onClick={() => { if (slide) void edit([{ type: 'deleteSlide', slideId: slide.id }]); }}><Trash2 size={14} /></IconButton></div><button className="add-page" disabled={readOnly} onClick={() => { void addSlide(); }}><Plus size={15} /> 添加页面</button></aside>
      <div className="canvas-workspace" ref={area}>
        <div className="canvas-context"><span>{proposal ? <><Sparkles size={13} /> Agent 草稿预览</> : '正式文稿'}</span>{proposal && <button onClick={() => { setPreviewId(null); setFollow(false); setSelectedId(null); }}>返回正式稿 <ArrowLeft size={12} /></button>}</div>
        {loading || !slide ? <div className="loading-state"><LoaderCircle size={24} className="spin" /><span>{loading ? '正在打开演示…' : '暂时无法打开文稿，请检查本地服务'}</span><button onClick={() => { void workspace.refresh(); }}>重新连接</button></div> : <div className={`slide-paper ${proposal ? 'draft-paper' : ''}`} style={{ width: canvasWidth, height: canvasWidth * 9 / 16 }}>
          <SlideCanvas slide={slide} width={canvasWidth} selectedId={selectedId} agentTargetId={agentTarget} readOnly={readOnly}
            onSelect={id => { setSelectedId(id); if (!proposal) setFollow(false); }} onEditText={editText}
            onGeometryStart={id => { if (deckRef.current) dragBase.current.set(id, structuredClone(deckRef.current)); }}
            onGeometry={(id: string, geometry: Geometry) => { void edit([{ type: 'setGeometry', slideId: slide.id, objectId: id, geometry }], dragBase.current.get(id)); dragBase.current.delete(id); }} />
          {textEdit && <textarea autoFocus aria-label="画布文字编辑" className="canvas-text-input"
            style={{ left: textEdit.element.geometry.x * scale, top: textEdit.element.geometry.y * scale, width: textEdit.element.geometry.width * scale, height: textEdit.element.geometry.height * scale,
              fontSize: textEdit.element.style.fontSizePt * 96 / 72 * scale, fontFamily: textEdit.element.style.fontFamily, fontWeight: textEdit.element.style.bold ? 700 : 400, textAlign: textEdit.element.style.align,
              color: textEdit.element.style.color, background: slide.background, transform: `rotate(${textEdit.element.geometry.rotation}deg)` }}
            value={textEdit.value} onChange={event => setTextEdit({ ...textEdit, value: event.target.value })}
            onBlur={() => finishText(true)} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Escape') { event.preventDefault(); finishText(false); } if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); finishText(true); } }} />}
        </div>}
        <div className="canvas-caption">{proposal ? '草稿修改尚未应用到正式文稿' : '你的创作空间，Agent 随时可以加入。'}</div>
      </div>
      <aside className="right-sidebar"><div className="right-tabs"><button className={tab === 'properties' ? 'selected' : ''} onClick={() => setTab('properties')}>属性</button><button className={tab === 'agent' ? 'selected' : ''} onClick={() => setTab('agent')}><Sparkles size={13} /> Agent{pendingCount > 0 && <span>{pendingCount}</span>}</button></div>
        <div className="right-panel-content" onFocusCapture={() => { if (tab === 'properties') setFollow(false); }}>{deck && slide && (tab === 'properties' ? <PropertyPanel deck={deck} slide={slide} element={element} readOnly={readOnly}
          submit={(ops, base) => { void edit(ops, base); }} onSelect={setSelectedId} onEditText={editText} />
          : <AgentPanel deck={deck} proposals={proposals} events={events} follow={follow} previewId={previewId} processing={processing}
            onFollow={setFollow} onPreview={showProposal} onDecide={(p, action) => { void decide(p, action); }} refresh={() => { void workspace.refresh(); }} notify={notify} />)}</div>
      </aside>
    </main>
    <footer className="status-bar"><span>第 {slide ? (viewDeck?.slides.findIndex(s => s.id === slide.id) ?? 0) + 1 : 0} 页 / 共 {viewDeck?.slides.length ?? 0} 页</span><span className="footer-divider" /><span>宽屏 16:9</span><div className="header-spacer" /><span className={`sync-status ${workspace.connected ? 'connected' : ''}`}><span />{workspace.connected ? '实时同步已连接' : '正在重新连接'}</span><span className="footer-divider" /><span>版本 {deck?.revision ?? '—'}</span><span className="zoom-label"><Maximize2 size={12} /> {Math.round(scale * 100)}%</span></footer>
    {workspace.message && <div className="toast" role="status"><AlertCircle size={17} /><span>{workspace.message}</span><button aria-label="关闭提示" onClick={() => notify('')}><X size={14} /></button></div>}
    {pendingOpen && <div className="pending-popover"><div className="section-title">本地待提交修改<IconButton label="关闭待提交面板" onClick={() => setPendingOpen(false)}><X size={14} /></IconButton></div>{!currentPending.length ? <p className="muted">所有修改已确认保存。</p> : <><p className="muted">候选内容保留在当前浏览器，未覆盖正式文稿。</p>{currentPending.map(item => <div className="pending-item" key={item.batch.idempotencyKey}><strong>{item.status === 'conflict' ? '版本冲突' : item.status === 'sending' ? '正在保存' : '等待重试'}</strong><p>{item.error}</p><pre>{item.batch.ops.map(op => op.type === 'setText' ? op.text : JSON.stringify(op)).join('\n')}</pre><button onClick={() => workspace.discardPending(item.batch.idempotencyKey)}>移除此候选</button></div>)}<button className="primary-button" onClick={() => { void workspace.retry(); }}><RefreshCw size={14} /> 重试未确认请求</button></>}</div>}
    {presenting && slide && <div className="presentation-overlay"><div className="presentation-top"><span>{deck?.title}</span><button onClick={() => setPresenting(false)}><X size={18} /> 退出演示</button></div><div className="presentation-slide"><SlideCanvas slide={slide} width={Math.min(innerWidth - 100, (innerHeight - 150) * 16 / 9)} /></div><div className="presentation-controls"><IconButton label="上一页" disabled={viewDeck?.slides[0]?.id === slide.id} onClick={() => { const index = viewDeck!.slides.indexOf(slide); if (index > 0) setSlideId(viewDeck!.slides[index - 1].id); }}><ChevronLeft size={20} /></IconButton><span>{viewDeck!.slides.indexOf(slide) + 1} / {viewDeck!.slides.length}</span><IconButton label="下一页" disabled={viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => { const index = viewDeck!.slides.indexOf(slide); if (viewDeck!.slides[index + 1]) setSlideId(viewDeck!.slides[index + 1].id); }}><ChevronRight size={20} /></IconButton></div></div>}
  </div>;
}
