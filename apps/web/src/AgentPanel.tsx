import { AlertCircle, Bot, Check, CheckCircle2, ChevronRight, Clock3, Copy, Eye, GitCompareArrows, Link2, Radio, RefreshCw, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Deck, OperationDetail } from '@mappt/document';
import type { EventRecord, Proposal } from '../../api/src/store.ts';
import { IconButton, timeLabel } from './ui.tsx';
import { TaskPanel } from './TaskPanel.tsx';
import type { AgentTask } from '../../api/src/tasks.ts';
import { api } from './api.ts';

const toolLabels: Record<string, string> = {
  presentation_list: '查看文稿列表', presentation_create: '创建文稿', presentation_inspect: '读取页面结构',
  presentation_versions: '查看版本记录', version_inspect: '读取历史内容', version_compare: '比较版本',
  comments_list: '读取页面讨论', comments_get: '读取讨论回复',
  slide_notes_get: '读取演讲者备注',
  image_upload: '上传原图', table_cells_get: '读取表格数据', chart_data_get: '读取图表数据',
  object_get: '读取对象', selection_plan: '规划对象排版', slide_preview: '查看页面预览', proposal_create: '提交修改提案', proposal_status: '查看审阅状态', proposal_validate: '检查修改',
};
const statusLabels = { pending: '待审阅', applied: '已应用', rejected: '已拒绝', conflict: '内容冲突' };
export async function copyCodexInstruction(deck: Deck, notify: (text: string) => void) {
  const prompt = `请通过 Mappt MCP 操作文稿《${deck.title}》（deckId: ${deck.id}）。先读取页面结构和目标对象版本，把第一页标题改为“和 Agent 一起，让想法成为演示”。只改标题，保留其他对象。通过 proposal_create 提交提案并查看预览，等待我在网页批准。`;
  try { await navigator.clipboard.writeText(prompt); notify('已复制 Codex 指令，粘贴到连接 Mappt 的 Codex 会话即可'); }
  catch { notify('剪贴板不可用，请在 Codex 中要求读取当前文稿并提交局部修改提案'); }
}
type Props = { deck: Deck; canReview: boolean; proposals: Proposal[]; events: EventRecord[]; follow: boolean; previewId: string | null;
  userId:string;slideId:string;selectedIds:string[];canRun:boolean;tasks:AgentTask[];refreshTasks:()=>Promise<void>;onTaskCreated:(task:AgentTask)=>void;onTaskProposal:(id:string)=>void;
  processing: string | null; onFollow: (value: boolean) => void; onPreview: (proposal: Proposal, target?: OperationDetail) => void;
  onDecide: (proposal: Proposal, action: 'apply' | 'reject') => void; refresh: () => void; notify: (text: string) => void };
export function AgentPanel({ deck, canReview, proposals, events, follow, previewId, processing, onFollow, onPreview, onDecide, refresh, notify, userId,slideId,selectedIds,canRun,tasks,refreshTasks,onTaskCreated,onTaskProposal }: Props) {
  const [autoApprove, setAutoApprove] = useState(() => localStorage.getItem(`mappt.autoApprove.${deck.id}`) === 'true');
  const autoApproving = useRef<Set<string>>(new Set());

  // 监听并执行免审核自动采纳逻辑
  useEffect(() => {
    if (!autoApprove || !canReview) return;
    const pendingList = proposals.filter(p => p.status === 'pending');
    for (const p of pendingList) {
      if (!autoApproving.current.has(p.id)) {
        autoApproving.current.add(p.id);
        onDecide(p, 'apply');
      }
    }
  }, [proposals, autoApprove, canReview, onDecide]);
  const panel=useRef<HTMLDivElement>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [inputCode, setInputCode] = useState('');
  const [inspectData, setInspectData] = useState<any>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  useEffect(()=>{if(!previewId||panel.current?.querySelector('.task-compose')?.contains(document.activeElement))return;Array.from(panel.current?.querySelectorAll<HTMLElement>('[data-proposal-id]')??[]).find(e=>e.dataset.proposalId===previewId)?.scrollIntoView({block:'nearest'})},[previewId]);
  const agentEvents = events.filter(event => event.actor.role === 'agent' || event.kind.startsWith('proposal.')).slice(0, 25);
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

  return <div ref={panel} className={`agent-panel ${proposals.length ? 'has-proposals' : ''}`}>
    <TaskPanel key={`${userId}:${deck.id}`} deck={deck} userId={userId} slideId={slideId} selectedIds={selectedIds} canRun={canRun} canEdit={canReview} tasks={tasks} refresh={refreshTasks} onCreated={onTaskCreated} onProposal={onTaskProposal} notify={notify}/>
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
    <div className="follow-control"><span><Radio size={14} /> 左侧缩略图标记 Agent 轨迹</span><button aria-label="标记 Agent 轨迹" aria-pressed={follow} className={`switch ${follow ? 'on' : ''}`} onClick={() => onFollow(!follow)}><span /></button></div>
    <div className="follow-control auto-approve-control">
      <span><Sparkles size={14} /> 免审核自动合入模式 (Auto-Approve)</span>
      <button
        aria-label="免审核自动合入"
        aria-pressed={autoApprove}
        className={`switch ${autoApprove ? 'on' : ''}`}
        onClick={() => {
          const next = !autoApprove;
          setAutoApprove(next);
          localStorage.setItem(`mappt.autoApprove.${deck.id}`, String(next));
          notify(next ? '已开启免审核模式：Agent 新提案将自动采纳合入正式文稿' : '已关闭免审核模式：修改需人工逐项审阅确认');
        }}
      >
        <span />
      </button>
    </div>
    <div className="panel-section proposal-section"><div className="section-title"><span>修改提案</span><span className="count-badge">{pendingCount}</span></div>
      {!proposals.length && <div className="empty-agent"><GitCompareArrows size={29} /><strong>你的创作，你来决定</strong><p>Agent 提交修改后，可以逐项查看变化，再应用到正式文稿。</p></div>}
      {proposals.map(proposal => <article key={proposal.id} data-testid="proposal-card" data-proposal-id={proposal.id} className={`proposal-card ${previewId === proposal.id ? 'previewing' : ''}`}>
        <div className="proposal-top"><span className={`status-pill ${proposal.status}`}>{statusLabels[proposal.status]}</span><time>{timeLabel(proposal.createdAt)}</time></div>
        <h3>{proposal.title}</h3><p className="proposal-author"><Sparkles size={12} /> {proposal.actor.name} · {proposal.details.length} 项修改</p>
        <div className="change-list">{proposal.details.map((detail, index) => <div className="change-item" key={index}>
          <button className="change-label" onClick={() => onPreview(proposal, detail)} title="定位这项修改"><ChevronRight size={12} />{detail.label}</button>
          {detail.before !== undefined && <div className="diff-before">{detail.before || '空内容'}</div>}
          {detail.after !== undefined && <div className="diff-after">{detail.after || '空内容'}</div>}
        </div>)}</div>
        {proposal.error && <p className="proposal-error">{proposal.error}，正式文稿已保留。</p>}
        {proposal.warnings.length > 0 && <p className="proposal-warning">{proposal.warnings.length} 项版式提醒，请检查预览。</p>}
        <button className="preview-proposal" onClick={() => onPreview(proposal)}><Eye size={13} /> 查看草稿预览</button>
        {proposal.status === 'pending' && <div className="proposal-actions">
          <button className="apply-button" disabled={!canReview || processing === proposal.id} onClick={() => onDecide(proposal, 'apply')}><Check size={14} /> 应用修改</button>
          <button className="reject-button" disabled={!canReview || processing === proposal.id} onClick={() => onDecide(proposal, 'reject')}><X size={14} /> 拒绝</button>
        </div>}
      </article>)}
    </div>
    <section className="panel-section activity-section"><div className="section-title"><span>实时操作记录</span><span className="live-dot" /></div>
      {!agentEvents.length && <p className="muted">Agent 的真实工具操作和修改结果会显示在这里。</p>}
      {agentEvents.map(event => {
        const tool = toolLabels[String(event.data.tool)] ?? String(event.data.tool ?? '');
        const finished=events.some(e=>e.data.callId&&e.data.callId===event.data.callId&&['agent.tool.completed','agent.tool.failed'].includes(e.kind)),closed=tasks.some(t=>t.agentId===event.actor.id&&!['queued','running'].includes(t.status));
        const label = event.kind === 'proposal.ready' ? '草稿已更新，等待审阅' : event.kind === 'proposal.applied' ? '修改已应用到正式文稿'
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
