import { useMemo, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CloudCheck, Copy, Download, FileText, Layers, Link, LoaderCircle, Maximize2, MessageSquare, Plus, Presentation, Redo2, RefreshCw, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { planSelection, type SelectionCommand, chartThemeColors, copyChart, copyTable, defaultTableOptions, copySlideLayout, detachPlaceholders, layoutAdditions, layoutOperations, layoutSlots, defaultThemeBindings, themedStyle, copyConnector, geometryOperation, resolvedSlide, expandSelection, fullCrop, hasRichFormatting, imageOptions, plainText, textParagraphs, selectionUnits, makeElement, compareDecks, type Alignment, type Deck, type Element, type ElementInput, type Geometry, type ImagePatch, type ObjectState, type Operation, type OperationDetail, type RunStyle, type Style } from '@mappt/document';
import type { Proposal } from '../../api/src/store.ts';
import { SlideCanvas, SlideThumbnailPreview } from './Canvas.tsx';
import { GhostOverlay } from './GhostOverlay.tsx';
import { PptxImportDialog, pptxDialogKey } from './PptxImportDialog.tsx';
import { clipboardFormats, imageUpload, nativeTextTarget, previewSignature, readObjects, readSystemClipboard, snapshotClipboard, type ObjectClipboard, type PasteData } from './clipboard.ts';
import { CanvasMenu } from './CanvasMenu.tsx';
import { TextEditor, type ParagraphCommand, type TextEditorHandle } from './TextEditor.tsx';
import { ImageCropDialog } from './ImageCropDialog.tsx';
import { TableDialog } from './TableDialog.tsx';
import { ChartDialog } from './ChartDialog.tsx';
import { LogoDialog } from './LogoDialog.tsx';
import { LayoutDialog } from './LayoutDialog.tsx';
import { ThemeDialog } from './ThemeDialog.tsx';
import { FooterDialog } from './FooterDialog.tsx';
import { VersionDialog } from './VersionDialog.tsx';
import { CollaborationDialog } from './CollaborationDialog.tsx';
import { CommentsPanel } from './CommentsPanel.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { PresenterView } from './PresenterView.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { roleLabels } from './AuthShell.tsx';
import { PropertyPanel } from './PropertyPanel.tsx';
import { AgentPanel, copyCodexInstruction } from './AgentPanel.tsx';
import { Ribbon, type RibbonAction, type SlideLayout, type ViewOptions, type PagePalette } from './Ribbon.tsx';
import { CommitField, IconButton } from './ui.tsx';
import { api, type Session } from './api.ts';
import { uid, useWorkspace } from './useWorkspace.ts';

type TextEdit = { element: Element; slideId: string; base: Deck };
export function App({ session, onLogout, refreshSession }: { session: Session; onLogout: () => Promise<void>; refreshSession: () => Promise<void> }) {
  const workspace = useWorkspace(session);
  const { deck, deckRef, loading, proposals, events, pending, notify } = workspace;
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tab, setTab] = useState<'properties' | 'agent' | 'comments'>('properties');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [agentCellFocus, setAgentCellFocus] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [followAgentId,setFollowAgentId] = useState<string|null>(null);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [processing, setProcessing] = useState<string | null>(null);
  const [importJob,setImportJob]=useState<{file:File;workspaceId:string;userId:string}|null>(null);
  const [exportChoice,setExportChoice]=useState<{deck:Deck;issues:string[]}|null>(null);
  const [importReport,setImportReport]=useState<{name:string;warnings:string[]}|null>(null);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [textSelectionStyle, setTextSelectionStyle] = useState<Partial<Style>>({});
  const [tableEdit, setTableEdit] = useState<{ deck: Deck; slideId: string; element?: Element; cellId?: string } | null>(null);
  const [chartEdit, setChartEdit] = useState<{ deck: Deck; slideId: string; element?: Element } | null>(null);
  const [logoBase, setLogoBase] = useState<Deck | null>(null);
  const [layoutBase, setLayoutBase] = useState<{ deck: Deck; slideId: string } | null>(null);
  const [themeBase, setThemeBase] = useState<Deck | null>(null);
  const [footerBase, setFooterBase] = useState<Deck | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [shareOpen,setShareOpen] = useState(false);
  const [commentContext,setCommentContext]=useState<{versionId:string;slideId:string}|null>(null);
  const [collaborationOpen, setCollaborationOpen] = useState(false), [collaborationStart, setCollaborationStart] = useState<'workspace'|'account'>('workspace');
  const [imageEdit, setImageEdit] = useState<{ element: Element; slideId: string; base: Deck } | null>(null);
  const [fitWidth, setFitWidth] = useState(800);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [view, setView] = useState<ViewOptions>({ grid: false, guides: false, rulers: false, snap: true, thumbnails: true, inspector: true, notes: false });
  const [alignmentTarget, setAlignmentTarget] = useState<'slide' | 'selection'>('selection');
  const [canvasMenu, setCanvasMenu] = useState<{ x: number; y: number } | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [presenter,setPresenter] = useState<{deck:Deck;index:number}|null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const pasteBusy = useRef(false);
  const [pasting,setPasting] = useState(false);
  const pasteContext = useRef('');
  const area = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const pptxInput = useRef<HTMLInputElement>(null);
  const importLocation=useRef('');importLocation.current=session.user.id+':'+workspace.workspaceId;
  useEffect(()=>{setImportJob(null);setExportChoice(null);setImportReport(null)},[session.user.id,workspace.workspaceId]);
  const imageReplacement = useRef<{ element: Element; slideId: string; base: Deck } | null>(null);
  const dragBase = useRef<Deck | undefined>(undefined);
  const moveQueue = useRef(Promise.resolve());
  const moveEpoch = useRef(0);
  const editEnding = useRef(false);
  const textEditor = useRef<TextEditorHandle>(null);
  const textCommit = useRef<Promise<boolean> | null>(null);
  const actionRef = useRef<(action: RibbonAction, layout?: SlideLayout) => void>(() => {});
  const latestFollowed = useRef<string | null>(null);
  const busy = useRef(false);
  const activeEdits = useRef(0);
  const commandContext = useRef('');
  const lastPage = useRef({ deckId: '', index: 0 });
  const proposal = proposals.find(p => p.id === previewId);
  const pendingProposal = proposal ?? proposals.find(p => p.status === 'pending');
  const viewDeck = proposal?.draft ?? deck;
  const fallbackIndex = lastPage.current.deckId === viewDeck?.id ? Math.min(lastPage.current.index, (viewDeck?.slides.length ?? 1) - 1) : 0;
  const sourceSlide = viewDeck?.slides.find(s => s.id === slideId) ?? viewDeck?.slides[fallbackIndex];
  if (viewDeck && sourceSlide) lastPage.current = { deckId: viewDeck.id, index: viewDeck.slides.findIndex(s => s.id === sourceSlide.id) };
  const slide = useMemo(() => sourceSlide ? resolvedSlide(sourceSlide) : undefined, [sourceSlide]);

  // 计算当前待审提案针对当前页面的差异对象
  const activeProposalDiff = useMemo(() => {
    if (!pendingProposal || !deck) return null;
    const diff = compareDecks(deck, pendingProposal.draft);
    const pageChange = diff.slides.find(s => s.id === slide?.id);
    const draftPage = pendingProposal.draft.slides.find(s => s.id === slide?.id);
    return {
      diff,
      pageChange,
      draftPage: draftPage ? resolvedSlide(draftPage) : undefined,
    };
  }, [pendingProposal, deck, slide?.id]);

  // 当处于幽灵态（未 previewId 但有 pendingProposal）时，提取新增元素渲染半透明幽灵
  const ghostElements = useMemo(() => {
    if (proposal || !activeProposalDiff?.pageChange || !activeProposalDiff?.draftPage) return [];
    const addedIds = activeProposalDiff.pageChange.objects.filter(o => o.status === 'added').map(o => o.id);
    return activeProposalDiff.draftPage.elements.filter(e => addedIds.includes(e.id));
  }, [proposal, activeProposalDiff]);
  const selection = slide?.elements.filter(item => selectedIds.includes(item.id)) ?? [];
  const selectionLocked = selection.some(item => item.locked);
  const selectionHidden = selection.length > 0 && selection.every(item => item.hidden);
  const units = slide ? selectionUnits(slide, selection.map(item => item.id)) : [];
  // 提取 Agent 正在操作或最近操作过的幻灯片 ID（基于事件流与最新提案）
  const agentActiveSlideIds = useMemo(() => {
    const ids = new Set<string>();
    // 1. 最近的 agent 事件
    for (const e of events.slice(0, 15)) {
      if ((e.actor.role === 'agent' || e.kind.startsWith('proposal.')) && typeof e.data?.slideId === 'string') {
        ids.add(e.data.slideId);
      }
    }
    // 2. 待审提案的变动页面
    for (const p of proposals.filter(p => p.status === 'pending')) {
      for (const d of p.details) {
        if (d.slideId) ids.add(d.slideId);
      }
    }
    return ids;
  }, [events, proposals]);
  const selectedGroups = slide?.groups?.filter(group => group.objectIds.every(id => selection.some(item => item.id === id))) ?? [];
  const singleGroup = units.length === 1 && selectedGroups.length === 1 ? selectedGroups[0] : undefined;
  const selectedId = selection.length === 1 ? selection[0].id : null;
  const element = selection.length === 1 ? selection[0] : undefined;
  const canCreateDocument = ['owner','editor'].includes(session.workspaces.find(w=>w.id===workspace.workspaceId)?.role??'viewer');
  const readOnly = Boolean(proposal) || loading || processing === 'undo' || !workspace.access?.canEdit;
  pasteContext.current = `${session.user.id}:${deck?.id}:${slide?.id}:${previewId}:${readOnly}`;
  commandContext.current = `${deck?.id}:${slide?.id}:${selectedIds.join(',')}`;
  const currentPending = pending.filter(item => item.deckId === deck?.id);
  const pendingCount = proposals.filter(p => p.status === 'pending').length;
  const targetDetail = proposal?.details.find(d => agentCellFocus && (d.cellId === agentCellFocus || d.seriesId === agentCellFocus)) ?? proposal?.details.find(d => d.objectId === selectedId || d.objectIds?.some(id => selectedIds.includes(id))) ?? proposal?.details.find(d => d.objectId);
  const agentTargets = targetDetail?.objectIds ?? slide?.groups?.find(g => g.id === targetDetail?.objectId)?.objectIds ?? (targetDetail?.objectId ? [targetDetail.objectId] : []);
  const canvasWidth = zoom === 'fit' ? fitWidth : Math.round(1280 * zoom / 100);
  const openPanel = (panel: 'properties' | 'agent' | 'comments') => { setTab(panel); setView(current => ({ ...current, inspector: true })); };
  function openComments(){setPreviewId(null);setFollow(false);openPanel('comments')}
  function setSelectedId(id: string | null) { setSelectedIds(id ? [id] : []); }
  function selectObjects(ids: string[]) {
    setSelectedIds(slide ? expandSelection(slide, ids) : []); setCanvasMenu(null); setAgentCellFocus(null);
    if (!proposal) setFollow(false);
    area.current?.focus({ preventScroll: true });
  }
  function chooseObject(id: string, additive = false) {
    const members = slide ? expandSelection(slide, [id]) : [id];
    selectObjects(additive ? members.every(value => selectedIds.includes(value)) ? selectedIds.filter(value => !members.includes(value)) : [...selectedIds, ...members] : members);
  }
  useEffect(() => { moveEpoch.current++; setCanvasMenu(null); }, [deck?.id, slide?.id, previewId]);

  useEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setFitWidth(Math.max(240, Math.floor(Math.min(width - 72, (height - 130) * 16 / 9))));
    });
    observer.observe(area.current.querySelector('.canvas-scroll-area') ?? area.current);
    return () => observer.disconnect();
  }, [loading]);
  useEffect(() => {
    setSlideId(deck?.slides[0]?.id ?? null); setSelectedId(null); setPreviewId(null);setFollow(false);setFollowAgentId(null);
    setUndoStack([]); setRedoStack([]); setTextEdit(null); setImageEdit(null); setFooterBase(null); setThemeBase(null); setLayoutBase(null); setLogoBase(null); setTableEdit(null); setChartEdit(null); setVersionsOpen(false); setShareOpen(false); setCommentContext(null); setCollaborationOpen(false); setPresenter(null); latestFollowed.current = null;
  }, [deck?.id]);
  function showProposal(value: Proposal, target?: OperationDetail) {
    setPreviewId(value.id); openPanel('agent'); setTextEdit(null);
    if (target?.type === 'setNotes' || !target && value.details.some(d => d.type === 'setNotes')) setView(v => ({...v,notes:true}));
    setSlideId(target?.slideId ?? value.details.find(d => d.slideId)?.slideId ?? value.draft.slides[0]?.id ?? null);
    const detail = target ?? value.details.find(d => d.objectId);
    setAgentCellFocus(detail?.cellId ?? detail?.seriesId ?? null);
    const targetSlide = value.draft.slides.find(s => s.id === (detail?.slideId ?? value.draft.slides[0]?.id));
    setSelectedIds(detail?.objectIds ?? targetSlide?.groups?.find(g => g.id === detail?.objectId)?.objectIds ?? (detail?.objectId ? [detail.objectId] : []));
  }
  useEffect(() => {
    if(!follow)return;const next=followAgentId?proposals.find(p=>p.actor.id===followAgentId&&p.status==='pending'):proposals[0];
    if(!next||next.status!=='pending'||latestFollowed.current===next.id)return;
    if(textEdit||tableEdit||chartEdit||imageEdit||logoBase||layoutBase||themeBase||footerBase||versionsOpen||collaborationOpen||shareOpen||presenter){setFollow(false);notify('正在编辑或查看内容，已暂停跟随 Agent。新提案仍可在右侧审阅。');return}
    latestFollowed.current=next.id;showProposal(next);
  }, [proposals, follow, followAgentId, textEdit, tableEdit, chartEdit, imageEdit, logoBase, layoutBase, themeBase, footerBase, versionsOpen, collaborationOpen, shareOpen, presenter]);
  async function edit(ops: Operation[], base?: Deck, idempotencyKey?: string) {
    if (readOnly) { if (workspace.access && !workspace.access.canEdit) notify('当前没有编辑权限，候选内容仍保留。'); return null; }
    setFollow(false);
    activeEdits.current++;
    try {
      const operationId = await workspace.submit(ops, base, idempotencyKey);
      if (operationId) { setUndoStack(list => [...list, operationId]); setRedoStack([]); }
      return operationId;
    } finally { activeEdits.current--; }
  }
  function editText(value: Element) {
    if (!deck || readOnly || !slide || value.locked) return;
    setFollow(false); setSelectedId(value.id); editEnding.current = false;
    setTextSelectionStyle({});
    setTextEdit({ element: structuredClone(value), slideId: slide.id, base: structuredClone(deck) });
  }
  function finishText(save: boolean): Promise<boolean> {
    if (editEnding.current) return textCommit.current ?? Promise.resolve(true);
    if (!textEdit) return textCommit.current ?? Promise.resolve(true);
    editEnding.current = true;
    const current = textEdit;
    const changed = textEditor.current?.changed(), paragraphs = textEditor.current?.paragraphs();
    setTextEdit(null); setTextSelectionStyle({});
    if (!save || !changed || !paragraphs) return Promise.resolve(true);
    const operation: Operation = current.element.paragraphs || hasRichFormatting(paragraphs)
      ? { type: 'setRichText', slideId: current.slideId, objectId: current.element.id, paragraphs }
      : { type: 'setText', slideId: current.slideId, objectId: current.element.id, text: plainText(paragraphs) };
    const commit = edit([operation], current.base).then(id => Boolean(id));
    textCommit.current = commit;
    void commit.finally(() => { if (textCommit.current === commit) textCommit.current = null; });
    return commit;
  }
  async function addElement(type: ElementInput['type'], arrow = false) {
    if (!slide || !deck || readOnly) return;
    const item = makeElement({ id: uid('object'), type, name: ({ text: '文本框', rect: '矩形', roundRect: '圆角矩形', triangle: '三角形', ellipse: '椭圆', line: arrow ? '箭头' : '直线', image: '图片', table: '表格', chart: '图表', path: '矢量图形' })[type],
      text: type === 'text' ? '输入文字' : '',
      geometry: { x: 160, y: Math.min(480, 120 + slide.elements.length * 54), width: type === 'text' ? 600 : 280, height: type === 'text' ? 96 : type === 'line' ? 4 : 180, rotation: 0 } });
    if (item.connector) { item.connector.endArrow = arrow; item.style = { ...item.style, strokeWidth: 2 }; }
    if (deck.theme) item.style = themedStyle(item, deck.theme);
    const result = await edit([{ type: 'addElement', slideId: slide.id, element: item }]);
    if (result) { setSelectedId(item.id); setTab('properties'); }
  }
  async function addSlide(duplicate = false, layout: SlideLayout = 'blank') {
    if (!deck || !slide || readOnly) return;
    const id = uid('slide');
    const newLayout = { type: layout, slots: Object.fromEntries(layoutSlots[layout].map(spec => [spec.role, uid('object')])) };
    if (!duplicate && layout === 'data') {
      const empty = { ...slide, id, elements: [], groups: [], layout: undefined };
      const result = await edit([{ type: 'addSlide', slideId: id, name: `第 ${deck.slides.length + 1} 页`, background: deck.theme?.colors.background ?? '#FFFFFF', themeBackground: deck.theme ? true : undefined, index: deck.slides.findIndex(s => s.id === slide.id) + 1 },
        ...layoutAdditions(empty, newLayout, () => uid('series')), { type: 'applyLayout', slideId: id, layout: newLayout }]);
      if (result) { setSlideId(id); setSelectedId(null); } return;
    }
    const template = layoutOperations(deck, { ...slide, id, elements: [], groups: [], layout: undefined }, newLayout)
      .flatMap(op => op.type === 'addElement' ? [op.element] : []);
    const copied = duplicate ? (sourceSlide?.elements ?? slide.elements).map(item => makeElement({ ...structuredClone(item), ...(item.table ? { table: copyTable(item.table, () => uid('table_part')) } : {}), ...(item.chart ? { chart: copyChart(item.chart, () => uid('series')) } : {}), id: uid('object') })) : template;
    const idMap = new Map(slide.elements.map((item, index) => [item.id, copied[index]?.id]));
    if (duplicate) copied.forEach((item, i) => { item.connector = copyConnector(slide, slide.elements[i], idMap as Map<string, string>); });
    const groups = duplicate ? slide.groups?.map(group => ({ id: uid('group'), name: group.name, objectIds: group.objectIds.map(old => idMap.get(old)!) })) : undefined;
    const result = await edit([{ type: 'addSlide', slideId: id, name: duplicate ? `${slide.name} 副本` : `第 ${deck.slides.length + 1} 页`,
      ...(duplicate && slide.notes !== undefined ? {notes:slide.notes} : {}),
      background: duplicate ? slide.background : deck.theme?.colors.background ?? '#FFFFFF',
      themeBackground: duplicate ? slide.themeBackground : deck.theme ? true : undefined,
      elements: copied, groups, layout: duplicate ? copySlideLayout(slide, idMap as Map<string, string>) : newLayout,
      index: deck.slides.findIndex(s => s.id === slide.id) + 1 }]);
    if (result) { setSlideId(id); setSelectedId(null); }
  }
  async function deleteSelection() {
    if (!slide || readOnly) return;
    if (selectionLocked) { notify('所选对象已锁定，请先解锁'); return; }
    if (selection.length && await selectionCommand({ type: 'delete' })) setSelectedId(null);
  }
  async function undo(redo = false) {
    if (textEdit && textEditor.current) { textEditor.current.history(redo); return; }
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
      setPreviewId(null);
    } finally { busy.current = false; setProcessing(null); }
  }
  async function uploadImage(file?: File, replacement = imageReplacement.current) {
    imageReplacement.current = null;
    if (imageInput.current) imageInput.current.value = '';
    if (!file || !slide || readOnly) return;
    const base = replacement?.base ?? structuredClone(deckRef.current!);
    const targetSlide = replacement?.slideId ?? slide.id, context = pasteContext.current;
    try {
      const asset = await api('/api/assets', { method: 'POST', headers: { 'X-Mappt-User': session.user.id }, body: JSON.stringify({ ...await imageUpload(file), deckId: base.id }) });
      if (context !== pasteContext.current) { notify('页面已切换，请在目标页面重新粘贴或插入'); return; }
      if (replacement) {
        if (await edit([{ type: 'setImage', slideId: targetSlide, objectId: replacement.element.id, image: { assetId: asset.id, crop: { ...fullCrop }, fit: imageOptions(replacement.element).fit } }], base)) setSelectedId(replacement.element.id);
      } else {
        const item = pastedImage(asset, file.name);
        if (await edit([{ type: 'addElement', slideId: targetSlide, element: item }], base) && context === pasteContext.current) setSelectedId(item.id);
      }
    } catch (error) { notify(error instanceof Error ? error.message : '图片上传失败'); }
  }
  function pastedImage(asset: {id: string; width: number; height: number}, name: string, offset = 0) {
    const ratio = asset.width / asset.height;
    const width = Math.max(4, Math.min(600, 400 * ratio)), height = Math.max(4, Math.min(400, 600 / ratio));
    return makeElement({ id: uid('image'), type: 'image', assetId: asset.id, name: name.slice(0,100) || '剪贴板图片', image: { crop: { ...fullCrop }, fit: 'contain' }, geometry: { x: Math.round((1280-width)/2)+offset, y: Math.round((720-height)/2)+offset, width, height, rotation: 0 } });
  }
  function editTable(value?: Element, cellId?: string) { if (deck && slide && !readOnly && !value?.locked) setTableEdit({ deck: structuredClone(deck), slideId: slide.id, element: value ? structuredClone(deck.slides.find(s => s.id === slide.id)?.elements.find(e => e.id === value.id) ?? value) : undefined, cellId }); }
  function editChart(value?: Element) { if (deck && slide && !readOnly && !value?.locked) setChartEdit({ deck: structuredClone(deck), slideId: slide.id, element: value ? structuredClone(value) : undefined }); }
  function editImage(value: Element) {
    if (!deck || !slide || readOnly || value.type !== 'image' || value.locked) return;
    if (!value.assetId) { imageReplacement.current = { element: structuredClone(value), slideId: slide.id, base: structuredClone(deck) }; imageInput.current?.click(); return; }
    setFollow(false); setSelectedId(value.id); setImageEdit({ element: structuredClone(value), slideId: slide.id, base: structuredClone(deck) });
  }
  function changeImage(image: ImagePatch) {
    if (slide && element?.type === 'image' && !element.locked && !readOnly) void edit([{ type: 'setImage', slideId: slide.id, objectId: element.id, image }], deckRef.current ?? undefined);
  }
  function importPresentation(file?:File){
    if(!file||!canCreateDocument||importJob)return;
    setMenuOpen(false);setImportJob({file,workspaceId:workspace.workspaceId,userId:session.user.id});
  }
  async function showImportReport(){
    if(!deck?.pptxSource)return;const source=deck;
    setMenuOpen(false);
    try{const report=await api<{importWarnings:string[];issues:{message:string}[]}>(`/api/decks/${source.id}/export-check`);if(deckRef.current?.id===source.id)setImportReport({name:source.pptxSource!.name,warnings:[...report.importWarnings,...report.issues.map(i=>i.message)]})}
    catch(e){notify(e instanceof Error?e.message:'无法读取导入说明')}
  }
  async function download(format:'pptx'|'pdf'='pptx',mode:'preserve'|'standard'='preserve',target=deck) {
    if (!target) return;
    setExportChoice(null);
    setProcessing(format==='pptx'?'export':'export_pdf');
    try {
      const response = await fetch(`/api/decks/${target.id}/export.${format}?revision=${target.revision}${format==='pptx'?'&mode='+mode:''}`, { credentials: 'same-origin',signal:AbortSignal.timeout(60000) });
      if (!response.ok) {
        const body=await response.json();
        if(format==='pptx'&&mode==='preserve'&&target.pptxSource&&response.status===422){setExportChoice({deck:target,issues:Array.isArray(body.details)?body.details.map((d:{message?:string;slideId?:string;objectId?:string})=>{const page=target.slides.find(s=>s.id===d.slideId),object=page?.elements.find(e=>e.id===d.objectId);return `${page?`第 ${target.slides.indexOf(page)+1} 页${object?' · '+object.name:''}：`:''}${d.message??body.message}`}):[body.message]});return}
        throw new Error(body.message);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = `${target.title}.${format}`; link.click();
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
  function changeStyle(style: Partial<Element['style']>, base = deckRef.current ?? undefined) {
    if (textEdit && textEditor.current && style.valign === undefined) { textEditor.current.style(style); return; }
    if (!slide || !element || element.locked) return;
    const ops: Operation[] = [{ type: 'setStyle', slideId: slide.id, objectId: element.id, style }];
    if (style.valign && textEdit) setTextEdit(current => current ? { ...current, element: { ...current.element, style: { ...current.element.style, valign: style.valign } } } : null);
    if (element.paragraphs && Object.keys(style).some(key => ['fontFamily', 'fontSizePt', 'bold', 'italic', 'underline', 'color', 'align', 'lineHeight'].includes(key))) {
      const paragraphs = structuredClone(element.paragraphs);
      for (const paragraph of paragraphs) {
        if (style.align !== undefined) delete paragraph.align;
        if (style.lineHeight !== undefined) delete paragraph.lineHeight;
        for (const run of paragraph.runs) if (run.style) {
          for (const key of Object.keys(style)) delete run.style[key as keyof RunStyle];
          if (!Object.keys(run.style).length) delete run.style;
        }
      }
      ops.push({ type: 'setRichText', slideId: slide.id, objectId: element.id, paragraphs });
    }
    void edit(ops, base);
  }
  function paragraphCommand(command: ParagraphCommand) {
    if (textEdit && textEditor.current) { textEditor.current.paragraph(command); return; }
    if (!slide || !element || element.type !== 'text' || readOnly || element.locked) return;
    const paragraphs = structuredClone(textParagraphs(element));
    const removeList = (command === 'bullet' || command === 'number') && paragraphs.every(p => p.list === command);
    for (const paragraph of paragraphs) {
      if (command === 'bullet' || command === 'number') {
        if (removeList) { delete paragraph.list; delete paragraph.level; }
        else { paragraph.list = command; paragraph.level ??= 0; }
      } else if (paragraph.list) paragraph.level = Math.max(0, Math.min(4, (paragraph.level ?? 0) + (command === 'indent' ? 1 : -1)));
      else paragraph.indentPt = Math.max(0, Math.min(144, (paragraph.indentPt ?? 0) + (command === 'indent' ? 18 : -18)));
    }
    void edit([{ type: 'setRichText', slideId: slide.id, objectId: element.id, paragraphs }]);
  }
  function changeGeometry(geometry: Partial<Geometry>, base = deckRef.current ?? undefined) {
    if (slide && element && !element.locked) {
      const source = base?.slides.find(s => s.id === slide.id), current = source?.elements.find(e => e.id === element.id);
      if (source && current) void edit([geometryOperation(source, current, geometry)], base);
    }
  }
  function changeObjectState(ids: string[], state: ObjectState) {
    if (!slide || readOnly || !ids.length) return;
    void edit(ids.map(objectId => ({ type: 'setObjectState', slideId: slide.id, objectId, state })));
  }
  function applyPalette(palette: PagePalette) {
    if (!slide || !deck || readOnly) return;
    const ops: Operation[] = [{ type: 'setBackground', slideId: slide.id, background: palette.background }];
    for (const object of slide.elements) {
      if (object.locked) continue;
      if (object.type === 'text') ops.push({ type: 'setStyle', slideId: slide.id, objectId: object.id, style: { color: object.style.bold || object.style.fontSizePt >= 30 ? palette.heading : palette.text } });
      else if (['rect', 'ellipse', 'roundRect', 'triangle', 'path'].includes(object.type)) ops.push({ type: 'setStyle', slideId: slide.id, objectId: object.id, style: { fill: palette.accent, stroke: palette.accent } });
    }
    void edit(ops, deck);
  }
  async function pasteObject(source: ObjectClipboard, base = deck, targetSlide = slide?.id, context = pasteContext.current, offset = 24) {
    if (!source?.elements.length || !slide || !base || !targetSlide || readOnly || context !== pasteContext.current) return;
    const copies = source.elements.map(item => makeElement({ ...structuredClone(item), ...(item.table ? { table: copyTable(item.table, () => uid('table_part')) } : {}), ...(item.chart ? { chart: copyChart(item.chart, () => uid('series')) } : {}), locked: false, id: uid('object'), name: !offset || item.name.endsWith(' 副本') ? item.name : `${item.name.slice(0,97)} 副本`,
      geometry: { ...item.geometry, x: item.geometry.x + offset, y: item.geometry.y + offset } }));
    const idMap = new Map(source.elements.map((item, index) => [item.id, copies[index].id]));
    copies.forEach((item, i) => { item.connector = copyConnector({ ...slide, elements: source.elements as Element[] }, source.elements[i], idMap, offset); });
    const ops: Operation[] = [...copies.map(item => ({ type: 'addElement' as const, slideId: targetSlide, element: item })),
      ...source.groups.map(group => ({ type: 'groupElements' as const, slideId: targetSlide, groupId: uid('group'), name: group.name, objectIds: group.objectIds.map(id => idMap.get(id)!) }))];
    const committed=await edit(ops, base);
    if (committed && context === pasteContext.current) setSelectedIds(copies.map(item => item.id));
    return Boolean(committed);
  }
  function copySelection(): ObjectClipboard {
    const idMap = new Map(selection.map(e => [e.id, e.id]));
    return { elements: selection.map(value => { const item = value.table ? sourceSlide?.elements.find(e => e.id === value.id) ?? value : value; return makeElement({ ...structuredClone(item), connector: copyConnector(slide!, item, idMap) }); }), groups: selectedGroups.map(({ version, ...group }) => structuredClone(group)) };
  }
  function copyObject(cut = false, data?: DataTransfer) {
    if (!selection.length || readOnly || textEdit) return;
    if (currentPending.some(item => item.status === 'sending')) { notify('请等待当前修改保存后再复制或剪切'); return; }
    if (cut && selectionLocked) { notify('所选对象已锁定，请先解锁再剪切'); return; }
    const source = copySelection(), formats = clipboardFormats(source), context = pasteContext.current;
    if (data) {
      for (const [type, value] of Object.entries(formats)) data.setData(type, value);
      if (cut) void deleteSelection();
    } else {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') { notify('请在画布按 Ctrl+C 或 Ctrl+X'); return; }
      const item = new ClipboardItem({ 'text/plain': new Blob([formats['text/plain']], {type:'text/plain'}), 'text/html': new Blob([formats['text/html']], {type:'text/html'}) });
      void navigator.clipboard.write([item]).then(() => { if (cut && context === pasteContext.current) void deleteSelection(); }).catch(() => notify('浏览器未允许写入剪贴板，请在画布按 Ctrl+C 或 Ctrl+X'));
    }
  }
  async function pasteContent(data: PasteData) {
    if (!deck || !slide || readOnly || pasteBusy.current) return;
    pasteBusy.current = true; setPasting(true);
    const base = structuredClone(deck), targetSlide = slide.id, context = pasteContext.current;
    try {
      const own = readObjects(data);
      if (own) { await pasteObject(own, base, targetSlide, context); return; }
      let files = data.files.filter(f => ['image/png','image/jpeg'].includes(f.type));
      // Native Office data is only available to the local operator, on an explicit paste.
      if (session.user.id === 'local-editor' && (files.length || !data.html || /mso-|office|powerpoint|wps/i.test(data.html))) {
        const native = await api(`/api/decks/${base.id}/clipboard`, {method:'POST',body:JSON.stringify({text:data.text.slice(0,10000), preview:files[0] ? await previewSignature(files[0]) : undefined, empty:!data.text&&!data.html&&!data.files.length,image:!files.length})}).catch(()=>({}));
        if (native.gvml) {
          const { officeClipboard } = await import('./officeClipboard.ts');
          const imported = await officeClipboard(native.gvml, async file => {
            if(context!==pasteContext.current)throw new Error('页面已切换，请在目标页面重新粘贴');
            return api('/api/assets',{method:'POST',headers:{'X-Mappt-User':session.user.id},body:JSON.stringify({...await imageUpload(file),deckId:base.id})});
          },async(objects,count)=>{
            if(context!==pasteContext.current)throw new Error('页面已切换，请在目标页面重新粘贴');
            const bytes=Uint8Array.from(atob(native.gvml),c=>c.charCodeAt(0)),snapshot=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
            const rendered=await api<{objects:({path:number[]}&import('./officeClipboard.ts').OfficePreview)[]}>(`/api/decks/${base.id}/clipboard`,{method:'POST',body:JSON.stringify({image:false,render:{snapshot,count,objects:objects.map(({path,hideText})=>({path,hideText}))}})});
            return objects.map(object=>rendered.objects.find(p=>p.path.join('.')===object.path.join('.'))??{image:''});
          },native.tableStyles);
          const committed=await pasteObject(imported,base,targetSlide,context,0);
          if(committed&&context===pasteContext.current&&imported.fallbacks.length)notify(`已保留可编辑对象；${imported.fallbacks.length} 个复杂对象使用独立图片预览：${imported.fallbacks.slice(0,3).map(f=>f.name).join('、')}。可在属性中查看原因。`);
          return;
        } else if (!files.length && native.image) files = [new File([Uint8Array.from(atob(native.image), c=>c.charCodeAt(0))], '剪贴板图片.png', {type:'image/png'})];
      }
      if (files.length) {
        if (files.length > 20) throw new Error('每次最多粘贴 20 张图片');
        const items: ElementInput[] = [];
        for (const file of files) {
          if (context !== pasteContext.current) break;
          const asset = await api('/api/assets',{method:'POST',headers:{'X-Mappt-User':session.user.id},body:JSON.stringify({...await imageUpload(file),deckId:base.id})});
          items.push(pastedImage(asset,file.name,items.length*16));
        }
        await pasteObject({elements:items,groups:[]},base,targetSlide,context,0);
      } else if (data.text.trim()) {
        if (data.text.length > 10000) throw new Error('单个文本框最多粘贴 10000 个字符');
        await pasteObject({elements:[makeElement({id:uid('text'),type:'text',text:data.text,name:'粘贴文字',geometry:{x:200,y:180,width:880,height:360,rotation:0}})],groups:[]},base,targetSlide,context,0);
      } else notify('剪贴板中没有可粘贴的对象、PNG/JPEG 图片或文字');
      if (context !== pasteContext.current) notify('页面已切换，请在目标页面重新粘贴');
    } catch(error) { notify(error instanceof Error ? error.message : '粘贴失败'); }
    finally { pasteBusy.current = false; setPasting(false); }
  }
  async function pasteSystem() {
    const context = pasteContext.current;
    try { const data = await readSystemClipboard(); if (context === pasteContext.current) await pasteContent(data); }
    catch { notify('请在画布按 Ctrl+V，或允许浏览器读取剪贴板'); }
  }
  useEffect(() => {
    const allowed = (event: ClipboardEvent) => !nativeTextTarget(event.target) && !presenting && !presenter && !readOnly;
    const copy = (event: ClipboardEvent) => { if (allowed(event) && selection.length && event.clipboardData) { event.preventDefault(); copyObject(event.type === 'cut',event.clipboardData); } };
    const paste = (event: ClipboardEvent) => { if (allowed(event) && event.clipboardData) { event.preventDefault(); void pasteContent(snapshotClipboard(event.clipboardData)); } };
    window.addEventListener('copy',copy); window.addEventListener('cut',copy); window.addEventListener('paste',paste);
    return () => { window.removeEventListener('copy',copy); window.removeEventListener('cut',copy); window.removeEventListener('paste',paste); };
  });
  function changeLayer(action: 'front' | 'back' | 'forward' | 'backward') {
    if (!slide || !selection.length || !deck || readOnly || selectionLocked) return;
    void selectionCommand({ type: 'layer', direction: action });
  }
  async function selectionCommand(command: SelectionCommand, base = deck, targetSlide = slide?.id, ids = selectedIds) {
    if (!base || !targetSlide || !ids.length || readOnly) return null;
    try {
      const plan = planSelection(base, targetSlide, ids, command);
      return plan.ops.length ? await edit(plan.ops, base) : null;
    } catch (error) { notify(error instanceof Error ? error.message : '无法修改所选对象'); return null; }
  }
  function commitGeometries(changes: { id: string; geometry: Geometry }[], base = deck ?? undefined) {
    if (!slide || !changes.length || !base) return;
    const source = base.slides.find(item => item.id === slide.id);
    if (!source) return;
    const originals = resolvedSlide(source).elements;
    if (!changes.some(change => {
      const original = originals?.find(item => item.id === change.id)?.geometry;
      return !original || Object.keys(change.geometry).some(key => change.geometry[key as keyof Geometry] !== original[key as keyof Geometry]);
    })) return;
    // Include unchanged alignment anchors so concurrent edits to them invalidate the whole batch.
    void edit(changes.map(change => geometryOperation(source, source.elements.find(e => e.id === change.id)!, change.geometry)), base);
  }
  function alignObject(action: RibbonAction) {
    if (!selection.length || readOnly || selectionLocked) return;
    const alignment = ({ alignLeft: 'left', alignCenter: 'center', alignRight: 'right', alignTop: 'top', alignMiddle: 'middle', alignBottom: 'bottom' } as Partial<Record<RibbonAction, Alignment>>)[action];
    if (!alignment) return;
    void selectionCommand({ type: 'align', alignment, target: alignmentTarget === 'slide' ? 'page' : 'selection' });
  }
  async function groupObjects(ungroup = false) {
    if (!slide || readOnly || selectionLocked) return;
    const ops: Operation[] = selectedGroups.map(group => ({ type: 'ungroupElements', slideId: slide.id, groupId: group.id }));
    if (!ungroup) {
      if (units.length < 2) return;
      ops.push({ type: 'groupElements', slideId: slide.id, groupId: uid('group'), name: `组合 ${(slide.groups?.length ?? 0) + 1}`, objectIds: selection.map(item => item.id) });
    }
    if (ops.length) await edit(ops);
  }
  function nudgeSelection(dx: number, dy: number) {
    if (!slide || !deck || !selection.length || readOnly || selectionLocked) return;
    const deckId = deck.id, targetSlide = slide.id, ids = selection.map(item => item.id), epoch = moveEpoch.current;
    moveQueue.current = moveQueue.current.then(async () => {
      const base = deckRef.current;
      if (!base || base.id !== deckId || epoch !== moveEpoch.current) return;
      await selectionCommand({ type: 'move', dx, dy }, base, targetSlide, ids);
    });
  }
  function perform(action: RibbonAction, layout: SlideLayout = 'blank') {
    if (activeEdits.current || busy.current || (deckRef.current?.id === deck?.id && deckRef.current?.revision !== deck?.revision)) {
      const context = commandContext.current, deckId = deck?.id;
      requestAnimationFrame(() => {
        if (deckRef.current?.id !== deckId) return;
        if (['deleteObject', 'deleteSlide', 'group', 'ungroup', 'cut'].includes(action) && commandContext.current !== context) return;
        actionRef.current(action, layout);
      });
      return;
    }
    if (action === 'listBullet' || action === 'listNumber' || action === 'indentText' || action === 'outdentText') {
      paragraphCommand(({ listBullet: 'bullet', listNumber: 'number', indentText: 'indent', outdentText: 'outdent' } as const)[action]); return;
    }
    if ((textEdit || textCommit.current) && !['save', 'undo', 'redo', 'openProperties'].includes(action)) {
      void (textCommit.current ?? finishText(true)).then(saved => { if (saved) requestAnimationFrame(() => actionRef.current(action, layout)); }); return;
    }
    if (action === 'newDeck') { if(canCreateDocument) void workspace.create(); return; }
    if (action === 'importPptx') { if (canCreateDocument && !importJob) pptxInput.current?.click(); return; }
    if (action === 'openDecks') { setMenuOpen(true); return; }
    if (action === 'versionHistory') { if (deck) {setCommentContext(null);setVersionsOpen(true);} return; }
    if (action === 'openComments') {openComments();return;}
    if (action === 'openCollaboration') {setCollaborationStart('workspace');setCollaborationOpen(true);return;}
    if (action === 'renameDeck') { const input = document.querySelector<HTMLInputElement>('.title-input'); input?.focus(); input?.select(); return; }
    if (action === 'save') {
      if (proposal) notify('当前为草稿预览，审阅并应用后保存到正式文稿');
      else if (textEdit) finishText(true);
      else if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) (document.activeElement as HTMLElement).blur();
      else if (currentPending.length) void workspace.retry();
      else notify('所有修改已自动保存');
      return;
    }
    if (action === 'addTable') { editTable(); return; }
    if (action === 'editTable') { if (element?.table) editTable(element); return; }
    if (action === 'addChart') { editChart(); return; }
    if (action === 'editChart') { if (element?.chart) editChart(element); return; }
    if (action === 'editLogo') { if (deck && !readOnly) setLogoBase(structuredClone(deck)); return; }
    if (action === 'editLayout') { if (deck && slide && !readOnly) setLayoutBase({ deck: structuredClone(deck), slideId: slide.id }); return; }
    if (action === 'resetLayout') {
      if (deck && slide?.layout && !readOnly) { const layout = { type: slide.layout.type, slots: Object.fromEntries(layoutSlots[slide.layout.type].map(spec => [spec.role, slide.layout?.slots[spec.role] ?? uid('object')])) }; void edit([...layoutAdditions(slide, layout, () => uid('series')), { type: 'applyLayout', slideId: slide.id, layout }]); } return;
    }
    if (action === 'detachPlaceholder') { if (slide && element && !readOnly && !element.locked) void edit(detachPlaceholders(slide, [element.id])); return; }
    if (action === 'restoreThemeStyle') {
      if (deck?.theme && slide && element && !element.locked) void edit([
        { type: 'setStyle', slideId: slide.id, objectId: element.id, style: themedStyle(element, deck.theme, defaultThemeBindings(element)) },
        ...(element.table ? [{ type: 'setTableOptions' as const, slideId: slide.id, objectId: element.id, options: { theme: defaultTableOptions.theme } }] : []),
        ...(element.chart ? [{ type: 'setChartOptions' as const, slideId: slide.id, objectId: element.id, options: { colors: chartThemeColors(deck.theme), themeColors: true } }] : []),
      ]); return;
    }
    if (action === 'themeBackground') { if (deck?.theme && slide && !readOnly) void edit([{ type: 'setBackground', slideId: slide.id, background: deck.theme.colors.background, followTheme: true }]); return; }
    if (action === 'editTheme') { if (deck && !readOnly) setThemeBase(structuredClone(deck)); return; }
    if (action === 'editFooter') { if (deck && !readOnly) setFooterBase(structuredClone(deck)); return; }
    if (action === 'export') { void download(); return; }
    if (action === 'exportPdf') { void download('pdf'); return; }
    if (action === 'openShare') { if(deck&&workspace.access?.canEdit)setShareOpen(true); return; }
    if (action === 'undo' || action === 'redo') { void undo(action === 'redo'); return; }
    if (action === 'copy' || action === 'cut') { copyObject(action === 'cut'); return; }
    if (action === 'paste') { void pasteSystem(); return; }
    if (action === 'duplicateObject') { if (selection.length) void pasteObject(copySelection()); return; }
    if (action === 'group' || action === 'ungroup') { void groupObjects(action === 'ungroup'); return; }
    if (action === 'toggleLock') { changeObjectState(selection.map(item => item.id), { locked: !selectionLocked }); return; }
    if (action === 'toggleVisibility') { if (!selectionLocked) changeObjectState(selection.map(item => item.id), { hidden: !selectionHidden }); return; }
    if (action === 'selectAll') { if (slide) selectObjects(slide.elements.map(item => item.id)); return; }
    if (action === 'deleteObject') { void deleteSelection(); return; }
    if (action === 'addSlide' || action === 'duplicateSlide') { void addSlide(action === 'duplicateSlide', layout); return; }
    if (action === 'deleteSlide') { if (slide && !readOnly && !slide.elements.some(e => e.locked)) void edit([{ type: 'deleteSlide', slideId: slide.id }], deck ?? undefined); return; }
    if (action === 'connectObjects') {
      const targets = selection.filter(e => e.type !== 'line');
      if (!slide || readOnly || targets.length !== 2) { notify('请先选择两个图形、图片或文本框'); return; }
      const [start, end] = targets;
      const horizontal = Math.abs(start.geometry.x - end.geometry.x) >= Math.abs(start.geometry.y - end.geometry.y);
      const forward = horizontal ? start.geometry.x < end.geometry.x : start.geometry.y < end.geometry.y;
      const item = makeElement({ id: uid('object'), type: 'line', name: '连接箭头', connector: { start: { objectId: start.id, anchor: horizontal ? forward ? 'right' : 'left' : forward ? 'bottom' : 'top' }, end: { objectId: end.id, anchor: horizontal ? forward ? 'left' : 'right' : forward ? 'top' : 'bottom' }, endArrow: true }, style: { ...targets[0].style, stroke: '#536FE7', strokeWidth: 2 } });
      if (deck?.theme) item.style = themedStyle(item, deck.theme);
      void edit([{ type: 'addElement', slideId: slide.id, element: item }]).then(id => { if (id) { setSelectedId(item.id); openPanel('properties'); } }); return;
    }
    const insertion = ({ addText: 'text', addRect: 'rect', addEllipse: 'ellipse', addRoundRect: 'roundRect', addTriangle: 'triangle', addLine: 'line', addArrow: 'line' } as Partial<Record<RibbonAction, ElementInput['type']>>)[action];
    if (insertion) { void addElement(insertion, action === 'addArrow'); return; }
    if (action === 'addImage') { imageReplacement.current = null; imageInput.current?.click(); return; }
    if (action === 'cropImage') { if (element) editImage(element); return; }
    if (action === 'replaceImage') { if (element?.type === 'image' && !readOnly && !element.locked && deck && slide) { imageReplacement.current = { element: structuredClone(element), slideId: slide.id, base: structuredClone(deck) }; imageInput.current?.click(); } return; }
    if (action === 'clearImage') { changeImage({ assetId: null, crop: { ...fullCrop } }); return; }
    if (action === 'resetImage') { changeImage({ crop: { ...fullCrop }, fit: 'contain' }); return; }
    if (action === 'imageContain' || action === 'imageCover' || action === 'imageStretch') { changeImage({ fit: action === 'imageContain' ? 'contain' : action === 'imageCover' ? 'cover' : 'stretch' }); return; }
    if (action === 'front' || action === 'back' || action === 'forward' || action === 'backward') { changeLayer(action); return; }
    if (action.startsWith('align')) { alignObject(action); return; }
    if (action === 'distributeHorizontal' || action === 'distributeVertical') { if (!readOnly && !selectionLocked && slide) void selectionCommand({ type: 'distribute', axis: action === 'distributeHorizontal' ? 'x' : 'y' }); return; }
    if (action === 'rotateLeft' || action === 'rotateRight' || action === 'resetRotation') {
      const current = deckRef.current?.slides.find(s => s.id === slide?.id)?.elements.find(e => e.id === element?.id);
      if (current) changeGeometry({ rotation: action === 'resetRotation' ? 0 : (current.geometry.rotation + (action === 'rotateLeft' ? -90 : 90) + 360) % 360 }); return;
    }
    if (action === 'toggleNotes') { setView(v => ({...v,notes:!v.notes})); return; }
    if (action === 'presenter') { if (deck && !proposal) { setFollow(false); setPresenter({deck:structuredClone(deck),index:Math.max(0,deck.slides.findIndex(s => s.id === slide?.id))}); } return; }
    if (action === 'presentStart' || action === 'presentCurrent') { if (action === 'presentStart' && viewDeck) setSlideId(viewDeck.slides[0].id); setPresenting(true); return; }
    if (action === 'openProperties' || action === 'openAgent') { openPanel(action === 'openAgent' ? 'agent' : 'properties'); return; }
    if (action === 'copyAgentPrompt') { if (deck) void copyCodexInstruction(deck, notify); return; }
    if (action === 'reviewProposal') { const next = proposals.find(item => item.status === 'pending') ?? proposals[0]; if (next) showProposal(next); else openPanel('agent'); return; }
    if (action === 'returnFormal') { setPreviewId(null); setFollow(false); setSelectedId(null); }
  }
  actionRef.current = perform;
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest('.workspace-menu,.brand')) setMenuOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menuOpen]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || event.isComposing) return;
      if (versionsOpen || collaborationOpen || presenter || shareOpen || importJob || exportChoice || importReport) return;
      if (presenting) {
        if (event.key === 'Escape') setPresenting(false);
        const index = viewDeck?.slides.findIndex(s => s.id === slide?.id) ?? 0;
        if (['ArrowRight', 'ArrowDown', ' '].includes(event.key) && viewDeck?.slides[index + 1]) setSlideId(viewDeck.slides[index + 1].id);
        if (['ArrowLeft', 'ArrowUp'].includes(event.key) && viewDeck?.slides[index - 1]) setSlideId(viewDeck.slides[index - 1].id);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); perform('save'); return; }
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && textEdit) { event.preventDefault(); void finishText(true); return; }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      if (target.closest('[role="menu"]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); perform('selectAll'); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g') { event.preventDefault(); perform(event.shiftKey ? 'ungroup' : 'group'); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); perform(event.shiftKey ? 'redo' : 'undo'); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); perform('redo'); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && selection.length && !readOnly) { event.preventDefault(); perform('duplicateObject'); }
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey && selection.length && !readOnly && (target === document.body || target.closest('.canvas-workspace,.layer-row'))) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        nudgeSelection(event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0);
      }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); perform('deleteObject'); }
      if (event.key === 'Escape') { setSelectedId(null); setPreviewId(null); setMenuOpen(false); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const scale = canvasWidth / 1280;
  return <div className="app-shell" onDragOver={event=>{if(event.dataTransfer.types.includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=canCreateDocument?'copy':'none'}}} onDrop={event=>{if(!event.dataTransfer.files.length)return;event.preventDefault();const files=Array.from(event.dataTransfer.files);if(files.length!==1||!/\.pptx$/i.test(files[0].name)){notify('请拖入一份 PPTX 文件');return}importPresentation(files[0])}}>
    <header className="app-header">
      <button className="brand" aria-label="Mappt 工作区" onClick={() => setMenuOpen(!menuOpen)}><span className="brand-mark"><Layers size={20} strokeWidth={2.2} /></span><strong>mappt</strong><ChevronDown size={13} /></button>
      <div className="header-divider" />
      <select className="workspace-selector" aria-label="工作空间" value={workspace.workspaceId} onChange={e => { void workspace.selectWorkspace(e.target.value); }}>{session.workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
      <div className="quick-access"><IconButton label="保存文稿" disabled={loading} onClick={() => perform('save')}><CloudCheck size={15} /></IconButton><IconButton label="撤销" disabled={(!textEdit && !undoStack.length) || readOnly || Boolean(processing)} onClick={() => perform('undo')}><Undo2 size={15} /></IconButton><IconButton label="重做" disabled={(!textEdit && !redoStack.length) || readOnly || Boolean(processing)} onClick={() => perform('redo')}><Redo2 size={15} /></IconButton></div>
      <div className="header-divider" />
      <div className="document-title" onFocusCapture={() => setFollow(false)}><FileText size={16} />{deck ? <CommitField label="文稿名称" className="title-input" value={deck.title} deck={deck} disabled={readOnly} onCommit={(title, base) => { void edit([{ type: 'renameDeck', title }], base); }} /> : <span>{loading ? '正在打开文稿…' : '创建一份演示文稿'}</span>}</div>
      <button className={`save-state ${currentPending.length || processing === 'undo' ? 'unsaved' : ''}`} onClick={() => setPendingOpen(!pendingOpen)}><CloudCheck size={15} /><span>{currentPending.some(p => p.status === 'conflict') ? '有修改待处理' : processing === 'undo' || currentPending.some(p => p.status === 'sending') ? '保存中…' : currentPending.length ? '待重新保存' : '已保存'}</span></button>
      <div className="header-spacer" />
      <button className={`agent-toggle ${tab === 'agent' ? 'active' : ''}`} aria-label="Agent 工作区" onClick={() => openPanel('agent')}><Sparkles size={15} /><span>Agent 工作区</span>{pendingCount > 0 && <b>{pendingCount}</b>}</button>
      <button className="header-button" disabled={!deck || loading || !workspace.access?.canEdit || Boolean(proposal)} onClick={()=>perform('openShare')}><Link size={15}/>分享</button>
      <button className="header-button" disabled={!deck || loading} onClick={() => perform('presentCurrent')}><Presentation size={15} /> 演示</button>
      <button className="primary-button" disabled={!deck || loading || Boolean(processing) || Boolean(proposal)} onClick={() => perform('export')}>{processing === 'export' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />} 导出 PPTX</button>
      <button className="header-button" aria-label="协作与权限" title={workspace.presence.map(p=>p.name).join('、')} onClick={() => { setCollaborationStart('workspace'); setCollaborationOpen(true); }}>协作{workspace.presence.length ? ` · ${workspace.presence.length}人` : ''}</button>
      <button className="user-avatar" aria-label="账户与工作空间" title={session.user.name} onClick={() => { setCollaborationStart('account'); setCollaborationOpen(true); }}>{session.user.name.slice(0,1)}</button>
    </header>
    {menuOpen && <div className="workspace-menu"><div className="menu-heading">本地工作区</div>{workspace.deckList.filter(item => item.workspace_id === workspace.workspaceId).map(item => <button key={item.id} onClick={() => { void workspace.loadDeck(item.id); setMenuOpen(false); }}><FileText size={14} /><span>{item.title}</span>{item.id === deck?.id && <Check size={14} />}</button>)}<button className="new-document" disabled={!canCreateDocument} onClick={() => { void workspace.create(); setMenuOpen(false); }}><Plus size={15} /> 新建演示文稿</button><button className="new-document" disabled={!canCreateDocument||Boolean(importJob)} onClick={()=>{setMenuOpen(false);pptxInput.current?.click()}}><FileText size={15}/> 导入 PPTX…</button>{deck?.pptxSource&&<button onClick={()=>void showImportReport()}><FileText size={15}/> 查看 PPTX 导入说明</button>}</div>}
    {deck && slide && <Ribbon canCreateDocument={canCreateDocument} deck={deck} slide={slide} element={textEdit && element ? { ...element, style: { ...element.style, ...textSelectionStyle } } : element} selectedCount={units.length} selectedLabel={singleGroup?.name} canUngroup={selectedGroups.length > 0} locked={selectionLocked} hidden={selectionHidden} readOnly={readOnly} editingText={Boolean(textEdit)}
      alignmentTarget={units.length > 1 ? alignmentTarget : 'slide'} onAlignmentTarget={setAlignmentTarget}
      canPaste={Boolean(navigator.clipboard?.read)} processing={Boolean(processing)} canShare={Boolean(workspace.access?.canEdit)}
      onAction={perform} onStyle={changeStyle} onGeometry={changeGeometry} onNewSlide={layout => perform('addSlide', layout)}
      onPalette={applyPalette} onBackground={background => { if (slide) void edit([{ type: 'setBackground', slideId: slide.id, background }], deck); }}
      zoom={zoom} fitPercent={Math.round(fitWidth / 1280 * 100)} onZoom={setZoom} view={view}
      onView={(name, value) => { setView(current => ({ ...current, [name]: value })); if (name === 'inspector' && !value) setFollow(false); }}
      pendingCount={pendingCount} follow={follow} onFollow={setFollow} inPreview={Boolean(proposal)} />}
    <input ref={imageInput} type="file" accept="image/png,image/jpeg" hidden onChange={event => { void uploadImage(event.target.files?.[0]); }} />
    <input ref={pptxInput} type="file" accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation" aria-label="选择 PPTX 文件" hidden onChange={event=>{importPresentation(event.target.files?.[0]);event.target.value=''}}/>
    <main className="editor-body">
      {view.thumbnails && <aside className="slides-sidebar"><div className="slides-heading"><span>幻灯片</span><span>{viewDeck?.slides.length ?? 0}</span></div><div className="slide-list">
        {viewDeck?.slides.map((page, index) => {
          const isAgentActive = agentActiveSlideIds.has(page.id);
          return (
            <button
              key={page.id}
              title={isAgentActive ? "单击选择；Agent 正在此页操作" : "单击选择，双击从此页放映"}
              className={`slide-thumbnail ${slide?.id === page.id ? 'selected' : ''} ${isAgentActive ? 'agent-active' : ''}`}
              onClick={() => { setSlideId(page.id); setSelectedId(null); setTextEdit(null); }}
              onDoubleClick={() => { setSlideId(page.id); setPresenting(true); }}
              aria-label={`选择第 ${index + 1} 页`}
            >
              <span className="slide-number">{index + 1}</span>
              {workspace.commentSummary.pages[page.id]?.open > 0 && (
                <span className="slide-comment-count" title={`${workspace.commentSummary.pages[page.id].open} 条未解决讨论`}>
                  <MessageSquare size={10} />{workspace.commentSummary.pages[page.id].open}
                </span>
              )}
              {isAgentActive && (
                <span className="slide-agent-badge" title="Agent 活跃页面">
                  <Sparkles size={10} />
                </span>
              )}
              <span className="thumbnail-paper">
                <SlideThumbnailPreview deck={viewDeck!} slide={page} width={172} variant={previewId ?? 'formal'} />
              </span>
              <span className="slide-name">{page.name}</span>
            </button>
          );
        })}
      </div><div className="slide-sidebar-actions"><IconButton label="上移页面" disabled={readOnly || !slide || viewDeck?.slides[0]?.id === slide.id} onClick={() => reorder(-1)}><ArrowUp size={15} /></IconButton><IconButton label="下移页面" disabled={readOnly || !slide || viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => reorder(1)}><ArrowDown size={15} /></IconButton><IconButton label="复制页面" disabled={readOnly} onClick={() => perform('duplicateSlide')}><Copy size={14} /></IconButton><IconButton label="删除页面" disabled={readOnly || (deck?.slides.length ?? 0) < 2 || Boolean(slide?.elements.some(e => e.locked))} onClick={() => perform('deleteSlide')}><Trash2 size={14} /></IconButton></div><button className="add-page" disabled={readOnly} onClick={() => perform('addSlide')}><Plus size={15} /> 添加页面</button></aside>}
      <div className="canvas-workspace" ref={area} tabIndex={0} aria-label="幻灯片编辑区">
        <div className="canvas-context"><span className={`canvas-mode ${proposal ? 'draft' : ''}`}><i aria-hidden="true" />{proposal ? <><Sparkles size={13} /> Agent 草稿预览</> : '正式文稿'}</span>{pasting && <span role="status"><LoaderCircle size={13} className="spin"/>正在粘贴…</span>}{proposal && <button onClick={() => { setPreviewId(null); setFollow(false); setSelectedId(null); }}>返回正式稿 <ArrowLeft size={12} /></button>}</div>
        <div className="canvas-scroll-area"><div className="canvas-stage-area">{loading || !slide ? <div className="loading-state">{loading && <LoaderCircle size={24} className="spin" />}<span>{loading ? '正在打开演示…' : '当前工作空间还没有文稿'}</span>{!loading && canCreateDocument && <button onClick={() => { void workspace.create(); }}>新建演示文稿</button>}</div> : <div className={`slide-paper ${proposal ? 'draft-paper' : ''}`} style={{ width: canvasWidth, height: canvasWidth * 9 / 16 }}>
          {view.rulers && <><div className="canvas-ruler horizontal" aria-label="水平像素标尺">{Array.from({ length: 13 }, (_, index) => <span key={index} style={{ left: index * 100 * scale }}>{index * 100}</span>)}<b>px</b></div><div className="canvas-ruler vertical" aria-label="垂直像素标尺">{Array.from({ length: 8 }, (_, index) => <span key={index} style={{ top: index * 100 * scale }}>{index * 100}</span>)}</div></>}
          <SlideCanvas deck={viewDeck ?? undefined} slide={slide} width={canvasWidth} selectedIds={selectedIds.filter(id=>selection.some(e=>e.id===id))} agentTargetIds={agentTargets} agentCellId={targetDetail?.cellId} ghostElements={ghostElements} readOnly={readOnly} editingTextId={textEdit?.element.id} showGrid={view.grid} showGuides={view.guides} snap={view.snap}
            onSelect={selectObjects} onEditText={editText} onEditImage={editImage} onEditTable={editTable} onEditChart={editChart}
            onConnector={(objectId, connector) => { if (slide) void edit([{ type: 'setConnector', slideId: slide.id, objectId, connector }], dragBase.current ?? undefined); }}
            onGeometryStart={() => { if (deckRef.current) dragBase.current = structuredClone(deckRef.current); }}
            onGeometry={changes => { commitGeometries(changes, dragBase.current); dragBase.current = undefined; }}
            onContextMenu={point => setCanvasMenu(point)} />
          {pendingProposal && activeProposalDiff?.pageChange && (
            <GhostOverlay
              scale={scale}
              slide={slide}
              proposal={pendingProposal}
              inPreview={Boolean(proposal)}
              diffObjects={activeProposalDiff.pageChange.objects}
              draftSlide={activeProposalDiff.draftPage}
              processing={processing === pendingProposal.id}
              onApply={() => { void decide(pendingProposal, 'apply'); }}
              onReject={() => { void decide(pendingProposal, 'reject'); }}
              onTogglePreview={() => {
                if (proposal) {
                  setPreviewId(null);
                  setFollow(false);
                } else {
                  showProposal(pendingProposal);
                }
              }}
            />
          )}
          {textEdit && <TextEditor ref={textEditor} key={textEdit.element.id} element={textEdit.element} scale={scale}
            onFinish={save => { void finishText(save); }} onSelectionStyle={style => setTextSelectionStyle(previous => JSON.stringify(previous) === JSON.stringify(style) ? previous : style)} />}
        </div>}
        <div className="canvas-caption">{proposal ? '草稿修改尚未应用到正式文稿' : singleGroup ? `${singleGroup.name} · ${selection.length} 个对象 · Ctrl＋Shift＋G 取消组合` : selection.length > 1 ? `已选择 ${selection.length} 个对象 · 拖动整体移动 · 方向键微调` : 'Shift 多选 · 空白处拖动框选 · Alt 拖动暂不吸附'}</div></div></div>
        {view.notes && deck && slide && <NotesPanel key={`${session.user.id}:${deck.id}`} deck={deck} slideId={slide.id} userId={session.user.id} readOnly={readOnly} preview={proposal ? sourceSlide : undefined} onSave={async (id,notes,version,key) => Boolean(await edit([{type:'setNotes',slideId:id,notes}],{...deck,slides:deck.slides.map(s => s.id===id ? {...s,fieldVersions:{...s.fieldVersions,notes:version}} : s)},key))} onDiscard={workspace.discardPending} onClose={() => setView(v => ({...v,notes:false}))} notify={notify}/>}
      </div>
      {view.inspector && <aside className={`right-sidebar ${tab === 'agent' ? 'agent-active' : tab === 'comments' ? 'comments-active' : ''}`}><div className="right-tabs"><button className={tab === 'properties' ? 'selected' : ''} onClick={() => setTab('properties')}>属性</button><button className={tab === 'agent' ? 'selected' : ''} onClick={() => setTab('agent')}><Sparkles size={13} /> Agent{pendingCount > 0 && <span>{pendingCount}</span>}</button><button aria-label="评论面板" className={tab === 'comments' ? 'selected' : ''} onClick={openComments}><MessageSquare size={13}/> 评论{workspace.commentSummary.open>0&&<span>{workspace.commentSummary.open}</span>}</button></div>
        <div className="right-panel-content" onFocusCapture={() => { if (tab === 'properties') setFollow(false); }}>{deck && slide && (tab === 'properties' ? <PropertyPanel deck={deck} slide={slide} element={element} selectedIds={selection.map(item => item.id)} readOnly={readOnly} readOnlyLabel={!workspace.access?.canEdit && workspace.access ? `当前为${roleLabels[workspace.access.role]}，可以查看与导出文稿。` : proposal ? '正在查看 Agent 草稿，返回正式稿后可编辑。' : processing === 'undo' ? '正在撤销或重做，完成后即可编辑。' : '正在打开文稿…'}
          submit={(ops, base) => { void edit(ops, base); }} onSelect={chooseObject} onEditText={editText} onEditImage={editImage} onImage={changeImage} onAction={perform} onState={changeObjectState} />
          : tab==='comments' ? <CommentsPanel key={`${session.user.id}:${deck.id}`} deck={deck} slideId={slide.id} userId={session.user.id} canComment={Boolean(workspace.access?.canComment)} connected={workspace.connected} events={events} onLocate={id=>{setFollow(false);setPreviewId(null);setSlideId(id);setSelectedIds([]);}} onContext={(versionId,slideId)=>{setCommentContext({versionId,slideId});setVersionsOpen(true)}} refreshSummary={workspace.refreshComments} notify={notify}/> : <AgentPanel canReview={Boolean(workspace.access?.canEdit)} deck={deck} proposals={proposals} events={events} follow={follow} previewId={previewId} processing={processing}
            userId={session.user.id} slideId={slide.id} selectedIds={selection.map(e=>e.id)} canRun={Boolean(workspace.access?.canEdit)&&!proposal&&!loading&&!processing} tasks={workspace.tasks} refreshTasks={workspace.refreshTasks}
            onTaskCreated={task=>{if(deckRef.current?.id===task.deckId&&workspace.access?.canEdit&&!proposal){latestFollowed.current=null;setFollowAgentId(task.agentId);setFollow(true)}}}
            onTaskProposal={id=>{const context=deck.id;void workspace.loadProposal(id).then(p=>{if(deckRef.current?.id===context&&p.deckId===context){setFollow(false);setFollowAgentId(null);showProposal(p)}}).catch(e=>notify(e.message))}}
            onFollow={value=>{setFollowAgentId(null);setFollow(value)}} onPreview={showProposal} onDecide={(p, action) => { void decide(p, action); }} refresh={() => { void workspace.refresh(); }} notify={notify} />)}</div>
      </aside>}
    </main>
    <footer className="status-bar"><span>第 {slide ? (viewDeck?.slides.findIndex(s => s.id === slide.id) ?? 0) + 1 : 0} 页 / 共 {viewDeck?.slides.length ?? 0} 页</span><span className="footer-divider" /><span>宽屏 16:9</span><button className="status-notes" aria-label="显示演讲者备注" aria-pressed={view.notes} disabled={!deck} onClick={() => perform('toggleNotes')}><FileText size={12}/>备注</button><div className="header-spacer" /><span className={`sync-status ${workspace.connected ? 'connected' : ''}`}><span />{workspace.connected ? '实时同步已连接' : '正在重新连接'}</span><span className="footer-divider" /><button className="status-version" aria-label="查看版本记录" disabled={loading || Boolean(processing)} onClick={() => perform('versionHistory')}>版本 {deck?.revision ?? '—'}</button><label className="zoom-label"><Maximize2 size={12} /><select aria-label="缩放比例" value={zoom} onChange={event => setZoom(event.target.value === 'fit' ? 'fit' : Number(event.target.value))}><option value="fit">适应窗口 · {Math.round(fitWidth / 1280 * 100)}%</option>{[...new Set([25, 50, 75, 100, 125, 150, 200, ...(typeof zoom === 'number' ? [zoom] : [])])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value}%</option>)}</select></label></footer>
    {canvasMenu && <CanvasMenu point={canvasMenu} selectedCount={units.length} canUngroup={selectedGroups.length > 0} locked={selectionLocked} hidden={selectionHidden} readOnly={readOnly} canPaste={Boolean(navigator.clipboard?.read)}
      onAction={action => { setCanvasMenu(null); perform(action); }} onClose={() => { setCanvasMenu(null); area.current?.focus({ preventScroll: true }); }} />}
    {tableEdit && <TableDialog deck={tableEdit.deck} slideId={tableEdit.slideId} element={tableEdit.element} initialCellId={tableEdit.cellId} onClose={() => { setTableEdit(null); area.current?.focus({ preventScroll: true }); }} onApply={async (ops, base) => Boolean(await edit(ops, base))} />}
    {chartEdit && <ChartDialog deck={chartEdit.deck} slideId={chartEdit.slideId} element={chartEdit.element} onClose={() => { setChartEdit(null); area.current?.focus({ preventScroll: true }); }} onApply={async (ops, base) => Boolean(await edit(ops, base))} />}
    {logoBase && <LogoDialog deck={logoBase} expectedUserId={session.user.id} onClose={() => { setLogoBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async logo => Boolean(await edit([{ type: 'setLogo', logo }], logoBase))} />}
    {layoutBase && <LayoutDialog deck={layoutBase.deck} slideId={layoutBase.slideId} onClose={() => { setLayoutBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async ops => Boolean(await edit(ops, layoutBase.deck))} />}
    {themeBase && <ThemeDialog deck={themeBase} onClose={() => { setThemeBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async theme => Boolean(await edit([{ type: 'setTheme', theme }], themeBase))} />}
    {footerBase && <FooterDialog deck={footerBase} onClose={() => { setFooterBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async footer => Boolean(await edit([{ type: 'setFooter', footer }], footerBase))} />}
    {versionsOpen && deck && <VersionDialog deck={deck} expectedUserId={session.user.id} canRestore={Boolean(workspace.access?.canEdit)} initialSlideId={commentContext?.slideId??slide?.id} initialVersionId={commentContext?.versionId} pendingCount={currentPending.length} onClose={() => { setVersionsOpen(false); area.current?.focus({ preventScroll: true }); }} onForked={async value => { setVersionsOpen(false); await workspace.openCreatedDeck(value); }} />}
    {collaborationOpen && <CollaborationDialog session={session} initialTab={collaborationStart} workspaceId={workspace.workspaceId} deck={deck} access={workspace.access} presence={workspace.presence} onClose={() => { setCollaborationOpen(false); area.current?.focus({ preventScroll: true }); }} onLogout={onLogout} refreshSession={refreshSession} onWorkspaceCreated={workspace.selectWorkspace} onAccessChanged={async()=>{await workspace.refresh();}} />}
    {imageEdit && <ImageCropDialog key={imageEdit.element.id} deck={imageEdit.base} element={imageEdit.element}
      onClose={() => { setImageEdit(null); area.current?.focus({ preventScroll: true }); }}
      onApply={async options => Boolean(await edit([{ type: 'setImage', slideId: imageEdit.slideId, objectId: imageEdit.element.id, image: options }], imageEdit.base))} />}
    {workspace.message && <div className="toast" role="status"><AlertCircle size={17} /><span>{workspace.message}</span><button aria-label="关闭提示" onClick={() => notify('')}><X size={14} /></button></div>}
    {importJob&&<PptxImportDialog file={importJob.file} workspaceId={importJob.workspaceId} userId={importJob.userId} onClose={()=>setImportJob(null)} onImported={async result=>{const location=importJob.userId+':'+importJob.workspaceId;setImportJob(null);if(importLocation.current!==location)return;await workspace.openCreatedDeck(result.deck);notify(`已导入 ${result.deck.slides.length} 页${result.previewObjects?`，${result.previewObjects} 个复杂对象保留原生结构并显示预览`:''}${result.placeholderObjects?`；${result.placeholderObjects} 个对象的预览暂不可用`:''}。`);}}/>}
    {importReport&&<div className="image-crop-backdrop"><div role="dialog" aria-modal="true" aria-label="PPTX 导入说明" onKeyDown={e=>pptxDialogKey(e,()=>setImportReport(null))} className="image-crop-dialog pptx-dialog"><h2>PPTX 导入说明</h2><p>{importReport.name}</p><p>默认导出保留未修改的原生内容；不支持保真回写的修改会在导出时说明。</p><p className="muted">网页缺少 Arial 时使用开源 Arimo 兼容字体，原文件的字体名称保留。其他字体替代及复杂排版仍可能影响预览。</p>{importReport.warnings.length?<ul>{[...new Set(importReport.warnings)].map((message,i)=><li key={i}>{message}</li>)}</ul>:<p>本次导入没有需要单独说明的复杂对象。</p>}<div className="dialog-actions"><button autoFocus onClick={()=>setImportReport(null)}>关闭说明</button></div></div></div>}
    {exportChoice&&<div className="image-crop-backdrop"><div role="dialog" aria-modal="true" aria-label="导出兼容性说明" onKeyDown={e=>pptxDialogKey(e,()=>setExportChoice(null))} className="image-crop-dialog pptx-dialog"><h2>部分修改需要标准导出</h2><ul>{[...new Set(exportChoice.issues)].slice(0,12).map((message,i)=><li key={i}>{message}</li>)}</ul><p>标准导出使用 Mappt 当前可编辑内容与图片预览，复杂原生对象和未支持的 Office 特性可能无法保留。也可以返回文稿撤销这些修改，再使用保真导出。</p><div className="dialog-actions"><button autoFocus onClick={()=>setExportChoice(null)}>返回文稿</button><button className="primary-button" onClick={()=>void download('pptx','standard',exportChoice.deck)}>按当前效果标准导出</button></div></div></div>}
    {pendingOpen && <div className="pending-popover"><div className="section-title">本地待提交修改<IconButton label="关闭待提交面板" onClick={() => setPendingOpen(false)}><X size={14} /></IconButton></div>{!currentPending.length ? <p className="muted">所有修改已确认保存。</p> : <><p className="muted">候选内容保留在当前浏览器，未覆盖正式文稿。</p>{currentPending.map(item => <div className="pending-item" key={item.batch.idempotencyKey}><strong>{item.status === 'conflict' ? '版本冲突' : item.status === 'sending' ? '正在保存' : '等待重试'}</strong><p>{item.error}</p><pre>{item.batch.ops.map(op => op.type === 'setText' ? op.text : JSON.stringify(op)).join('\n')}</pre><button onClick={() => workspace.discardPending(item.batch.idempotencyKey)}>移除此候选</button></div>)}<button className="primary-button" onClick={() => { void workspace.retry(); }}><RefreshCw size={14} /> 重试未确认请求</button></>}</div>}
    {presenting && slide && <div className="presentation-overlay"><div className="presentation-top"><span>{deck?.title}</span><button onClick={() => setPresenting(false)}><X size={18} /> 退出演示</button></div><div className="presentation-slide"><SlideCanvas deck={viewDeck ?? undefined} slide={slide} width={Math.min(innerWidth - 100, (innerHeight - 150) * 16 / 9)} /></div><div className="presentation-controls"><IconButton label="上一页" disabled={viewDeck?.slides[0]?.id === slide.id} onClick={() => { const index = viewDeck!.slides.findIndex(s => s.id === slide.id); if (index > 0) setSlideId(viewDeck!.slides[index - 1].id); }}><ChevronLeft size={20} /></IconButton><span>{viewDeck!.slides.findIndex(s => s.id === slide.id) + 1} / {viewDeck!.slides.length}</span><IconButton label="下一页" disabled={viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => { const index = viewDeck!.slides.findIndex(s => s.id === slide.id); if (viewDeck!.slides[index + 1]) setSlideId(viewDeck!.slides[index + 1].id); }}><ChevronRight size={20} /></IconButton></div></div>}
    {presenter && <PresenterView deck={presenter.deck} initialIndex={presenter.index} onClose={() => {setPresenter(null);area.current?.focus({preventScroll:true});}}/>}
    {shareOpen&&deck&&<ShareDialog deck={deck} userId={session.user.id} canShare={Boolean(workspace.access?.canEdit)} onClose={()=>{setShareOpen(false);area.current?.focus({preventScroll:true})}}/>}
  </div>;
}
