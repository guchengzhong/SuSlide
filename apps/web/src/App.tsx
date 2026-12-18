import { CompatibilityDialog } from './CompatibilityDialog.tsx';
import { FindReplaceDialog } from './FindReplaceDialog.tsx';
import type { FindReplaceMode } from './findReplace.ts';
import { buildBatchStyleOps, deriveFormatSelection, useFormatBrush } from './formatBrush.tsx';
import { useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CloudCheck, Copy, Download, FileText, LayoutGrid, Link, LoaderCircle, Maximize2, Minimize2, MessageSquare, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus, Presentation, Redo2, RefreshCw, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { maxOperationsPerBatch, dependenciesFor, hasTextBody, planSelection, type SelectionCommand, chartThemeColors, copyChart, copyTable, defaultTableOptions, detachPlaceholders, layoutAdditions, layoutOperations, layoutSlots, defaultThemeBindings, themedStyle, copyConnector, geometryOperation, resolvedSlide, expandSelection, fullCrop, hasRichFormatting, imageUsesCameraExif, imageOptions, plainText, textParagraphs, selectionUnits, makeElement, compareSlideObjects, type Alignment, type Deck, type Slide, type Element, type ElementInput, type Geometry, type ImagePatch, type ObjectState, type Operation, type OperationDetail, type RunStyle, type Style, type TextParagraph } from '@suslide/document';
import type { ProposalSummary } from '../../api/src/store.ts';
import { SlideCanvas } from './Canvas.tsx';
import { SlideThumbnailList, type ThumbnailFocusRequest } from './SlideThumbnailList.tsx';
import { SlideOverview } from './SlideOverview.tsx';
import { useAutoApprove } from './useAutoApprove.ts';
import { isProposalNeedsReview } from './proposalState.ts';
import { GhostOverlay } from './GhostOverlay.tsx';
import { PptxImportDialog, pptxDialogKey } from './PptxImportDialog.tsx';
import { exportChoiceDialog, exportDownloadUrl, resolveExportFailure, type ExportChoice, type ExportFormat, type ExportMode } from './exportPreflight.ts';
import { buildClipboardSemanticsForSelection, buildPasteSemanticsOperation, clipboardFormats, imageUpload, nativeTextTarget, previewSignature, readObjects, readSystemClipboard, snapshotClipboard, validateObjectClipboard, type ObjectClipboard, type PasteData } from './clipboard.ts';
import { CanvasMenu } from './CanvasMenu.tsx';
import { SlideMenu, type SlideMenuAction } from './SlideMenu.tsx';
import { buildSlideCopyOperations } from './slideCopies.ts';
import { slideMarker, slideMime, snapshotSlides, writeSlideClipboard } from './slideClipboard.ts';
import { TextEditor, type ParagraphCommand, type TextEditorHandle } from './TextEditor.tsx';
import { ImageCropDialog } from './ImageCropDialog.tsx';
import { TableDialog } from './TableDialog.tsx';
import { ChartDialog } from './ChartDialog.tsx';
import { LogoDialog } from './LogoDialog.tsx';
import { LayoutDialog } from './LayoutDialog.tsx';
import { ThemeDialog } from './ThemeDialog.tsx';
import { FooterDialog } from './FooterDialog.tsx';
import { DesignResourceDialog } from './DesignResourceDialog.tsx';
import { VersionDialog } from './VersionDialog.tsx';
import { CollaborationDialog } from './CollaborationDialog.tsx';
import { CommentsPanel } from './CommentsPanel.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { PresenterView } from './PresenterView.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { roleLabels } from './AuthShell.tsx';
import { PropertyPanel } from './PropertyPanel.tsx';
import { AgentPanel, copyCodexInstruction } from './AgentPanel.tsx';
import { AgentConnectDialog } from './AgentConnectDialog.tsx';
import {
  findActiveTurn,
  isWorkerBoundToOtherThread,
  resolveFocusedWorkspaceProposal,
  sanitizeWorkerDisplayName,
  shouldAcceptHubPollResponse,
  threadHasActiveTurn,
  type AgentHubResponse,
  type HubThread,
  type HubTurn,
  type HubWorker,
} from './agentHubModel.ts';
import type { ExternalTaskScopeRequest } from './TaskPanel.tsx';
import { SelectionFloatingBar } from './SelectionFloatingBar.tsx';
import type { VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import { CanvasVariantStage, postDesignBlockAction } from './BlockWorkbenchPanel.tsx';
import {
  computeCanvasBlockOverlay,
  deriveUnifiedDraftProgress,
  evaluateBlockPermissions,
  evaluateProposalApprovalGate,
  locateDetailForBlock,
  reconcileVisualWorkflowsResponse,
  resolveBlockTaskScopeOnFormalDeck,
  resolveEffectiveBlocks,
  resolveExplicitSlideAdoption,
  resolveSlideCandidates,
  reviewModeLabels,
  shouldAutoFollowDraft,
  stepCandidateId,
  type AdoptedVariantHandoff,
  type BlockState,
  type ManualVariantLock,
  type ProposalApprovalGateResult,
  type ResolvedSlideCandidate,
  type ReviewViewMode,
  type VariantImageSlotState,
} from './designBlocks.ts';
import { Ribbon, type RibbonAction, type SlideLayout, type ViewOptions, type PagePalette } from './Ribbon.tsx';
import { CommitField, IconButton } from './ui.tsx';
import { api, type Session } from './api.ts';
import { uid, useWorkspace } from './useWorkspace.ts';
import { PendingPanel } from './PendingPanel.tsx';
import { ShortcutHelp } from './ShortcutHelp.tsx';
import {
  classifyDomShortcutZone,
  cyclableObjectUnits,
  isSingleElementEditableText,
  resolveEditorShortcut,
  shouldRestoreThumbnailFocus,
  type LastEditorPointerZone,
} from './editorShortcuts.ts';
import {
  applySlideSelectionClick,
  canMoveSelectedSlides,
  moveSelectedSlidesByStep,
  normalizeSelectedSlideIds,
  preserveOrSelectSlide,
  reorderSlidesBeforeTarget,
  resolveSlideAfterBatchDelete,
} from './slideSelection.ts';
import {
  DESKTOP_THREE_COL_BREAKPOINT,
  LEFT_PANE_MAX,
  LEFT_PANE_MIN,
  RIGHT_PANE_MAX,
  RIGHT_PANE_MIN,
  applyKeyboardPaneResize,
  applyPointerPaneResize,
  computeEffectiveWorkspaceWidths,
  computeLeftThumbnailMetrics,
  defaultLeftPaneWidth,
  defaultRightPaneWidth,
  loadWorkspaceLayoutPrefs,
  saveWorkspaceLayoutPrefs,
  type LeftSidebarTab,
} from './WorkspaceLayout.ts';
import './WorkspaceLayout.css';
import './SlideOverview.css';

type TextEdit = { element: Element; slideId: string; base: Deck; draftId: string; idempotencyKey: string };
function textEditOperation(current: Pick<TextEdit, 'element' | 'slideId'>, paragraphs: TextParagraph[]): Operation {
  return current.element.paragraphs || hasRichFormatting(paragraphs)
    ? { type: 'setRichText', slideId: current.slideId, objectId: current.element.id, paragraphs }
    : { type: 'setText', slideId: current.slideId, objectId: current.element.id, text: plainText(paragraphs) };
}
export function App({ session, onLogout, refreshSession }: { session: Session; onLogout: () => Promise<void>; refreshSession: () => Promise<void> }) {
  const [previewRequest, setPreviewRequest] = useState<{ id: string; locate: boolean; target?: OperationDetail } | null>(null);
  const previewId = previewRequest?.id ?? null;
  function setPreviewId(id: string | null) { setPreviewRequest(id ? { id, locate: false } : null); }
  const workspace = useWorkspace(session, previewId);
  const { deck, deckRef, loading, proposals: rawProposals, events, pending, notify } = workspace;
  const proposals = useMemo(
    () => (workspace.access && deck ? rawProposals.filter(p => p.deckId === deck.id) : []),
    [workspace.access, deck, rawProposals],
  );
  const initialViewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const initialLayoutPrefs = useMemo(
    () =>
      loadWorkspaceLayoutPrefs(
        typeof localStorage !== 'undefined' ? localStorage : null,
        session.user.id,
        initialViewportWidth,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.user.id],
  );
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tab, setTab] = useState<'properties' | 'agent' | 'comments'>('agent');
  const [viewportWidth, setViewportWidth] = useState(initialViewportWidth);
  const compact = viewportWidth <= DESKTOP_THREE_COL_BREAKPOINT;
  const [compactPane, setCompactPane] = useState<'left' | 'right' | null>(null);
  const [leftWidth, setLeftWidth] = useState(initialLayoutPrefs.leftWidth);
  const [rightWidth, setRightWidth] = useState(initialLayoutPrefs.rightWidth);
  const [leftTab, setLeftTab] = useState<LeftSidebarTab>(initialLayoutPrefs.leftTab);
  const [draggingSide, setDraggingSide] = useState<'left' | 'right' | null>(null);
  const [taskListHost, setTaskListHost] = useState<HTMLDivElement | null>(null);
  const [openConversationSignal, setOpenConversationSignal] = useState(0);
  const [openBlocksSignal, setOpenBlocksSignal] = useState(0);
  const [openReviewSignal, setOpenReviewSignal] = useState(0);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewColumns, setOverviewColumns] = useState(1);
  const [slideSelection, setSlideSelection] = useState<{
    scope: string;
    ids: string[];
    anchorId: string | null;
  }>({ scope: '', ids: [], anchorId: null });
  const [thumbnailFocusRequest, setThumbnailFocusRequest] = useState<ThumbnailFocusRequest | null>(null);
  const slideOpBusy = useRef(false);
  const lastPointerZone = useRef<LastEditorPointerZone>('canvas');
  const canvasCycleArmedRef = useRef(false);
  const [agentCellFocus, setAgentCellFocus] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [followAgentId,setFollowAgentId] = useState<string|null>(null);
  const [followTaskId, setFollowTaskId] = useState<string | null>(null);
  const [processing, setProcessing] = useState<string | null>(null);
  const [importJob,setImportJob]=useState<{file:File;workspaceId:string;userId:string}|null>(null);
  const [exportChoice,setExportChoice]=useState<ExportChoice|null>(null);
  const [findMode, setFindMode] = useState<FindReplaceMode | null>(null);
  const [compatibilityOpen, setCompatibilityOpen] = useState(false);
  const [openLibrarySignal, setOpenLibrarySignal] = useState(0);
  const [openCheckSignal, setOpenCheckSignal] = useState(0);
  useEffect(() => { setFindMode(null); setCompatibilityOpen(false); }, [deck?.id, session.user.id, previewId]);
  const [importReport,setImportReport]=useState<{name:string;warnings:string[]}|null>(null);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [textSelectionStyle, setTextSelectionStyle] = useState<Partial<Style>>({});
  const [tableEdit, setTableEdit] = useState<{ deck: Deck; slideId: string; element?: Element; cellId?: string } | null>(null);
  const [chartEdit, setChartEdit] = useState<{ deck: Deck; slideId: string; element?: Element } | null>(null);
  const [logoBase, setLogoBase] = useState<Deck | null>(null);
  const [layoutBase, setLayoutBase] = useState<{ deck: Deck; slideId: string; slideIds: string[] } | null>(null);
  const [themeBase, setThemeBase] = useState<Deck | null>(null);
  const [footerBase, setFooterBase] = useState<Deck | null>(null);
  const [designResourceOpen, setDesignResourceOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [shareOpen,setShareOpen] = useState(false);
  const [commentContext,setCommentContext]=useState<{versionId:string;slideId:string}|null>(null);
  const [collaborationOpen, setCollaborationOpen] = useState(false), [collaborationStart, setCollaborationStart] = useState<'workspace'|'account'>('workspace');
  const [imageEdit, setImageEdit] = useState<{ element: Element; slideId: string; base: Deck } | null>(null);
  const [fitWidth, setFitWidth] = useState(800);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [view, setView] = useState<ViewOptions>(() => ({
    grid: false,
    guides: false,
    rulers: false,
    snap: true,
    thumbnails: !initialLayoutPrefs.leftCollapsed,
    inspector: !initialLayoutPrefs.rightCollapsed,
    notes: false,
  }));
  const [alignmentTarget, setAlignmentTarget] = useState<'slide' | 'selection'>('selection');
  const [slideMenu, setSlideMenu] = useState<{
    x: number;
    y: number;
    slideId: string;
    deckId: string;
    fromCanvas?: boolean;
    surface?: 'sidebar' | 'overview';
  } | null>(null);
  const [slideClipboard, setSlideClipboard] = useState<ReturnType<typeof snapshotSlides> | null>(null);
  useLayoutEffect(() => { setSlideClipboard(null); }, [session.user.id, workspace.workspaceId]);
  const [canvasMenu, setCanvasMenu] = useState<{ x: number; y: number } | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [presenter,setPresenter] = useState<{deck:Deck;index:number}|null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState<ReviewViewMode>('follow');
  const [blocksOverrides, setBlocksOverrides] = useState<Record<string, BlockState>>({});
  const [visualWorkflows, setVisualWorkflows] = useState<VisualWorkflowSummary[]>([]);
  const [manualVariantBySlide, setManualVariantBySlide] = useState<Record<string, ManualVariantLock>>({});
  const [compareVariantsOpen, setCompareVariantsOpen] = useState(false);
  const [bypassVariantDraftKey, setBypassVariantDraftKey] = useState<string | null>(null);
  const [adoptedHandoff, setAdoptedHandoff] = useState<AdoptedVariantHandoff | null>(null);
  const [adoptingVariantId, setAdoptingVariantId] = useState<string | null>(null);
  const [dismissedToFormalDraftId, setDismissedToFormalDraftId] = useState<string | null>(null);
  const [formalModePinned, setFormalModePinned] = useState(false);
  const [variantImageSlots, setVariantImageSlots] = useState<Record<string, VariantImageSlotState>>({});
  const [confirmedReviewKey, setConfirmedReviewKey] = useState<string | null>(null);
  const [requestedFeedbackBlock, setRequestedFeedbackBlock] = useState<{ nonce: number; blockId: string } | null>(null);
  const [externalScopeRequest, setExternalScopeRequest] = useState<ExternalTaskScopeRequest | null>(null);
  const [openSemanticSignal, setOpenSemanticSignal] = useState(0);
  const [hubWorkers, setHubWorkers] = useState<HubWorker[]>([]);
  const [hubThreads, setHubThreads] = useState<HubThread[]>([]);
  const [hubLoading, setHubLoading] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [newTaskSignal, setNewTaskSignal] = useState(0);
  const [activityScrollSignal, setActivityScrollSignal] = useState(0);
  const userExitedFollowRef = useRef<string | null>(null);
  const workflowReqSeqRef = useRef(0);
  const latestAppliedWorkflowSeqRef = useRef(0);
  const hubReqSeqRef = useRef(0);
  const latestAppliedHubSeqRef = useRef(0);
  const activeUserIdRef = useRef(session.user.id);
  activeUserIdRef.current = session.user.id;
  const canReadDeckRef = useRef(Boolean(workspace.access));
  canReadDeckRef.current = Boolean(workspace.access);
  const adoptContextEpochRef = useRef(0);
  const previewIdRef = useRef<string | null>(previewId);
  previewIdRef.current = previewId;
  const formalModePinnedRef = useRef(formalModePinned);
  formalModePinnedRef.current = formalModePinned;
  const pasteBusy = useRef(false);
  const [pasting,setPasting] = useState(false);
  const pasteContext = useRef(0);
  const area = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const pptxInput = useRef<HTMLInputElement>(null);
  const importLocation=useRef('');importLocation.current=session.user.id+':'+workspace.workspaceId;
  useEffect(()=>{setImportJob(null);setExportChoice(null);setImportReport(null);setDesignResourceOpen(false)},[session.user.id,workspace.workspaceId]);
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
  const focusedProposals = useMemo(
    () =>
      resolveFocusedWorkspaceProposal({
        proposals,
        previewId,
        followTaskId,
        followAgentId,
        activeThreadId,
        threads: hubThreads,
      }),
    [proposals, previewId, followTaskId, followAgentId, activeThreadId, hubThreads],
  );
  const proposal = focusedProposals.previewProposal;
  const pendingProposal = focusedProposals.activeProposal;
  const hasFormalEditingActivity = Boolean(
    !previewId &&
      (workspace.hasActiveDraft || findMode || compatibilityOpen ||
        textEdit ||
        tableEdit ||
        chartEdit ||
        imageEdit ||
        logoBase ||
        layoutBase ||
        themeBase ||
        footerBase ||
        designResourceOpen),
  );
  const isFormalDismissed =
    !previewId &&
    (formalModePinned ||
      hasFormalEditingActivity ||
      Boolean(pendingProposal && dismissedToFormalDraftId === pendingProposal.id));

  useEffect(() => {
    if (hasFormalEditingActivity && pendingProposal && !formalModePinned) {
      setFormalModePinned(true);
      formalModePinnedRef.current = true;
    }
  }, [hasFormalEditingActivity, pendingProposal, formalModePinned]);
  const exactDetail = workspace.proposalDetail;
  // Retain previous frame ONLY for the exact same deck & same previewed proposal while its new version loads (preventing 250ms blank unmount);
  // immediately cleared upon deck switch, exit to formal, or access revocation.
  const detail =
    exactDetail ??
    (previewId &&
    workspace.access &&
    workspace.retainedProposalDetail?.id === previewId &&
    workspace.retainedProposalDetail.deckId === deck?.id
      ? workspace.retainedProposalDetail
      : undefined);
  const openingPreview = Boolean(previewId && !detail);
  const viewDeck = previewId && detail ? detail.draft : deck;
  const fallbackIndex = lastPage.current.deckId === viewDeck?.id ? Math.min(lastPage.current.index, (viewDeck?.slides.length ?? 1) - 1) : 0;
  const sourceSlide = viewDeck?.slides.find(s => s.id === slideId) ?? viewDeck?.slides[fallbackIndex];
  if (viewDeck && sourceSlide) lastPage.current = { deckId: viewDeck.id, index: viewDeck.slides.findIndex(s => s.id === sourceSlide.id) };
  const slide = useMemo(() => sourceSlide ? resolvedSlide(sourceSlide) : undefined, [sourceSlide]);

  const slideSelectionScope = `${session.user.id}:${viewDeck?.id ?? ''}:${previewId ?? 'formal'}`;
  const viewSlideIds = useMemo(() => viewDeck?.slides.map(s => s.id) ?? [], [viewDeck]);
  const selectedSlideIds: string[] = useMemo(() => {
    if (!viewSlideIds.length) return [];
    const raw = slideSelection.scope === slideSelectionScope ? slideSelection.ids : [];
    return normalizeSelectedSlideIds(viewSlideIds, raw, slide?.id ?? null);
  }, [viewSlideIds, slideSelection, slideSelectionScope, slide?.id]);
  const selectedSlideSet = useMemo(() => new Set(selectedSlideIds), [selectedSlideIds]);
  const slideSelectionAnchorId = useMemo(() => {
    if (
      slideSelection.scope === slideSelectionScope &&
      slideSelection.anchorId &&
      viewSlideIds.includes(slideSelection.anchorId)
    ) {
      return slideSelection.anchorId;
    }
    return slide?.id ?? selectedSlideIds[0] ?? null;
  }, [slideSelection, slideSelectionScope, viewSlideIds, slide?.id, selectedSlideIds]);
  const allSlidesSelected = Boolean(
    viewSlideIds.length > 1 && selectedSlideIds.length === viewSlideIds.length,
  );
  const selectedSlidesLocked = useMemo(
    () =>
      Boolean(
        viewDeck?.slides.some(
          page => selectedSlideSet.has(page.id) && page.elements.some(e => e.locked),
        ),
      ),
    [viewDeck, selectedSlideSet],
  );
  const canMoveSlidesUp = useMemo(
    () => canMoveSelectedSlides(viewSlideIds, selectedSlideIds, -1),
    [viewSlideIds, selectedSlideIds],
  );
  const canMoveSlidesDown = useMemo(
    () => canMoveSelectedSlides(viewSlideIds, selectedSlideIds, 1),
    [viewSlideIds, selectedSlideIds],
  );
  const canDeleteSelectedSlides = Boolean(
    viewDeck &&
      selectedSlideIds.length > 0 &&
      viewDeck.slides.length - selectedSlideIds.length >= 1 &&
      !selectedSlidesLocked,
  );

  const selectSingleSlide = useCallback(
    (targetSlideId: string | null) => {
      setSlideId(targetSlideId);
      setSlideSelection({
        scope: slideSelectionScope,
        ids: targetSlideId ? [targetSlideId] : [],
        anchorId: targetSlideId,
      });
    },
    [slideSelectionScope],
  );

  const collapseMultiSlideSelection = useCallback(() => {
    const keepId = slide?.id ?? selectedSlideIds[0] ?? null;
    setSlideSelection({
      scope: slideSelectionScope,
      ids: keepId ? [keepId] : [],
      anchorId: keepId,
    });
  }, [slide?.id, selectedSlideIds, slideSelectionScope]);

  const handleSlideSelect = useCallback(
    (clickedSlideId: string, modifiers?: { toggle: boolean; range: boolean }) => {
      const next = applySlideSelectionClick({
        allSlideIds: viewSlideIds,
        selectedSlideIds,
        activeSlideId: slide?.id ?? null,
        anchorSlideId: slideSelectionAnchorId,
        clickedSlideId,
        toggle: modifiers?.toggle,
        range: modifiers?.range,
      });
      setSlideSelection({
        scope: slideSelectionScope,
        ids: next.selectedSlideIds,
        anchorId: next.anchorSlideId,
      });
      setSlideId(next.activeSlideId);
    },
    [viewSlideIds, selectedSlideIds, slide?.id, slideSelectionAnchorId, slideSelectionScope],
  );

  const prepareSlideContextOrDrag = useCallback(
    (targetSlideId: string): string[] => {
      const next = preserveOrSelectSlide({
        allSlideIds: viewSlideIds,
        selectedSlideIds,
        activeSlideId: slide?.id ?? null,
        anchorSlideId: slideSelectionAnchorId,
        targetSlideId,
      });
      setSlideSelection({
        scope: slideSelectionScope,
        ids: next.selectedSlideIds,
        anchorId: next.anchorSlideId,
      });
      setSlideId(next.activeSlideId);
      return next.selectedSlideIds;
    },
    [viewSlideIds, selectedSlideIds, slide?.id, slideSelectionAnchorId, slideSelectionScope],
  );

  const visualActivityKey = useMemo(
    () =>
      `${workspace.tasks.map(t => `${t.id}:${t.version}:${t.visualWorkflow?.version ?? 0}`).join(',')}:${proposals.map(p => `${p.id}:${p.status}:${p.version}`).join(',')}`,
    [workspace.tasks, proposals],
  );

  const handleVariantSlotStatusChange = useCallback((status: VariantImageSlotState) => {
    setVariantImageSlots(prev => {
      const cur = prev[status.slotId];
      if (
        cur &&
        cur.cacheKey === status.cacheKey &&
        cur.targetVariantId === status.targetVariantId &&
        cur.targetVersion === status.targetVersion &&
        cur.displayedVariantId === status.displayedVariantId &&
        cur.displayedVersion === status.displayedVersion &&
        cur.loading === status.loading &&
        cur.failed === status.failed
      ) {
        return prev;
      }
      return { ...prev, [status.slotId]: status };
    });
  }, []);

  const handleVariantSlotUnmount = useCallback((slotId: string) => {
    setVariantImageSlots(prev => {
      if (!(slotId in prev)) return prev;
      const next = { ...prev };
      delete next[slotId];
      return next;
    });
  }, []);

  const reloadVisualWorkflows = useCallback(async () => {
    if (!deck?.id) return;
    const targetDeckId = deck.id;
    const requestSeq = ++workflowReqSeqRef.current;
    try {
      const res = await api<{ workflows: VisualWorkflowSummary[] }>(`/api/decks/${targetDeckId}/visual-workflows`);
      setVisualWorkflows(prev => {
        const reconciled = reconcileVisualWorkflowsResponse({
          requestSeq,
          latestAppliedSeq: latestAppliedWorkflowSeqRef.current,
          activeDeckId: deckRef.current?.id,
          responseDeckId: targetDeckId,
          previous: prev,
          incoming: res.workflows,
        });
        if (!reconciled.accepted) return prev;
        latestAppliedWorkflowSeqRef.current = reconciled.nextAppliedSeq;
        return reconciled.workflows;
      });
    } catch {
      // Preserve last loaded workflows on transient network hiccup
    }
  }, [deck?.id, deckRef]);

  useEffect(() => {
    if (!deck?.id) {
      setVisualWorkflows([]);
      return;
    }
    void reloadVisualWorkflows();
  }, [deck?.id, visualActivityKey, reloadVisualWorkflows]);

  useEffect(() => {
    if (!deck?.id) return;
    const onVisualChanged = (ev: Event) => {
      const evDetail = (ev as CustomEvent).detail;
      if (!evDetail?.deckId || evDetail.deckId === deck.id) {
        void reloadVisualWorkflows();
      }
    };
    window.addEventListener('mappt.visual.changed', onVisualChanged);
    return () => window.removeEventListener('mappt.visual.changed', onVisualChanged);
  }, [deck?.id, reloadVisualWorkflows]);

  useEffect(() => {
    hubReqSeqRef.current++;
    latestAppliedHubSeqRef.current = hubReqSeqRef.current;
    setHubWorkers([]);
    setHubThreads([]);
    setHubLoading(false);
    setActiveThreadId(null);
    setFollowTaskId(null);
    setConnectDialogOpen(false);
    setNewTaskSignal(0);
    setActivityScrollSignal(0);
    setOpenConversationSignal(0);
    setOpenBlocksSignal(0);
    setOpenReviewSignal(0);
    setExternalScopeRequest(null);
  }, [deck?.id, session.user.id]);

  const layoutPrefsUserRef = useRef(session.user.id);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const storage = typeof localStorage !== 'undefined' ? localStorage : null;
    if (layoutPrefsUserRef.current !== session.user.id) {
      layoutPrefsUserRef.current = session.user.id;
      const nextPrefs = loadWorkspaceLayoutPrefs(
        storage,
        session.user.id,
        typeof window !== 'undefined' ? window.innerWidth : 1440,
      );
      setLeftWidth(nextPrefs.leftWidth);
      setRightWidth(nextPrefs.rightWidth);
      setLeftTab(nextPrefs.leftTab);
      setView(cur => ({
        ...cur,
        thumbnails: !nextPrefs.leftCollapsed,
        inspector: !nextPrefs.rightCollapsed,
      }));
      return;
    }
    saveWorkspaceLayoutPrefs(storage, session.user.id, {
      leftWidth,
      rightWidth,
      leftCollapsed: !view.thumbnails,
      rightCollapsed: !view.inspector,
      leftTab,
    });
  }, [session.user.id, leftWidth, rightWidth, view.thumbnails, view.inspector, leftTab]);

  const effectiveWidths = useMemo(
    () =>
      computeEffectiveWorkspaceWidths({
        viewportWidth,
        leftWidth,
        rightWidth,
        leftCollapsed: !view.thumbnails,
        rightCollapsed: !view.inspector,
      }),
    [viewportWidth, leftWidth, rightWidth, view.thumbnails, view.inspector],
  );
  const thumbMetrics = useMemo(
    () => computeLeftThumbnailMetrics(effectiveWidths.leftWidth),
    [effectiveWidths.leftWidth],
  );

  const beforeFocus = useRef({ thumbnails: true, inspector: true });
  const focusedCanvas = !view.thumbnails && !view.inspector;
  const toggleCanvasFocus = () => {
    if (!focusedCanvas) beforeFocus.current = { thumbnails: view.thumbnails, inspector: view.inspector };
    const panels = focusedCanvas ? beforeFocus.current : { thumbnails: false, inspector: false };
    setView(current => ({ ...current, ...panels }));
  };
  const showLeft = compact ? compactPane === 'left' : view.thumbnails;
  const showRight = compact ? compactPane === 'right' : view.inspector;
  const setPane = useCallback((side: 'left' | 'right', visible: boolean) => {
    if (window.innerWidth <= DESKTOP_THREE_COL_BREAKPOINT) {
      setCompactPane(visible ? side : null);
    } else {
      setView(current => ({ ...current, [side === 'left' ? 'thumbnails' : 'inspector']: visible }));
    }
  }, []);
  useEffect(() => { setCompactPane(null); }, [compact, deck?.id]);

  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    activeDragCleanupRef.current?.();
  }, []);

  const startPanePointerResize = useCallback(
    (side: 'left' | 'right', event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      activeDragCleanupRef.current?.();
      const startX = event.clientX;
      const startWidth = side === 'left' ? effectiveWidths.leftWidth : effectiveWidths.rightWidth;
      setDraggingSide(side);
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (moveEvent: PointerEvent) => {
        const next = applyPointerPaneResize(side, startWidth, startX, moveEvent.clientX);
        if (side === 'left') setLeftWidth(next);
        else setRightWidth(next);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setDraggingSide(null);
        if (activeDragCleanupRef.current === cleanup) {
          activeDragCleanupRef.current = null;
        }
      };
      activeDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [effectiveWidths.leftWidth, effectiveWidths.rightWidth],
  );

  useEffect(() => {
    if (!workspace.access) {
      hubReqSeqRef.current++;
      latestAppliedHubSeqRef.current = hubReqSeqRef.current;
      setHubWorkers([]);
      setHubThreads([]);
      setConnectDialogOpen(false);
    }
  }, [workspace.access]);

  const refreshHub = useCallback(async () => {
    if (!deck?.id || !workspace.access) return;
    const targetDeckId = deck.id;
    const targetUserId = session.user.id;
    const requestSeq = ++hubReqSeqRef.current;
    setHubLoading(true);
    try {
      const res = await api<AgentHubResponse>(`/api/decks/${targetDeckId}/agent-hub`);
      if (
        !shouldAcceptHubPollResponse({
          requestSeq,
          latestAppliedSeq: latestAppliedHubSeqRef.current,
          requestDeckId: targetDeckId,
          activeDeckId: deckRef.current?.id,
          requestUserId: targetUserId,
          activeUserId: activeUserIdRef.current,
          canRead: canReadDeckRef.current,
        })
      ) {
        return;
      }
      latestAppliedHubSeqRef.current = requestSeq;
      setHubWorkers(Array.isArray(res.agents) ? res.agents : []);
      setHubThreads(Array.isArray(res.threads) ? res.threads : []);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (
        (status === 401 || status === 403 || status === 404) &&
        deckRef.current?.id === targetDeckId &&
        activeUserIdRef.current === targetUserId
      ) {
        latestAppliedHubSeqRef.current = Math.max(latestAppliedHubSeqRef.current, requestSeq);
        setHubWorkers([]);
        setHubThreads([]);
      }
    } finally {
      if (deckRef.current?.id === targetDeckId && activeUserIdRef.current === targetUserId) {
        setHubLoading(false);
      }
    }
  }, [deck?.id, workspace.access, session.user.id, deckRef]);

  const hasActiveHubTurns = useMemo(() => hubThreads.some(threadHasActiveTurn), [hubThreads]);
  const visibleThreadsCount = useMemo(() => hubThreads.filter(t => !t.archived).length, [hubThreads]);
  const runningThreadsCount = useMemo(
    () => hubThreads.filter(t => !t.archived && threadHasActiveTurn(t)).length,
    [hubThreads],
  );

  useEffect(() => {
    if (!deck?.id || !workspace.access) return;
    void refreshHub();
    const intervalMs = connectDialogOpen || hasActiveHubTurns ? 1500 : 3000;
    const timer = window.setInterval(() => {
      void refreshHub();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [deck?.id, workspace.access, connectDialogOpen, hasActiveHubTurns, refreshHub]);

  useEffect(() => {
    if (!deck?.id || !workspace.access) return;
    void refreshHub();
  }, [deck?.id, workspace.access, visualActivityKey, events[0]?.id, refreshHub]);

  const handleRenameWorker = useCallback(
    async (worker: HubWorker, rawName: string): Promise<boolean> => {
      if (!deck?.id || !workspace.access?.canEdit) {
        notify('当前为只读权限，无法修改 Agent 名称。');
        return false;
      }
      const name = sanitizeWorkerDisplayName(rawName);
      if (!name) {
        notify('请输入有效的 Agent 名称。');
        return false;
      }
      const targetDeckId = deck.id;
      try {
        await api<{ ok: boolean }>(`/api/decks/${targetDeckId}/agents/${worker.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        });
        if (deckRef.current?.id === targetDeckId) {
          setHubWorkers(prev => prev.map(item => (item.id === worker.id ? { ...item, name } : item)));
          notify(`已将连接重命名为「${name}」`);
          void refreshHub();
        }
        return true;
      } catch (err) {
        if (deckRef.current?.id === targetDeckId) {
          notify(err instanceof Error ? err.message : '修改 Agent 名称失败，请重试');
        }
        return false;
      }
    },
    [deck?.id, workspace.access?.canEdit, deckRef, notify, refreshHub],
  );

  const handleDisconnectWorker = useCallback(
    async (worker: HubWorker) => {
      if (!deck?.id || !workspace.access?.canEdit) {
        notify('当前为只读权限，无法管理 Agent 连接。');
        return;
      }
      const targetDeckId = deck.id;
      try {
        await api(`/api/decks/${targetDeckId}/agents/${worker.id}/revoke`, {
          method: 'POST',
          body: '{}',
        });
        if (deckRef.current?.id === targetDeckId) {
          notify(`已退出 Agent「${worker.name}」的在线接单连接`);
          await Promise.all([refreshHub(), workspace.refresh()]);
        }
      } catch (err) {
        if (deckRef.current?.id === targetDeckId) {
          notify(err instanceof Error ? err.message : '退出 Agent 失败，请重试');
        }
      }
    },
    [deck?.id, workspace.access?.canEdit, deckRef, notify, refreshHub, workspace],
  );

  const emptyActiveThread = useMemo(() => {
    if (!activeThreadId) return null;
    const found = hubThreads.find(t => t.id === activeThreadId);
    if (!found || found.archived || found.turns.length > 0) return null;
    return found;
  }, [activeThreadId, hubThreads]);

  const emptyActiveThreadWorkerId = useMemo(() => {
    if (!emptyActiveThread) return undefined;
    if (!emptyActiveThread.workerId) return null;
    const assigned = hubWorkers.find(w => w.id === emptyActiveThread.workerId);
    if (assigned && isWorkerBoundToOtherThread(assigned, emptyActiveThread.id)) {
      return null;
    }
    return emptyActiveThread.workerId;
  }, [emptyActiveThread, hubWorkers]);

  const handleBlocksUpdated = useCallback((draftId: string, nextBlocks: BlockState) => {
    setBlocksOverrides(prev => {
      const cur = prev[draftId];
      if (cur && cur.version > nextBlocks.version) return prev;
      return { ...prev, [draftId]: nextBlocks };
    });
  }, []);

  const activeDraftBlocks = useMemo(
    () =>
      pendingProposal
        ? resolveEffectiveBlocks(
            pendingProposal,
            blocksOverrides[pendingProposal.id],
            detail,
          )
        : undefined,
    [pendingProposal, detail, blocksOverrides],
  );

  const activeDraftWorkflow = useMemo(
    () => (pendingProposal ? visualWorkflows.find(w => w.draftId === pendingProposal.id) ?? null : null),
    [pendingProposal, visualWorkflows],
  );

  // 计算当前待审提案针对当前页面的差异对象
  const activeProposalDiff = useMemo(() => {
    if (!detail || !pendingProposal || detail.id !== pendingProposal.id || !deck || !slide) return null;
    const draft = detail.draft;
    const old = deck.slides.find(s => s.id === slide.id);
    const next = draft.slides.find(s => s.id === slide.id);
    return {
      objects: compareSlideObjects(deck, draft, old, next),
      draftPage: next ? resolvedSlide(next) : undefined,
    };
  }, [pendingProposal, detail, deck, slide]);

  const ghostElements = useMemo(() => {
    if (isFormalDismissed || reviewMode === 'clean' || proposal || !activeProposalDiff?.draftPage) return [];
    const addedIds = new Set(activeProposalDiff.objects.filter(o => o.status === 'added').map(o => o.id));
    return activeProposalDiff.draftPage.elements.filter(e => addedIds.has(e.id));
  }, [isFormalDismissed, reviewMode, proposal, activeProposalDiff]);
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
    for (const p of proposals.filter(p => p.status === 'pending' || p.status === 'building')) {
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
  const readOnly = Boolean(previewId) || loading || processing === 'undo' || !workspace.access?.canEdit;
  // Leaving the page invalidates outstanding clipboard reads/writes, even if it is reopened.
  useLayoutEffect(() => () => { pasteContext.current++; }, [session.user.id, deck?.id, slide?.id, previewId, readOnly]);
  commandContext.current = `${deck?.id}:${slide?.id}:${selectedIds.join(',')}`;
  const currentPending = workspace.access && deck ? pending.filter(item => item.deckId === deck.id) : [];
  const pendingCount = proposals.filter(p => p.status === 'pending').length;
  const targetDetail = proposal?.details.find(d => agentCellFocus && (d.cellId === agentCellFocus || d.seriesId === agentCellFocus)) ?? proposal?.details.find(d => d.objectId === selectedId || d.objectIds?.some(id => selectedIds.includes(id))) ?? proposal?.details.find(d => d.objectId);
  const liveTargets = proposal?.stream?.lastDetails.filter(d => d.slideId === slide?.id).flatMap(d => d.objectIds ?? (d.objectId ? [d.objectId] : []));
  const rawAgentTargets = liveTargets?.length ? liveTargets : targetDetail?.objectIds ?? slide?.groups?.find(g => g.id === targetDetail?.objectId)?.objectIds ?? (targetDetail?.objectId ? [targetDetail.objectId] : []);
  const rawManualLock = slide ? (manualVariantBySlide[slide.id] ?? null) : null;
  const currentManualLock =
    rawManualLock && (!rawManualLock.draftId || rawManualLock.draftId === pendingProposal?.id)
      ? rawManualLock
      : null;
  const currentManualVariant = currentManualLock?.variantId ?? null;

  const unifiedProgress = useMemo(
    () =>
      deriveUnifiedDraftProgress({
        proposal: pendingProposal,
        blocks: activeDraftBlocks,
        workflow: activeDraftWorkflow,
        events,
        currentSlideId: slide?.id ?? null,
        selectedVariantId: currentManualVariant,
      }),
    [pendingProposal, activeDraftBlocks, activeDraftWorkflow, events, slide?.id, currentManualVariant],
  );

  const canvasOverlay = useMemo(
    () =>
      slide
        ? computeCanvasBlockOverlay({
            mode: reviewMode,
            proposalId: pendingProposal?.id,
            proposalVersion: pendingProposal?.version,
            proposalStatus: pendingProposal?.status,
            hasStream: Boolean(pendingProposal?.stream),
            slide,
            draftSlide: activeProposalDiff?.draftPage,
            inPreview: Boolean(proposal),
            diffObjects: activeProposalDiff?.objects ?? [],
            activeObjectIds: pendingProposal?.stream?.lastDetails.flatMap(d =>
              d.objectIds ?? (d.objectId ? [d.objectId] : []),
            ),
            rawKonvaTargetIds: rawAgentTargets,
            blocks: activeDraftBlocks,
            selectedVariantId: currentManualVariant,
            dismissedToFormal: isFormalDismissed,
          })
        : null,
    [
      reviewMode,
      pendingProposal,
      slide,
      activeProposalDiff,
      proposal,
      rawAgentTargets,
      activeDraftBlocks,
      currentManualVariant,
      isFormalDismissed,
    ],
  );

  const agentTargets = canvasOverlay?.konvaAgentTargetIds ?? [];
  const canvasSelectedIds =
    canvasOverlay?.konvaSelectedIdsAllowed ?? !proposal
      ? selectedIds.filter(id => selection.some(e => e.id === id))
      : [];

  const slideCandidateState = useMemo(() => {
    if (!deck || !slide || !pendingProposal) {
      return {
        candidates: [],
        readyCandidates: [],
        retiredVariantIds: [],
        activeCandidate: undefined,
        activeIndex: -1,
        showMainCanvasCandidatePreview: false,
        adoptedAndConnected: false,
        manualVariantEvicted: false,
      };
    }
    const draftSlideForCount =
      detail?.id === pendingProposal.id
        ? detail.draft.slides.find(s => s.id === slide.id)
        : undefined;
    const bypassKey = `${pendingProposal.id}:${slide.id}`;
    return resolveSlideCandidates({
      deckId: deck.id,
      draftId: pendingProposal.id,
      slideId: slide.id,
      proposalStatus: pendingProposal.status,
      proposalSummaryVersion: pendingProposal.version,
      proposalDetailVersion: detail?.id === pendingProposal.id ? detail.version : undefined,
      draftSlideElementCount: draftSlideForCount?.elements.length ?? 0,
      blocks: activeDraftBlocks,
      workflow: activeDraftWorkflow,
      manualVariantId: currentManualVariant,
      manualLock: currentManualLock,
      adoptedHandoff,
      bypassCanvasPreview: bypassVariantDraftKey === bypassKey,
      dismissedToFormal: isFormalDismissed,
    });
  }, [
    deck,
    slide,
    pendingProposal,
    detail,
    activeDraftBlocks,
    activeDraftWorkflow,
    currentManualVariant,
    currentManualLock,
    adoptedHandoff,
    bypassVariantDraftKey,
    isFormalDismissed,
  ]);

  const allowCanvasObjectSelection =
    !slideCandidateState.showMainCanvasCandidatePreview &&
    (canvasOverlay?.konvaSelectedIdsAllowed ?? !proposal);
  const shortcutSlides = useMemo(
    () => viewDeck?.slides.map(page => ({ id: page.id, hasLockedElements: page.elements.some(e => e.locked) })) ?? [],
    [viewDeck?.slides],
  );
  const batchStyle = useMemo(() => {
    if (!slide || selectedIds.length < 2) return undefined;
    return deriveFormatSelection(slide.elements.filter(e => selectedIds.includes(e.id)));
  }, [slide, selectedIds]);
  const formatBrush = useFormatBrush({
    deck, slide, source: element, submit: edit, notify,
    readOnly: readOnly || !!textEdit || !allowCanvasObjectSelection || presenting || !!presenter,
  });
  const slideCyclableUnits = useMemo(() => cyclableObjectUnits(slide), [slide]);

  // Evict abandoned manual candidate B immediately when Agent adopts candidate A
  useEffect(() => {
    if (!slide || !slideCandidateState.manualVariantEvicted) return;
    setManualVariantBySlide(prev => {
      if (!(slide.id in prev)) return prev;
      const next = { ...prev };
      delete next[slide.id];
      return next;
    });
    if (slideCandidateState.readyCandidates.length < 2) {
      setCompareVariantsOpen(false);
    }
  }, [slide, slideCandidateState.manualVariantEvicted, slideCandidateState.readyCandidates.length]);

  const blockPermissions = useMemo(
    () =>
      evaluateBlockPermissions({
        canEdit: Boolean(workspace.access?.canEdit),
        canManage: Boolean(workspace.access?.canManage),
        userId: session.user.id,
        ownerId: pendingProposal?.stream?.ownerId ?? activeDraftWorkflow?.ownerId,
        proposalStatus: pendingProposal?.status,
      }),
    [workspace.access?.canEdit, workspace.access?.canManage, session.user.id, pendingProposal, activeDraftWorkflow?.ownerId],
  );

  const hasUnadoptedVariantsForProposal = useCallback(
    (targetProposal: ProposalSummary): boolean => {
      const hasManualForThisProposal = Object.values(manualVariantBySlide).some(
        lock => !lock.draftId || lock.draftId === targetProposal.id,
      );
      if (hasManualForThisProposal) return true;
      const pBlocks = resolveEffectiveBlocks(
        targetProposal,
        blocksOverrides[targetProposal.id],
        exactDetail,
      );
      const pWf = visualWorkflows.find(w => w.draftId === targetProposal.id) ?? null;
      if (pBlocks) {
        const slideIds = [...new Set(pBlocks.plans.map(p => p.slideId))];
        for (const sId of slideIds) {
          const varPlans = pBlocks.plans.filter(p => p.slideId === sId && Boolean(p.variantId));
          if (!varPlans.length) continue;
          const adoption = resolveExplicitSlideAdoption({ slideId: sId, blocks: pBlocks, workflow: pWf });
          if (!adoption.adopted) return true;
        }
        return false;
      }
      if (pWf) {
        for (const [sId, list] of Object.entries(pWf.variantsBySlide)) {
          if (!list.length) continue;
          const adoption = resolveExplicitSlideAdoption({ slideId: sId, workflow: pWf });
          if (!adoption.adopted) return true;
        }
      }
      return false;
    },
    [manualVariantBySlide, exactDetail, blocksOverrides, visualWorkflows],
  );

  const evaluateApprovalGateFor = useCallback(
    (targetProposal: ProposalSummary): ProposalApprovalGateResult =>
      evaluateProposalApprovalGate({
        proposal: targetProposal,
        exactDetail,
        previewId,
        dismissedToFormal: isFormalDismissed,
        deckRevision: deck?.revision,
        canEdit: Boolean(workspace.access?.canEdit),
        loading,
        processingId: processing,
        proposalDetailUpdating: workspace.proposalDetailUpdating,
        isRefreshingThisProposal: workspace.refreshingProposalIds.includes(targetProposal.id),
        showingCandidateOverlay:
          pendingProposal?.id === targetProposal.id && slideCandidateState.showMainCanvasCandidatePreview,
        comparingCandidates:
          pendingProposal?.id === targetProposal.id && compareVariantsOpen,
        adoptingCandidate: Boolean(adoptingVariantId),
        hasActiveUnadoptedVariants: hasUnadoptedVariantsForProposal(targetProposal),
        confirmedReviewKey,
      }),
    [
      exactDetail,
      previewId,
      isFormalDismissed,
      deck?.revision,
      workspace.access?.canEdit,
      loading,
      processing,
      workspace.proposalDetailUpdating,
      workspace.refreshingProposalIds,
      pendingProposal?.id,
      slideCandidateState.showMainCanvasCandidatePreview,
      compareVariantsOpen,
      adoptingVariantId,
      hasUnadoptedVariantsForProposal,
      confirmedReviewKey,
    ],
  );

  const currentApprovalGate = useMemo(
    () => (pendingProposal ? evaluateApprovalGateFor(pendingProposal) : null),
    [pendingProposal, evaluateApprovalGateFor],
  );

  const markManualExitFollow = useCallback(() => {
    adoptContextEpochRef.current++;
    if (pendingProposal) {
      userExitedFollowRef.current = pendingProposal.id;
    }
    setFollow(false);
  }, [pendingProposal]);

  const returnToFormalCleanly = useCallback(() => {
    adoptContextEpochRef.current++;
    const activeId = proposal?.id ?? pendingProposal?.id ?? null;
    if (activeId) {
      userExitedFollowRef.current = activeId;
      setDismissedToFormalDraftId(activeId);
    }
    setFormalModePinned(true);
    formalModePinnedRef.current = true;
    setFollow(false);
    setFollowTaskId(null);
    setPreviewRequest(null);
    setCompareVariantsOpen(false);
    setManualVariantBySlide({});
    setAdoptedHandoff(null);
    setSelectedIds([]);
  }, [proposal?.id, pendingProposal?.id]);

  const handleSelectVariantForSlide = useCallback(
    (targetSlideId: string, variantId: string | null) => {
      markManualExitFollow();
      setFormalModePinned(false);
      formalModePinnedRef.current = false;
      setDismissedToFormalDraftId(null);
      setBypassVariantDraftKey(null);
      const currentWfSelected =
        activeDraftWorkflow?.slides.find(s => s.boundSlideId === targetSlideId)?.selectedVariantId ?? null;
      setManualVariantBySlide(prev => {
        if (!variantId) {
          const next = { ...prev };
          delete next[targetSlideId];
          return next;
        }
        return {
          ...prev,
          [targetSlideId]: {
            draftId: pendingProposal?.id,
            variantId,
            seenSelectedVariantId: currentWfSelected,
          },
        };
      });
    },
    [markManualExitFollow, activeDraftWorkflow, pendingProposal?.id],
  );

  const handleStepCandidateOnCanvas = useCallback(
    (delta: -1 | 1) => {
      if (!slide) return;
      const nextId = stepCandidateId(
        slideCandidateState.readyCandidates,
        slideCandidateState.activeCandidate?.variantId,
        delta,
      );
      if (nextId) {
        handleSelectVariantForSlide(slide.id, nextId);
      }
    },
    [slide, slideCandidateState, handleSelectVariantForSlide],
  );

  const handleRefreshLatestDraft = useCallback(
    async (draftId: string): Promise<BlockState | undefined> => {
      const [refreshedProposal] = await Promise.all([
        workspace.refreshProposal(draftId),
        reloadVisualWorkflows(),
        workspace.refreshTasks().catch(() => {}),
      ]);
      const latestSummary = proposals.find(p => p.id === draftId);
      const refreshedBlocks = resolveEffectiveBlocks(
        latestSummary ?? refreshedProposal,
        blocksOverrides[draftId],
        refreshedProposal,
      );
      if (refreshedBlocks) {
        handleBlocksUpdated(draftId, refreshedBlocks);
      }
      return refreshedBlocks;
    },
    [workspace, proposals, reloadVisualWorkflows, blocksOverrides, handleBlocksUpdated],
  );

  const handleAdoptCandidate = useCallback(
    async (candidate: ResolvedSlideCandidate) => {
      if (!deck || !pendingProposal || adoptingVariantId || !blockPermissions.canMutateBlocks) return;
      const startDeckId = deck.id;
      const draftId = pendingProposal.id;
      const startEpoch = adoptContextEpochRef.current;
      setAdoptingVariantId(candidate.variantId);
      const preVersion =
        detail?.id === draftId ? (detail.version ?? pendingProposal.version ?? 0) : (pendingProposal.version ?? 0);
      try {
        if (candidate.source === 'blocks' && activeDraftBlocks) {
          const nextBlocks = await postDesignBlockAction(startDeckId, draftId, session.user.id, {
            slideId: candidate.slideId,
            variantId: candidate.variantId,
            blockId: candidate.defaultBlockId,
            expectedVersion: activeDraftBlocks.version,
            idempotencyKey: uid('blk_adopt'),
            action: 'adoptVariant',
          });
          if (deckRef.current?.id === startDeckId) {
            handleBlocksUpdated(draftId, nextBlocks);
          }
        } else {
          await api(`/api/decks/${startDeckId}/visual-workflows/${draftId}/variants/select`, {
            method: 'POST',
            headers: { 'X-Mappt-User': session.user.id },
            body: JSON.stringify({
              idempotencyKey: uid('vsel_canvas'),
              slideId: candidate.slideId,
              variantId: candidate.variantId,
              ...(pendingProposal.version !== undefined ? { expectedVersion: pendingProposal.version } : {}),
            }),
          });
        }
        if (deckRef.current?.id !== startDeckId) return;

        // Guard against late adopt responses after the user manually exited follow, returned to formal deck, or switched proposals!
        const stillInSameContext =
          adoptContextEpochRef.current === startEpoch &&
          !formalModePinnedRef.current &&
          (previewIdRef.current === null || previewIdRef.current === draftId);

        if (stillInSameContext) {
          setCompareVariantsOpen(false);
          setBypassVariantDraftKey(null);
          setManualVariantBySlide(prev => {
            const next = { ...prev };
            delete next[candidate.slideId];
            return next;
          });
          setAdoptedHandoff({
            draftId,
            slideId: candidate.slideId,
            variantId: candidate.variantId,
            preAdoptProposalVersion: preVersion,
          });
          setPreviewRequest({ id: draftId, locate: false });
          notify(`已采用候选《${candidate.label}》（其他候选方向已停止，仅更新待审草稿，正式稿保持不变）。`);
        }
        await handleRefreshLatestDraft(draftId);
      } catch (err) {
        if (deckRef.current?.id === startDeckId) {
          notify(err instanceof Error ? err.message : '采用候选方案失败，请刷新草稿后重试');
          void handleRefreshLatestDraft(draftId);
        }
      } finally {
        setAdoptingVariantId(prev => (prev === candidate.variantId ? null : prev));
      }
    },
    [
      deck,
      deckRef,
      pendingProposal,
      adoptingVariantId,
      blockPermissions.canMutateBlocks,
      detail,
      activeDraftBlocks,
      session.user.id,
      handleBlocksUpdated,
      notify,
      handleRefreshLatestDraft,
    ],
  );

  const openPanel = useCallback((panel: 'properties' | 'agent' | 'comments') => {
    setTab(panel);
    setPane('right', true);
  }, []);

  const openTaskListPane = useCallback(() => {
    setLeftTab('tasks');
    setPane('left', true);
  }, []);

  const openConversationPane = useCallback(() => {
    setTab('agent');
    setPane('right', true);
    setOpenConversationSignal(n => n + 1);
  }, []);

  const handleLocateInDraft = useCallback(
    (draftId: string, targetSlideId: string, objectIds: string[], variantId?: string | null) => {
      if (!deck) return;
      const context = deck.id;
      markManualExitFollow();
      setFormalModePinned(false);
      formalModePinnedRef.current = false;
      setDismissedToFormalDraftId(null);
      setBypassVariantDraftKey(null);
      void finishText(true).then(saved => {
        if (!saved || deckRef.current?.id !== context) return;
        setPreviewRequest({ id: draftId, locate: false });
        setSlideId(targetSlideId);
        if (variantId !== undefined) {
          const wfForDraft = visualWorkflows.find(w => w.draftId === draftId);
          const wfSel = wfForDraft?.slides.find(s => s.boundSlideId === targetSlideId)?.selectedVariantId ?? null;
          setManualVariantBySlide(prev => {
            if (!variantId) {
              const next = { ...prev };
              delete next[targetSlideId];
              return next;
            }
            return { ...prev, [targetSlideId]: { draftId, variantId, seenSelectedVariantId: wfSel } };
          });
        }
        if (reviewMode === 'detailed' && objectIds.length > 0) {
          const draftPage = detail?.id === draftId ? detail.draft.slides.find(s => s.id === targetSlideId) : undefined;
          const present = draftPage ? objectIds.filter(id => draftPage.elements.some(e => e.id === id)) : [];
          setSelectedIds(draftPage && present.length ? expandSelection(draftPage, present) : []);
        } else {
          setSelectedIds([]);
        }
        openPanel('agent');
      });
    },
    [deck, markManualExitFollow, deckRef, visualWorkflows, reviewMode, detail],
  );

  const handleInspectBlockProperties = useCallback(
    (targetSlideId: string, objectIds: string[]) => {
      if (!deck) return;
      const context = deck.id;
      markManualExitFollow();
      void finishText(true).then(saved => {
        if (!saved || deckRef.current?.id !== context) return;
        setSlideId(targetSlideId);
        const targetPage = (previewId && detail ? detail.draft : deckRef.current)?.slides.find(
          s => s.id === targetSlideId,
        );
        const presentIds = targetPage
          ? objectIds.filter(id => targetPage.elements.some(e => e.id === id))
          : [];
        setSelectedIds(targetPage && presentIds.length ? expandSelection(targetPage, presentIds) : []);
        openPanel('properties');
      });
    },
    [deck, markManualExitFollow, previewId, detail, deckRef],
  );

  // Strict scope boundary: if block objects belong to a candidate or unapplied draft (not in formal deck),
  // NEVER silently escalate to whole-page `'current'` task permission; guide user to block feedback instead!
  const handleScopeBlockToTask = useCallback(
    (targetSlideId: string, objectIds: string[], blockId?: string) => {
      if (!deck) return;
      const scopeCheck = resolveBlockTaskScopeOnFormalDeck(deckRef.current, targetSlideId, objectIds);
      if (!scopeCheck.ok) {
        openPanel('agent');
        if (blockId) {
          setRequestedFeedbackBlock({ nonce: Date.now(), blockId });
        }
        notify(scopeCheck.reason);
        return;
      }
      const context = deck.id;
      markManualExitFollow();
      void finishText(true).then(saved => {
        if (!saved || deckRef.current?.id !== context) return;
        returnToFormalCleanly();
        setSlideId(scopeCheck.slideId);
        const formalPage = deckRef.current?.slides.find(s => s.id === scopeCheck.slideId);
        const expanded = formalPage ? expandSelection(formalPage, scopeCheck.objectIds) : scopeCheck.objectIds;
        setSelectedIds(expanded);
        setExternalScopeRequest({
          nonce: Date.now(),
          mode: 'objects',
          slideId: scopeCheck.slideId,
          objectIds: expanded,
        });
        openConversationPane();
      });
    },
    [deck, deckRef, notify, markManualExitFollow, returnToFormalCleanly, openPanel, openConversationPane],
  );

  const handlePropertyScopeToTask = useCallback(
    (mode: 'current' | 'objects') => {
      if (!deck || !slide) return;
      const context = deck.id;
      const targetSlideId = slide.id;
      const currentSelected = selection.map(item => item.id);
      if (proposal) {
        if (mode === 'objects') {
          handleScopeBlockToTask(targetSlideId, currentSelected);
        } else {
          const formalSlideId = deckRef.current?.slides.some(s => s.id === targetSlideId)
            ? targetSlideId
            : (deckRef.current?.slides[0]?.id ?? targetSlideId);
          setExternalScopeRequest({
            nonce: Date.now(),
            mode: 'current',
            slideId: formalSlideId,
          });
          openConversationPane();
        }
        return;
      }
      markManualExitFollow();
      void finishText(true).then(saved => {
        if (!saved || deckRef.current?.id !== context) return;
        setSlideId(targetSlideId);
        setSelectedIds(mode === 'objects' ? currentSelected : []);
        setExternalScopeRequest({
          nonce: Date.now(),
          mode: mode === 'objects' && currentSelected.length > 0 ? 'objects' : 'current',
          slideId: targetSlideId,
          ...(mode === 'objects' && currentSelected.length > 0 ? { objectIds: currentSelected } : {}),
        });
        openConversationPane();
      });
    },
    [deck, slide, selection, proposal, handleScopeBlockToTask, markManualExitFollow, deckRef, openConversationPane],
  );
  const canvasWidth = zoom === 'fit' ? fitWidth : Math.round(1280 * zoom / 100);

  const handleTaskCreated = useCallback(
    (task: HubTurn) => {
      if (deckRef.current?.id !== task.deckId || !workspace.access?.canEdit) return;
      if (task.threadId) {
        setActiveThreadId(task.threadId);
      }
      setFormalModePinned(false);
      formalModePinnedRef.current = false;
      setDismissedToFormalDraftId(null);
      userExitedFollowRef.current = null;
      latestFollowed.current = null;
      setFollowTaskId(task.id);
      setFollowAgentId(task.agentId);
      setFollow(true);
      openConversationPane();
      void refreshHub();
    },
    [deckRef, workspace.access?.canEdit, refreshHub, openConversationPane],
  );

  const handleFollowTask = useCallback(
    (taskId: string) => {
      const turn = hubThreads.flatMap(t => t.turns).find(t => t.id === taskId);
      setFormalModePinned(false);
      formalModePinnedRef.current = false;
      setDismissedToFormalDraftId(null);
      userExitedFollowRef.current = null;
      latestFollowed.current = null;
      setFollowTaskId(taskId);
      setFollowAgentId(turn?.agentId ?? null);
      setFollow(true);
      openConversationPane();
    },
    [hubThreads, openConversationPane],
  );
  function openComments(){setPreviewId(null);setFollow(false);openPanel('comments')}
  function setSelectedId(id: string | null) { setSelectedIds(id ? [id] : []); }
  function selectObjects(ids: string[]) {
    if (ids.length > 0 || selectedSlideIds.length > 1) {
      collapseMultiSlideSelection();
    }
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
    const target = area.current.querySelector<HTMLElement>('.canvas-scroll-area') ?? area.current;
    const updateFit = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const inset = width < 480 || height < 320 ? 12 : 32;
      setFitWidth(Math.max(64, Math.floor(Math.min(width - inset * 2, (height - inset * 2) * 16 / 9))));
    };
    const rect = target.getBoundingClientRect();
    updateFit(rect.width, rect.height);
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      updateFit(width, height);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [loading, view.thumbnails, view.inspector, view.notes, overviewOpen]);
  useEffect(() => {
    workflowReqSeqRef.current++;
    latestAppliedWorkflowSeqRef.current = workflowReqSeqRef.current;
    adoptContextEpochRef.current++;
    setSlideId(deck?.slides[0]?.id ?? null); setSelectedId(null); setPreviewId(null);setFollow(false);setFollowAgentId(null);
    setTextEdit(null); setImageEdit(null); setFooterBase(null); setThemeBase(null); setLayoutBase(null); setLogoBase(null); setTableEdit(null); setChartEdit(null); setDesignResourceOpen(false); setVersionsOpen(false); setShareOpen(false); setCommentContext(null); setCollaborationOpen(false); setPresenter(null); setExportChoice(null); latestFollowed.current = null;
    userExitedFollowRef.current = null; setBlocksOverrides({}); setVisualWorkflows([]); setManualVariantBySlide({}); setCompareVariantsOpen(false); setBypassVariantDraftKey(null); setAdoptedHandoff(null); setDismissedToFormalDraftId(null); setFormalModePinned(false); formalModePinnedRef.current = false; setVariantImageSlots({}); setConfirmedReviewKey(null); setRequestedFeedbackBlock(null); setOpenSemanticSignal(0); setThumbnailFocusRequest(null); setSlideSelection({ scope: '', ids: [], anchorId: null }); setOverviewOpen(false); canvasCycleArmedRef.current = false; lastPointerZone.current = 'canvas';
  }, [deck?.id]);
  function showProposal(id: string, target?: OperationDetail) {
    void finishText(true);
    setDesignResourceOpen(false);
    if (previewIdRef.current !== id) {
      adoptContextEpochRef.current++;
    }
    setFormalModePinned(false);
    formalModePinnedRef.current = false;
    setDismissedToFormalDraftId(null);
    if (previewId && previewId !== id) {
      setCompareVariantsOpen(false);
    }
    setPreviewRequest({ id, locate: true, target });
    openPanel('agent');
  }
  const located = useRef<typeof previewRequest>(null);
  useEffect(() => {
    if (!previewRequest?.locate || located.current === previewRequest || !detail || detail.id !== previewRequest.id) return;
    located.current = previewRequest;
    const target = previewRequest.target;
    if (target?.type === 'setNotes' || !target && detail.details.some(d => d.type === 'setNotes')) setView(v => ({ ...v, notes: true }));
    setSlideId(target?.slideId ?? detail.details.find(d => d.slideId)?.slideId ?? detail.draft.slides[0]?.id ?? null);
    const change = target ?? detail.details.find(d => d.objectId);
    setAgentCellFocus(change?.cellId ?? change?.seriesId ?? null);
    if (reviewMode === 'detailed') {
      const page = detail.draft.slides.find(s => s.id === (change?.slideId ?? detail.draft.slides[0]?.id));
      setSelectedIds(change?.objectIds ?? page?.groups?.find(g => g.id === change?.objectId)?.objectIds ?? (change?.objectId ? [change.objectId] : []));
    } else {
      setSelectedIds([]);
    }
  }, [previewRequest, detail, reviewMode]);
  useEffect(() => {
    const next = focusedProposals.followProposal;
    if (!next) return;
    const nextBlocks = resolveEffectiveBlocks(next, blocksOverrides[next.id], detail);
    const nextWf = visualWorkflows.find(w => w.draftId === next.id) ?? null;
    const progress = deriveUnifiedDraftProgress({ proposal: next, blocks: nextBlocks, workflow: nextWf });
    const hasObstruction = Boolean(
      workspace.hasActiveDraft ||
        textEdit ||
        tableEdit ||
        chartEdit ||
        imageEdit ||
        logoBase ||
        layoutBase ||
        themeBase ||
        footerBase ||
        designResourceOpen ||
        versionsOpen ||
        collaborationOpen ||
        shareOpen ||
        presenter,
    );
    const decision = shouldAutoFollowDraft({
      follow,
      proposalId: next.id,
      followKey: progress.followKey,
      lastFollowedKey: latestFollowed.current,
      userExitedFollowDraftId: userExitedFollowRef.current,
      hasActiveUserObstruction: hasObstruction,
    });
    if (decision === 'skip') return;
    if (decision === 'pause_for_obstruction') {
      userExitedFollowRef.current = next.id;
      setFollow(false);
      notify('正在编辑或查看内容，已暂停跟随 Agent。新提案仍可在右侧审阅。');
      return;
    }
    latestFollowed.current = progress.followKey;
    const targetBlock = progress.activeBlock;
    const targetSlide = progress.activeSlideId;
    if (targetSlide && targetBlock) {
      showProposal(next.id, locateDetailForBlock(targetSlide, targetBlock));
      return;
    }
    if ((next.stream?.groups ?? 0) === 0) {
      setFormalModePinned(false);
      formalModePinnedRef.current = false;
      setDismissedToFormalDraftId(null);
      setPreviewId(next.id);
      if (targetSlide) setSlideId(targetSlide);
      openPanel('agent');
      return;
    }
    showProposal(
      next.id,
      targetSlide
        ? { type: 'setGeometry', slideId: targetSlide, label: progress.detailLabel }
        : next.stream?.lastDetails.find(d => d.slideId),
    );
  }, [
    proposals,
    focusedProposals.followProposal,
    follow,
    followAgentId,
    followTaskId,
    blocksOverrides,
    visualWorkflows,
    workspace.hasActiveDraft,
    textEdit,
    tableEdit,
    chartEdit,
    imageEdit,
    logoBase,
    layoutBase,
    themeBase,
    footerBase,
    designResourceOpen,
    versionsOpen,
    collaborationOpen,
    shareOpen,
    presenter,
  ]);
  async function edit(ops: Operation[], base?: Deck, idempotencyKey?: string) {
    if (readOnly) {
      if (workspace.access && !workspace.access.canEdit) {
        const target = base ?? deckRef.current;
        if (target) workspace.preserveReadOnlyDraft(target.id, idempotencyKey ?? uid('edit'), target, ops);
        notify('当前没有编辑权限，候选内容仍保留。');
      }
      return null;
    }
    setFollow(false);
    activeEdits.current++;
    try {
      return await workspace.submit(ops, base, idempotencyKey);
    } finally { activeEdits.current--; }
  }
  function persistCanvasDraft(current: TextEdit, paragraphs: TextParagraph[], changed: boolean) {
    if (editEnding.current) return;
    if (!changed) { workspace.drafts.remove(current.draftId); return; }
    const op = textEditOperation(current, paragraphs);
    try {
      const readSet = dependenciesFor(current.base, [op]);
      const saved = workspace.drafts.save({
        draftId: current.draftId,
        idempotencyKey: current.idempotencyKey,
        deckId: current.base.id,
        targetKey: `object:${current.slideId}:${current.element.id}:text`,
        readSet,
        ops: [op],
      });
      if (!saved) workspace.notifyStorageFull();
    } catch {}
  }
  useEffect(() => {
    if (!textEdit) return;
    const current = textEdit;
    const unregister = workspace.drafts.registerFlush(() => {
      if (!editEnding.current && textEditor.current?.changed()) {
        persistCanvasDraft(current, textEditor.current.paragraphs(), true);
      }
    });
    return () => {
      unregister();
      if (!workspace.drafts.pageHidden) workspace.drafts.remove(current.draftId);
    };
  }, [textEdit, workspace.drafts]);
  useEffect(() => {
    if (!readOnly || !textEdit || editEnding.current) return;
    void finishText(!workspace.access?.canEdit);
  }, [readOnly, textEdit, workspace.access?.canEdit]);
  useEffect(() => {
    if (readOnly && designResourceOpen) setDesignResourceOpen(false);
  }, [readOnly, designResourceOpen]);
  function editText(value: Element) {
    if (!deck || readOnly || !slide || value.locked || !hasTextBody(value.type)) return;
    if (textEdit && !editEnding.current) void finishText(true);
    setFollow(false); setSelectedId(value.id); editEnding.current = false;
    setTextSelectionStyle({});
    setTextEdit({ element: structuredClone(value), slideId: slide.id, base: structuredClone(deck), draftId: uid('draft'), idempotencyKey: uid('edit') });
  }
  function finishText(save: boolean): Promise<boolean> {
    if (editEnding.current) return textCommit.current ?? Promise.resolve(true);
    if (!textEdit) return textCommit.current ?? Promise.resolve(true);
    editEnding.current = true;
    const current = textEdit;
    const activeBeforeClose =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const wasFocusedInEditor = Boolean(activeBeforeClose?.closest('.canvas-text-input'));
    const changed = textEditor.current?.changed(), paragraphs = textEditor.current?.paragraphs();
    setTextEdit(null); setTextSelectionStyle({});
    if (wasFocusedInEditor) {
      requestAnimationFrame(() => {
        const now = document.activeElement as HTMLElement | null;
        if (!now || now === document.body || now === document.documentElement) {
          area.current?.focus({ preventScroll: true });
        }
      });
    }
    if (!save || !changed || !paragraphs) {
      workspace.drafts.remove(current.draftId);
      return Promise.resolve(true);
    }
    const operation = textEditOperation(current, paragraphs);
    const commit = edit([operation], current.base, current.idempotencyKey).then(id => Boolean(id));
    workspace.drafts.remove(current.draftId);
    textCommit.current = commit;
    void commit.finally(() => { if (textCommit.current === commit) textCommit.current = null; });
    return commit;
  }

  type SlideFocusOrigin = {
    originElement: globalThis.Element | null;
    originWasThumbnail: boolean;
    originWasSidebarSlideAction: boolean;
    surface: 'sidebar' | 'overview';
  };
  function captureSlideFocusOrigin(
    explicitThumbnail?: boolean,
    explicitSurface?: 'sidebar' | 'overview',
  ): SlideFocusOrigin {
    const active =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const inOverview = Boolean(active?.closest('.slide-overview'));
    const surface: 'sidebar' | 'overview' =
      explicitSurface ?? (inOverview || (overviewOpen && !active?.closest('.workspace-left-pane')) ? 'overview' : 'sidebar');
    return {
      originElement: active,
      originWasThumbnail: Boolean(
        explicitThumbnail || active?.closest('.slide-thumbnail[data-slide-id]'),
      ),
      originWasSidebarSlideAction: Boolean(
        active?.closest('.slide-sidebar-actions,.slide-overview-actions'),
      ),
      surface,
    };
  }
  function maybeRequestThumbnailFocus(targetSlideId: string, origin: SlideFocusOrigin) {
    if (typeof document === 'undefined') return;
    const checkAndFocus = () => {
      const nowActive = document.activeElement as HTMLElement | null;
      const activeIsBody =
        !nowActive || nowActive === document.body || nowActive === document.documentElement;
      const activeIsSameOrigin = Boolean(origin.originElement && nowActive === origin.originElement);
      const activeInThumbnailList = Boolean(
        nowActive?.closest('.slide-list,.slide-overview-grid'),
      );
      const originBtnDisabled =
        origin.originWasSidebarSlideAction &&
        origin.originElement instanceof HTMLButtonElement &&
        origin.originElement.disabled &&
        activeIsSameOrigin;
      if (
        shouldRestoreThumbnailFocus({
          originWasThumbnail: origin.originWasThumbnail,
          originWasSidebarSlideAction: origin.originWasSidebarSlideAction,
          activeIsBody: activeIsBody || originBtnDisabled,
          activeIsSameOrigin,
          activeInThumbnailList,
        })
      ) {
        setThumbnailFocusRequest(prev => ({
          slideId: targetSlideId,
          nonce: (prev?.nonce ?? 0) + 1,
          surface: origin.surface,
        }));
      }
    };
    if (origin.originWasThumbnail) {
      checkAndFocus();
    } else if (origin.originWasSidebarSlideAction) {
      requestAnimationFrame(checkAndFocus);
    }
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
  async function pasteSlides(
    sources: readonly Slide[],
    focusThumbnail = false,
    focusSurface?: 'sidebar' | 'overview',
  ) {
    const base = deckRef.current ?? deck;
    if (!base || !slide || !sources.length || readOnly || slideOpBusy.current) return;
    if (base.slides.length + sources.length > 100) {
      notify('粘贴后将超过 100 页，请减少要复制的页面');
      return;
    }
    const orderedSelectedInBase = base.slides.filter(s => selectedSlideSet.has(s.id));
    const afterSlideId =
      orderedSelectedInBase.at(-1)?.id ??
      (base.slides.some(s => s.id === slide.id) ? slide.id : base.slides.at(-1)?.id);
    if (!afterSlideId) return;
    const context = pasteContext.current;
    const targetDeckId = base.id;
    const targetScope = `${session.user.id}:${targetDeckId}:formal`;
    const focusOrigin = captureSlideFocusOrigin(focusThumbnail, focusSurface);
    slideOpBusy.current = true;
    try {
      const ops = buildSlideCopyOperations(base, sources, afterSlideId, uid);
      const result = await edit(ops, base);
      if (!result || context !== pasteContext.current || deckRef.current?.id !== targetDeckId) return;
      const createdIds = ops.map(op => op.slideId);
      const last = createdIds[createdIds.length - 1];
      setSlideSelection({
        scope: targetScope,
        ids: createdIds,
        anchorId: createdIds[0] ?? last,
      });
      setSlideId(last);
      setSelectedId(null);
      maybeRequestThumbnailFocus(last, focusOrigin);
    } catch (error) {
      notify(error instanceof Error ? error.message : '未能粘贴幻灯片');
    } finally {
      slideOpBusy.current = false;
    }
  }
  async function addSlide(
    duplicate = false,
    layout: SlideLayout = 'blank',
    focusThumbnail?: boolean,
    focusSurface?: 'sidebar' | 'overview',
  ) {
    const base = deckRef.current ?? deck;
    if (!base || !slide || readOnly || slideOpBusy.current) return;
    if (duplicate) {
      const orderedSources = base.slides.filter(s => selectedSlideSet.has(s.id));
      const sources = orderedSources.length > 0 ? orderedSources : sourceSlide ? [sourceSlide] : [];
      if (sources.length > 0) {
        await pasteSlides(sources, focusThumbnail, focusSurface);
      }
      return;
    }
    if (base.slides.length >= 100) {
      notify('单份演示文稿最多支持 100 页');
      return;
    }
    const focusOrigin = captureSlideFocusOrigin(focusThumbnail, focusSurface);
    const targetDeckId = base.id;
    const targetScope = `${session.user.id}:${targetDeckId}:formal`;
    const orderedSelectedInBase = base.slides.filter(s => selectedSlideSet.has(s.id));
    const anchorId = orderedSelectedInBase.at(-1)?.id ?? slide.id;
    const foundIndex = base.slides.findIndex(s => s.id === anchorId);
    const insertIndex = (foundIndex >= 0 ? foundIndex : base.slides.length - 1) + 1;
    slideOpBusy.current = true;
    try {
      const id = uid('slide');
      const newLayout = { type: layout, slots: Object.fromEntries(layoutSlots[layout].map(spec => [spec.role, uid('object')])) };
      if (layout === 'data') {
        const empty = { ...slide, id, elements: [], groups: [], layout: undefined };
        const result = await edit([{ type: 'addSlide', slideId: id, name: `第 ${base.slides.length + 1} 页`, background: base.theme?.colors.background ?? '#FFFFFF', themeBackground: base.theme ? true : undefined, index: insertIndex },
          ...layoutAdditions(empty, newLayout, () => uid('series')), { type: 'applyLayout', slideId: id, layout: newLayout }], base);
        if (result && deckRef.current?.id === targetDeckId) {
          setSlideSelection({ scope: targetScope, ids: [id], anchorId: id });
          setSlideId(id);
          setSelectedId(null);
          maybeRequestThumbnailFocus(id, focusOrigin);
        }
        return;
      }
      const template = layoutOperations(base, { ...slide, id, elements: [], groups: [], layout: undefined }, newLayout)
        .flatMap(op => op.type === 'addElement' ? [op.element] : []);
      const result = await edit([{ type: 'addSlide', slideId: id, name: `第 ${base.slides.length + 1} 页`,
        background: base.theme?.colors.background ?? '#FFFFFF', themeBackground: base.theme ? true : undefined,
        elements: template, layout: newLayout,
        index: insertIndex }], base);
      if (result && deckRef.current?.id === targetDeckId) {
        setSlideSelection({ scope: targetScope, ids: [id], anchorId: id });
        setSlideId(id);
        setSelectedId(null);
        maybeRequestThumbnailFocus(id, focusOrigin);
      }
    } finally {
      slideOpBusy.current = false;
    }
  }
  async function deleteCurrentSlide(
    focusThumbnail?: boolean,
    explicitSlideIds?: readonly string[],
    focusSurface?: 'sidebar' | 'overview',
  ) {
    const base = deckRef.current ?? deck;
    if (!base || !slide || readOnly || slideOpBusy.current) return;
    const requestedIds =
      explicitSlideIds && explicitSlideIds.length > 0 ? explicitSlideIds : selectedSlideIds;
    const requestedSet = new Set(requestedIds);
    const targetSlides = base.slides.filter(s => requestedSet.has(s.id));
    if (!targetSlides.length) return;
    if (base.slides.length - targetSlides.length < 1) {
      notify('文稿至少需要保留一页幻灯片');
      return;
    }
    if (targetSlides.some(s => s.elements.some(e => e.locked))) {
      notify(
        targetSlides.length > 1
          ? '所选页面中包含已锁定对象，请先解锁后再删除'
          : '当前页包含已锁定对象，请先解锁后再删除',
      );
      return;
    }
    const deletingIds = targetSlides.map(s => s.id);
    const nextId = resolveSlideAfterBatchDelete(
      base.slides.map(s => s.id),
      deletingIds,
    );
    if (!nextId) {
      notify('文稿至少需要保留一页幻灯片');
      return;
    }
    const focusOrigin = captureSlideFocusOrigin(focusThumbnail, focusSurface);
    const targetDeckId = base.id;
    const targetScope = `${session.user.id}:${targetDeckId}:formal`;
    slideOpBusy.current = true;
    try {
      const ops: Operation[] = deletingIds.map(id => ({ type: 'deleteSlide', slideId: id }));
      const result = await edit(ops, base);
      if (result && deckRef.current?.id === targetDeckId) {
        const remaining = deckRef.current.slides;
        const resolvedNext = remaining.some(s => s.id === nextId)
          ? nextId
          : (remaining[0]?.id ?? null);
        setSlideSelection({
          scope: targetScope,
          ids: resolvedNext ? [resolvedNext] : [],
          anchorId: resolvedNext,
        });
        setSlideId(resolvedNext);
        setSelectedId(null);
        if (resolvedNext) {
          maybeRequestThumbnailFocus(resolvedNext, focusOrigin);
        }
      }
    } finally {
      slideOpBusy.current = false;
    }
  }
  async function deleteSelection() {
    if (!slide || readOnly) return;
    if (selectionLocked) { notify('所选对象已锁定，请先解锁'); return; }
    if (selection.length && await selectionCommand({ type: 'delete' })) setSelectedId(null);
  }
  async function undo(redo = false) {
    if (textEdit && textEditor.current) { textEditor.current.history(redo); return; }
    if (busy.current || readOnly) return;
    const target = redo ? workspace.redoTarget : workspace.undoTarget;
    if (!target) return;
    busy.current = true; setProcessing('undo');
    try {
      await workspace.undoOperation(target, redo);
    } finally { busy.current = false; setProcessing(null); }
  }
  async function decide(value: ProposalSummary, action: 'apply' | 'reject', autoApproved = false) {
    if (busy.current || value.deckId !== deckRef.current?.id) return;
    let reviewedRevision: number | undefined;
    if (action === 'apply' && autoApproved) {
      if (
        compareVariantsOpen ||
        adoptingVariantId ||
        slideCandidateState.showMainCanvasCandidatePreview ||
        hasUnadoptedVariantsForProposal(value)
      ) {
        return;
      }
    }
    if (action === 'apply' && !autoApproved) {
      const gate = evaluateApprovalGateFor(value);
      if (!gate.canApprove) {
        if (previewId !== value.id && !adoptingVariantId) {
          showProposal(value.id);
        }
        if (gate.reason) notify(gate.reason);
        return;
      }
      reviewedRevision = gate.reviewedRevisionToSubmit;
    }
    busy.current = true; setProcessing(value.id);
    try {
      const decision = await workspace.decide(
        value,
        action,
        autoApproved
          ? { autoApproved: true }
          : reviewedRevision !== undefined
            ? { reviewedRevision }
            : undefined,
      );
      if (!decision || value.deckId !== deckRef.current?.id) return;
      if (decision.outcome === 'review_required') {
        setConfirmedReviewKey(null);
        if (!autoApproved) showProposal(value.id);
        return;
      }
      setConfirmedReviewKey(null);
      setPreviewRequest(current => current?.id === value.id ? null : current);
    } finally { busy.current = false; setProcessing(null); }
  }
  const autoApprove = useAutoApprove(
    session.user.id,
    deck?.id,
    deck?.revision,
    Boolean(workspace.access?.canEdit),
    Boolean(
      workspace.access?.canEdit &&
        !loading &&
        !processing &&
        !busy.current &&
        !compareVariantsOpen &&
        !adoptingVariantId &&
        !slideCandidateState.showMainCanvasCandidatePreview &&
        deck?.id === deckRef.current?.id,
    ),
    workspace.connected,
    proposals,
    p => { void decide(p, 'apply', true); },
  );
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
        if (await edit([{ type: 'setImage', slideId: targetSlide, objectId: replacement.element.id, image: { assetId: asset.id, crop: { ...fullCrop }, fit: imageOptions(replacement.element).fit, exif: 'camera' } }], base)) setSelectedId(replacement.element.id);
      } else {
        const item = pastedImage(asset, file.name);
        if (await edit([{ type: 'addElement', slideId: targetSlide, element: item }], base) && context === pasteContext.current) setSelectedId(item.id);
      }
    } catch (error) { notify(error instanceof Error ? error.message : '图片上传失败'); }
  }
  function pastedImage(asset: {id: string; width: number; height: number}, name: string, offset = 0) {
    const ratio = asset.width / asset.height;
    const width = Math.max(4, Math.min(600, 400 * ratio)), height = Math.max(4, Math.min(400, 600 / ratio));
    return makeElement({ id: uid('image'), type: 'image', assetId: asset.id, name: name.slice(0,100) || '剪贴板图片', image: { crop: { ...fullCrop }, fit: 'contain', exif: 'camera' }, geometry: { x: Math.round((1280-width)/2)+offset, y: Math.round((720-height)/2)+offset, width, height, rotation: 0 } });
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
  async function download(format:ExportFormat='pptx',mode:ExportMode='preserve',target=deck,confirmMissingPreview=false) {
    if (!target) return;
    if (pending.some(item => item.deckId === target.id)) { setExportChoice(null); setPendingOpen(true); notify('存在未解决的本地待提交修改，正式稿不包含这些候选，请先在待提交面板处理后再导出。'); return; }
    setExportChoice(null);
    setProcessing(format==='pptx'?'export':'export_pdf');
    try {
      const response = await fetch(exportDownloadUrl(target, format, mode, confirmMissingPreview), { credentials: 'same-origin',signal:AbortSignal.timeout(60000) });
      if (!response.ok) {
        const body = await response.json();
        const failure = resolveExportFailure(target, format, mode, confirmMissingPreview, response.status, body);
        if (failure.choice) { setExportChoice(failure.choice); return; }
        throw new Error(failure.error);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = `${target.title}.${format}`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (error) { notify(error instanceof Error ? error.message : '导出失败'); }
    finally { setProcessing(null); }
  }
  async function reorder(
    direction: -1 | 1,
    focusThumbnail?: boolean,
    focusSlideId?: string,
    focusSurface?: 'sidebar' | 'overview',
  ) {
    const base = deckRef.current ?? deck;
    if (!base || !slide || readOnly || slideOpBusy.current) return;
    const currentOrder = base.slides.map(s => s.id);
    const { slideIds: nextOrder, changed } = moveSelectedSlidesByStep(
      currentOrder,
      selectedSlideIds,
      direction,
    );
    if (!changed) return;
    const focusOrigin = captureSlideFocusOrigin(focusThumbnail, focusSurface);
    const targetDeckId = base.id;
    const movedFocusId = focusSlideId ?? slide.id;
    slideOpBusy.current = true;
    try {
      const result = await edit([{ type: 'reorderSlides', slideIds: nextOrder }], base);
      if (result && deckRef.current?.id === targetDeckId) {
        maybeRequestThumbnailFocus(movedFocusId, focusOrigin);
      }
    } finally {
      slideOpBusy.current = false;
    }
  }

  async function handleDragReorderDrop(
    draggedIds: string[],
    beforeSlideId: string | null,
    fallbackIndex: number,
    surface: 'sidebar' | 'overview',
  ) {
    if (!deck || readOnly || slideOpBusy.current || !draggedIds.length) return;
    void finishText(true);
    const base = deckRef.current ?? deck;
    const latestIds = base.slides.map(s => s.id);
    const { slideIds: nextOrder, changed } = reorderSlidesBeforeTarget(
      latestIds,
      draggedIds,
      beforeSlideId,
      fallbackIndex,
    );
    if (!changed) return;
    const targetDeckId = base.id;
    const focusId =
      slide && draggedIds.includes(slide.id) ? slide.id : draggedIds[0];
    slideOpBusy.current = true;
    try {
      const result = await edit([{ type: 'reorderSlides', slideIds: nextOrder }], base);
      if (result && deckRef.current?.id === targetDeckId && focusId) {
        setThumbnailFocusRequest(prev => ({
          slideId: focusId,
          nonce: (prev?.nonce ?? 0) + 1,
          surface,
        }));
      }
    } finally {
      slideOpBusy.current = false;
    }
  }
  function changeStyle(style: Partial<Element['style']>, base = deckRef.current ?? undefined) {
    if (batchStyle && !textEdit) {
      const current = base?.slides.find(s => s.id === slide?.id);
      if (readOnly || !base || !current || base.id !== deck?.id) return;
      const ops = buildBatchStyleOps(current, selectedIds, style);
      if (ops.length) void edit(ops, base);
      return;
    }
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
    if (!slide || !element || !hasTextBody(element.type) || readOnly || element.locked) return;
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
  function changePageBackground(background: string, followTheme = false) {
    if (!deck || !slide || readOnly || !selectedSlideIds.length) return;
    void edit(selectedSlideIds.map(slideId => ({ type: 'setBackground', slideId, background, followTheme })), deck);
  }
  function applyPalette(palette: PagePalette) {
    if (!slide || !deck || readOnly) return;
    const ops: Operation[] = [];
    for (const page of deck.slides) {
      if (!selectedSlideSet.has(page.id)) continue;
      ops.push({ type: 'setBackground', slideId: page.id, background: palette.background });
      for (const object of page.elements) {
        if (object.locked) continue;
        if (object.type === 'text') ops.push({ type: 'setStyle', slideId: page.id, objectId: object.id, style: { color: object.style.bold || object.style.fontSizePt >= 30 ? palette.heading : palette.text } });
        else if (['rect', 'ellipse', 'roundRect', 'triangle', 'path'].includes(object.type)) ops.push({ type: 'setStyle', slideId: page.id, objectId: object.id, style: { fill: palette.accent, stroke: palette.accent } });
      }
    }
    if (ops.length > maxOperationsPerBatch) { notify('配色需要修改的对象较多，请分批选择页面'); return; }
    void edit(ops, deck);
  }
  async function pasteObject(source: ObjectClipboard, base = deck, targetSlide = slide?.id, context = pasteContext.current, offset = 24) {
    if (!source?.elements.length || !slide || !base || !targetSlide || readOnly || context !== pasteContext.current) return;
    const validated = validateObjectClipboard(source);
    const copies = validated.elements.map(item => makeElement({ ...structuredClone(item), ...(item.table ? { table: copyTable(item.table, () => uid('table_part')) } : {}), ...(item.chart ? { chart: copyChart(item.chart, () => uid('series')) } : {}), locked: false, id: uid('object'), name: !offset || item.name.endsWith(' 副本') ? item.name : `${item.name.slice(0,97)} 副本`,
      geometry: { ...item.geometry, x: item.geometry.x + offset, y: item.geometry.y + offset } }));
    const idMap = new Map(validated.elements.map((item, index) => [item.id, copies[index].id]));
    copies.forEach((item, i) => { item.connector = copyConnector({ ...slide, elements: validated.elements as Element[] }, validated.elements[i], idMap, offset); });
    const ops: Operation[] = [...copies.map(item => ({ type: 'addElement' as const, slideId: targetSlide, element: item })),
      ...validated.groups.map(group => ({ type: 'groupElements' as const, slideId: targetSlide, groupId: uid('group'), name: group.name, objectIds: group.objectIds.map(id => idMap.get(id)!) }))];
    const semanticsOp = buildPasteSemanticsOperation({
      source: validated,
      idMap,
      targetDeck: base,
      targetSlideId: targetSlide,
      makeBlockId: () => uid('sem'),
    });
    if (semanticsOp) ops.push(semanticsOp);
    const committed=await edit(ops, base);
    if (committed && context === pasteContext.current) setSelectedIds(copies.map(item => item.id));
    return Boolean(committed);
  }
  function copySelection(): ObjectClipboard {
    const idMap = new Map(selection.map(e => [e.id, e.id]));
    const elements = selection.map(value => { const item = value.table ? sourceSlide?.elements.find(e => e.id === value.id) ?? value : value; return makeElement({ ...structuredClone(item),
      ...(item.type === 'image' ? { image: { ...imageOptions(item), exif: imageUsesCameraExif(item, Boolean(deck?.pptxSource)) ? 'camera' : 'office' } } : {}),
      connector: copyConnector(slide!, item, idMap) }); });
    const groups = selectedGroups.map(({ version, ...group }) => structuredClone(group));
    const semantics = buildClipboardSemanticsForSelection(sourceSlide ?? slide, elements.map(e => e.id));
    return { elements, groups, ...(semantics.length ? { semantics } : {}) };
  }
  function copySlides(data?: DataTransfer) {
    const base = deckRef.current ?? deck;
    if (!base || !sourceSlide || readOnly || textEdit) return;
    if (slideOpBusy.current || currentPending.some(item => item.status === 'sending')) {
      notify('请等待修改保存后再复制幻灯片');
      return;
    }
    const orderedSelected = base.slides.filter(s => selectedSlideSet.has(s.id));
    const sources = orderedSelected.length > 0 ? orderedSelected : [sourceSlide];
    const snapshot = snapshotSlides(sources);
    setSlideClipboard(snapshot);
    void writeSlideClipboard(snapshot, data).then(
      () => notify(`已复制 ${snapshot.slides.length} 张幻灯片`),
      () => notify('浏览器未允许写入剪贴板，可在缩略图上右键粘贴幻灯片'),
    );
  }

  function closeSlideMenu() {
    setSlideMenu(null);
    if (!slideMenu || !document.activeElement?.closest('.canvas-menu')) return;
    if (slideMenu.fromCanvas) area.current?.focus({ preventScroll: true });
    else
      setThumbnailFocusRequest(prev => ({
        slideId: slideMenu.slideId,
        nonce: (prev?.nonce ?? 0) + 1,
        surface: slideMenu.surface ?? (overviewOpen ? 'overview' : 'sidebar'),
      }));
  }

  function handleSlideMenu(action: SlideMenuAction) {
    const menuSurface = slideMenu?.surface;
    const fromCanvas = Boolean(slideMenu?.fromCanvas);
    closeSlideMenu();
    if (!slideMenu || slideMenu.deckId !== deck?.id || slideMenu.slideId !== slide?.id) return;
    switch (action) {
      case 'askPages': perform('askPages'); return;
      case 'copySlides':
        return copySlides();
      case 'pasteSlides':
        if (slideClipboard) void pasteSlides(slideClipboard.slides, !fromCanvas, menuSurface);
        return;
      case 'up':
      case 'down':
        void reorder(action === 'up' ? -1 : 1, !fromCanvas, slideMenu.slideId, menuSurface);
        return;
      case 'duplicateSlide':
        void addSlide(true, 'blank', !fromCanvas, menuSurface);
        return;
      case 'addSlide':
        void addSlide(false, 'blank', !fromCanvas, menuSurface);
        return;
      case 'deleteSlide':
        void deleteCurrentSlide(!fromCanvas, undefined, menuSurface);
        return;
      case 'presentCurrent':
        perform(action);
        return;
    }
  }

  function copyObject(cut = false, data?: DataTransfer) {
    if (!selection.length || readOnly || textEdit) return;
    if (currentPending.some(item => item.status === 'sending')) { notify('请等待当前修改保存后再复制或剪切'); return; }
    if (cut && selectionLocked) { notify('所选对象已锁定，请先解锁再剪切'); return; }
    setSlideClipboard(null);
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
  async function pasteContent(data: PasteData, marker = slideMarker(data.html)) {
    if (!deck || !slide || readOnly || pasteBusy.current) return;
    if (marker) {
      if (slideClipboard?.key !== marker) { notify('当前窗口没有这份幻灯片，请重新复制'); return; }
      await pasteSlides(slideClipboard.slides);
      return;
    }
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
          for (const element of imported.elements) {
            if (element.type === 'image') element.image = { ...imageOptions(element), exif: 'office' };
          }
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
    const allowed = (event: ClipboardEvent) =>
      !nativeTextTarget(event.target) &&
      !(event.target instanceof HTMLElement && event.target.closest('dialog')) &&
      (event.type !== 'copy' || !window.getSelection()?.toString()) &&
      !presenting &&
      !presenter &&
      !readOnly;
    const copy = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (event.defaultPrevented || !allowed(event) || !data) return;
      const thumbnail = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('.slide-thumbnail') : null;
      const inOverviewSurface = Boolean(event.target instanceof HTMLElement && event.target.closest('.slide-overview'));
      const menu = Boolean(slideMenu && event.target instanceof HTMLElement && event.target.closest('.canvas-menu'));
      if (thumbnail || menu || (overviewOpen && (inOverviewSurface || !selection.length))) {
        const thumbId = thumbnail?.dataset.slideId;
        if (
          event.type === 'copy' &&
          (menu ||
            (thumbId ? selectedSlideSet.has(thumbId) : overviewOpen && selectedSlideIds.length > 0))
        ) {
          event.preventDefault();
          copySlides(data);
          if (menu) closeSlideMenu();
        }
        return;
      }
      if (selection.length) { event.preventDefault(); copyObject(event.type === 'cut', data); }
    };
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !allowed(event) || !event.clipboardData) return;
      event.preventDefault();
      if (slideMenu) closeSlideMenu();
      const data = snapshotClipboard(event.clipboardData);
      void pasteContent(data, event.clipboardData.getData(slideMime) || slideMarker(data.html));
    };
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
      // These commands validate only the geometry and connections on the selected page.
      const planningDeck = command.type === 'move' || command.type === 'align'
        ? { ...base, slides: base.slides.filter(page => page.id === targetSlide) } : base;
      const plan = planSelection(planningDeck, targetSlide, ids, command);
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
    const ops = changes.flatMap(change => {
      const el = source.elements.find(e => e.id === change.id);
      if (!el) return [];
      const op = geometryOperation(source, el, change.geometry);
      if (op.type === 'setConnector' && JSON.stringify(op.connector) === JSON.stringify(el.connector)) return [];
      return [op];
    });
    if (ops.length) void edit(ops, base);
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
    if (action === 'openDesignResources') { if (deck && slide && !readOnly) { void finishText(true); setDesignResourceOpen(true); } return; }
    if (action === 'editLogo') { if (deck && !readOnly) setLogoBase(structuredClone(deck)); return; }
    if (action === 'editLayout') { if (deck && slide && !readOnly) setLayoutBase({ deck: structuredClone(deck), slideId: slide.id, slideIds: [...selectedSlideIds] }); return; }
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
    if (action === 'themeBackground') { if (deck?.theme) changePageBackground(deck.theme.colors.background, true); return; }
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
    if (action === 'deleteSlide') { void deleteCurrentSlide(); return; }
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
    if (action === 'openProperties') { openPanel('properties'); return; }
    if (action === 'browseSlides') { formatBrush.cancel(); setOverviewOpen(v => !v); return; }
    if (action === 'checkCompatibility') {
      if (deck && !previewId) setCompatibilityOpen(true);
      return;
    }
    if (action === 'findText' || action === 'replaceText' || action === 'replaceFont') {
      if (deck && !previewId) {
        formatBrush.cancel();
        setFindMode(action === 'findText' ? 'find' : action === 'replaceText' ? 'replace' : 'font');
      }
      return;
    }
    if (action === 'openCheck' || action === 'openLibrary') {
      openPanel('agent');
      if (action === 'openCheck') setOpenCheckSignal(n => n + 1);
      else setOpenLibrarySignal(n => n + 1);
      return;
    }
    if (action === 'askPages') {
      if (!deck || readOnly || !selectedSlideIds.length) return;
      markManualExitFollow();
      setOverviewOpen(false);
      setSelectedId(null);
      setExternalScopeRequest({
        nonce: Date.now(), mode: 'pages', slideId: selectedSlideIds[0], slideIds: [...selectedSlideIds],
      });
      openConversationPane();
      return;
    }
    if (action === 'openAgent') { openConversationPane(); return; }
    if (action === 'openTaskList') { openTaskListPane(); return; }
    if (action === 'connectAgent') {
      if (deck && workspace.access?.canEdit) {
        setConnectDialogOpen(true);
      } else {
        notify('当前为只读权限，无法接入或派发 Agent 任务。');
      }
      return;
    }
    if (action === 'newAgentTask') {
      if (!workspace.access?.canEdit || loading || Boolean(processing)) {
        notify(!workspace.access?.canEdit ? '当前为只读权限，无法派发 Agent 任务。' : '当前正在处理文稿操作，请稍候。');
        return;
      }
      openConversationPane();
      setNewTaskSignal(n => n + 1);
      return;
    }
    if (action === 'openAgentActivity') {
      openPanel('agent');
      setActivityScrollSignal(n => n + 1);
      return;
    }
    if (action === 'copyAgentPrompt') { if (deck) void copyCodexInstruction(deck, notify); return; }
    if (action === 'reviewProposal') {
      const next = proposals.find(item => item.status === 'pending') ?? proposals[0];
      if (next) showProposal(next.id);
      else openPanel('agent');
      setOpenReviewSignal(n => n + 1);
      return;
    }
    if (action === 'returnFormal') { returnToFormalCleanly(); }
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
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      // Ordinary typing and cursor movement belong to the focused editor.
      if (nativeTextTarget(target) && !event.ctrlKey && !event.metaKey && event.key !== 'F5' && !presenting) return;
      const hasBlockingModal = Boolean(
        versionsOpen ||
          collaborationOpen ||
          presenter ||
          shareOpen ||
          importJob ||
          exportChoice ||
          importReport ||
          compatibilityOpen ||
          designResourceOpen ||
          connectDialogOpen,
      );
      let hasOpenModalDialog = false;
      try {
        hasOpenModalDialog = Boolean(
          document.querySelector('dialog:modal,[role="dialog"][aria-modal="true"]'),
        );
      } catch {
        hasOpenModalDialog = Boolean(
          document.querySelector('[role="dialog"][aria-modal="true"]'),
        );
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
          !hasBlockingModal && !hasOpenModalDialog && !presenting && !previewId &&
          !nativeTextTarget(target) && !target?.closest('[role="menu"]') &&
          (event.key.toLowerCase() === 'f' || event.key.toLowerCase() === 'h')) {
        event.preventDefault();
        if (!event.repeat) perform(event.key.toLowerCase() === 'f' ? 'findText' : 'replaceText');
        return;
      }
      const { zone, focusedThumbnailSlideId } = classifyDomShortcutZone({
        target,
        presenting,
        hasBlockingModal,
        hasOpenModalDialog,
        textEdit: Boolean(textEdit),
        lastPointerZone: lastPointerZone.current,
        hasDomTextSelection: Boolean(window.getSelection()?.toString()),
      });

      const focusSurface: 'sidebar' | 'overview' =
        target?.closest('.slide-overview') ||
        (overviewOpen && !target?.closest('.workspace-left-pane'))
          ? 'overview'
          : 'sidebar';
      const resolution = resolveEditorShortcut(
        event,
        {
          zone,
          slides: shortcutSlides,
          selectedSlideId: slide?.id ?? null,
          selectedSlideIds,
          focusedThumbnailSlideId,
          selectedObjectIds: selection.map(item => item.id),
          singleSelectedEditableText: isSingleElementEditableText(element, readOnly),
          cyclableUnits: slideCyclableUnits,
          canvasCycleArmed: canvasCycleArmedRef.current,
          allowCanvasObjectSelection: !overviewOpen && allowCanvasObjectSelection,
          readOnly,
          slideMutationBusy:
            slideOpBusy.current ||
            activeEdits.current > 0 ||
            busy.current ||
            Boolean(processing),
          inPreview: Boolean(previewId),
          showingCandidatePreview: slideCandidateState.showMainCanvasCandidatePreview,
          hasOpenMenu: Boolean(menuOpen || canvasMenu || slideMenu),
          overviewOpen,
          gridColumns: focusSurface === 'overview' ? overviewColumns : 1,
        },
      );

      if (resolution.preventDefault) event.preventDefault();
      if (resolution.stopPropagation) event.stopPropagation();
      const command = resolution.command;
      if (!command || command.type === 'noop') return;

      switch (command.type) {
        case 'save':
          perform('save');
          return;
        case 'finishTextEdit':
          void finishText(command.save);
          return;
        case 'undo':
          perform(command.redo ? 'redo' : 'undo');
          return;
        case 'presentCurrent':
          if (deck && slide) perform('presentCurrent');
          return;
        case 'exitPresentation':
          setPresenting(false);
          return;
        case 'selectAllSlides':
          setSelectedId(null);
          setSlideSelection({
            scope: slideSelectionScope,
            ids: [...viewSlideIds],
            anchorId: slideSelectionAnchorId,
          });
          markManualExitFollow();
          return;
        case 'collapseSlideSelection':
          collapseMultiSlideSelection();
          return;
        case 'closeOverview':
          setOverviewOpen(false);
          requestAnimationFrame(() => {
            area.current?.focus({ preventScroll: true });
          });
          return;
        case 'extendSlideSelection':
          void finishText(true);
          setSelectedId(null);
          markManualExitFollow();
          handleSlideSelect(command.slideId, { toggle: false, range: true });
          if (command.focusThumbnail) {
            setThumbnailFocusRequest(prev => ({
              slideId: command.slideId,
              nonce: (prev?.nonce ?? 0) + 1,
              surface: focusSurface,
            }));
          }
          return;
        case 'selectSlide':
          if (presenting) {
            selectSingleSlide(command.slideId);
            return;
          }
          void finishText(true);
          selectSingleSlide(command.slideId);
          if (command.slideId !== slide?.id) {
            setSelectedId(null);
            markManualExitFollow();
          }
          if (command.focusThumbnail) {
            setThumbnailFocusRequest(prev => ({
              slideId: command.slideId,
              nonce: (prev?.nonce ?? 0) + 1,
              surface: focusSurface,
            }));
          }
          return;
        case 'insertBlankSlide':
          void finishText(true).then(saved => {
            if (saved) void addSlide(false, 'blank', command.focusThumbnail, focusSurface);
          });
          return;
        case 'duplicateSlide':
          void finishText(true).then(saved => {
            if (saved) void addSlide(true, 'blank', command.focusThumbnail, focusSurface);
          });
          return;
        case 'deleteSlide':
          void finishText(true).then(saved => {
            if (saved) {
              void deleteCurrentSlide(command.focusThumbnail, [command.slideId], focusSurface);
            }
          });
          return;
        case 'deleteSlides':
          void finishText(true).then(saved => {
            if (saved) {
              void deleteCurrentSlide(command.focusThumbnail, command.slideIds, focusSurface);
            }
          });
          return;
        case 'blockedSlideDelete':
          if (command.reason === 'last_slide') {
            notify('文稿至少需要保留一页幻灯片');
          } else if (command.reason === 'locked_elements') {
            notify(
              selectedSlideIds.length > 1
                ? '所选页面中包含已锁定对象，请先解锁后再删除'
                : '当前页包含已锁定对象，请先解锁后再删除',
            );
          } else if (command.reason === 'focus_mismatch') {
            notify('当前焦点与选中页面不一致，请先按空格选中该页再删除');
          }
          return;
        case 'reorderSlide':
          void finishText(true).then(saved => {
            if (saved) {
              void reorder(
                command.direction,
                command.focusThumbnail,
                command.slideId,
                focusSurface,
              );
            }
          });
          return;
        case 'selectAllObjects':
          perform('selectAll');
          return;
        case 'groupObjects':
          perform(command.ungroup ? 'ungroup' : 'group');
          return;
        case 'duplicateObjects':
          if (!activeEdits.current && !busy.current && !processing) {
            perform('duplicateObject');
          }
          return;
        case 'deleteObjects':
          if (!activeEdits.current && !busy.current && !processing) {
            perform('deleteObject');
          }
          return;
        case 'nudgeObjects':
          nudgeSelection(command.dx, command.dy);
          return;
        case 'startTextEdit':
          if (element) editText(element);
          return;
        case 'cycleCanvasObject':
          selectObjects(command.objectIds);
          return;
        case 'returnFormal':
          canvasCycleArmedRef.current = false;
          returnToFormalCleanly();
          setMenuOpen(false);
          setCanvasMenu(null);
          setSlideMenu(null);
          return;
        case 'clearCanvasSelection':
          canvasCycleArmedRef.current = false;
          setSelectedId(null);
          setMenuOpen(false);
          setCanvasMenu(null);
          setSlideMenu(null);
          return;
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  function locateMatch(target: string, ids: string[]) {
    if (!deck?.slides.some(page => page.id === target)) return;
    markManualExitFollow();
    setOverviewOpen(false);
    selectSingleSlide(target);
    setSelectedIds(ids);
    setCompactPane(null);
  }
  const scale = canvasWidth / 1280;
  return <div className="app-shell workspace-v11" onPointerDownCapture={event => {
    const el = event.target instanceof HTMLElement ? event.target : null;
    if (!el) return;
    if (el.closest('.slide-thumbnail[data-slide-id],.slide-overview-grid')) {
      lastPointerZone.current = 'thumbnails';
      canvasCycleArmedRef.current = false;
    } else if (
      el.closest('.canvas-scroll-area') &&
      !el.closest('.notes-panel,button,input,textarea,select,a,[role="button"]')
    ) {
      lastPointerZone.current = 'canvas';
      canvasCycleArmedRef.current = true;
    } else if (!el.closest('dialog,[role="dialog"]')) {
      lastPointerZone.current = 'other';
      canvasCycleArmedRef.current = false;
    }
  }} onDragOver={event=>{if(event.dataTransfer.types.includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=canCreateDocument?'copy':'none'}}} onDrop={event=>{if(!event.dataTransfer.files.length)return;event.preventDefault();const files=Array.from(event.dataTransfer.files);if(files.length!==1||!/\.pptx$/i.test(files[0].name)){notify('请拖入一份 PPTX 文件');return}importPresentation(files[0])}}>
    <header className="app-header">
      <button className="brand" aria-label="SuSlide 工作区" title="SuSlide · 速 Slide · 智能演示" onClick={() => setMenuOpen(!menuOpen)}><span className="brand-mark"><img src="/suslide.svg" alt="" width="25" height="25" /></span><strong>SuSlide</strong><ChevronDown size={13} /></button>
      <div className="header-divider" />
      <select className="workspace-selector" aria-label="工作空间" value={workspace.workspaceId} onChange={e => { void finishText(true); void workspace.selectWorkspace(e.target.value); }}>{session.workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
      <div className="quick-access"><IconButton label="保存文稿" disabled={loading} onClick={() => perform('save')}><CloudCheck size={15} /></IconButton><IconButton label="撤销" disabled={(!textEdit && !workspace.undoTarget) || readOnly || Boolean(processing)} onClick={() => perform('undo')}><Undo2 size={15} /></IconButton><IconButton label="重做" disabled={(!textEdit && !workspace.redoTarget) || readOnly || Boolean(processing)} onClick={() => perform('redo')}><Redo2 size={15} /></IconButton></div>
      <div className="header-divider" />
      <div className="document-title" onFocusCapture={() => setFollow(false)}><FileText size={16} />{deck ? <CommitField label="文稿名称" className="title-input" value={deck.title} deck={deck} disabled={readOnly} drafts={workspace.drafts} draftTarget="deck:title" hasPending={currentPending.some(p => p.batch.ops.some(op => op.type === 'renameDeck'))} onStorageFull={workspace.notifyStorageFull} buildOperations={title => title.length >= 1 && title.length <= 150 ? [{ type: 'renameDeck', title }] : null} onCommit={(title, base, key) => { void edit([{ type: 'renameDeck', title }], base, key); }} /> : <span>{loading ? '正在打开文稿…' : '创建一份演示文稿'}</span>}</div>
      <button className={`save-state ${currentPending.length || workspace.hasActiveDraft || processing === 'undo' ? 'unsaved' : ''}`} onClick={() => setPendingOpen(!pendingOpen)}><CloudCheck size={15} /><span>{currentPending.some(p => p.status === 'conflict') ? '有修改待处理' : processing === 'undo' || currentPending.some(p => p.status === 'sending') ? '保存中…' : workspace.hasActiveDraft ? '编辑中' : currentPending.length ? '待重新保存' : '已保存'}</span></button>
      <div className="header-spacer" />
      <button className={`agent-toggle ${tab === 'agent' && showRight ? 'active' : ''}`} aria-label="Agent 工作区" onClick={openConversationPane}><Sparkles size={15} /><span>Agent 工作区</span>{pendingCount > 0 && <b>{pendingCount}</b>}</button>
      <button className="header-button" disabled={!deck || loading || !workspace.access?.canEdit || Boolean(proposal)} onClick={()=>perform('openShare')}><Link size={15}/>分享</button>
      <button className="header-button" disabled={!deck || loading} onClick={() => perform('presentCurrent')}><Presentation size={15} /> 演示</button>
      <button className="primary-button" disabled={!deck || loading || Boolean(processing) || Boolean(proposal)} onClick={() => perform('export')}>{processing === 'export' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />} 导出 PPTX</button>
      <button className="header-button" aria-label="协作与权限" title={workspace.presence.map(p=>p.name).join('、')} onClick={() => { setCollaborationStart('workspace'); setCollaborationOpen(true); }}>协作{workspace.presence.length ? ` · ${workspace.presence.length}人` : ''}</button>
      <button className="user-avatar" aria-label="账户与工作空间" title={session.user.name} onClick={() => { setCollaborationStart('account'); setCollaborationOpen(true); }}>{session.user.name.slice(0,1)}</button>
    </header>
    {menuOpen && <div className="workspace-menu"><div className="menu-heading">本地工作区</div>{workspace.deckList.filter(item => item.workspace_id === workspace.workspaceId).map(item => <button key={item.id} onClick={() => { void finishText(true); void workspace.loadDeck(item.id); setMenuOpen(false); }}><FileText size={14} /><span>{item.title}</span>{item.id === deck?.id && <Check size={14} />}</button>)}<button className="new-document" disabled={!canCreateDocument} onClick={() => { void finishText(true); void workspace.create(); setMenuOpen(false); }}><Plus size={15} /> 新建演示文稿</button><button className="new-document" disabled={!canCreateDocument||Boolean(importJob)} onClick={()=>{setMenuOpen(false);pptxInput.current?.click()}}><FileText size={15}/> 导入 PPTX…</button>{deck?.pptxSource&&<button onClick={()=>void showImportReport()}><FileText size={15}/> 查看 PPTX 导入说明</button>}</div>}
    {deck && slide && <Ribbon brush={formatBrush} batchStyle={batchStyle} canCreateDocument={canCreateDocument} deck={deck} slide={slide} element={textEdit && element ? { ...element, style: { ...element.style, ...textSelectionStyle } } : element} selectedCount={units.length} selectedLabel={singleGroup?.name} canUngroup={selectedGroups.length > 0} locked={selectionLocked} hidden={selectionHidden} readOnly={readOnly} editingText={Boolean(textEdit)}
      alignmentTarget={units.length > 1 ? alignmentTarget : 'slide'} onAlignmentTarget={setAlignmentTarget}
      canPaste={Boolean(navigator.clipboard?.read)} processing={Boolean(processing)} canShare={Boolean(workspace.access?.canEdit)}
      onAction={perform} onStyle={changeStyle} onGeometry={changeGeometry} onNewSlide={layout => perform('addSlide', layout)}
      onPalette={applyPalette} onBackground={changePageBackground}
      zoom={zoom} fitPercent={Math.round(fitWidth / 1280 * 100)} onZoom={setZoom} view={compact ? { ...view, thumbnails: showLeft, inspector: showRight } : view}
      onView={(name, value) => { if (name === 'thumbnails' || name === 'inspector') setPane(name === 'thumbnails' ? 'left' : 'right', value); else setView(current => ({ ...current, [name]: value })); if (name === 'inspector' && !value) markManualExitFollow(); }}
      pendingCount={pendingCount} follow={follow} onFollow={val => { if (!val) markManualExitFollow(); else { const activeTurn = findActiveTurn(hubThreads.find(t => t.id === activeThreadId)); userExitedFollowRef.current = null; latestFollowed.current = null; setFollowTaskId(activeTurn?.id ?? null); setFollowAgentId(activeTurn?.agentId ?? null); setFollow(true); } }} inPreview={Boolean(proposal)}
      canEdit={Boolean(workspace.access?.canEdit)} workers={hubWorkers} selectedPages={selectedSlideIds.length} canDeletePages={canDeleteSelectedSlides} overview={overviewOpen} />}
    <input ref={imageInput} type="file" accept="image/png,image/jpeg" hidden onChange={event => { void uploadImage(event.target.files?.[0]); }} />
    <input ref={pptxInput} type="file" accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation" aria-label="选择 PPTX 文件" hidden onChange={event=>{importPresentation(event.target.files?.[0]);event.target.value=''}}/>
    {compact && (
      <nav className="compact-workspace-nav" aria-label="工作面板">
        <button aria-pressed={showLeft && leftTab === 'slides'} onClick={() => { setLeftTab('slides'); setPane('left', true); }}>幻灯片</button>
        <button aria-pressed={showLeft && leftTab === 'tasks'} onClick={openTaskListPane}>任务</button>
        <button aria-pressed={!compactPane} onClick={() => setCompactPane(null)}>画布</button>
        <button aria-pressed={showRight} onClick={() => setPane('right', true)}> {tab === 'comments' ? '评论' : tab === 'properties' ? '属性' : 'Agent'} </button>
      </nav>
    )}
    <main className={`editor-body ${!view.thumbnails ? 'left-is-collapsed' : ''} ${!view.inspector ? 'right-is-collapsed' : ''}`}>
      <aside
        className={`slides-sidebar workspace-left-pane ${!showLeft ? 'is-collapsed' : ''}`}
        data-testid="workspace-left-pane"
        style={
          {
            '--left-pane-width': `${effectiveWidths.leftWidth}px`,
            '--left-thumb-scale': String(thumbMetrics.scale),
            '--left-thumb-w': `${thumbMetrics.paperWidth}px`,
            '--left-thumb-h': `${thumbMetrics.paperHeight}px`,
          } as CSSProperties
        }
      >
        <div className="left-pane-header">
          <div className="left-pane-tabs" role="tablist" aria-label="左栏视图切换">
            <button
              type="button"
              role="tab"
              data-testid="left-tab-slides"
              aria-selected={leftTab === 'slides'}
              className={leftTab === 'slides' ? 'selected' : ''}
              onClick={() => setLeftTab('slides')}
            >
              <span>幻灯片</span>
              <span className="left-pane-badge">{viewDeck?.slides.length ?? 0}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="left-tab-tasks"
              aria-selected={leftTab === 'tasks'}
              className={leftTab === 'tasks' ? 'selected' : ''}
              onClick={() => setLeftTab('tasks')}
            >
              <span>任务</span>
              {visibleThreadsCount > 0 && (
                <span className={`left-pane-badge ${runningThreadsCount > 0 ? 'is-active' : ''}`}>
                  {visibleThreadsCount}
                </span>
              )}
            </button>
          </div>
          <button
            type="button"
            className="pane-collapse-btn"
            data-testid="collapse-left-pane"
            aria-label="折叠左栏"
            title="折叠左栏"
            onClick={() => setPane('left', false)}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
        <div className={`left-slides-pane ${leftTab !== 'slides' ? 'is-hidden' : ''}`}>
          {selectedSlideIds.length > 1 && (
            <div className="slide-selection-summary-bar" data-testid="sidebar-selection-summary">
              <span>已选 {selectedSlideIds.length} 页</span>
              <button type="button" disabled={readOnly} onClick={() => perform('askPages')}
                data-testid="send-pages-to-agent" title="将选中页面交给 Agent">交给 Agent</button>
              <button type="button" onClick={collapseMultiSlideSelection} title="恢复单页选择 (Esc)" aria-label="取消多选">
                <X size={13} />
              </button>
            </div>
          )}
          <SlideThumbnailList
            key={viewDeck?.id}
            deck={viewDeck}
            selectedId={slide?.id}
            selectedSlideIds={selectedSlideIds}
            allSelected={allSlidesSelected}
            readOnly={readOnly}
            variant={proposal ? `${proposal.id}:${proposal.version}:${detail?.baseRevision ?? deck?.revision ?? 0}` : 'formal'}
            activeIds={agentActiveSlideIds}
            comments={workspace.commentSummary.pages}
            focusRequest={thumbnailFocusRequest}
            onDragPrepare={id => {
              void finishText(true);
              setSelectedId(null);
              markManualExitFollow();
              return prepareSlideContextOrDrag(id);
            }}
            onReorderDrop={(draggedIds, beforeSlideId, fallbackIndex) => {
              void handleDragReorderDrop(draggedIds, beforeSlideId, fallbackIndex, 'sidebar');
            }}
            onMenu={(id, point) => {
              if (!viewDeck) return;
              void finishText(true);
              setCanvasMenu(null);
              setSelectedId(null);
              markManualExitFollow();
              prepareSlideContextOrDrag(id);
              setSlideMenu({ ...point, slideId: id, deckId: viewDeck.id, surface: 'sidebar' });
            }}
            onSelect={(id, modifiers) => {
              void finishText(true);
              handleSlideSelect(id, modifiers);
              setSelectedId(null);
              setCompactPane(null);
              markManualExitFollow();
            }}
            onPresent={id => {
              selectSingleSlide(id);
              setPresenting(true);
            }}
          />
          <div className="slide-sidebar-actions">
            <IconButton label={selectedSlideIds.length > 1 ? '上移所选页' : '上移页面'} disabled={readOnly || !canMoveSlidesUp} onClick={() => { void reorder(-1, undefined, undefined, 'sidebar'); }}><ArrowUp size={15} /></IconButton>
            <IconButton label={selectedSlideIds.length > 1 ? '下移所选页' : '下移页面'} disabled={readOnly || !canMoveSlidesDown} onClick={() => { void reorder(1, undefined, undefined, 'sidebar'); }}><ArrowDown size={15} /></IconButton>
            <IconButton label={selectedSlideIds.length > 1 ? '复制所选页' : '复制页面'} disabled={readOnly || (viewDeck?.slides.length ?? 0) + selectedSlideIds.length > 100} onClick={() => perform('duplicateSlide')}><Copy size={14} /></IconButton>
            <IconButton label={selectedSlideIds.length > 1 ? '删除所选页' : '删除页面'} disabled={readOnly || !canDeleteSelectedSlides} onClick={() => perform('deleteSlide')}><Trash2 size={14} /></IconButton>
          </div>
          <button className="add-page" disabled={readOnly || (viewDeck?.slides.length ?? 0) >= 100} onClick={() => perform('addSlide')}><Plus size={15} /> 添加页面</button>
        </div>
        <div className={`left-tasks-pane ${leftTab !== 'tasks' ? 'is-hidden' : ''}`}>
          <div
            ref={setTaskListHost}
            className="workspace-task-list-host"
            data-testid="workspace-task-list-host"
          />
        </div>
      </aside>
      {view.thumbnails && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左栏宽度"
          data-testid="left-pane-resizer"
          tabIndex={0}
          aria-valuemin={LEFT_PANE_MIN}
          aria-valuemax={LEFT_PANE_MAX}
          aria-valuenow={effectiveWidths.leftWidth}
          title="拖动调整左栏宽度，方向键微调，双击恢复默认宽度"
          className={`workspace-splitter ${draggingSide === 'left' ? 'is-dragging' : ''}`}
          onPointerDown={e => startPanePointerResize('left', e)}
          onDoubleClick={() => setLeftWidth(defaultLeftPaneWidth(viewportWidth))}
          onKeyDown={e => {
            const next = applyKeyboardPaneResize(
              'left',
              e.key,
              e.shiftKey,
              effectiveWidths.leftWidth,
              viewportWidth,
            );
            if (next !== null) {
              e.preventDefault();
              e.stopPropagation();
              setLeftWidth(next);
            }
          }}
        />
      )}
      <div className="canvas-workspace" ref={area} tabIndex={0} aria-label="幻灯片编辑区" onBlur={event => {
        if (!(event.relatedTarget instanceof Node) || !area.current?.contains(event.relatedTarget)) {
          canvasCycleArmedRef.current = false;
        }
      }}>
        <div className="canvas-context canvas-top-bar" data-testid="canvas-top-bar">
          <div className="canvas-top-primary">
            {!compact && !view.thumbnails && (
              <button
                type="button"
                className="workspace-pane-restore-btn"
                data-testid="restore-left-pane"
                aria-label="展开左栏"
                title="展开左栏（幻灯片与任务）"
                onClick={() => setView(v => ({ ...v, thumbnails: true }))}
              >
                <PanelLeftOpen size={14} />
                <span>{leftTab === 'tasks' ? '任务 / 幻灯片' : '幻灯片 / 任务'}</span>
                {runningThreadsCount > 0 && (
                  <span className="workspace-pane-restore-badge">{runningThreadsCount}</span>
                )}
              </button>
            )}
            <span className={`canvas-mode ${previewId || (pendingProposal && !isFormalDismissed) ? 'draft' : ''}`}>
              <i aria-hidden="true" />
              {previewId ? (
                <>
                  <Sparkles size={13} />{' '}
                  {proposal?.status === 'building'
                    ? `实时草稿 · 正在生成${workspace.proposalDetailUpdating ? '（同步新帧中）' : ''}`
                    : proposal?.status === 'stopped'
                      ? 'Agent 草稿 · 已停止'
                      : 'Agent 草稿预览'}
                </>
              ) : pendingProposal && !isFormalDismissed ? (
                <>
                  <Sparkles size={13} />{' '}
                  {pendingProposal.status === 'building' ? '创作进行中' : '存在待审草稿'}
                </>
              ) : (
                '正式文稿'
              )}
            </span>
            {pendingProposal && !isFormalDismissed && (
              <span className="live-draft-indicator" data-testid="top-unified-progress" role="status">
                {unifiedProgress.headline}
              </span>
            )}
            {pendingProposal && !isFormalDismissed && unifiedProgress.detailLabel && (
              <span
                className="top-block-intent"
                data-testid="top-active-block-intent"
                title={unifiedProgress.detailLabel}
              >
                {unifiedProgress.detailLabel}
              </span>
            )}
            {proposal && exactDetail && isProposalNeedsReview(exactDetail, deck?.revision) && (
              <span className="live-draft-indicator" role="status">
                已基于正式稿 v{exactDetail.baseRevision ?? deck?.revision} 重放
                {exactDetail.overlaps?.length ? ` · ${exactDetail.overlaps.length} 处新文字重叠` : ' · 请人工复核后应用'}
              </span>
            )}
            {pasting && (
              <span role="status">
                <LoaderCircle size={13} className="spin" />
                正在粘贴…
              </span>
            )}
          </div>

          <div className="canvas-top-controls">
            {pendingProposal && !isFormalDismissed && (
              <div className="review-mode-switcher" data-testid="review-mode-switcher" role="group" aria-label="草稿画布预览模式">
                {(['clean', 'follow', 'detailed'] as const).map(m => (
                  <button
                    key={m}
                    type="button"
                    data-testid={`review-mode-${m}`}
                    aria-pressed={reviewMode === m}
                    className={reviewMode === m ? 'active' : ''}
                    onClick={() => {
                      setReviewMode(m);
                      if (m !== 'detailed' && proposal) setSelectedIds([]);
                    }}
                  >
                    {reviewModeLabels[m]}
                  </button>
                ))}
              </div>
            )}
            {pendingProposal &&
              !isFormalDismissed &&
              !slideCandidateState.showMainCanvasCandidatePreview &&
              slideCandidateState.readyCandidates.length > 0 &&
              slide && (
                <button
                  type="button"
                  data-testid="reopen-candidates-btn"
                  onClick={() => {
                    setBypassVariantDraftKey(null);
                    handleSelectVariantForSlide(
                      slide.id,
                      slideCandidateState.readyCandidates[0].variantId,
                    );
                  }}
                >
                  候选方案 ({slideCandidateState.readyCandidates.length})
                </button>
              )}
            {pendingProposal && !isFormalDismissed && pendingProposal.status === 'building' && (
              <button
                type="button"
                className="top-stop-btn"
                disabled={
                  !workspace.access?.canEdit ||
                  !(workspace.access.canManage || pendingProposal.stream?.ownerId === session.user.id)
                }
                onClick={() => {
                  void workspace.stopDraft(pendingProposal);
                }}
              >
                <X size={12} /> 停止生成
              </button>
            )}
            {pendingProposal &&
              !isFormalDismissed &&
              currentApprovalGate?.needsExplicitReviewConfirm &&
              previewId === pendingProposal.id && (
                <label className="top-review-confirm-label" data-testid="top-review-confirm-checkbox">
                  <input
                    type="checkbox"
                    checked={confirmedReviewKey === currentApprovalGate.reviewConfirmKey}
                    onChange={e =>
                      setConfirmedReviewKey(
                        e.target.checked ? currentApprovalGate.reviewConfirmKey : null,
                      )
                    }
                  />
                  <span>确认已复核</span>
                </label>
              )}
            {pendingProposal &&
              !isFormalDismissed &&
              (pendingProposal.status === 'pending' || pendingProposal.status === 'stopped') &&
              pendingProposal.operationCount > 0 && (
                <button
                  type="button"
                  className="top-apply-btn"
                  disabled={!currentApprovalGate?.canApprove}
                  title={currentApprovalGate?.reason}
                  onClick={() => {
                    void decide(pendingProposal, 'apply');
                  }}
                >
                  <Check size={12} /> {pendingProposal.status === 'stopped' ? '采纳已完成部分' : '采纳修改'}
                </button>
              )}
            {!previewId && pendingProposal && (
              <button
                type="button"
                data-testid="open-draft-preview-btn"
                onClick={() => showProposal(pendingProposal.id)}
              >
                查看草稿
              </button>
            )}
            {(previewId || (pendingProposal && !isFormalDismissed)) && (
              <button
                type="button"
                data-testid="return-formal-btn"
                onClick={returnToFormalCleanly}
              >
                返回正式稿 <ArrowLeft size={12} />
              </button>
            )}
            {!compact && (
              <button type="button" className="workspace-pane-restore-btn" onClick={toggleCanvasFocus}
                data-testid="focus-canvas" aria-pressed={focusedCanvas}
                aria-label={focusedCanvas ? '退出专注画布' : '专注画布'}
                title={focusedCanvas ? '恢复之前的侧栏' : '专注画布，收起两侧面板'}>
                {focusedCanvas ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            )}
            {!compact && !view.inspector && (
              <button
                type="button"
                className="workspace-pane-restore-btn"
                data-testid="restore-right-pane"
                aria-label="展开右栏"
                title="展开右栏（Agent 对话与属性）"
                onClick={() => setView(v => ({ ...v, inspector: true }))}
              >
                <PanelRightOpen size={14} />
                <span>
                  {tab === 'properties' ? '属性 / Agent' : tab === 'comments' ? '评论 / Agent' : 'Agent 对话'}
                </span>
                {pendingCount > 0 && (
                  <span className="workspace-pane-restore-badge">{pendingCount}</span>
                )}
              </button>
            )}
          </div>
        </div>
        {overviewOpen && viewDeck && !loading && !openingPreview ? (
          <SlideOverview
            deck={viewDeck}
            selectedId={slide?.id}
            selectedSlideIds={selectedSlideIds}
            readOnly={readOnly}
            canMoveUp={canMoveSlidesUp}
            canMoveDown={canMoveSlidesDown}
            canDeleteSelection={canDeleteSelectedSlides}
            variant={proposal ? `${proposal.id}:${proposal.version}:${detail?.baseRevision ?? deck?.revision ?? 0}` : 'formal'}
            activeIds={agentActiveSlideIds}
            comments={workspace.commentSummary.pages}
            focusRequest={thumbnailFocusRequest}
            onSelect={(id, modifiers) => {
              void finishText(true);
              handleSlideSelect(id, modifiers);
              setSelectedId(null);
              markManualExitFollow();
            }}
            onCollapseSelection={collapseMultiSlideSelection}
            onLocateSlide={id => {
              void finishText(true);
              selectSingleSlide(id);
              setSelectedId(null);
              setOverviewOpen(false);
              markManualExitFollow();
              requestAnimationFrame(() => {
                area.current?.focus({ preventScroll: true });
              });
            }}
            onCloseOverview={() => {
              setOverviewOpen(false);
              requestAnimationFrame(() => {
                area.current?.focus({ preventScroll: true });
              });
            }}
            onAddSlide={() => {
              void addSlide(false, 'blank', undefined, 'overview');
            }}
            onDuplicateSlides={() => {
              void addSlide(true, 'blank', undefined, 'overview');
            }}
            onMoveSlides={dir => {
              void reorder(dir, undefined, undefined, 'overview');
            }}
            onDeleteSlides={() => {
              void deleteCurrentSlide(undefined, undefined, 'overview');
            }}
            onDragPrepare={id => {
              void finishText(true);
              setSelectedId(null);
              markManualExitFollow();
              return prepareSlideContextOrDrag(id);
            }}
            onReorderDrop={(draggedIds, beforeSlideId, fallbackIndex) => {
              void handleDragReorderDrop(draggedIds, beforeSlideId, fallbackIndex, 'overview');
            }}
            onMenu={(id, point) => {
              void finishText(true);
              setCanvasMenu(null);
              setSelectedId(null);
              markManualExitFollow();
              prepareSlideContextOrDrag(id);
              setSlideMenu({ ...point, slideId: id, deckId: viewDeck.id, surface: 'overview' });
            }}
            onGridColumnsChange={setOverviewColumns}
          />
        ) : (
        <div className="canvas-scroll-area"><div className="canvas-stage-area">{loading || openingPreview || !slide ? <div className="loading-state">{(loading || openingPreview && !workspace.proposalError) && <LoaderCircle size={24} className="spin" />}<span>{previewId ? workspace.proposalError || (workspace.proposalStale ? '正式稿已更新，正在刷新合并草稿…' : '正在打开草稿…') : loading ? '正在打开演示…' : '当前工作空间还没有文稿'}</span>{previewId && workspace.proposalError && <button onClick={workspace.retryProposal}>重试加载草稿</button>}{!loading && !previewId && canCreateDocument && <button onClick={() => { void workspace.create(); }}>新建演示文稿</button>}</div> : slideCandidateState.showMainCanvasCandidatePreview && !textEdit ? (
          <CanvasVariantStage
            deckId={deck!.id}
            draftId={pendingProposal!.id}
            width={canvasWidth}
            reviewMode={reviewMode}
            connected={workspace.connected}
            candidateState={slideCandidateState}
            compareOpen={compareVariantsOpen}
            canAdopt={blockPermissions.canMutateBlocks}
            adoptingVariantId={adoptingVariantId}
            imageSlots={variantImageSlots}
            onSlotStatusChange={handleVariantSlotStatusChange}
            onSlotUnmount={handleVariantSlotUnmount}
            onToggleCompare={setCompareVariantsOpen}
            onStepCandidate={handleStepCandidateOnCanvas}
            onSelectCandidate={variantId => handleSelectVariantForSlide(slide.id, variantId)}
            onAdoptCandidate={cand => { void handleAdoptCandidate(cand); }}
            onExitCandidatePreview={() => {
              markManualExitFollow();
              setCompareVariantsOpen(false);
              setManualVariantBySlide(prev => {
                const next = { ...prev };
                delete next[slide.id];
                return next;
              });
              if (pendingProposal) {
                setBypassVariantDraftKey(`${pendingProposal.id}:${slide.id}`);
              }
            }}
          />
        ) : <div className={`slide-paper ${proposal && reviewMode !== 'clean' ? 'draft-paper' : ''}`} style={{ width: canvasWidth, height: canvasWidth * 9 / 16 }}>
          {view.rulers && reviewMode !== 'clean' && <><div className="canvas-ruler horizontal" aria-label="水平像素标尺">{Array.from({ length: 13 }, (_, index) => <span key={index} style={{ left: index * 100 * scale }}>{index * 100}</span>)}<b>px</b></div><div className="canvas-ruler vertical" aria-label="垂直像素标尺">{Array.from({ length: 8 }, (_, index) => <span key={index} style={{ top: index * 100 * scale }}>{index * 100}</span>)}</div></>}
          <SlideCanvas deck={viewDeck ?? undefined} slide={slide} width={canvasWidth} selectedIds={canvasSelectedIds} agentTargetIds={agentTargets} agentCellId={reviewMode === 'detailed' ? targetDetail?.cellId : undefined} ghostElements={ghostElements} readOnly={readOnly} editingTextId={textEdit?.element.id} showGrid={Boolean(canvasOverlay?.showGuidesAndGrid ?? true) && view.grid} showGuides={Boolean(canvasOverlay?.showGuidesAndGrid ?? true) && view.guides} snap={view.snap}
            onPaintFormat={formatBrush.active ? formatBrush.apply : undefined} onSelect={selectObjects} onEditText={editText} onEditImage={editImage} onEditTable={editTable} onEditChart={editChart}
            onConnector={(objectId, connector) => { if (slide) void edit([{ type: 'setConnector', slideId: slide.id, objectId, connector }], dragBase.current ?? undefined); }}
            onGeometryStart={() => { if (deckRef.current) dragBase.current = structuredClone(deckRef.current); }}
            onGeometry={changes => { commitGeometries(changes, dragBase.current); dragBase.current = undefined; }}
            onContextMenu={(point, ids) => {
              if (ids.length || !viewDeck) setCanvasMenu(point);
              else setSlideMenu({ ...point, slideId: slide.id, deckId: viewDeck.id, fromCanvas: true });
            }} />
          {pendingProposal && !isFormalDismissed && (
            <GhostOverlay
              scale={scale}
              slide={slide}
              proposal={pendingProposal}
              inPreview={Boolean(proposal)}
              diffObjects={activeProposalDiff?.objects ?? []}
              draftSlide={activeProposalDiff?.draftPage}
              processing={processing === pendingProposal.id}
              canApply={Boolean(currentApprovalGate?.canApprove)}
              applyDisabledReason={currentApprovalGate?.reason}
              canStop={Boolean(workspace.access?.canEdit && (workspace.access.canManage || pendingProposal.stream?.ownerId === session.user.id))}
              mode={reviewMode}
              blocks={activeDraftBlocks}
              workflow={activeDraftWorkflow}
              selectedVariantId={currentManualVariant}
              onStop={() => { void workspace.stopDraft(pendingProposal); }}
              activeObjectIds={pendingProposal.stream?.lastDetails.flatMap(d=>d.objectIds??(d.objectId?[d.objectId]:[]))}
              onApply={() => { void decide(pendingProposal, 'apply'); }}
              onReject={() => { void decide(pendingProposal, 'reject'); }}
              onTogglePreview={() => {
                if (proposal) {
                  returnToFormalCleanly();
                } else {
                  if(pendingProposal.status==='building'){userExitedFollowRef.current=null;setFollowTaskId(pendingProposal.stream?.taskId??null);setFollowAgentId(pendingProposal.actor.id);setFollow(true)}
                  showProposal(pendingProposal.id);
                }
              }}
            />
          )}
          {textEdit && <TextEditor ref={textEditor} key={textEdit.element.id} element={textEdit.element} scale={scale}
            onFinish={save => { void finishText(save); }} onChangeDraft={(paragraphs, changed) => persistCanvasDraft(textEdit, paragraphs, changed)}
            onSelectionStyle={style => setTextSelectionStyle(previous => JSON.stringify(previous) === JSON.stringify(style) ? previous : style)} />}
          {deck && slide && (
            <SelectionFloatingBar
              deck={deck}
              slide={slide}
              userId={session.user.id}
              selectedIds={selection.map(item => item.id)}
              rawSelectedIds={selectedIds}
              canvasWidth={canvasWidth}
              readOnly={readOnly}
              inPreview={Boolean(previewId || proposal)}
              showingCandidateStage={slideCandidateState.showMainCanvasCandidatePreview}
              editingText={Boolean(textEdit)}
              presenting={presenting || Boolean(presenter)}
              canRun={Boolean(workspace.access?.canEdit) && !readOnly && !previewId && !proposal && !slideCandidateState.showMainCanvasCandidatePreview && !loading && !processing}
              targetThreadId={emptyActiveThread?.id ?? null}
              targetWorkerId={emptyActiveThreadWorkerId}
              onTaskCreated={handleTaskCreated}
              refreshTasks={workspace.refreshTasks}
              onOpenInTaskPanel={req => {
                markManualExitFollow();
                setExternalScopeRequest({ nonce: Date.now(), ...req });
                openConversationPane();
              }}
              onOpenSemanticPanel={() => {
                openPanel('agent');
                setOpenSemanticSignal(n => n + 1);
              }}
              onRestoreCanvasFocus={() => {
                area.current?.focus({ preventScroll: true });
              }}
              notify={notify}
            />
          )}
        </div>}
        <div className="canvas-caption">{proposal ? '草稿修改尚未应用到正式文稿' : singleGroup ? `${singleGroup.name} · ${selection.length} 个对象 · Ctrl＋Shift＋G 取消组合` : selection.length > 1 ? `已选择 ${selection.length} 个对象 · 拖动整体移动 · 方向键微调` : 'Shift 多选 · 空白处拖动框选 · Alt 拖动暂不吸附'}</div></div></div>
        )}
        {!overviewOpen && view.notes && deck && slide && <NotesPanel key={`${session.user.id}:${deck.id}`} deck={deck} slideId={slide.id} userId={session.user.id} readOnly={readOnly} preview={proposal ? sourceSlide : undefined} onSave={async (id,notes,version,key) => Boolean(await edit([{type:'setNotes',slideId:id,notes}],{...deck,slides:deck.slides.map(s => s.id===id ? {...s,fieldVersions:{...s.fieldVersions,notes:version}} : s)},key))} onDiscard={workspace.discardPending} onClose={() => setView(v => ({...v,notes:false}))} notify={notify}/>}
      </div>
      {view.inspector && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右栏宽度"
          data-testid="right-pane-resizer"
          tabIndex={0}
          aria-valuemin={RIGHT_PANE_MIN}
          aria-valuemax={RIGHT_PANE_MAX}
          aria-valuenow={effectiveWidths.rightWidth}
          title="拖动调整右栏宽度，方向键微调，双击恢复默认宽度"
          className={`workspace-splitter ${draggingSide === 'right' ? 'is-dragging' : ''}`}
          onPointerDown={e => startPanePointerResize('right', e)}
          onDoubleClick={() => setRightWidth(defaultRightPaneWidth(viewportWidth))}
          onKeyDown={e => {
            const next = applyKeyboardPaneResize(
              'right',
              e.key,
              e.shiftKey,
              effectiveWidths.rightWidth,
              viewportWidth,
            );
            if (next !== null) {
              e.preventDefault();
              e.stopPropagation();
              setRightWidth(next);
            }
          }}
        />
      )}
      <aside
        className={`right-sidebar workspace-right-pane ${tab === 'agent' ? 'agent-active' : tab === 'comments' ? 'comments-active' : ''} ${!showRight ? 'is-collapsed' : ''}`}
        data-testid="workspace-right-pane"
        style={{ '--right-pane-width': `${effectiveWidths.rightWidth}px` } as CSSProperties}
      >
        <div className="right-tabs">
          <button className={tab === 'properties' ? 'selected' : ''} onClick={() => setTab('properties')}>属性</button>
          <button className={tab === 'agent' ? 'selected' : ''} onClick={() => setTab('agent')}><Sparkles size={13} /> Agent{pendingCount > 0 && <span>{pendingCount}</span>}</button>
          <button aria-label="评论面板" className={tab === 'comments' ? 'selected' : ''} onClick={openComments}><MessageSquare size={13}/> 评论{workspace.commentSummary.open>0&&<span>{workspace.commentSummary.open}</span>}</button>
          <button
            type="button"
            className="pane-collapse-btn"
            data-testid="collapse-right-pane"
            aria-label="折叠右栏"
            title="折叠右栏"
            onClick={() => {
              setPane('right', false);
              markManualExitFollow();
            }}
          >
            <PanelRightClose size={15} />
          </button>
        </div>
        {tab !== 'agent' && pendingProposal && (
          <div className="sidebar-live-status-bar" data-testid="sidebar-live-status-bar">
            <span>{unifiedProgress.headline}</span>
            <button
              type="button"
              onClick={() => {
                openPanel('agent');
                setOpenBlocksSignal(n => n + 1);
              }}
            >
              查看内容块
            </button>
          </div>
        )}
        <div className="right-panel-content" onFocusCapture={() => { if (tab === 'properties') markManualExitFollow(); }}>
          {deck && slide && (
            <>
              {tab === 'properties' && (
                <div className="right-tab-pane scrollable-pane">
                  <PropertyPanel deck={deck} slide={slide} element={element} selectedIds={selection.map(item => item.id)} readOnly={readOnly} readOnlyLabel={!workspace.access?.canEdit && workspace.access ? `当前为${roleLabels[workspace.access.role]}，可以查看与导出文稿。` : proposal ? '正在查看 Agent 草稿，返回正式稿后可编辑。' : processing === 'undo' ? '正在撤销或重做，完成后即可编辑。' : '正在打开文稿…'}
                    drafts={workspace.drafts} hasPendingOp={match => currentPending.some(p => p.batch.ops.some(match))} onStorageFull={workspace.notifyStorageFull}
                    submit={(ops, base, key) => { void edit(ops, base, key); }} onSelect={chooseObject} onEditText={editText} onEditImage={editImage} onImage={changeImage} onAction={perform} onState={changeObjectState}
                    onScopeToAgentTask={handlePropertyScopeToTask} />
                </div>
              )}
              {tab === 'comments' && (
                <div className="right-tab-pane scrollable-pane">
                  <CommentsPanel key={`${session.user.id}:${deck.id}`} deck={deck} slideId={slide.id} userId={session.user.id} canComment={Boolean(workspace.access?.canComment)} connected={workspace.connected} events={events} onLocate={id=>{markManualExitFollow();setPreviewId(null);setOverviewOpen(false);selectSingleSlide(id);setSelectedIds([]);}} onContext={(versionId,slideId)=>{setCommentContext({versionId,slideId});setVersionsOpen(true)}} refreshSummary={workspace.refreshComments} notify={notify}/>
                </div>
              )}
              <div className={`right-tab-pane agent-pane ${tab !== 'agent' ? 'is-hidden' : ''}`}>
                <AgentPanel
                  key={`agent:${session.user.id}:${deck.id}`}
                  autoApprove={autoApprove}
                  canReview={Boolean(workspace.access?.canEdit)}
                  deck={deck}
                  proposals={proposals}
                  events={events}
                  follow={follow}
                  previewId={previewId}
                  processing={processing}
                  userId={session.user.id}
                  slideId={slide.id}
                  selectedIds={selection.map(e=>e.id)}
                  rawSelectedIds={selectedIds}
                  canRun={Boolean(workspace.access?.canEdit)&&!loading&&!processing}
                  tasks={workspace.tasks}
                  refreshTasks={workspace.refreshTasks}
                  workers={hubWorkers}
                  threads={hubThreads}
                  activeThreadId={activeThreadId}
                  onSelectThread={setActiveThreadId}
                  followTaskId={followTaskId}
                  onFollowTask={handleFollowTask}
                  newTaskSignal={newTaskSignal}
                  activityScrollSignal={activityScrollSignal}
                  openConversationSignal={openConversationSignal}
                  openBlocksSignal={openBlocksSignal}
                  openReviewSignal={openReviewSignal}
                  taskListHost={taskListHost}
                  onOpenTaskList={openTaskListPane}
                  onOpenConversation={openConversationPane}
                  onOpenConnectDialog={() => setConnectDialogOpen(true)}
                  refreshHub={refreshHub}
                  refreshingProposalIds={workspace.refreshingProposalIds}
                  onRefreshProposal={p => { void workspace.refreshProposal(p.id); }}
                  hasMoreProposals={workspace.hasMoreProposals}
                  loadingMoreProposals={workspace.loadingMoreProposals}
                  proposalFeedError={workspace.proposalFeedError}
                  onLoadMoreProposals={() => { void workspace.loadMoreProposals(); }}
                  connected={workspace.connected}
                  workflows={visualWorkflows}
                  onReloadWorkflows={reloadVisualWorkflows}
                  blocksOverrides={blocksOverrides}
                  onBlocksUpdated={handleBlocksUpdated}
                  activeWorkbenchProposal={pendingProposal ?? null}
                  activeWorkbenchBlocks={activeDraftBlocks}
                  candidateState={slideCandidateState}
                  selectedVariantId={currentManualVariant}
                  adoptingVariantId={adoptingVariantId}
                  compareOpen={compareVariantsOpen}
                  imageSlots={variantImageSlots}
                  onSlotStatusChange={handleVariantSlotStatusChange}
                  onSlotUnmount={handleVariantSlotUnmount}
                  exactDetailProposal={exactDetail ?? null}
                  onSelectVariant={handleSelectVariantForSlide}
                  onAdoptCandidate={handleAdoptCandidate}
                  onRefreshLatestDraft={handleRefreshLatestDraft}
                  onLocateInDraft={handleLocateInDraft}
                  onInspectProperties={handleInspectBlockProperties}
                  onScopeToTask={handleScopeBlockToTask}
                  requestedFeedbackBlock={requestedFeedbackBlock}
                  evaluateApprovalGate={evaluateApprovalGateFor}
                  confirmedReviewKey={confirmedReviewKey}
                  onConfirmReviewKey={setConfirmedReviewKey}
                  externalScopeRequest={externalScopeRequest}
                  openSemanticSignal={openSemanticSignal}
                  openCheckSignal={openCheckSignal}
                  openLibrarySignal={openLibrarySignal}
                  onOpenDesignResources={() => perform('openDesignResources')}
                  onInsertAsset={async asset => {
                    if (readOnly || !slide || !deck || deckRef.current?.id !== deck.id || commandContext.current.split(':')[1] !== slide.id) return false;
                    const item = pastedImage(asset, asset.name, 0);
                    const id = await edit([{ type:'addElement', slideId:slide.id, element:item }], deck);
                    if (id && deckRef.current?.id === deck.id && commandContext.current.split(':')[1] === slide.id) setSelectedId(item.id);
                    return Boolean(id);
                  }}
                  onLocate={(id,ids)=>{const context=deck.id;markManualExitFollow();void finishText(true).then(saved=>{if(saved&&deckRef.current?.id===context){setPreviewId(null);setOverviewOpen(false);selectSingleSlide(id);setSelectedIds(ids)}})}}
                  onTaskCreated={handleTaskCreated}
                  onTaskProposal={id => { markManualExitFollow(); setFollowTaskId(null); setFollowAgentId(null); showProposal(id); }}
                  onFollow={value=>{if(!value){markManualExitFollow()}else{const activeTurn=findActiveTurn(hubThreads.find(t=>t.id===activeThreadId));setFormalModePinned(false);formalModePinnedRef.current=false;setDismissedToFormalDraftId(null);userExitedFollowRef.current=null;setFollowTaskId(activeTurn?.id??null);setFollowAgentId(activeTurn?.agentId??null);latestFollowed.current=null;setFollow(true)}}}
                  onPreview={(p,target)=>{if(target){markManualExitFollow()}else if(p.status==='building'){userExitedFollowRef.current=null;setFollow(true)}else{setFollow(false)}setFollowTaskId(p.stream?.taskId??null);setFollowAgentId(p.actor.id);showProposal(p.id,target)}}
                  onDecide={(p, action) => { void decide(p, action); }}
                  onStopDraft={p=>{void workspace.stopDraft(p)}}
                  canManage={Boolean(workspace.access?.canManage)}
                  refresh={() => { void workspace.refresh(); void refreshHub(); }}
                  notify={notify}
                />
              </div>
            </>
          )}
        </div>
      </aside>
    </main>
    <footer className="status-bar">{selectedSlideIds.length > 1 && <span role="status">{allSlidesSelected ? `已选中全部 ${viewDeck?.slides.length} 页` : `已选 ${selectedSlideIds.length} 页`}</span>}<span>第 {slide ? (viewDeck?.slides.findIndex(s => s.id === slide.id) ?? 0) + 1 : 0} 页 / 共 {viewDeck?.slides.length ?? 0} 页</span><span className="footer-divider" /><span>宽屏 16:9</span><button className="status-notes" aria-label="显示演讲者备注" aria-pressed={view.notes} disabled={!deck || overviewOpen} onClick={() => perform('toggleNotes')}><FileText size={12}/>备注</button><button type="button" className={`status-overview-toggle ${overviewOpen ? 'active' : ''}`} data-testid="toggle-slide-overview" aria-label="幻灯片浏览视图" aria-pressed={overviewOpen} disabled={!viewDeck} title={overviewOpen ? '返回单页编辑视图' : '打开幻灯片浏览视图'} onClick={() => { void finishText(true); setSelectedId(null); setOverviewOpen(open => !open); }}><LayoutGrid size={12} /><span>{overviewOpen ? '编辑' : '浏览'}</span></button><div className="header-spacer" /><span className={`sync-status ${workspace.connected ? 'connected' : ''}`}><span />{workspace.connected ? '实时同步已连接' : '正在重新连接'}</span><span className="footer-divider" /><button className="status-version" aria-label="查看版本记录" disabled={loading || Boolean(processing)} onClick={() => perform('versionHistory')}>版本 {deck?.revision ?? '—'}</button><label className="zoom-label"><Maximize2 size={12} /><select aria-label="缩放比例" value={zoom} onChange={event => setZoom(event.target.value === 'fit' ? 'fit' : Number(event.target.value))}><option value="fit">适应窗口 · {Math.round(fitWidth / 1280 * 100)}%</option>{[...new Set([25, 50, 75, 100, 125, 150, 200, ...(typeof zoom === 'number' ? [zoom] : [])])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value}%</option>)}</select></label><ShortcutHelp /></footer>
    {slideMenu && viewDeck && slide && slideMenu.deckId === viewDeck.id && slideMenu.slideId === slide.id && (
      <SlideMenu point={slideMenu} index={viewDeck.slides.findIndex(page => page.id === slide.id)}
        count={viewDeck.slides.length} all={allSlidesSelected && viewDeck.slides.length > 1}
        selectedCount={selectedSlideIds.length}
        canMoveUp={canMoveSlidesUp}
        canMoveDown={canMoveSlidesDown}
        readOnly={readOnly || slideOpBusy.current}
        locked={selectedSlidesLocked}
        canPaste={Boolean(slideClipboard)} onAction={handleSlideMenu}
        onClose={closeSlideMenu}
        canvas={slideMenu.fromCanvas ? {
          onPaste: () => { closeSlideMenu(); perform('paste'); },
          onSelectAll: () => { closeSlideMenu(); perform('selectAll'); },
        } : undefined} />
    )}
    {canvasMenu && <CanvasMenu point={canvasMenu} selectedCount={units.length} canUngroup={selectedGroups.length > 0} locked={selectionLocked} hidden={selectionHidden} readOnly={readOnly} canPaste={Boolean(navigator.clipboard?.read)}
      onAction={action => { setCanvasMenu(null); perform(action); }} onClose={() => { setCanvasMenu(null); area.current?.focus({ preventScroll: true }); }} />}
    {tableEdit && <TableDialog deck={tableEdit.deck} slideId={tableEdit.slideId} element={tableEdit.element} initialCellId={tableEdit.cellId} onClose={() => { setTableEdit(null); area.current?.focus({ preventScroll: true }); }} onApply={async (ops, base) => Boolean(await edit(ops, base))} />}
    {chartEdit && <ChartDialog deck={chartEdit.deck} slideId={chartEdit.slideId} element={chartEdit.element} onClose={() => { setChartEdit(null); area.current?.focus({ preventScroll: true }); }} onApply={async (ops, base) => Boolean(await edit(ops, base))} />}
    {logoBase && <LogoDialog deck={logoBase} expectedUserId={session.user.id} onClose={() => { setLogoBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async logo => Boolean(await edit([{ type: 'setLogo', logo }], logoBase))} />}
    {layoutBase && <LayoutDialog deck={layoutBase.deck} slideId={layoutBase.slideId} slideIds={layoutBase.slideIds} onClose={() => { setLayoutBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async ops => Boolean(await edit(ops, layoutBase.deck))} />}
    {themeBase && <ThemeDialog deck={themeBase} onClose={() => { setThemeBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async theme => Boolean(await edit([{ type: 'setTheme', theme }], themeBase))} />}
    {footerBase && <FooterDialog deck={footerBase} onClose={() => { setFooterBase(null); area.current?.focus({ preventScroll: true }); }} onApply={async footer => Boolean(await edit([{ type: 'setFooter', footer }], footerBase))} />}
    {designResourceOpen && deck && slide && !readOnly && (
      <DesignResourceDialog
        deck={deck}
        slide={slide}
        onClose={() => { setDesignResourceOpen(false); area.current?.focus({ preventScroll: true }); }}
        onInsert={async (payload, meta) => {
          const ok = await pasteObject(payload, structuredClone(deck), slide.id, pasteContext.current, 0);
          if (ok) notify(`已插入「${meta.name}」（可缩放或按 Ctrl+Shift+G 取消组合单独编辑）。`);
          return Boolean(ok);
        }}
      />
    )}
    {versionsOpen && deck && <VersionDialog deck={deck} expectedUserId={session.user.id} canRestore={Boolean(workspace.access?.canEdit)} initialSlideId={commentContext?.slideId??slide?.id} initialVersionId={commentContext?.versionId} pendingCount={currentPending.length} onClose={() => { setVersionsOpen(false); area.current?.focus({ preventScroll: true }); }} onForked={async value => { setVersionsOpen(false); await workspace.openCreatedDeck(value); }} />}
    {collaborationOpen && <CollaborationDialog session={session} initialTab={collaborationStart} workspaceId={workspace.workspaceId} deck={deck} access={workspace.access} presence={workspace.presence} onClose={() => { setCollaborationOpen(false); area.current?.focus({ preventScroll: true }); }} onLogout={onLogout} refreshSession={refreshSession} onWorkspaceCreated={workspace.selectWorkspace} onAccessChanged={async()=>{await workspace.refresh();}} />}
    {imageEdit && <ImageCropDialog key={imageEdit.element.id} deck={imageEdit.base} element={imageEdit.element}
      onClose={() => { setImageEdit(null); area.current?.focus({ preventScroll: true }); }}
      onApply={async options => Boolean(await edit([{ type: 'setImage', slideId: imageEdit.slideId, objectId: imageEdit.element.id, image: options }], imageEdit.base))} />}
    {workspace.message && <div className="toast" role="status"><AlertCircle size={17} /><span>{workspace.message}</span><button aria-label="关闭提示" onClick={() => notify('')}><X size={14} /></button></div>}
    {importJob&&<PptxImportDialog binary={session.capabilities?.binaryPptxImport === true} file={importJob.file} workspaceId={importJob.workspaceId} userId={importJob.userId} onClose={()=>setImportJob(null)} onImported={async result=>{const location=importJob.userId+':'+importJob.workspaceId;setImportJob(null);if(importLocation.current!==location)return;await workspace.openCreatedDeck(result.deck);notify(`已导入 ${result.deck.slides.length} 页${result.previewObjects?`，${result.previewObjects} 个复杂对象保留原生结构并显示预览`:''}${result.placeholderObjects?`；${result.placeholderObjects} 个对象的预览暂不可用`:''}。`);}}/>}
    {deck && !previewId && compatibilityOpen && (
      <CompatibilityDialog key={deck.id} deck={deck} onClose={() => setCompatibilityOpen(false)}
        onLocate={locateMatch} onExport={() => void download('pptx')} />
    )}
    {deck && slide && !previewId && findMode && (
      <FindReplaceDialog key={deck.id} deck={deck} currentSlideId={slide.id} selectedSlideIds={selectedSlideIds}
        readOnly={readOnly} initialMode={findMode} onClose={() => setFindMode(null)} onLocate={locateMatch}
        onApply={async (ops,base) => Boolean(!readOnly && deckRef.current?.id === base.id && await edit(ops,base))} />
    )}
    {importReport&&<div className="image-crop-backdrop"><div role="dialog" aria-modal="true" aria-label="PPTX 导入说明" onKeyDown={e=>pptxDialogKey(e,()=>setImportReport(null))} className="image-crop-dialog pptx-dialog"><h2>PPTX 导入说明</h2><p>{importReport.name}</p><p>默认导出保留未修改的原生内容；不支持保真回写的修改会在导出时说明。</p><p className="muted">网页缺少 Arial 时使用开源 Arimo 兼容字体，原文件的字体名称保留。其他字体替代及复杂排版仍可能影响预览。</p>{importReport.warnings.length?<ul>{[...new Set(importReport.warnings)].map((message,i)=><li key={i}>{message}</li>)}</ul>:<p>本次导入没有需要单独说明的复杂对象。</p>}<div className="dialog-actions"><button autoFocus onClick={()=>setImportReport(null)}>关闭说明</button></div></div></div>}
    {exportChoice&&(()=>{const dialog=exportChoiceDialog(exportChoice);return <div className="image-crop-backdrop"><div role="dialog" aria-modal="true" aria-label="导出兼容性说明" onKeyDown={e=>pptxDialogKey(e,()=>setExportChoice(null))} className="image-crop-dialog pptx-dialog"><h2>{dialog.title}</h2><ul>{[...new Set(exportChoice.issues)].slice(0,12).map((message,i)=><li key={i}>{message}</li>)}</ul><p>{dialog.description}</p><div className="dialog-actions"><button autoFocus onClick={()=>setExportChoice(null)}>返回文稿</button><button className="primary-button" onClick={()=>void download(dialog.nextFormat,dialog.nextMode,exportChoice.deck,dialog.confirmMissingPreview)}>{dialog.confirmLabel}</button></div></div></div>;})()}
    {pendingOpen && <PendingPanel deck={deck} slideId={slide?.id ?? null} currentPending={currentPending} readOnly={readOnly} onClose={() => setPendingOpen(false)} onEdit={edit} onDiscard={workspace.discardPending} onRetry={workspace.retry} onLocate={(targetSlideId, objectIds, options) => { const context = deck?.id; setFollow(false); void finishText(true).then(() => { if (deckRef.current?.id !== context) return; setPreviewId(null); setOverviewOpen(false); if (targetSlideId) selectSingleSlide(targetSlideId); setSelectedIds(objectIds); if (options?.notes) setView(v => ({ ...v, notes: true })); if (options?.title) { const input = document.querySelector<HTMLInputElement>('.title-input'); input?.focus(); input?.select(); } }); }} notify={notify} />}
    {presenting && slide && <div className="presentation-overlay"><div className="presentation-top"><span>{deck?.title}</span><button onClick={() => setPresenting(false)}><X size={18} /> 退出演示</button></div><div className="presentation-slide"><SlideCanvas deck={viewDeck ?? undefined} slide={slide} width={Math.min(innerWidth - 100, (innerHeight - 150) * 16 / 9)} /></div><div className="presentation-controls"><IconButton label="上一页" disabled={viewDeck?.slides[0]?.id === slide.id} onClick={() => { const index = viewDeck!.slides.findIndex(s => s.id === slide.id); if (index > 0) setSlideId(viewDeck!.slides[index - 1].id); }}><ChevronLeft size={20} /></IconButton><span>{viewDeck!.slides.findIndex(s => s.id === slide.id) + 1} / {viewDeck!.slides.length}</span><IconButton label="下一页" disabled={viewDeck?.slides.at(-1)?.id === slide.id} onClick={() => { const index = viewDeck!.slides.findIndex(s => s.id === slide.id); if (viewDeck!.slides[index + 1]) setSlideId(viewDeck!.slides[index + 1].id); }}><ChevronRight size={20} /></IconButton></div></div>}
    {presenter && <PresenterView deck={presenter.deck} initialIndex={presenter.index} onClose={() => {setPresenter(null);area.current?.focus({preventScroll:true});}}/>}
    {shareOpen&&deck&&<ShareDialog deck={deck} userId={session.user.id} canShare={Boolean(workspace.access?.canEdit)} onClose={()=>{setShareOpen(false);area.current?.focus({preventScroll:true})}}/>}
    {connectDialogOpen && deck && (
      <AgentConnectDialog
        deck={deck}
        canEdit={Boolean(workspace.access?.canEdit)}
        workers={hubWorkers}
        hubLoading={hubLoading}
        onRefreshHub={async () => {
          await Promise.all([refreshHub(), workspace.refresh()]);
        }}
        onRenameWorker={handleRenameWorker}
        onDisconnectWorker={handleDisconnectWorker}
        onClose={() => {
          setConnectDialogOpen(false);
          area.current?.focus({ preventScroll: true });
        }}
        notify={notify}
      />
    )}
  </div>;
}
