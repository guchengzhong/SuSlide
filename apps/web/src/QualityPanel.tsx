import { useEffect, useRef, useState } from 'react';
import { qualityEngineVersion, type QualityIssue, type QualityProfile } from '@suslide/document';
import type { QualityComparison, QualityReport, QualityReportSummary } from '../../api/src/quality.ts';
import type { AgentTask } from '../../api/src/tasks.ts';
import type { ProposalSummary } from '../../api/src/store.ts';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';
import {
  buildQualityExternalTaskPayload,
  matchProposalsForTurn,
  type HubTurn,
} from './agentHubModel.ts';
import './QualityPanel.css';

type Props={deckId:string;revision:number;canRun:boolean;tasks:AgentTask[];proposals:ProposalSummary[];onCreated:(task:HubTurn)=>void;refreshTasks:()=>Promise<void>;onLocate:(slideId:string,objectIds:string[])=>void;onProposal:(id:string)=>void};
export function QualityPanel({deckId,revision,canRun,tasks,proposals,onCreated,refreshTasks,onLocate,onProposal}:Props){
  const [profile,setProfile]=useState<QualityProfile>('general'),[report,setReport]=useState<QualityReport|null>(null),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[comparison,setComparison]=useState<QualityComparison|null>(null),[previewPage,setPreviewPage]=useState(''),[requestKey,setRequestKey]=useState(()=>uid('quality'));
  const [expanded, setExpanded] = useState(true);
  const [history, setHistory] = useState<QualityReportSummary[]>([]);
  const [historyReady, setHistoryReady] = useState(false), [historyAttempt, setHistoryAttempt] = useState(0);
  const [historyError, setHistoryError] = useState('');
  const [chosenId, setChosenId] = useState(''), [detailError, setDetailError] = useState('');
  const interacted = useRef(false), profileGeneration = useRef(0);
  const detailRequest = useRef<AbortController | null>(null);
  useEffect(() => () => detailRequest.current?.abort(), []);

  function resetSelection() {
    setSelected([]); setComparison(null); setError(''); setRequestKey(uid('quality'));
  }
  function displayReport(value: QualityReport, updateProfile: boolean) {
    setReport(value); setChosenId(value.id); setPreviewPage(value.scope.slideIds[0] ?? '');
    if (updateProfile) setProfile(value.analysis.profile);
    resetSelection();
  }
  async function readReport(id: string) {
    detailRequest.current?.abort();
    const controller = new AbortController(), generation = profileGeneration.current;
    detailRequest.current = controller;
    setChosenId(id); setReport(null); setDetailError(''); resetSelection();
    try {
      const value = await api<QualityReport>(`/api/decks/${deckId}/quality/${id}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (!controller.signal.aborted) displayReport(value, generation === profileGeneration.current);
    } catch (e) {
      if (!controller.signal.aborted) setDetailError(e instanceof Error ? e.message : '读取报告失败');
    }
  }
  useEffect(() => {
    if (!expanded || historyReady) return;
    const controller = new AbortController();
    setHistoryError('');
    void api<{ reports: QualityReportSummary[] }>(`/api/decks/${deckId}/quality/reports?view=summary`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    }).then(({ reports }) => {
      if (controller.signal.aborted) return;
      // A diagnosis submitted while history loads may already be at the front.
      setHistory(items => [...items, ...reports.filter(r => !items.some(i => i.id === r.id))].slice(0, 10));
      setHistoryReady(true);
      if (!interacted.current && reports[0]) void readReport(reports[0].id);
    }).catch(e => {
      if (!controller.signal.aborted) setHistoryError(e instanceof Error ? e.message : '读取历史记录失败');
    });
    return () => controller.abort();
  }, [deckId, expanded, historyReady, historyAttempt]);
  const stale=Boolean(report&&(report.source.revision!==revision||report.analysis.profile!==profile||report.analysis.engine!==qualityEngineVersion)),related=tasks.find(t=>t.quality?.reportId===report?.id),candidate=related?matchProposalsForTurn(related,proposals,tasks)[0]:undefined;
  async function diagnose() {
    interacted.current = true; detailRequest.current?.abort();
    setBusy(true); setError(''); setDetailError('');
    try {
      const value = await api<QualityReport>(`/api/decks/${deckId}/quality/diagnose`, {
        method: 'POST', body: JSON.stringify({ profile }),
      });
      displayReport(value, true);
      const { id, source, createdAt } = value;
      setHistory(items => [{ id, source, createdAt }, ...items.filter(item => item.id !== id)].slice(0, 10));
    } catch (e) {
      setError(e instanceof Error ? e.message : '诊断失败');
      if (chosenId && !report) setDetailError('可重新读取已选择的历史报告');
    } finally { setBusy(false); }
  }
  function choose(ids:string[]){setSelected(ids);setRequestKey(uid('quality'))}
  async function repair(){if(!report)return;setBusy(true);setError('');try{const payload=buildQualityExternalTaskPayload({report,selectedIssueIds:selected,idempotencyKey:requestKey});const task=await api<HubTurn>(`/api/decks/${deckId}/tasks`,{method:'POST',body:JSON.stringify(payload)});onCreated(task);await refreshTasks()}catch(e){setError(e instanceof Error?e.message:'修复任务创建失败')}finally{setBusy(false)}}
  async function compare(proposalId?:string){if(!report)return;setBusy(true);setError('');try{setComparison(await api<QualityComparison>(`/api/decks/${deckId}/quality/${report.id}/compare${proposalId?`?proposalId=${proposalId}`:''}`))}catch(e){setError(e instanceof Error?e.message:'对比失败')}finally{setBusy(false)}}
  function issueRow(issue:QualityIssue){return <article className="quality-issue" data-quality-issue={issue.kind} key={issue.id}>
    <label><input type="checkbox" aria-label={`选择修复：${issue.title}`} disabled={busy||!issue.repairable||stale||selected.length>=12&&!selected.includes(issue.id)} checked={selected.includes(issue.id)} onChange={e=>choose(e.target.checked?[...selected,issue.id]:selected.filter(id=>id!==issue.id))}/><strong>{issue.title}</strong><span>{issue.severity==='error'?'技术问题':'建议确认'}</span></label>
    <p className="quality-advice">{issue.recommendation}</p><details><summary>查看依据</summary><p>{issue.evidence}</p></details>
    <button onClick={()=>onLocate(issue.slideId,issue.objectIds)}>定位页面与对象</button>{!issue.repairable&&<small>需人工判断或对象受保护</small>}
  </article>}
  return <details className="quality-panel" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}><summary>正式稿检查与修复</summary>{expanded && <div className="quality-body">
    <p>检查内容溢出、越界和可读性，选择需要修复的问题。</p>
    <div className="quality-controls"><select aria-label="诊断用途" value={profile} disabled={busy} onChange={e=>{interacted.current=true;profileGeneration.current++;setProfile(e.target.value as QualityProfile);resetSelection()}}><option value="general">通用演示</option><option value="business">商务汇报</option><option value="academic">学术介绍</option></select><button disabled={busy} onClick={()=>void diagnose()}>{busy?'处理中…':'检查正式稿'}</button></div>
    {history.length>0&&<select aria-label="历史诊断" disabled={busy} value={chosenId} onChange={e=>{interacted.current=true;void readReport(e.target.value)}}><option value="" disabled>选择诊断记录</option>{history.map(r=><option key={r.id} value={r.id}>v{r.source.revision} · {new Date(r.createdAt).toLocaleString()}</option>)}</select>}
    {historyError && <p className="quality-error" role="alert">{historyError} <button onClick={() => setHistoryAttempt(a => a + 1)}>重新读取历史记录</button></p>}
    {detailError && <p className="quality-error" role="alert">{detailError} <button disabled={busy} onClick={() => void readReport(chosenId)}>重新读取报告</button></p>}
    {chosenId && !report && !detailError && !busy && <p role="status">正在读取诊断报告…</p>}
    {error&&<p className="quality-error" role="alert">{error}</p>}
    {report&&<>
      <p className="quality-meta">正式稿 v{report.source.revision} · {report.scope.slideIds.length} 页 · {{general:'通用演示',business:'商务汇报',academic:'学术介绍'}[report.analysis.profile]}</p>
      <div className="quality-counts" role="status">技术问题 {report.analysis.counts.errors} · 建议 {report.analysis.counts.advice} · 可规划修复 {report.analysis.counts.repairable}</div>
      {stale&&<p className="quality-error">正式稿、用途或诊断规则已变化，请重新诊断后再发起修复；原报告仍可用于前后对比。</p>}
      {report.analysis.truncated&&<p>当前显示前 {report.analysis.issues.length} 项，共 {report.analysis.totalIssues} 项。可先分批处理，再重新诊断。</p>}
      <div className="quality-controls"><button disabled={busy||stale} onClick={()=>choose(report.analysis.issues.filter(i=>i.repairable).slice(0,12).map(i=>i.id))}>选择可修复项</button><button disabled={busy} onClick={()=>choose([])}>清空选择</button></div><small>每次最多选择12项，可多轮处理。</small>
      <div className="quality-issues">{report.analysis.issues.length ? report.analysis.issues.map(issueRow) : <p>未发现需处理的问题。</p>}</div>
      <details><summary>整稿结构与信息密度</summary>{report.analysis.outline.map((s,i)=><button className="quality-outline" key={s.slideId} onClick={()=>onLocate(s.slideId,[])}>{i+1}. {s.title||s.name} <small>{s.characters} 字 · {s.objectCount} 对象 · {s.chartCount} 图表</small></button>)}</details>

      <button className="quality-primary" disabled={!canRun||busy||stale||!selected.length} onClick={()=>void repair()}>交给 Agent 逐组修复（{selected.length}）</button>
      <p className="quality-meta">修复限定到选中的对象，文字和数据受服务端保护；生成结束后按现有审阅或自动合入设置处理。</p>
      {candidate&&<button onClick={()=>onProposal(candidate.id)}>查看修复草稿</button>}
      {candidate&&<button disabled={busy} onClick={()=>void compare(candidate.id)}>对比修复草稿</button>}<button disabled={busy} onClick={()=>void compare()}>对比当前正式稿</button>
      {comparison&&<div className="quality-comparison" aria-label="质量前后对比"><strong>已解决 {comparison.resolved.length} · 仍有 {comparison.remaining.length} · 新增 {comparison.introduced.length}</strong><p>{comparison.contentPreserved?'文字、数据和对象结构保留':'检测到内容或对象结构变化，请核对'}</p>{comparison.includesConcurrentChanges&&<p>对比中包含同期人工修改。</p>}{comparison.baselineReevaluated&&<p>基线快照已按当前引擎重新评估，前后使用相同检查口径。</p>}{!comparison.complete&&<p>报告有截断，计数仅供已列出问题对比。</p>}
        <select aria-label="对比页面" value={previewPage} onChange={e=>setPreviewPage(e.target.value)}>{report.analysis.outline.map((s,i)=><option value={s.slideId} key={s.slideId}>第 {i+1} 页 · {s.name}</option>)}</select>
        {previewPage&&<div className="quality-previews"><figure><figcaption>诊断时</figcaption><img alt="修复前固定预览" src={`/api/decks/${deckId}/quality/${report.id}/preview/${previewPage}`}/></figure><figure><figcaption>对比时</figcaption><img alt="修复后固定预览" src={`/api/decks/${deckId}/quality/${comparison.afterReportId}/preview/${previewPage}`}/></figure></div>}
        <details><summary>问题变化明细</summary>{comparison.resolved.map(i=><p key={i.id}>已解决：{i.title}</p>)}{comparison.introduced.map(i=><p key={i.id}>新增：{i.title} · {i.evidence}</p>)}</details>
      </div>}
    </>}
  </div>}</details>;
}
