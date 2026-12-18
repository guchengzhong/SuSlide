import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Eye,
  GitCompareArrows,
  Radio,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { Deck, OperationDetail } from '@suslide/document';
import type { EventRecord, Proposal, ProposalSummary } from '../../api/src/store.ts';
import { timeLabel } from './ui.tsx';
import { TaskPanel, type ExternalTaskScopeRequest } from './TaskPanel.tsx';
import type { HubThread, HubTurn, HubWorker } from './agentHubModel.ts';
import { VisualDesignPanel, type VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import { LearningPanel } from './LearningPanel.tsx';
import { DraftProgress } from './DraftProgress.tsx';
import { QualityPanel } from './QualityPanel.tsx';
import { AssetPanel, type LibraryAttachment, type LibraryAsset } from './AssetPanel.tsx';
import { BlockWorkbenchPanel } from './BlockWorkbenchPanel.tsx';
import { SemanticUnderstandingPanel } from './SemanticUnderstandingPanel.tsx';
import {
  formatProposalProgressEventLabel,
  resolveEffectiveBlocks,
  type BlockState,
  type ProposalApprovalGateResult,
  type ResolvedSlideCandidate,
  type SlideCandidatesState,
  type VariantImageSlotState,
} from './designBlocks.ts';
import type { AgentTask } from '../../api/src/tasks.ts';
import {
  isProposalNeedsReview,
  isProposalPreviewStale,
  proposalEffectiveBaseRevision,
  proposalEffectiveOriginRevision,
} from './proposalState.ts';
import type {
  AgentToolCategory,
  AgentWorkspaceView,
  WorkspaceTaskBridgeProps,
} from './WorkspaceLayout.ts';
import './ProposalReview.css';

const toolLabels: Record<string, string> = {
  presentation_plan: '建议整稿版式框架', slide_create: '创建幻灯片页面', diagram_create: '绘制原生架构流程图',
  chart_create: '创建原生图表', table_create: '创建原生表格', slide_layout: '调整页面版式', slide_repair: '修复版面问题', presentation_review: '审查整稿内容与数据',
  design_plan: '保存整稿视觉设计计划', design_workflow_get: '读取视觉工作流进度', reference_layout_analyze: '提取参考稿版式特征',
  slide_render: '渲染单页真实图像', slide_render_region: '局部高清放大渲染', slides_contact_sheet: '生成真实缩略图总览', slide_compare: '渲染页面并排对比图',
  slide_variant_create: '生成页面多候选方案', slide_variant_compare: '并排渲染对比候选方案', slide_variant_select: '选定页面候选方案', slide_redesign: '整页视觉重设计',
  slide_design_review: '提交单页看图八维审查', presentation_visual_review: '提交整稿视觉总览审查',
  presentation_diagnose:'诊断整稿质量',quality_report_get:'读取诊断依据',quality_repair_plan:'规划局部修复',quality_compare:'对比修复效果',
  draft_begin: '开始增量草稿', draft_get: '读取草稿进度', draft_update: '同步草稿步骤', draft_finish: '完成整份草稿', draft_stop: '停止草稿生成',
  skill_list: '查看 PPT 技能', skill_get: '读取 PPT 技能', task_context: '加载技能与个人经验',
  presentation_list: '查看文稿列表', presentation_create: '创建文稿', presentation_inspect: '读取页面结构',
  semantic_inspect: '读取语义块与角色', semantic_search: '搜索跨页语义结构', semantic_block_get: '读取语义块详情', semantic_update: '更新草稿语义标注',
  presentation_versions: '查看版本记录', version_inspect: '读取历史内容', version_compare: '比较版本',
  comments_list: '读取页面讨论', comments_get: '读取讨论回复',
  slide_notes_get: '读取演讲者备注',
  image_upload: '上传原图', table_cells_get: '读取表格数据', chart_data_get: '读取图表数据',
  object_get: '读取对象', selection_plan: '规划对象排版', slide_preview: '查看页面预览', proposal_create: '提交修改提案', proposal_status: '查看审阅状态', proposal_validate: '检查修改',
};

const statusLabels = {
  building: '正在生成',
  stopped: '已停止 · 可审阅部分',
  pending: '待审阅',
  applied: '已应用',
  rejected: '已拒绝',
  conflict: '内容冲突',
};

export async function copyCodexInstruction(deck: Deck, notify: (text: string) => void) {
  const prompt = `请通过 SuSlide MCP 操作文稿《${deck.title}》（deckId: ${deck.id}）。先读取页面结构和目标对象版本，把第一页标题改为“和 Agent 一起，让每一页，事半功倍”。只改标题，保留其他对象。通过 proposal_create 提交提案并查看预览，等待我在网页批准。`;
  try {
    await navigator.clipboard.writeText(prompt);
    notify('已复制 Codex 指令，粘贴到连接 SuSlide 的 Codex 会话即可');
  } catch {
    notify('剪贴板不可用，请在 Codex 中要求读取当前文稿并提交局部修改提案');
  }
}

type Props = WorkspaceTaskBridgeProps & {
  deck: Deck;
  canReview: boolean;
  proposals: ProposalSummary[];
  events: EventRecord[];
  follow: boolean;
  previewId: string | null;
  autoApprove: { enabled: boolean; setEnabled: (value: boolean) => void };
  userId: string;
  slideId: string;
  selectedIds: string[];
  rawSelectedIds?: string[];
  canRun: boolean;
  tasks: AgentTask[];
  refreshTasks: () => Promise<void>;
  onTaskCreated: (task: HubTurn) => void;
  onTaskProposal: (id: string) => void;
  workers?: HubWorker[];
  threads?: HubThread[];
  activeThreadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  followTaskId?: string | null;
  onFollowTask?: (taskId: string) => void;
  newTaskSignal?: number;
  activityScrollSignal?: number;
  openConversationSignal?: number;
  openBlocksSignal?: number;
  openReviewSignal?: number;
  openLibrarySignal?: number;
  openCheckSignal?: number;
  onInsertAsset?: (asset: LibraryAsset) => Promise<boolean>;
  onOpenDesignResources?: () => void;
  onOpenConnectDialog?: () => void;
  refreshHub?: () => Promise<void>;
  processing: string | null;
  onFollow: (value: boolean) => void;
  onPreview: (proposal: ProposalSummary, target?: OperationDetail) => void;
  onDecide: (proposal: ProposalSummary, action: 'apply' | 'reject') => void;
  onStopDraft: (proposal: ProposalSummary) => void;
  onLocate: (slideId: string, objectIds: string[]) => void;
  canManage: boolean;
  refresh: () => void;
  notify: (text: string) => void;
  refreshingProposalIds?: string[];
  onRefreshProposal?: (proposal: ProposalSummary) => void;
  hasMoreProposals?: boolean;
  loadingMoreProposals?: boolean;
  proposalFeedError?: string;
  onLoadMoreProposals?: () => void;
  connected?: boolean;
  workflows?: VisualWorkflowSummary[];
  onReloadWorkflows?: () => Promise<void>;
  blocksOverrides?: Record<string, BlockState>;
  onBlocksUpdated?: (draftId: string, blocks: BlockState) => void;
  activeWorkbenchProposal?: ProposalSummary | null;
  activeWorkbenchBlocks?: BlockState;
  candidateState?: SlideCandidatesState;
  selectedVariantId?: string | null;
  adoptingVariantId?: string | null;
  compareOpen?: boolean;
  imageSlots?: Record<string, VariantImageSlotState>;
  onSlotStatusChange?: (status: VariantImageSlotState) => void;
  onSlotUnmount?: (slotId: string) => void;
  exactDetailProposal?: Proposal | null;
  onSelectVariant?: (slideId: string, variantId: string | null) => void;
  onAdoptCandidate?: (candidate: ResolvedSlideCandidate) => Promise<void>;
  onRefreshLatestDraft?: (draftId: string) => Promise<BlockState | undefined>;
  onLocateInDraft?: (draftId: string, slideId: string, objectIds: string[], variantId?: string | null) => void;
  onInspectProperties?: (slideId: string, objectIds: string[]) => void;
  onScopeToTask?: (slideId: string, objectIds: string[], blockId?: string) => void;
  requestedFeedbackBlock?: { nonce: number; blockId: string } | null;
  evaluateApprovalGate?: (proposal: ProposalSummary) => ProposalApprovalGateResult;
  confirmedReviewKey?: string | null;
  onConfirmReviewKey?: (key: string | null) => void;
  externalScopeRequest?: ExternalTaskScopeRequest | null;
  openSemanticSignal?: number;
};

export function AgentPanel({
  deck,
  canReview,
  proposals,
  events,
  follow,
  previewId,
  processing,
  autoApprove,
  onFollow,
  onPreview,
  onDecide,
  onStopDraft,
  onLocate,
  canManage,
  refresh,
  notify,
  userId,
  slideId,
  selectedIds,
  rawSelectedIds,
  canRun,
  tasks,
  refreshTasks,
  onTaskCreated,
  onTaskProposal,
  workers = [],
  threads = [],
  activeThreadId,
  onSelectThread,
  followTaskId = null,
  onFollowTask,
  newTaskSignal = 0,
  activityScrollSignal = 0,
  openConversationSignal = 0,
  openBlocksSignal = 0,
  openReviewSignal = 0,
  openLibrarySignal = 0,
  openCheckSignal = 0,
  onInsertAsset,
  onOpenDesignResources,
  onOpenConnectDialog,
  refreshHub,
  refreshingProposalIds = [],
  onRefreshProposal,
  hasMoreProposals = false,
  loadingMoreProposals = false,
  proposalFeedError = '',
  onLoadMoreProposals,
  connected = true,
  workflows,
  onReloadWorkflows,
  blocksOverrides = {},
  onBlocksUpdated,
  activeWorkbenchProposal,
  activeWorkbenchBlocks,
  candidateState,
  selectedVariantId = null,
  adoptingVariantId = null,
  compareOpen = false,
  imageSlots,
  onSlotStatusChange,
  onSlotUnmount,
  exactDetailProposal = null,
  onSelectVariant,
  onAdoptCandidate,
  onRefreshLatestDraft,
  onLocateInDraft,
  onInspectProperties,
  onScopeToTask,
  requestedFeedbackBlock,
  evaluateApprovalGate,
  confirmedReviewKey = null,
  onConfirmReviewKey,
  externalScopeRequest,
  openSemanticSignal = 0,
  taskListHost = null,
  onOpenTaskList,
  onOpenConversation,
  onOpenAgentTools,
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [activeView, setActiveView] = useState<AgentWorkspaceView>('conversation');
  const [activeToolTab, setActiveToolTab] = useState<AgentToolCategory>('review');
  const [pendingScrollTarget, setPendingScrollTarget] = useState<'activity' | 'proposal' | null>(null);

  const [libraryAttachment, setLibraryAttachment] = useState<LibraryAttachment | null>(null);
  const lastLibrary = useRef(openLibrarySignal);
  const lastCheck = useRef(openCheckSignal);
  const lastActivitySignalRef = useRef(0);
  const lastConversationSignalRef = useRef(0);
  const lastNewTaskSignalRef = useRef(0);
  const lastExternalScopeNonceRef = useRef<number | null>(null);
  const lastSemanticSignalRef = useRef(0);
  const lastBlocksSignalRef = useRef(0);
  const lastReviewSignalRef = useRef(0);
  const lastFeedbackNonceRef = useRef<number | null>(null);

  const workbenchProposal = activeWorkbenchProposal ?? null;
  const workbenchBlocks =
    activeWorkbenchBlocks ??
    (workbenchProposal
      ? resolveEffectiveBlocks(
          workbenchProposal,
          blocksOverrides[workbenchProposal.id],
          exactDetailProposal,
        )
      : undefined);
  const workbenchWf = workbenchProposal ? workflows?.find(w => w.draftId === workbenchProposal.id) ?? null : null;
  const showTopWorkbench = Boolean(
    workbenchProposal &&
      onBlocksUpdated &&
      onSelectVariant &&
      onAdoptCandidate &&
      onRefreshLatestDraft &&
      candidateState &&
      (workbenchBlocks || workbenchProposal.stream || workbenchWf),
  );

  const handleOpenAgentTools = useCallback(() => {
    setActiveView('tools');
    onOpenAgentTools?.();
  }, [onOpenAgentTools]);

  const handleOpenConversation = useCallback(() => {
    setActiveView('conversation');
    onOpenConversation?.();
  }, [onOpenConversation]);

  useEffect(() => {
    if (openConversationSignal === 0) {
      lastConversationSignalRef.current = 0;
      return;
    }
    if (openConversationSignal !== lastConversationSignalRef.current) {
      lastConversationSignalRef.current = openConversationSignal;
      setActiveView('conversation');
    }
  }, [openConversationSignal]);

  useEffect(() => {
    if (newTaskSignal === 0) {
      lastNewTaskSignalRef.current = 0;
      return;
    }
    if (newTaskSignal !== lastNewTaskSignalRef.current) {
      lastNewTaskSignalRef.current = newTaskSignal;
      setActiveView('conversation');
    }
  }, [newTaskSignal]);

  useEffect(() => {
    const nonce = externalScopeRequest?.nonce ?? null;
    if (nonce === null) {
      lastExternalScopeNonceRef.current = null;
      return;
    }
    if (nonce !== lastExternalScopeNonceRef.current) {
      lastExternalScopeNonceRef.current = nonce;
      setActiveView('conversation');
    }
  }, [externalScopeRequest?.nonce]);

  useEffect(() => {
    if (activityScrollSignal === 0) {
      lastActivitySignalRef.current = 0;
      return;
    }
    if (activityScrollSignal !== lastActivitySignalRef.current) {
      lastActivitySignalRef.current = activityScrollSignal;
      setActiveView('tools');
      setActiveToolTab('review');
      setPendingScrollTarget('activity');
    }
  }, [activityScrollSignal]);

  useEffect(() => {
    if (openReviewSignal === 0) {
      lastReviewSignalRef.current = 0;
      return;
    }
    if (openReviewSignal !== lastReviewSignalRef.current) {
      lastReviewSignalRef.current = openReviewSignal;
      setActiveView('tools');
      setActiveToolTab('review');
      setPendingScrollTarget('proposal');
    }
  }, [openReviewSignal]);

  useEffect(() => {
    if (openSemanticSignal === 0) {
      lastSemanticSignalRef.current = 0;
      return;
    }
    if (openSemanticSignal !== lastSemanticSignalRef.current) {
      lastSemanticSignalRef.current = openSemanticSignal;
      setActiveView('tools');
      setActiveToolTab('semantics');
    }
  }, [openSemanticSignal]);

  useEffect(() => {
    if (openBlocksSignal === 0) {
      lastBlocksSignalRef.current = 0;
      return;
    }
    if (openBlocksSignal !== lastBlocksSignalRef.current) {
      lastBlocksSignalRef.current = openBlocksSignal;
      setActiveView('tools');
      setActiveToolTab(showTopWorkbench ? 'visual' : 'review');
    }
  }, [openBlocksSignal, showTopWorkbench]);

  useEffect(() => {
    const nonce = requestedFeedbackBlock?.nonce ?? null;
    if (nonce === null) {
      lastFeedbackNonceRef.current = null;
      return;
    }
    if (nonce !== lastFeedbackNonceRef.current) {
      lastFeedbackNonceRef.current = nonce;
      setActiveView('tools');
      setActiveToolTab('visual');
    }
  }, [requestedFeedbackBlock?.nonce]);

  useEffect(() => {
    if (activeView !== 'tools' || activeToolTab !== 'review' || !pendingScrollTarget) return;
    const targetKind = pendingScrollTarget;
    setPendingScrollTarget(null);
    requestAnimationFrame(() => {
      if (targetKind === 'activity') {
        panel.current
          ?.querySelector<HTMLElement>('.activity-section')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      const card = previewId
        ? Array.from(panel.current?.querySelectorAll<HTMLElement>('.agent-tools-body [data-proposal-id]') ?? []).find(
            el => el.dataset.proposalId === previewId,
          )
        : panel.current?.querySelector<HTMLElement>('.agent-tools-body [data-proposal-id]');
      (card ?? panel.current?.querySelector<HTMLElement>('.proposal-section'))?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    });
  }, [activeView, activeToolTab, pendingScrollTarget, previewId]);

  useEffect(() => {
    if (
      activeView !== 'tools' ||
      activeToolTab !== 'review' ||
      !previewId ||
      panel.current?.querySelector('[data-testid=task-hub-panel]')?.contains(document.activeElement)
    ) {
      return;
    }
    Array.from(panel.current?.querySelectorAll<HTMLElement>('.agent-tools-body [data-proposal-id]') ?? [])
      .find(e => e.dataset.proposalId === previewId)
      ?.scrollIntoView({ block: 'nearest' });
  }, [previewId, activeView, activeToolTab]);

  useEffect(() => {
    if (openLibrarySignal && lastLibrary.current !== openLibrarySignal) {
      setActiveToolTab('library');
      setActiveView('tools');
    }
    lastLibrary.current = openLibrarySignal;
  }, [openLibrarySignal]);

  useEffect(() => {
    if (openCheckSignal && lastCheck.current !== openCheckSignal) {
      setActiveToolTab('quality');
      setActiveView('tools');
    }
    lastCheck.current = openCheckSignal;
  }, [openCheckSignal]);

  const agentEvents = events
    .filter(
      event =>
        event.actor.role === 'agent' ||
        event.kind.startsWith('proposal.') ||
        event.kind === 'visual.workflow.changed',
    )
    .slice(0, 25);
  const pendingCount = proposals.filter(p => p.status === 'pending').length;

  const toolTabs: Array<{ id: AgentToolCategory; label: string; badge?: number }> = [
    { id: 'review', label: '审阅与记录', badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'visual', label: '分块' },
    { id: 'semantics', label: '语义' },
    { id: 'quality', label: '检查文稿' },
    { id: 'library', label: '素材库' },
  ];

  return (
    <div
      ref={panel}
      className={`agent-panel workspace-agent-panel ${proposals.length ? 'has-proposals' : ''}`}
      data-testid="agent-workspace-panel"
    >
      <div
        className={`agent-conversation-host ${activeView !== 'conversation' ? 'is-hidden' : ''}`}
        data-testid="agent-conversation-host"
      >
        <TaskPanel
          key={`${userId}:${deck.id}`}
          deck={deck}
          userId={userId}
          slideId={slideId}
          selectedIds={selectedIds}
          rawSelectedIds={rawSelectedIds}
          canRun={canRun}
          canEdit={canReview}
          tasks={tasks}
          proposals={proposals}
          workers={workers}
          threads={threads}
          activeThreadId={activeThreadId}
          onSelectThread={onSelectThread}
          followTaskId={followTaskId}
          onFollowTask={onFollowTask}
          newTaskSignal={newTaskSignal}
          externalScopeRequest={externalScopeRequest}
          previewId={previewId}
          processingId={processing}
          evaluateApprovalGate={evaluateApprovalGate}
          confirmedReviewKey={confirmedReviewKey}
          onConfirmReviewKey={onConfirmReviewKey}
          onDecideProposal={onDecide}
          onOpenConnectDialog={onOpenConnectDialog}
          refresh={refreshTasks}
          refreshHub={refreshHub}
          onCreated={onTaskCreated}
          onProposal={onTaskProposal}
          notify={notify}
          libraryAttachment={libraryAttachment}
          onConsumeLibraryAttachment={() => setLibraryAttachment(null)}
          taskListHost={taskListHost}
          onOpenTaskList={onOpenTaskList}
          onOpenConversation={handleOpenConversation}
          onOpenAgentTools={handleOpenAgentTools}
        />
      </div>

      {activeView === 'tools' && (
        <div className="agent-tools-shell" data-testid="agent-tools-panel">
          <div className="agent-tools-header">
            <button
              type="button"
              className="agent-back-chat-btn"
              data-testid="back-to-conversation-btn"
              onClick={handleOpenConversation}
            >
              <ArrowLeft size={13} /> 返回对话
            </button>
            <span className="agent-tools-title">专业工具</span>
          </div>

          <div className="agent-tools-nav" role="tablist" aria-label="Agent 专业工具">
            {toolTabs.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`agent-tool-tab-${item.id}`}
                aria-selected={activeToolTab === item.id}
                className={activeToolTab === item.id ? 'selected' : ''}
                onClick={() => setActiveToolTab(item.id)}
              >
                <span>{item.label}</span>
                {item.badge !== undefined && <span className="agent-tool-badge">{item.badge}</span>}
              </button>
            ))}
          </div>

          <div className="agent-tools-body">
            {activeToolTab === 'review' && (
              <>
                <div className="follow-control">
                  <span>
                    <Radio size={14} /> 跟随实时草稿与当前修改对象
                  </span>
                  <button
                    aria-label="跟随实时草稿"
                    aria-pressed={follow}
                    className={`switch ${follow ? 'on' : ''}`}
                    onClick={() => onFollow(!follow)}
                  >
                    <span />
                  </button>
                </div>
                <div className="follow-control auto-approve-control">
                  <div className="auto-approve-label">
                    <span>
                      <Sparkles size={14} /> 免审核自动合入模式 (Auto-Approve)
                    </span>
                    <p className="auto-approve-scope">
                      仅对当前账号在本篇文稿开启后新建且无需复审的提案生效；存量、更早建立或正式稿变更后的提案仍需人工确认。
                    </p>
                  </div>
                  <button
                    aria-label="免审核自动合入"
                    aria-pressed={autoApprove.enabled}
                    disabled={!canReview}
                    className={`switch ${autoApprove.enabled ? 'on' : ''}`}
                    onClick={() => {
                      const next = !autoApprove.enabled;
                      autoApprove.setEnabled(next);
                      notify(
                        next
                          ? '已对当前账号与本篇文稿开启免审核：仅开启后新建且无需复审的提案将自动合入，存量草稿仍需人工确认'
                          : '已关闭本篇文稿的免审核模式：修改需人工逐项审阅确认',
                      );
                    }}
                  >
                    <span />
                  </button>
                </div>
                <div className="panel-section proposal-section">
                  <div className="section-title">
                    <span>修改提案</span>
                    <span className="count-badge">{pendingCount}</span>
                  </div>
                  {!proposals.length && (
                    <div className="empty-agent">
                      <GitCompareArrows size={29} />
                      <strong>你的创作，你来决定</strong>
                      <p>Agent 提交修改后，可以逐项查看变化，再应用到正式文稿。</p>
                    </div>
                  )}
                  {proposals.map(proposal => {
                    const previewStale = isProposalPreviewStale(proposal, deck.revision);
                    const needsReview = isProposalNeedsReview(proposal, deck.revision);
                    const isRefreshing = refreshingProposalIds.includes(proposal.id);
                    const baseRev = proposalEffectiveBaseRevision(proposal);
                    const originRev = proposalEffectiveOriginRevision(proposal);
                    return (
                      <article
                        key={proposal.id}
                        data-testid="proposal-card"
                        data-proposal-id={proposal.id}
                        data-proposal-stale={previewStale ? 'true' : undefined}
                        data-proposal-needs-review={needsReview ? 'true' : undefined}
                        className={`proposal-card ${previewId === proposal.id ? 'previewing' : ''}`}
                      >
                        <div className="proposal-top">
                          <span>
                            <span className={`status-pill ${proposal.status}`}>
                              {statusLabels[proposal.status]}
                            </span>
                            {(previewStale || needsReview) && (
                              <span className="proposal-queue-tag">
                                {previewStale ? '预览已过期' : '需人工复审'}
                              </span>
                            )}
                          </span>
                          <time>{timeLabel(proposal.createdAt)}</time>
                        </div>
                        <h3>{proposal.title}</h3>
                        <p className="proposal-author">
                          <Sparkles size={12} /> {proposal.actor.name} · {proposal.details.length} 项修改
                        </p>
                        {previewStale && (
                          <div className="proposal-stale-banner" role="status">
                            <span>
                              正式稿已更新至 v{deck.revision}（当前缓存基于 v{baseRev ?? '旧版'}
                              ），请刷新合并预览后再确认。
                            </span>
                            {onRefreshProposal && (
                              <button
                                type="button"
                                className="proposal-refresh-btn"
                                disabled={isRefreshing}
                                onClick={() => onRefreshProposal(proposal)}
                              >
                                <RefreshCw size={11} className={isRefreshing ? 'spin' : ''} />
                                {isRefreshing ? '刷新中…' : '刷新合并预览'}
                              </button>
                            )}
                          </div>
                        )}
                        {!previewStale && needsReview && (
                          <div className="proposal-review-banner" role="status">
                            <span>
                              正式稿已由 v{originRev ?? '旧版'} 更新至 v{deck.revision}
                              ，已按最新正式稿重放预览，请再次确认。
                            </span>
                            {onRefreshProposal && (
                              <button
                                type="button"
                                className="proposal-refresh-btn"
                                disabled={isRefreshing}
                                onClick={() => onRefreshProposal(proposal)}
                              >
                                <RefreshCw size={11} className={isRefreshing ? 'spin' : ''} />
                                {isRefreshing ? '刷新中…' : '重新刷新'}
                              </button>
                            )}
                          </div>
                        )}
                        <DraftProgress
                          proposal={proposal}
                          blocks={resolveEffectiveBlocks(
                            proposal,
                            blocksOverrides[proposal.id],
                            exactDetailProposal,
                          )}
                          workflow={workflows?.find(w => w.draftId === proposal.id) ?? null}
                          events={events}
                          canStop={canReview && (canManage || proposal.stream?.ownerId === userId)}
                          onStop={() => onStopDraft(proposal)}
                        />
                        <div className="change-list">
                          {proposal.details.map((detail, index) => (
                            <div className="change-item" key={index}>
                              <button
                                className="change-label"
                                onClick={() => onPreview(proposal, detail)}
                                title="定位这项修改"
                              >
                                <ChevronRight size={12} />
                                {detail.label}
                              </button>
                              {detail.before !== undefined && (
                                <div className="diff-before">{detail.before || '空内容'}</div>
                              )}
                              {detail.after !== undefined && (
                                <div className="diff-after">{detail.after || '空内容'}</div>
                              )}
                            </div>
                          ))}
                        </div>
                        {!previewStale && proposal.replayConflict && (
                          <p className="proposal-error">
                            与最新正式稿（v{proposal.replayConflict.revision}）冲突：
                            {proposal.replayConflict.message}，正式文稿已保留。
                          </p>
                        )}
                        {!previewStale && proposal.overlaps && proposal.overlaps.length > 0 && (
                          <div
                            className="proposal-overlap-box"
                            data-testid="proposal-overlap-warning"
                            role="alert"
                          >
                            <strong>同页新文字重叠提示（{proposal.overlaps.length} 项）</strong>
                            {proposal.overlaps.map(overlap => (
                              <button
                                key={overlap.id}
                                type="button"
                                className="proposal-overlap-item"
                                onClick={() =>
                                  onPreview(proposal, {
                                    type: 'setGeometry',
                                    slideId: overlap.slideId,
                                    objectId: overlap.objectIds[0],
                                    objectIds: overlap.objectIds,
                                    label: overlap.message,
                                  })
                                }
                              >
                                <AlertCircle size={12} />
                                <span>{overlap.message}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {proposal.error && (
                          <p className="proposal-error">{proposal.error}，正式文稿已保留。</p>
                        )}
                        {proposal.warningCount > 0 && (
                          <p className="proposal-warning">
                            {proposal.warningCount} 项版式提醒，请检查预览。
                          </p>
                        )}
                        <button className="preview-proposal" onClick={() => onPreview(proposal)}>
                          <Eye size={13} />{' '}
                          {proposal.status === 'building' ? '观察实时草稿' : '查看草稿预览'}
                        </button>
                        {(proposal.status === 'pending' || proposal.status === 'stopped') &&
                          (() => {
                            const gate = evaluateApprovalGate?.(proposal);
                            const applyDisabled = gate
                              ? !gate.canApprove
                              : !canReview || processing === proposal.id || !proposal.operationCount;
                            const showConfirmCheck = Boolean(
                              gate?.needsExplicitReviewConfirm && previewId === proposal.id,
                            );
                            const checked = Boolean(
                              gate && confirmedReviewKey === gate.reviewConfirmKey,
                            );
                            return (
                              <>
                                {showConfirmCheck && gate && onConfirmReviewKey && (
                                  <label
                                    className="proposal-review-confirm-check"
                                    data-testid="proposal-review-confirm-checkbox"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={e =>
                                        onConfirmReviewKey(
                                          e.target.checked ? gate.reviewConfirmKey : null,
                                        )
                                      }
                                    />
                                    <span>我已人工复核当前合并草稿与版面提醒</span>
                                  </label>
                                )}
                                <div className="proposal-actions">
                                  <button
                                    className="apply-button"
                                    disabled={applyDisabled}
                                    title={gate?.reason}
                                    onClick={() => onDecide(proposal, 'apply')}
                                  >
                                    <Check size={14} />{' '}
                                    {proposal.status === 'stopped'
                                      ? needsReview
                                        ? '确认合并部分草稿'
                                        : '应用已完成部分'
                                      : needsReview
                                        ? '再次确认并应用'
                                        : '应用修改'}
                                  </button>
                                  <button
                                    className="reject-button"
                                    disabled={!canReview || processing === proposal.id}
                                    onClick={() => onDecide(proposal, 'reject')}
                                  >
                                    <X size={14} /> 拒绝
                                  </button>
                                </div>
                              </>
                            );
                          })()}
                      </article>
                    );
                  })}
                  {proposalFeedError && (
                    <p className="proposal-error" role="alert">
                      {proposalFeedError}
                    </p>
                  )}
                  {hasMoreProposals && onLoadMoreProposals && (
                    <button
                      type="button"
                      className="load-more-proposals"
                      disabled={loadingMoreProposals}
                      onClick={onLoadMoreProposals}
                    >
                      {loadingMoreProposals ? '正在加载更早记录…' : '加载更早记录'}
                    </button>
                  )}
                </div>
                <section className="panel-section activity-section">
                  <div className="section-title">
                    <span>实时操作记录</span>
                    <span className="live-dot" />
                  </div>
                  {!agentEvents.length && (
                    <p className="muted">Agent 的真实工具操作和修改结果会显示在这里。</p>
                  )}
                  {agentEvents.map(event => {
                    const tool = toolLabels[String(event.data.tool)] ?? String(event.data.tool ?? '');
                    const finished = events.some(
                      e =>
                        e.data.callId &&
                        e.data.callId === event.data.callId &&
                        ['agent.tool.completed', 'agent.tool.failed'].includes(e.kind),
                    );
                    const closed = tasks.some(
                      t =>
                        t.agentId === event.actor.id && !['queued', 'running'].includes(t.status),
                    );
                    const label =
                      event.kind === 'visual.workflow.changed'
                        ? String(event.data.label ?? `视觉设计进度 · ${event.data.stage ?? '更新'}`)
                        : event.kind === 'proposal.progress'
                          ? formatProposalProgressEventLabel(event)
                          : event.kind === 'proposal.rebased'
                            ? event.data.reviewRequired
                              ? '正式稿已更新，已刷新合并预览待确认'
                              : '已保留同期人工修改，草稿继续生成'
                            : event.kind === 'proposal.started'
                              ? '开始逐组生成草稿'
                              : event.kind === 'proposal.stopped'
                                ? '生成已停止，已完成部分保留'
                                : event.kind === 'proposal.ready'
                                  ? '整份草稿生成完成，等待审阅'
                                  : event.kind === 'proposal.applied'
                                    ? '修改已应用到正式文稿'
                                    : event.kind === 'proposal.rejected'
                                      ? '用户拒绝了修改'
                                      : event.kind === 'proposal.conflict'
                                        ? '目标内容已变化，已阻止覆盖'
                                        : `${tool}${
                                            event.kind.endsWith('started')
                                              ? finished
                                                ? ' · 已开始'
                                                : closed
                                                  ? ' · 调用已中断'
                                                  : ' · 执行中'
                                              : event.kind.endsWith('failed')
                                                ? ' · 失败'
                                                : ' · 完成'
                                          }`;
                    const failed =
                      event.kind.endsWith('failed') || event.kind.endsWith('conflict');
                    const working = event.kind.endsWith('started') && !finished && !closed;
                    const Icon = failed ? AlertCircle : working ? Clock3 : CheckCircle2;
                    return (
                      <div className="activity-item" key={event.id}>
                        <span
                          className={`activity-dot ${
                            failed
                              ? 'error'
                              : working
                                ? 'working'
                                : event.kind === 'proposal.applied'
                                  ? 'applied'
                                  : ''
                          }`}
                        >
                          <Icon size={13} />
                        </span>
                        <div>
                          <span>{label}</span>
                          <time>{timeLabel(event.at)}</time>
                        </div>
                      </div>
                    );
                  })}
                </section>
              </>
            )}

            {activeToolTab === 'visual' && (
              <>
                {showTopWorkbench && workbenchProposal && candidateState ? (
                  <BlockWorkbenchPanel
                    deck={deck}
                    slideId={slideId}
                    userId={userId}
                    canEdit={canReview}
                    canManage={canManage}
                    connected={connected}
                    proposal={workbenchProposal}
                    blocks={workbenchBlocks}
                    workflow={workbenchWf}
                    events={events}
                    candidateState={candidateState}
                    selectedVariantId={selectedVariantId}
                    adoptingVariantId={adoptingVariantId}
                    compareOpen={compareOpen}
                    imageSlots={imageSlots}
                    onSlotStatusChange={onSlotStatusChange}
                    onSlotUnmount={onSlotUnmount}
                    requestedFeedbackBlock={requestedFeedbackBlock}
                    onSelectVariant={onSelectVariant!}
                    onAdoptCandidate={onAdoptCandidate!}
                    onBlocksUpdated={onBlocksUpdated!}
                    onRefreshLatestDraft={onRefreshLatestDraft!}
                    onLocateInDraft={
                      onLocateInDraft ??
                      ((draftId, targetSlideId, _ids, variantId) => {
                        onTaskProposal(draftId);
                        if (variantId !== undefined) onSelectVariant?.(targetSlideId, variantId);
                      })
                    }
                    onInspectProperties={onInspectProperties ?? onLocate}
                    onScopeToTask={onScopeToTask ?? ((sId, ids) => onLocate(sId, ids))}
                    notify={notify}
                  />
                ) : (
                  <div className="agent-tool-empty-note">
                    当前暂无进行中的语义分块草稿。精细或专业模式逐块创作时，可在此锁定内容块、回退版本或对比采用候选分支。
                  </div>
                )}
                <button type="button" className="asset-btn asset-design-entry" onClick={() => setActiveToolTab('quality')}>
                  查看视觉审阅与文稿问题
                </button>
              </>
            )}

            {activeToolTab === 'semantics' && (
              <SemanticUnderstandingPanel
                key={`sem:${userId}:${deck.id}`}
                deck={deck}
                slideId={slideId}
                selectedIds={selectedIds}
                userId={userId}
                canEdit={canReview}
                inPreview={Boolean(previewId)}
                openSignal={openSemanticSignal}
                onLocate={onLocate}
                onWorkspaceRefresh={refresh}
                notify={notify}
              />
            )}

            {activeToolTab === 'quality' && (
              <>
              <QualityPanel
                key={`quality:${userId}:${deck.id}`}
                deckId={deck.id}
                revision={deck.revision}
                canRun={canRun && !previewId}
                tasks={tasks}
                proposals={proposals}
                onCreated={onTaskCreated}
                refreshTasks={refreshTasks}
                onLocate={onLocate}
                onProposal={onTaskProposal}
              />
                <VisualDesignPanel
                  key={`visual:${userId}:${deck.id}`}
                  deck={deck}
                  userId={userId}
                  canEdit={canReview}
                  canManage={canManage}
                  proposals={proposals}
                  exactDetailProposal={exactDetailProposal}
                  externalWorkflows={workflows}
                  onReloadWorkflows={onReloadWorkflows}
                  onPreviewVariantOnCanvas={
                    onLocateInDraft
                      ? (draftId, targetSlideId, variantId) =>
                          onLocateInDraft(draftId, targetSlideId, [], variantId)
                      : undefined
                  }
                  onLocateInDraft={
                    onLocateInDraft
                      ? (draftId, targetSlideId, ids) => onLocateInDraft(draftId, targetSlideId, ids)
                      : undefined
                  }
                  activityKey={`${tasks
                    .map(t => `${t.id}:${t.version}:${t.visualWorkflow?.version ?? 0}`)
                    .join(',')}:${proposals.map(p => `${p.id}:${p.status}:${p.version}`).join(',')}`}
                  onLocate={onLocate}
                  onOpenProposal={onTaskProposal}
                  refreshTasks={refreshTasks}
                  notify={notify}
                />
              </>
            )}

            {activeToolTab === 'library' && (
              <>
                <AssetPanel
                  key={`assets:${userId}:${deck.id}`}
                  canInsert={canReview && !previewId && !processing}
                  onOpenDesignResources={onOpenDesignResources}
                  onInsertAsset={onInsertAsset}
                  onAttachAsset={attachment => {
                    setLibraryAttachment(attachment);
                    handleOpenConversation();
                  }}
                  deck={deck}
                  canEdit={canReview}
                  onLocate={onLocate}
                  notify={notify}
                />
                <LearningPanel
                  key={`learning:${userId}:${deck.id}`}
                  deckId={deck.id}
                  slideId={slideId}
                  revision={deck.revision}
                  userId={userId}
                  proposals={proposals}
                  canFeedback={canReview}
                  activity={`${tasks.map(t => `${t.id}:${t.version}`).join(',')}:${proposals
                    .map(p => `${p.id}:${p.status}`)
                    .join(',')}`}
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
