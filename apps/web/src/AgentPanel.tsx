import { AlertCircle, Bot, Check, CheckCircle2, ChevronRight, Clock3, Copy, Eye, GitCompareArrows, Link2, Radio, RefreshCw, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Deck, OperationDetail } from '@suslide/document';
import type { EventRecord, Proposal, ProposalSummary } from '../../api/src/store.ts';
import { IconButton, timeLabel } from './ui.tsx';
import { TaskPanel, type ExternalTaskScopeRequest } from './TaskPanel.tsx';
import { VisualDesignPanel, type VisualWorkflowSummary } from './VisualDesignPanel.tsx';
import { LearningPanel } from './LearningPanel.tsx';
import { DraftProgress } from './DraftProgress.tsx';
import { QualityPanel } from './QualityPanel.tsx';
import { AssetPanel } from './AssetPanel.tsx';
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
import { api } from './api.ts';
import {
  isProposalNeedsReview,
  isProposalPreviewStale,
  proposalEffectiveBaseRevision,
  proposalEffectiveOriginRevision,
} from './proposalState.ts';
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
const statusLabels = { building: '正在生成', stopped: '已停止 · 可审阅部分', pending: '待审阅', applied: '已应用', rejected: '已拒绝', conflict: '内容冲突' };
export async function copyCodexInstruction(deck: Deck, notify: (text: string) => void) {
  const prompt = `请通过 SuSlide MCP 操作文稿《${deck.title}》（deckId: ${deck.id}）。先读取页面结构和目标对象版本，把第一页标题改为“和 Agent 一起，让每一页，事半功倍”。只改标题，保留其他对象。通过 proposal_create 提交提案并查看预览，等待我在网页批准。`;
  try { await navigator.clipboard.writeText(prompt); notify('已复制 Codex 指令，粘贴到连接 SuSlide 的 Codex 会话即可'); }
  catch { notify('剪贴板不可用，请在 Codex 中要求读取当前文稿并提交局部修改提案'); }
}
type Props = { deck: Deck; canReview: boolean; proposals: ProposalSummary[]; events: EventRecord[]; follow: boolean; previewId: string | null;
  autoApprove: { enabled: boolean; setEnabled: (value: boolean) => void };
  userId:string;slideId:string;selectedIds:string[];canRun:boolean;tasks:AgentTask[];refreshTasks:()=>Promise<void>;onTaskCreated:(task:AgentTask)=>void;onTaskProposal:(id:string)=>void;
  processing: string | null; onFollow: (value: boolean) => void; onPreview: (proposal: ProposalSummary, target?: OperationDetail) => void;
  onDecide: (proposal: ProposalSummary, action: 'apply' | 'reject') => void; onStopDraft: (proposal: ProposalSummary) => void; onLocate: (slideId:string,objectIds:string[])=>void; canManage: boolean; refresh: () => void; notify: (text: string) => void;
  refreshingProposalIds?: string[]; onRefreshProposal?: (proposal: ProposalSummary) => void;
  hasMoreProposals?: boolean; loadingMoreProposals?: boolean; proposalFeedError?: string; onLoadMoreProposals?: () => void;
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
  openSemanticSignal?: number };
export function AgentPanel({ deck, canReview, proposals, events, follow, previewId, processing, autoApprove, onFollow, onPreview, onDecide, onStopDraft, onLocate, canManage, refresh, notify, userId,slideId,selectedIds,canRun,tasks,refreshTasks,onTaskCreated,onTaskProposal, refreshingProposalIds = [], onRefreshProposal, hasMoreProposals = false, loadingMoreProposals = false, proposalFeedError = '', onLoadMoreProposals, connected = true, workflows, onReloadWorkflows, blocksOverrides = {}, onBlocksUpdated, activeWorkbenchProposal, activeWorkbenchBlocks, candidateState, selectedVariantId = null, adoptingVariantId = null, compareOpen = false, imageSlots, onSlotStatusChange, onSlotUnmount, exactDetailProposal = null, onSelectVariant, onAdoptCandidate, onRefreshLatestDraft, onLocateInDraft, onInspectProperties, onScopeToTask, requestedFeedbackBlock, evaluateApprovalGate, confirmedReviewKey = null, onConfirmReviewKey, externalScopeRequest, openSemanticSignal = 0 }: Props) {
  const panel=useRef<HTMLDivElement>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [inputCode, setInputCode] = useState('');
  const [inspectData, setInspectData] = useState<any>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  useEffect(()=>{if(!previewId||panel.current?.querySelector('.task-compose')?.contains(document.activeElement))return;Array.from(panel.current?.querySelectorAll<HTMLElement>('[data-proposal-id]')??[]).find(e=>e.dataset.proposalId===previewId)?.scrollIntoView({block:'nearest'})},[previewId]);
  const agentEvents = events.filter(event => event.actor.role === 'agent' || event.kind.startsWith('proposal.') || event.kind === 'visual.workflow.changed').slice(0, 25);
  const pendingCount = proposals.filter(p => p.status === 'pending').length;

  async function inspectCode() {
    if (!inputCode.trim()) return;
    setConnecting(true); setConnectError(''); setInspectData(null);
    try {
      const data = await api(`/api/connect/inspect/${encodeURIComponent(inputCode.trim().toUpperCase())}`);
      setInspectData(data);
    } catch (e: any) {
      setConnectError(e.message || '绑定码无效或已过期');
    } finally {
      setConnecting(false);
    }
  }

  async function approveConnect() {
    if (!inspectData?.bindingCode) return;
    setConnecting(true); setConnectError('');
    try {
      await api('/api/connect/approve', {
        method: 'POST',
        body: JSON.stringify({ bindingCode: inspectData.bindingCode })
      });
      notify(`已成功授权 Agent【${inspectData.agentName}】接入！`);
      setConnectOpen(false);
      setInputCode('');
      setInspectData(null);
      refresh();
    } catch (e: any) {
      setConnectError(e.message || '授权失败，请重试');
    } finally {
      setConnecting(false);
    }
  }

  const cliInstruction = `node scripts/connect-agent.mjs --deck ${deck.id} --name "我的助理"`;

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

  return <div ref={panel} className={`agent-panel ${proposals.length ? 'has-proposals' : ''}`}>
    {showTopWorkbench && workbenchProposal && candidateState && (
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
    )}
    <TaskPanel key={`${userId}:${deck.id}`} deck={deck} userId={userId} slideId={slideId} selectedIds={selectedIds} canRun={canRun} canEdit={canReview} tasks={tasks} externalScopeRequest={externalScopeRequest} refresh={refreshTasks} onCreated={onTaskCreated} onProposal={onTaskProposal} notify={notify}/>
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
          ? (draftId, targetSlideId, variantId) => onLocateInDraft(draftId, targetSlideId, [], variantId)
          : undefined
      }
      onLocateInDraft={
        onLocateInDraft
          ? (draftId, targetSlideId, ids) => onLocateInDraft(draftId, targetSlideId, ids)
          : undefined
      }
      activityKey={`${tasks.map(t => `${t.id}:${t.version}:${t.visualWorkflow?.version ?? 0}`).join(',')}:${proposals.map(p => `${p.id}:${p.status}:${p.version}`).join(',')}`}
      onLocate={onLocate}
      onOpenProposal={onTaskProposal}
      refreshTasks={refreshTasks}
      notify={notify}
    />
    <QualityPanel key={`quality:${userId}:${deck.id}`} deckId={deck.id} revision={deck.revision} canRun={canRun} tasks={tasks} proposals={proposals} onCreated={onTaskCreated} refreshTasks={refreshTasks} onLocate={onLocate} onProposal={onTaskProposal}/>
    <AssetPanel key={`assets:${userId}:${deck.id}`} deck={deck} canEdit={canReview} onLocate={onLocate} notify={notify} />
    <LearningPanel key={`learning:${userId}:${deck.id}`} deckId={deck.id} slideId={slideId} revision={deck.revision} userId={userId} proposals={proposals} canFeedback={canReview} activity={`${tasks.map(t => `${t.id}:${t.version}`).join(',')}:${proposals.map(p => `${p.id}:${p.status}`).join(',')}`} />
    <section className="agent-intro"><div className="agent-intro-heading"><span className="agent-avatar"><Sparkles size={19} /></span><div><strong>与 Agent 一起创作</strong><p>{agentEvents.length ? '已收到 Agent 操作' : '等待 Agent 操作'}</p></div><IconButton label="刷新 Agent 状态" onClick={refresh}><RefreshCw size={14} /></IconButton></div>
      <p className="agent-explanation">外部 Agent（OpenCode、Codex、Claude 等）可通过绑定码一键接入本篇文稿，修改经由待审草稿呈现。</p>
      
      <div className="agent-connect-actions">
        <button className="copy-prompt connect-btn" onClick={() => setConnectOpen(v => !v)}>
          <Link2 size={14} /> {connectOpen ? '收起连接面板' : '输入绑定码连接外部 Agent'}
        </button>
        <button className="copy-prompt secondary" onClick={() => { void copyCodexInstruction(deck, notify); }} title="复制包含 Deck ID 的提示词">
          <Copy size={13} /> 复制文稿提示词
        </button>
      </div>

      {connectOpen && <div className="connect-card">
        <div className="connect-step">
          <small className="step-tag">方法 1 · 终端命令连接</small>
          <p className="step-hint">在终端运行以下命令，Agent 会向网页发起配对：</p>
          <div className="code-box">
            <code>{cliInstruction}</code>
            <button type="button" onClick={() => { navigator.clipboard.writeText(cliInstruction); notify('已复制连接命令'); }}>
              <Copy size={12} />
            </button>
          </div>
        </div>

        <div className="connect-step">
          <small className="step-tag">方法 2 · 输入 Agent 绑定码</small>
          <p className="step-hint">输入 Agent 终端打印出的 6 位绑定码：</p>
          <div className="code-input-row">
            <input
              type="text"
              placeholder="例如 8A3F2C"
              maxLength={8}
              value={inputCode}
              onChange={e => setInputCode(e.target.value.toUpperCase())}
              disabled={connecting}
            />
            <button type="button" className="primary-button" onClick={inspectCode} disabled={connecting || !inputCode.trim()}>
              查询
            </button>
          </div>
        </div>

        {connectError && <p className="connect-error">{connectError}</p>}

        {inspectData && (
          <div className="inspect-result">
            <div className="inspect-row">
              <Bot size={18} />
              <div>
                <strong>{inspectData.agentName}</strong>
                <span>申请接入文稿《{inspectData.deckTitle}》</span>
              </div>
            </div>
            {inspectData.status === 'PENDING' ? (
              <button type="button" className="approve-connect-btn" onClick={approveConnect} disabled={connecting}>
                <Check size={14} /> 确认并允许接入
              </button>
            ) : (
              <span className="connect-status-badge">该请求状态：{inspectData.status}</span>
            )}
          </div>
        )}
      </div>}
    </section>
    <div className="follow-control"><span><Radio size={14} /> 跟随实时草稿与当前修改对象</span><button aria-label="跟随实时草稿" aria-pressed={follow} className={`switch ${follow ? 'on' : ''}`} onClick={() => onFollow(!follow)}><span /></button></div>
    <div className="follow-control auto-approve-control">
      <div className="auto-approve-label">
        <span><Sparkles size={14} /> 免审核自动合入模式 (Auto-Approve)</span>
        <p className="auto-approve-scope">仅对当前账号在本篇文稿开启后新建且无需复审的提案生效；存量、更早建立或正式稿变更后的提案仍需人工确认。</p>
      </div>
      <button
        aria-label="免审核自动合入"
        aria-pressed={autoApprove.enabled}
        disabled={!canReview}
        className={`switch ${autoApprove.enabled ? 'on' : ''}`}
        onClick={() => {
          const next = !autoApprove.enabled;
          autoApprove.setEnabled(next);
          notify(next ? '已对当前账号与本篇文稿开启免审核：仅开启后新建且无需复审的提案将自动合入，存量草稿仍需人工确认' : '已关闭本篇文稿的免审核模式：修改需人工逐项审阅确认');
        }}
      >
        <span />
      </button>
    </div>
    <div className="panel-section proposal-section"><div className="section-title"><span>修改提案</span><span className="count-badge">{pendingCount}</span></div>
      {!proposals.length && <div className="empty-agent"><GitCompareArrows size={29} /><strong>你的创作，你来决定</strong><p>Agent 提交修改后，可以逐项查看变化，再应用到正式文稿。</p></div>}
      {proposals.map(proposal => {
        const previewStale = isProposalPreviewStale(proposal, deck.revision);
        const needsReview = isProposalNeedsReview(proposal, deck.revision);
        const isRefreshing = refreshingProposalIds.includes(proposal.id);
        const baseRev = proposalEffectiveBaseRevision(proposal);
        const originRev = proposalEffectiveOriginRevision(proposal);
        return <article
          key={proposal.id}
          data-testid="proposal-card"
          data-proposal-id={proposal.id}
          data-proposal-stale={previewStale ? 'true' : undefined}
          data-proposal-needs-review={needsReview ? 'true' : undefined}
          className={`proposal-card ${previewId === proposal.id ? 'previewing' : ''}`}
        >
          <div className="proposal-top">
            <span>
              <span className={`status-pill ${proposal.status}`}>{statusLabels[proposal.status]}</span>
              {(previewStale || needsReview) && <span className="proposal-queue-tag">{previewStale ? '预览已过期' : '需人工复审'}</span>}
            </span>
            <time>{timeLabel(proposal.createdAt)}</time>
          </div>
          <h3>{proposal.title}</h3><p className="proposal-author"><Sparkles size={12} /> {proposal.actor.name} · {proposal.details.length} 项修改</p>
          {previewStale && (
            <div className="proposal-stale-banner" role="status">
              <span>正式稿已更新至 v{deck.revision}（当前缓存基于 v{baseRev ?? '旧版'}），请刷新合并预览后再确认。</span>
              {onRefreshProposal && (
                <button type="button" className="proposal-refresh-btn" disabled={isRefreshing} onClick={() => onRefreshProposal(proposal)}>
                  <RefreshCw size={11} className={isRefreshing ? 'spin' : ''} />
                  {isRefreshing ? '刷新中…' : '刷新合并预览'}
                </button>
              )}
            </div>
          )}
          {!previewStale && needsReview && (
            <div className="proposal-review-banner" role="status">
              <span>正式稿已由 v{originRev ?? '旧版'} 更新至 v{deck.revision}，已按最新正式稿重放预览，请再次确认。</span>
              {onRefreshProposal && (
                <button type="button" className="proposal-refresh-btn" disabled={isRefreshing} onClick={() => onRefreshProposal(proposal)}>
                  <RefreshCw size={11} className={isRefreshing ? 'spin' : ''} />
                  {isRefreshing ? '刷新中…' : '重新刷新'}
                </button>
              )}
            </div>
          )}
          <DraftProgress
            proposal={proposal}
            blocks={resolveEffectiveBlocks(proposal, blocksOverrides[proposal.id], exactDetailProposal)}
            workflow={workflows?.find(w => w.draftId === proposal.id) ?? null}
            events={events}
            canStop={canReview && (canManage || proposal.stream?.ownerId === userId)}
            onStop={() => onStopDraft(proposal)}
          />
          <div className="change-list">{proposal.details.map((detail, index) => <div className="change-item" key={index}>
            <button className="change-label" onClick={() => onPreview(proposal, detail)} title="定位这项修改"><ChevronRight size={12} />{detail.label}</button>
            {detail.before !== undefined && <div className="diff-before">{detail.before || '空内容'}</div>}
            {detail.after !== undefined && <div className="diff-after">{detail.after || '空内容'}</div>}
          </div>)}</div>
          {!previewStale && proposal.replayConflict && (
            <p className="proposal-error">与最新正式稿（v{proposal.replayConflict.revision}）冲突：{proposal.replayConflict.message}，正式文稿已保留。</p>
          )}
          {!previewStale && proposal.overlaps && proposal.overlaps.length > 0 && (
            <div className="proposal-overlap-box" data-testid="proposal-overlap-warning" role="alert">
              <strong>同页新文字重叠提示（{proposal.overlaps.length} 项）</strong>
              {proposal.overlaps.map(overlap => (
                <button
                  key={overlap.id}
                  type="button"
                  className="proposal-overlap-item"
                  onClick={() => onPreview(proposal, {
                    type: 'setGeometry',
                    slideId: overlap.slideId,
                    objectId: overlap.objectIds[0],
                    objectIds: overlap.objectIds,
                    label: overlap.message,
                  })}
                >
                  <AlertCircle size={12} />
                  <span>{overlap.message}</span>
                </button>
              ))}
            </div>
          )}
          {proposal.error && <p className="proposal-error">{proposal.error}，正式文稿已保留。</p>}
          {proposal.warningCount > 0 && <p className="proposal-warning">{proposal.warningCount} 项版式提醒，请检查预览。</p>}
          <button className="preview-proposal" onClick={() => onPreview(proposal)}><Eye size={13} /> {proposal.status === 'building' ? '观察实时草稿' : '查看草稿预览'}</button>
          {(proposal.status === 'pending' || proposal.status === 'stopped') && (() => {
            const gate = evaluateApprovalGate?.(proposal);
            const applyDisabled = gate ? !gate.canApprove : (!canReview || processing === proposal.id || !proposal.operationCount);
            const showConfirmCheck = Boolean(gate?.needsExplicitReviewConfirm && previewId === proposal.id);
            const checked = Boolean(gate && confirmedReviewKey === gate.reviewConfirmKey);
            return (
              <>
                {showConfirmCheck && gate && onConfirmReviewKey && (
                  <label className="proposal-review-confirm-check" data-testid="proposal-review-confirm-checkbox">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => onConfirmReviewKey(e.target.checked ? gate.reviewConfirmKey : null)}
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
                      ? (needsReview ? '确认合并部分草稿' : '应用已完成部分')
                      : (needsReview ? '再次确认并应用' : '应用修改')}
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
        </article>;
      })}
      {proposalFeedError && <p className="proposal-error" role="alert">{proposalFeedError}</p>}
      {hasMoreProposals && onLoadMoreProposals && (
        <button type="button" className="load-more-proposals" disabled={loadingMoreProposals} onClick={onLoadMoreProposals}>
          {loadingMoreProposals ? '正在加载更早记录…' : '加载更早记录'}
        </button>
      )}
    </div>
    <section className="panel-section activity-section"><div className="section-title"><span>实时操作记录</span><span className="live-dot" /></div>
      {!agentEvents.length && <p className="muted">Agent 的真实工具操作和修改结果会显示在这里。</p>}
      {agentEvents.map(event => {
        const tool = toolLabels[String(event.data.tool)] ?? String(event.data.tool ?? '');
        const finished=events.some(e=>e.data.callId&&e.data.callId===event.data.callId&&['agent.tool.completed','agent.tool.failed'].includes(e.kind)),closed=tasks.some(t=>t.agentId===event.actor.id&&!['queued','running'].includes(t.status));
        const label = event.kind === 'visual.workflow.changed' ? String(event.data.label ?? `视觉设计进度 · ${event.data.stage ?? '更新'}`) : event.kind === 'proposal.progress' ? formatProposalProgressEventLabel(event) : event.kind === 'proposal.rebased' ? (event.data.reviewRequired ? '正式稿已更新，已刷新合并预览待确认' : '已保留同期人工修改，草稿继续生成') : event.kind === 'proposal.started' ? '开始逐组生成草稿' : event.kind === 'proposal.stopped' ? '生成已停止，已完成部分保留' : event.kind === 'proposal.ready' ? '整份草稿生成完成，等待审阅' : event.kind === 'proposal.applied' ? '修改已应用到正式文稿'
          : event.kind === 'proposal.rejected' ? '用户拒绝了修改' : event.kind === 'proposal.conflict' ? '目标内容已变化，已阻止覆盖'
          : `${tool}${event.kind.endsWith('started') ? finished?' · 已开始':closed?' · 调用已中断':' · 执行中' : event.kind.endsWith('failed') ? ' · 失败' : ' · 完成'}`;
        const failed = event.kind.endsWith('failed') || event.kind.endsWith('conflict');
        const working = event.kind.endsWith('started')&&!finished&&!closed;
        const Icon = failed ? AlertCircle : working ? Clock3 : CheckCircle2;
        return <div className="activity-item" key={event.id}><span className={`activity-dot ${failed ? 'error' : working ? 'working' : event.kind === 'proposal.applied' ? 'applied' : ''}`}><Icon size={13} /></span><div><span>{label}</span><time>{timeLabel(event.at)}</time></div></div>;
      })}
    </section>
  </div>;
}
