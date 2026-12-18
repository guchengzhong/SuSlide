import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  GitCompareArrows,
  Layers,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { slideScoreWeights, type Deck, type SlideReviewScores, type VisualWorkflowStage } from '@suslide/document';
import type { summarizeVisualWorkflow } from '../../api/src/visual-workflow.ts';
import type { Proposal, ProposalSummary } from '../../api/src/store.ts';
import { api } from './api.ts';
import { classifyVisionVerificationBadge } from './designMethodLibrary.ts';
import { buildVisualDesignSpecPanelView } from './designSpecPanelModel.ts';
import { uid } from './useWorkspace.ts';
import './VisualDesignPanel.css';

export type VisualWorkflowSummary = ReturnType<typeof summarizeVisualWorkflow>;

const stageLabels: Record<VisualWorkflowStage, string> = {
  art_direction: '艺术指导与构思',
  content: '内容叙事',
  illustration: '图形与插画',
  data_chart: '数据与图表',
  page_render: '单页渲染',
  visual_review: '看图八维审查',
  rework: '返工优化',
  human_review: '人工复核',
  overview: '整稿缩略图总览',
  ready: '总览通过 · 待审就绪',
};

const slideStatusLabels: Record<string, string> = {
  planned: '待绘制',
  drafted: '已落草稿',
  rendered: '已渲染待审',
  rework_required: '待返工',
  rework_in_progress: '返工中',
  passed: '看图通过',
  needs_human_review: '需人工复核',
};

type Props = {
  deck: Deck;
  userId: string;
  canEdit: boolean;
  canManage: boolean;
  proposals: ProposalSummary[];
  exactDetailProposal?: Proposal | null;
  activityKey: string;
  externalWorkflows?: VisualWorkflowSummary[];
  onReloadWorkflows?: () => Promise<void>;
  onPreviewVariantOnCanvas?: (draftId: string, slideId: string, variantId: string) => void;
  onLocateInDraft?: (draftId: string, slideId: string, objectIds: string[]) => void;
  onLocate: (slideId: string, objectIds: string[]) => void;
  onOpenProposal: (proposalId: string) => void;
  refreshTasks: () => Promise<void>;
  notify: (text: string) => void;
};

export function VisualDesignPanel({
  deck,
  userId,
  canEdit,
  canManage,
  proposals,
  exactDetailProposal,
  activityKey,
  externalWorkflows,
  onReloadWorkflows,
  onPreviewVariantOnCanvas,
  onLocateInDraft,
  onLocate,
  onOpenProposal,
  refreshTasks,
  notify,
}: Props) {
  const [internalWorkflows, setInternalWorkflows] = useState<VisualWorkflowSummary[]>([]);
  const workflows = externalWorkflows ?? internalWorkflows;
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackSlideId, setFeedbackSlideId] = useState<string>('');
  const [feedbackComment, setFeedbackComment] = useState('');
  const [feedbackRework, setFeedbackRework] = useState(false);
  const [takeoverConfirmOpen, setTakeoverConfirmOpen] = useState(false);
  const [takeoverChecked, setTakeoverChecked] = useState(false);
  const [compareSlideIds, setCompareSlideIds] = useState<Record<string, boolean>>({});
  const [variantConfirm, setVariantConfirm] = useState<{ slideId: string; variantId: string; label: string } | null>(null);
  const internalReqSeqRef = useRef(0);
  const internalAppliedSeqRef = useRef(0);
  const deckIdRef = useRef(deck.id);
  deckIdRef.current = deck.id;

  useEffect(() => {
    setSelectedDraftId(prev =>
      prev && workflows.some(w => w.draftId === prev) ? prev : (workflows[0]?.draftId ?? null),
    );
  }, [workflows]);

  const loadWorkflows = useCallback(async () => {
    if (onReloadWorkflows) {
      await onReloadWorkflows();
      return;
    }
    const targetDeckId = deck.id;
    const reqSeq = ++internalReqSeqRef.current;
    try {
      const res = await api<{ workflows: VisualWorkflowSummary[] }>(`/api/decks/${targetDeckId}/visual-workflows`);
      if (deckIdRef.current !== targetDeckId || reqSeq < internalAppliedSeqRef.current) return;
      internalAppliedSeqRef.current = reqSeq;
      setInternalWorkflows(res.workflows);
    } catch {
      // Keep previously loaded workflow snapshot on transient disconnect
    }
  }, [deck.id, onReloadWorkflows]);

  useEffect(() => {
    if (!externalWorkflows) {
      void loadWorkflows();
    }
  }, [loadWorkflows, activityKey, externalWorkflows]);

  useEffect(() => {
    if (externalWorkflows) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (!detail?.deckId || detail.deckId === deck.id) {
        void loadWorkflows();
      }
    };
    window.addEventListener('mappt.visual.changed', handler);
    return () => window.removeEventListener('mappt.visual.changed', handler);
  }, [deck.id, loadWorkflows, externalWorkflows]);

  if (!workflows.length) return null;

  const wf = workflows.find(w => w.draftId === selectedDraftId) ?? workflows[0];
  const linkedProposal = proposals.find(p => p.id === wf.draftId);
  const canControl = canEdit && (canManage || wf.ownerId === userId);
  const proposalClosed = linkedProposal && ['applied', 'rejected', 'conflict'].includes(linkedProposal.status);

  async function runControl(
    action: 'pause' | 'resume' | 'takeover' | 'approve_slide_review',
    extra: { confirm?: boolean; slideId?: string; reason?: string } = {},
  ) {
    if (!canControl || busyAction) return;
    setBusyAction(action);
    setError('');
    try {
      await api(`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/control`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: uid(`vctrl_${action}`),
          action,
          ...extra,
        }),
      });
      if (action === 'takeover') {
        setTakeoverConfirmOpen(false);
        setTakeoverChecked(false);
        notify('已确认人工接管：自动改写已锁定，当前待审草稿完整保留供您审阅或手工微调。');
      } else if (action === 'pause') {
        notify('已暂停逐页视觉设计工作流。');
      } else if (action === 'resume') {
        notify('已恢复逐页视觉设计工作流。');
      } else {
        notify('已人工复核确认该页。');
      }
      await Promise.all([loadWorkflows(), refreshTasks()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未成功，请刷新后重试');
    } finally {
      setBusyAction(null);
    }
  }

  async function submitFeedback() {
    if (!canEdit || !feedbackComment.trim() || busyAction) return;
    setBusyAction('feedback');
    setError('');
    try {
      await api(`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/feedback`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: uid('vfb'),
          ...(feedbackSlideId ? { slideId: feedbackSlideId } : {}),
          comment: feedbackComment.trim(),
          requestRework: feedbackRework && Boolean(feedbackSlideId),
        }),
      });
      setFeedbackComment('');
      setFeedbackRework(false);
      setFeedbackOpen(false);
      notify('已提交视觉反馈并持久化到工作流记录。');
      await loadWorkflows();
    } catch (e) {
      setError(e instanceof Error ? e.message : '反馈提交失败');
    } finally {
      setBusyAction(null);
    }
  }

  async function confirmSelectVariant() {
    if (!variantConfirm || !canControl || busyAction) return;
    setBusyAction('variant');
    setError('');
    try {
      await api(`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/variants/select`, {
        method: 'POST',
        headers: { 'X-Mappt-User': userId },
        body: JSON.stringify({
          idempotencyKey: uid('vsel_web'),
          slideId: variantConfirm.slideId,
          variantId: variantConfirm.variantId,
          ...(linkedProposal?.version !== undefined ? { expectedVersion: linkedProposal.version } : {}),
        }),
      });
      notify(`已将方案《${variantConfirm.label}》写入待审草稿（正式稿保持不变，确认应用后可一次撤销）。`);
      setVariantConfirm(null);
      onOpenProposal(wf.draftId);
      await Promise.all([loadWorkflows(), refreshTasks()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换候选方案失败，请刷新草稿版本后重试');
    } finally {
      setBusyAction(null);
    }
  }

  const matchingDetailProposal =
    exactDetailProposal &&
    exactDetailProposal.id === wf.draftId &&
    exactDetailProposal.deckId === deck.id &&
    (linkedProposal?.version === undefined || exactDetailProposal.version === linkedProposal.version)
      ? exactDetailProposal
      : null;
  const specView = buildVisualDesignSpecPanelView(wf, deck, {
    proposalDraft: matchingDetailProposal?.draft ?? null,
    proposalVersion: matchingDetailProposal?.version,
    expectedProposalVersion: linkedProposal?.version,
  });
  const specSlideMap = new Map((specView?.slideItems ?? []).map(item => [item.planIndex, item]));
  const previewVersionTag = `${wf.version}_${wf.draftVersion ?? linkedProposal?.version ?? 0}`;
  const scoreKeys = Object.keys(slideScoreWeights) as (keyof SlideReviewScores)[];

  return (
    <section className="visual-design-panel" data-testid="visual-design-panel">
      <div className="section-title">
        <span>
          <Sparkles size={13} /> 逐页视觉检查
        </span>
        <button type="button" onClick={() => void loadWorkflows()} title="刷新计划与真实进度">
          <RefreshCw size={12} /> 刷新
        </button>
      </div>

      {workflows.length > 1 && (
        <select
          aria-label="选择视觉设计记录"
          value={wf.draftId}
          onChange={e => setSelectedDraftId(e.target.value)}
        >
          {workflows.map(item => (
            <option key={item.draftId} value={item.draftId}>
              {item.designMode === 'studio' ? '专业工作室' : '精细逐页'} · {item.plan?.goal.slice(0, 26) ?? '构思规划中'} (v{item.version})
            </option>
          ))}
        </select>
      )}

      <article className="visual-workflow-card" data-workflow-draft={wf.draftId} data-workflow-stage={wf.stage}>
        <div className="visual-wf-header">
          <span className={`visual-mode-badge ${wf.designMode}`}>
            {wf.designMode === 'studio' ? '专业工作室' : '精细逐页'}
          </span>
          <span className="visual-stage-badge">{stageLabels[wf.stage]}</span>
          {wf.slides.length > 0 && (
            <span className="task-pill">
              第 {Math.min(wf.activeSlideIndex + 1, wf.slides.length)} / {wf.slides.length} 页
            </span>
          )}
          {wf.control.state === 'paused' && <span className="task-pill warn">已暂停</span>}
          {wf.control.state === 'human_takeover' && <span className="task-pill warn">已人工接管</span>}
          {(() => {
            const visionBadge = classifyVisionVerificationBadge(wf);
            return (
              <span
                className={`visual-vision-badge ${visionBadge.state}`}
                data-vision-state={visionBadge.state}
                title={visionBadge.detail}
              >
                {visionBadge.label}
              </span>
            );
          })()}
        </div>

        {wf.slides.some(slide => slide.status === 'needs_human_review' || slide.reviews.at(-1)?.hardCheck.findings.length) && (
          <div className="check-visual-issues" aria-label="需关注的草稿页">
            {wf.slides.map(slide => {
              const findings = slide.reviews.at(-1)?.hardCheck.findings ?? [];
              if (!findings.length && slide.status !== 'needs_human_review') return null;
              const id = slide.boundSlideId;
              return <button type="button" key={slide.planIndex} disabled={!id}
                onClick={() => {
                  if (!id) return;
                  if (onLocateInDraft) onLocateInDraft(wf.draftId, id, []);
                  else { onOpenProposal(wf.draftId); onLocate(id, []); }
                }}>
                第 {slide.planIndex + 1} 页 · {findings[0]?.message || '需要人工复核'}
              </button>;
            })}
          </div>
        )}
        <details className="task-description">
          <summary>设计目标与规范</summary>
        {wf.plan ? (
          <div className="visual-goal-box">
            <div>
              <strong>设计目标：</strong>
              <span>{wf.plan.goal}</span>
            </div>
            <div>
              <strong>受众：</strong>
              <span>{wf.plan.audience}</span> · <strong>故事线：</strong>
              <span>{wf.plan.storyline}</span>
            </div>
            <div className="visual-palette-swatches" aria-label="设计配色与字体">
              <strong>{wf.plan.palette.name}</strong>
              {(
                [
                  ['底色', wf.plan.palette.background],
                  ['标题', wf.plan.palette.heading],
                  ['正文', wf.plan.palette.text],
                  ['强调', wf.plan.palette.accent],
                  ['辅色', wf.plan.palette.softAccent],
                ] as const
              ).map(([name, hex]) => (
                <span className="visual-swatch" key={name}>
                  <i style={{ background: hex }} />
                  {name} {hex}
                </span>
              ))}
              <span>
                · 标题 {wf.plan.typography.slideTitlePt}pt / 正文 {wf.plan.typography.bodyPt}pt
              </span>
            </div>
            {specView && (
              <div className="visual-spec-strip" aria-label="整稿设计规范与视觉节奏">
                <div className="visual-spec-meta-row">
                  <span className="visual-spec-domain">{specView.domainLabel}规范</span>
                  <span>字体：{specView.typographySummary}</span>
                  {!specView.isSingleSlide && <span className="visual-spec-counts">节奏：{specView.rhythmCountsSummary}</span>}
                </div>
                {specView.slideItems.length > 0 && (
                  <div className="visual-rhythm-track" role="list" aria-label="每页视觉节奏序列">
                    {specView.slideItems.map(item => {
                      const hasWarn = item.deviations.length > 0 || item.whitespaceOutOfBand === 'dense';
                      return (
                        <button
                          key={item.planIndex}
                          type="button"
                          role="listitem"
                          className={`visual-rhythm-pill rhythm-${item.rhythm} ${hasWarn ? 'has-warn' : ''}`}
                          title={`P${item.planIndex + 1} ${item.title} · ${item.rhythmLabel}（${item.compositionLabel}）${
                            item.measuredWhitespaceText ? ` · ${item.measuredWhitespaceText}` : ` · 目标留白 ${item.targetWhitespaceText}`
                          }`}
                          disabled={!item.boundSlideId}
                          onClick={() => {
                            if (!item.boundSlideId) return;
                            if (onLocateInDraft) onLocateInDraft(wf.draftId, item.boundSlideId, []);
                            else {
                              onOpenProposal(wf.draftId);
                              onLocate(item.boundSlideId, []);
                            }
                          }}
                        >
                          <span>P{item.planIndex + 1}</span>
                          <strong>{item.rhythmLabel}</strong>
                          {hasWarn && <em aria-label="存在规范偏差">!</em>}
                        </button>
                      );
                    })}
                  </div>
                )}
                {specView.deckDeviations.length > 0 && (
                  <details className="visual-spec-alerts" open={specView.deckDeviations.length <= 2}>
                    <summary>
                      规范与节奏偏差提示（{specView.deckDeviations.length} 项：
                      {[...new Set(specView.deckDeviations.map(d => d.shortLabel))].join(' / ')}）
                    </summary>
                    <ul className="visual-evidence-list">
                      {specView.deckDeviations.map((d, idx) => (
                        <li key={`${d.code}_${idx}`}>
                          <strong>[{d.shortLabel}]</strong> {d.message} — {d.suggestion}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="muted">正在生成整稿设计规划…</p>
        )}

        </details>
        {wf.citedPreferences.length > 0 ? (
          <div className="task-group-meta">
            <strong>已引用个人风格偏好：</strong>
            {wf.citedPreferences.map(p => p.summary).join('；')}
          </div>
        ) : wf.citedPreferencesRedacted && wf.citedPreferenceCount > 0 ? (
          <div className="task-group-meta">
            <strong>个人风格偏好：</strong>
            任务创建者已引用 {wf.citedPreferenceCount} 条个人偏好（仅创建者本人可见）
          </div>
        ) : null}

        {wf.referenceProfile && (
          <details className="task-description">
            <summary>参考稿可解释版式特征（{wf.referenceProfile.slideCount} 页 · 不含原稿文字与素材）</summary>
            <ul className="visual-evidence-list">
              {wf.referenceProfile.explanations.map((exp, idx) => (
                <li key={idx}>{exp}</li>
              ))}
            </ul>
          </details>
        )}

        {!proposalClosed && (
          <div className="visual-controls-bar">
            <button type="button" onClick={() => onOpenProposal(wf.draftId)}>
              <Eye size={11} /> 查看待审草稿
            </button>
            {canControl && wf.control.state === 'active' && wf.stage !== 'ready' && (
              <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('pause')}>
                <Pause size={11} /> 暂停
              </button>
            )}
            {canControl && wf.control.state === 'paused' && (
              <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('resume')}>
                <Play size={11} /> 继续执行
              </button>
            )}
            {canEdit && (
              <button type="button" onClick={() => setFeedbackOpen(v => !v)}>
                <MessageSquarePlus size={11} /> 提交反馈
              </button>
            )}
            {canControl && wf.control.state !== 'human_takeover' && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setTakeoverConfirmOpen(v => !v);
                  setTakeoverChecked(false);
                }}
              >
                <ShieldAlert size={11} /> 人工接管
              </button>
            )}
          </div>
        )}

        {takeoverConfirmOpen && canControl && (
          <div className="visual-takeover-confirm" role="region" aria-label="人工接管确认">
            <strong>确认人工接管当前视觉草稿</strong>
            <span>接管后将停止后台自动任务并禁止 Agent 继续自动改写本草稿；已完成内容保留在待审草稿中，您可审阅应用（支持一次撤销）或直接手工编辑。</span>
            <label className="task-continue-confirm">
              <input
                type="checkbox"
                checked={takeoverChecked}
                onChange={e => setTakeoverChecked(e.target.checked)}
              />
              <span>我确认停止自动生成并人工接管此草稿</span>
            </label>
            <div className="task-continue-actions">
              <button
                type="button"
                className="confirm-btn"
                disabled={!takeoverChecked || Boolean(busyAction)}
                onClick={() => void runControl('takeover', { confirm: true })}
              >
                <Check size={11} /> 确认人工接管
              </button>
              <button type="button" onClick={() => setTakeoverConfirmOpen(false)}>
                取消
              </button>
            </div>
          </div>
        )}

        {feedbackOpen && canEdit && (
          <div className="visual-feedback-box" role="region" aria-label="提交视觉反馈">
            <select
              aria-label="反馈目标页面"
              value={feedbackSlideId}
              onChange={e => setFeedbackSlideId(e.target.value)}
            >
              <option value="">针对整份设计方案</option>
              {wf.slides
                .filter(s => Boolean(s.boundSlideId))
                .map(s => (
                  <option key={s.boundSlideId} value={s.boundSlideId}>
                    第 {s.planIndex + 1} 页 · {s.planned.title}
                  </option>
                ))}
            </select>
            <textarea
              aria-label="视觉反馈内容"
              placeholder="输入具体的构图、配色、留白或重点突出建议…"
              maxLength={1200}
              value={feedbackComment}
              onChange={e => setFeedbackComment(e.target.value)}
            />
            {feedbackSlideId && (
              <label className="task-continue-confirm">
                <input
                  type="checkbox"
                  checked={feedbackRework}
                  onChange={e => setFeedbackRework(e.target.checked)}
                />
                <span>将该页标记为需要返工重绘</span>
              </label>
            )}
            <div className="task-continue-actions">
              <button
                type="button"
                className="confirm-btn"
                disabled={!feedbackComment.trim() || Boolean(busyAction)}
                onClick={() => void submitFeedback()}
              >
                提交反馈
              </button>
              <button type="button" onClick={() => setFeedbackOpen(false)}>
                收起
              </button>
            </div>
          </div>
        )}

        {variantConfirm && canControl && (
          <div className="visual-takeover-confirm" role="alertdialog" aria-label="切换候选方案确认">
            <strong>确认采用候选方案《{variantConfirm.label}》？</strong>
            <span>该方案将替换待审草稿中对应页面的元素，不会直接提交到正式文稿。正式应用后仍可一次撤销。</span>
            <div className="task-continue-actions">
              <button
                type="button"
                className="confirm-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void confirmSelectVariant()}
              >
                <Check size={11} /> 确认写入待审草稿
              </button>
              <button type="button" onClick={() => setVariantConfirm(null)}>
                取消
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="task-error" role="alert">
            <AlertCircle size={11} /> {error}
          </p>
        )}

        {wf.slides.length > 0 && (
          <div className="visual-slide-list" aria-label="逐页设计与评分记录">
            {wf.slides.map(s => {
              const latestReview = s.reviews[s.reviews.length - 1];
              const slideVariants = s.boundSlideId ? (wf.variantsBySlide[s.boundSlideId] ?? []) : [];
              const distinctVariantCount = new Set(slideVariants.map(v => v.contentFingerprint)).size;
              const comparedDistinctCount = new Set(
                slideVariants.filter(v => v.compared).map(v => v.contentFingerprint),
              ).size;
              const isStudioKeySlide = wf.designMode === 'studio' && s.planned.keySlide;
              const selectedVariantCompared = Boolean(
                s.selectedVariantId && slideVariants.some(v => v.variantId === s.selectedVariantId && v.compared),
              );
              const studioApproveBlocked =
                isStudioKeySlide &&
                (distinctVariantCount < 2 || comparedDistinctCount < 2 || !selectedVariantCompared);
              const showCompare = Boolean(s.boundSlideId && compareSlideIds[s.boundSlideId]);
              const slideSpecItem = specSlideMap.get(s.planIndex);
              const variantCmp =
                slideSpecItem?.variantComparison ??
                (s.boundSlideId ? (wf.variantComparisons?.[s.boundSlideId] ?? null) : null);

              return (
                <div
                  key={s.planIndex}
                  className={`visual-slide-item ${s.planIndex === wf.activeSlideIndex ? 'active' : ''}`}
                >
                  <div className="visual-slide-top">
                    <strong>
                      P{s.planIndex + 1} · {s.planned.title}
                    </strong>
                    {s.planned.keySlide && <span className="task-pill">关键页</span>}
                    <span className={`visual-slide-status ${s.status}`}>
                      {slideStatusLabels[s.status] ?? s.status}
                      {s.reworkCount > 0 ? ` · 返工 ${s.reworkCount}/2` : ''}
                    </span>
                    {s.boundSlideId && (
                      <button
                        type="button"
                        style={{ marginLeft: 'auto', fontSize: '10px', color: '#6c4694' }}
                        onClick={() => {
                          if (onLocateInDraft) {
                            onLocateInDraft(wf.draftId, s.boundSlideId!, []);
                          } else {
                            onOpenProposal(wf.draftId);
                            onLocate(s.boundSlideId!, []);
                          }
                        }}
                      >
                        定位画布
                      </button>
                    )}
                  </div>

                  <div className="task-group-meta">
                    意图：{s.planned.intent} ｜ 构图：{s.planned.composition}
                  </div>

                  {slideSpecItem && (
                    <div className="visual-slide-spec-box" aria-label={`第 ${s.planIndex + 1} 页节奏与规范`}>
                      <div className="visual-slide-spec-pills">
                        <span className={`visual-rhythm-tag rhythm-${slideSpecItem.rhythm}`}>
                          {slideSpecItem.rhythmLabel}节奏
                        </span>
                        <span className="visual-comp-tag">{slideSpecItem.compositionLabel}</span>
                        <span className={`visual-ws-tag ws-${slideSpecItem.whitespaceOutOfBand}`}>
                          {slideSpecItem.measuredWhitespaceText ?? `目标留白 ${slideSpecItem.targetWhitespaceText}`}
                        </span>
                        {slideSpecItem.deviations.map((dev, di) => (
                          <span key={`${dev.code}_${di}`} className="visual-deviation-chip" title={dev.suggestion}>
                            {dev.shortLabel}
                          </span>
                        ))}
                      </div>
                      <div className="visual-slide-role-line">
                        视觉分工：{slideSpecItem.visualRole}
                      </div>
                      {slideSpecItem.deviations.length > 0 && (
                        <div className="visual-slide-deviation-note">
                          {slideSpecItem.deviations[0].message}（建议：{slideSpecItem.deviations[0].suggestion}）
                        </div>
                      )}
                    </div>
                  )}

                  {latestReview && (
                    <details className="task-description">
                      <summary>
                        高级评分与依据（{latestReview.visionStatus === 'verified' ? '真实读图已验证' : '视觉不可读 · 仅硬检查'}）
                      </summary>
                      <p>校准 {latestReview.calibratedScore} 分 · 自评 {latestReview.selfScoreTotal} · 硬上限 {latestReview.hardCheck.hardScoreCap}</p>
                      <div className="visual-score-grid">
                        {scoreKeys.map(k => (
                          <div className="visual-score-cell" key={k}>
                            <span>{slideScoreWeights[k].label}</span>
                            <strong>
                              {latestReview.selfScores[k]}/{slideScoreWeights[k].max}
                            </strong>
                          </div>
                        ))}
                      </div>
                      <p style={{ margin: '4px 0 2px' }}>
                        <strong>批评意见：</strong>
                        {latestReview.critique}
                      </p>
                      <ul className="visual-evidence-list">
                        {latestReview.evidence.map((ev, i) => (
                          <li key={i}>{ev}</li>
                        ))}
                        {latestReview.hardCheck.findings.map((f, i) => (
                          <li key={`hf_${i}`}>
                            [{f.severity === 'error' ? '硬检查拦截' : '硬检查提醒'}] {f.message}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {s.status === 'needs_human_review' && s.boundSlideId && canControl && !proposalClosed && (
                    <div className="visual-controls-bar">
                      <button
                        type="button"
                        disabled={Boolean(busyAction) || studioApproveBlocked}
                        title={
                          studioApproveBlocked
                            ? '专业模式关键页需先具备至少 2 套不同候选方案、完成并排对比并选定方案后方可人工认可'
                            : undefined
                        }
                        onClick={() => void runControl('approve_slide_review', { slideId: s.boundSlideId })}
                      >
                        <Check size={11} /> 人工复核确认本页通过
                      </button>
                      {studioApproveBlocked && (
                        <span className="tiny-label">
                          专业模式关键页需至少 2 套可区分方案且完成并排对比选定后方可认可
                        </span>
                      )}
                    </div>
                  )}

                  {slideVariants.length > 0 && s.boundSlideId && (
                    <div className="visual-variants-block">
                      <div className="visual-slide-top">
                        <span className="tiny-label">
                          <Layers size={11} /> 候选方案（{distinctVariantCount} 套可区分方案
                          {comparedDistinctCount >= 2 ? ` · 已对比 ${comparedDistinctCount} 套` : ''}）
                        </span>
                        {distinctVariantCount >= 2 && (
                          <button
                            type="button"
                            style={{ marginLeft: 'auto', fontSize: '10px', color: '#6c4694' }}
                            onClick={() =>
                              setCompareSlideIds(prev => ({
                                ...prev,
                                [s.boundSlideId!]: !prev[s.boundSlideId!],
                              }))
                            }
                          >
                            <GitCompareArrows size={11} /> {showCompare ? '收起并排对比图' : '并排渲染对比'}
                          </button>
                        )}
                      </div>

                      {isStudioKeySlide && comparedDistinctCount < 2 && (
                        <div className="tiny-label">
                          {distinctVariantCount < 2
                            ? '专业模式关键页至少需要 2 套内容可区分的候选方案（相同方案不重复计入）。'
                            : '专业模式关键页须先并排渲染对比至少 2 套不同候选方案后，方可选用方案或人工认可。'}
                        </div>
                      )}

                      {variantCmp && slideVariants.length >= 2 && (
                        <div
                          className={`visual-variant-diff-box ${variantCmp.status}`}
                          aria-label="候选方案构图差异分析"
                        >
                          <div className="visual-variant-diff-head">
                            <strong>
                              {variantCmp.status === 'similar_skeleton' ? '候选骨架相似提示：' : '候选构图差异：'}
                            </strong>
                            <span>{variantCmp.summary}</span>
                          </div>
                          <div className="visual-variant-diff-dims">
                            {variantCmp.dimensionDiffs.focalPosition} ｜ {variantCmp.dimensionDiffs.whitespaceAndDensity}
                          </div>
                          {variantCmp.suggestions.length > 0 && (
                            <ul className="visual-evidence-list">
                              {variantCmp.suggestions.slice(0, 2).map((sug, si) => (
                                <li key={si}>{sug}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {showCompare && (
                        <img
                          className="visual-compare-img"
                          alt={`第 ${s.planIndex + 1} 页多方案并排对比`}
                          src={`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/slides/${s.boundSlideId}/variants-compare.png?v=${previewVersionTag}`}
                          onLoad={() => {
                            if (comparedDistinctCount < 2) {
                              void loadWorkflows();
                            }
                          }}
                        />
                      )}

                      <div className="visual-variants-grid">
                        {slideVariants.map(v => {
                          const isSelected = s.selectedVariantId === v.variantId;
                          const studioSelectBlocked =
                            isStudioKeySlide && (distinctVariantCount < 2 || comparedDistinctCount < 2 || !v.compared);
                          return (
                            <div
                              key={v.variantId}
                              className={`visual-variant-card ${isSelected ? 'selected' : ''}`}
                            >
                              <img
                                loading="lazy"
                                alt={v.label}
                                style={onPreviewVariantOnCanvas ? { cursor: 'pointer' } : undefined}
                                title={onPreviewVariantOnCanvas ? '点击在主画布实时预览此候选' : undefined}
                                onClick={() =>
                                  onPreviewVariantOnCanvas?.(wf.draftId, s.boundSlideId!, v.variantId)
                                }
                                src={`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/variants/${v.variantId}/preview.png?v=${previewVersionTag}`}
                              />
                              <strong>{v.label}</strong>
                              <span className="tiny-label">
                                {v.elementCount} 元素
                                {v.compared ? ' · 已对比' : ''}
                              </span>
                              <details><summary>方案说明与评分</summary><span className="tiny-label">硬检查 {v.hardCheck.hardScoreCap} 分 · {v.rationale}</span></details>
                              {canControl && !proposalClosed && (
                                <button
                                  type="button"
                                  disabled={isSelected || Boolean(busyAction) || studioSelectBlocked}
                                  title={
                                    studioSelectBlocked
                                      ? '专业模式关键页请先点击「并排渲染对比」比较至少 2 套不同方案后再选用'
                                      : undefined
                                  }
                                  onClick={() =>
                                    setVariantConfirm({
                                      slideId: s.boundSlideId!,
                                      variantId: v.variantId,
                                      label: v.label,
                                    })
                                  }
                                >
                                  {isSelected ? '当前已选用' : studioSelectBlocked ? '需先并排对比' : '选用此方案'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {(wf.latestContactSheet || wf.overviewReview) && (
          <details className="task-description">
            <summary>整稿真实缩略图总览与跨页节奏审查</summary>
            <img
              className="visual-contact-sheet-img"
              loading="lazy"
              alt="整稿缩略图总览"
              src={`/api/decks/${deck.id}/visual-workflows/${wf.draftId}/contact-sheet.png?v=${previewVersionTag}`}
            />
            {wf.overviewReview && (
              <div className="task-group-meta">
                <div>
                  <strong>整稿校准分：{wf.overviewReview.calibratedOverallScore}/100</strong>（
                  {wf.overviewReview.visionStatus === 'verified' ? '真实读图已验证' : '视觉不可读 · 待人工确认'}）
                </div>
                <div>节奏评价：{wf.overviewReview.rhythmCritique}</div>
                <div>重复构图检查：{wf.overviewReview.duplicateCompositionCheck.notes}</div>
                <div>一致性检查：{wf.overviewReview.consistencyCheck.notes}</div>
              </div>
            )}
          </details>
        )}

        {wf.feedback.length > 0 && (
          <details className="task-description">
            <summary>已提交的人工反馈（{wf.feedback.length} 条）</summary>
            <ul className="visual-evidence-list">
              {wf.feedback.slice(-8).map(f => (
                <li key={f.id}>
                  {f.actor.name}：{f.comment}
                  {f.requestRework ? '（要求返工）' : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </article>
    </section>
  );
}
