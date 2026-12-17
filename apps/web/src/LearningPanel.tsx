import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Experience, LearningContext, LearningOverview } from '../../api/src/learning.ts';
import type { Conditions } from '../../api/src/learning-memory.ts';
import type { ProposalSummary } from '../../api/src/store.ts';
import { api } from './api.ts';
import { uid } from './useWorkspace.ts';
import './LearningPanel.css';

const scenarios = { all: '通用', edit: '局部改稿', design: '视觉美化', quality: '交付质检', planning: '内容规划', data: '图表表达' };
const conditionLabels = { cover: '封面', content: '内容页', data: '数据页', closing: '结束页', title: '标题', body: '正文', 'chart-label': '图表标签', text: '文字', image: '图片', chart: '图表', table: '表格', shape: '形状', minimal: '简洁', business: '商务', academic: '学术', vivid: '活泼', dark: '深色', light: '浅色', typography: '字体排版', palette: '配色', layout: '布局', copy: '文字改写', quality: '质量检查' };
const conditionsText = (value: Conditions) => [...new Set((['pages','roles','objects','styles','goals'] as const).flatMap(key => value[key]))].map(v => conditionLabels[v as keyof typeof conditionLabels] ?? v).join('、') || '通用条件';
function RetrievalDetails({ value }: { value: LearningContext }) {
  return <>
    {value.profile && <p className="learning-meta">当前场景：{conditionsText(value.profile)} · 检索 v{value.retrieval?.version}</p>}
    {value.experiences.map(e => <div key={`${e.scope}:${e.id}`} className="learning-used"><p>{e.scope === 'personal' ? '个人' : '公共'} · v{e.version} · {e.summary}</p>{e.reasons && <p className="learning-reason">采用原因：{e.reasons.join('；')} · 匹配分 {e.score}</p>}{e.sources && <small className="learning-meta">依据 {e.sources.length} 条记录 / {e.supportingTasks} 次任务</small>}</div>)}
    {value.retrieval && value.retrieval.excluded.length > 0 && <details><summary>未采用原因 · {value.retrieval.excluded.length}</summary>{value.retrieval.excluded.map(e => <p className="learning-meta" key={e.id}>{e.reason} · {e.id}</p>)}</details>}
  </>;
}
function ExperienceEditor({ value, busy, dirtyIds, save }: { value: Experience; busy: boolean; dirtyIds: Set<string>; save: (patch: Record<string, unknown>) => Promise<Experience | undefined> }) {
  const [base, setBase] = useState(value);
  const [summary, setSummary] = useState(value.summary), [scope, setScope] = useState(value.scope), [scenario, setScenario] = useState(value.scenario);
  const initialConditions = base.memory?.conditions ?? { pages: [], objects: [], roles: [], styles: [], goals: [] };
  const expiryDate = (e: Experience) => e.memory && Object.hasOwn(e.memory, 'expiresAt') ? e.memory.expiresAt?.slice(0,10) ?? '' : e.confidence === 'observed' ? new Date(Date.parse(e.updatedAt) + 30 * 86400000).toISOString().slice(0,10) : '';
  const [conditions, setConditions] = useState<Conditions>(initialConditions), [expires, setExpires] = useState(expiryDate(value));
  const dirty = summary !== base.summary || scope !== base.scope || scenario !== base.scenario || JSON.stringify(conditions) !== JSON.stringify(initialConditions) || expires !== expiryDate(base);
  useLayoutEffect(() => {
    if (dirty) dirtyIds.add(value.id);
    return () => { dirtyIds.delete(value.id); };
  }, [dirtyIds, value.id, dirty]);
  function reset(next: Experience) { setBase(next); setSummary(next.summary); setScope(next.scope); setScenario(next.scenario); setConditions(next.memory?.conditions ?? { pages: [], objects: [], roles: [], styles: [], goals: [] }); setExpires(expiryDate(next)); }
  useEffect(() => { if (value.version > base.version && !dirty) reset(value); }, [value.version, base.version, dirty]);
  return <article className={`experience-card ${value.status}`} data-experience-id={value.id}>
    <div className="learning-meta">{value.confidence === 'explicit' ? '明确反馈' : '人工修正推断'} · v{value.version} · {value.status === 'active' ? '使用中' : '已停用'}</div>
    {value.version > base.version && dirty && <p className="learning-error">这条经验已在别处更新，当前输入已保留。<button disabled={busy} onClick={() => reset(value)}>重新载入最新记录</button></p>}
    <textarea aria-label="经验内容" value={summary} maxLength={1200} disabled={busy} onChange={e => setSummary(e.target.value)} />
    <div className="learning-controls">
      <select aria-label="经验适用范围" value={scope} disabled={busy} onChange={e => setScope(e.target.value as typeof scope)}><option value="deck">来源文稿</option><option value="user">我的所有文稿</option></select>
      <select aria-label="经验使用场景" value={scenario} disabled={busy} onChange={e => setScenario(e.target.value as typeof scenario)}>{Object.entries(scenarios).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>
    </div>
    <details className="learning-conditions"><summary>适用条件与有效期</summary>
      <p className="learning-meta">{conditionsText(conditions)}</p>
      {(['pages','roles','styles'] as const).map(key => <label key={key}>{key === 'pages' ? '页面类型' : key === 'roles' ? '对象角色' : '风格'}<select aria-label={`经验${key}`} multiple value={conditions[key]} disabled={busy} onChange={e => setConditions(v => ({ ...v, [key]: Array.from(e.target.selectedOptions, o => o.value) }))}>{(key === 'pages' ? ['cover','content','data','closing'] : key === 'roles' ? ['title','body','chart-label'] : ['minimal','business','academic','vivid','dark','light']).map(v => <option key={v} value={v}>{conditionLabels[v as keyof typeof conditionLabels]}</option>)}</select></label>)}
      <label>有效至（留空长期）<input aria-label="经验有效期" type="date" value={expires} disabled={busy} onChange={e => setExpires(e.target.value)} /></label>
      <button disabled={busy} onClick={() => setConditions({ pages: [], objects: [], roles: [], styles: [], goals: [] })}>清除适用条件</button>
    </details>
    <details className="learning-source"><summary>经验来源</summary><p>文稿版本 {value.source.revision} · 提案 {value.source.proposalId}</p>{value.source.operationId && <p>人工修改 {value.source.operationId}</p>}<p>{new Date(value.updatedAt).toLocaleString()}</p></details>
    <div className="learning-controls">
      <button disabled={busy || !summary.trim() || !dirty} onClick={() => void save({ expectedVersion: base.version, summary, scope, scenario, conditions, expiresAt: expires ? `${expires}T23:59:59.000Z` : null }).then(updated => { if (updated) reset(updated); })}>保存纠正</button>
      <button disabled={busy} onClick={() => void save({ status: value.status === 'active' ? 'disabled' : 'active' })}>{value.status === 'active' ? '停用' : '启用'}</button>
      <button disabled={busy} onClick={() => void save({ confirmed: true })}>重新确认有效</button>
      <button disabled={busy} onClick={() => void save({ status: 'deleted' })}>删除</button>
    </div>
  </article>;
}
export function LearningPanel({ deckId, slideId, revision, userId, proposals, activity, canFeedback }: { deckId: string; slideId: string; revision: number; userId: string; proposals: ProposalSummary[]; activity: string; canFeedback: boolean }) {
  const [data, setData] = useState<LearningOverview | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0), [message, setMessage] = useState('');
  const [proposalId, setProposalId] = useState(() => proposals[0]?.id ?? ''), [verdict, setVerdict] = useState('needs_work'), [comment, setComment] = useState(''), [scope, setScope] = useState('user'), [ruleId, setRuleId] = useState('');
  const [olderContext, setOlderContext] = useState<LearningContext | null>(null);
  const [probe, setProbe] = useState(''), [probeResult, setProbeResult] = useState<LearningContext | null>(null);
  const [feedbackKey, setFeedbackKey] = useState(() => uid('feedback'));
  const [expanded, setExpanded] = useState(false), [activeCount, setActiveCount] = useState<number | null>(null);
  const [loadError, setLoadError] = useState(''), [contextError, setContextError] = useState('');
  const [contextAttempt, setContextAttempt] = useState(0);
  const dirtyExperienceIds = useRef(new Set<string>());
  const feedbackDrafts = useRef(new Map<string, { verdict: string; comment: string; scope: string; ruleId: string; feedbackKey: string }>());
  function selectProposal(id: string) {
    if (proposalId === id) return;
    if (proposalId) feedbackDrafts.current.set(proposalId, { verdict, comment, scope, ruleId, feedbackKey });
    const saved = feedbackDrafts.current.get(id);
    setVerdict(saved?.verdict ?? 'needs_work'); setComment(saved?.comment ?? ''); setScope(saved?.scope ?? 'user');
    setRuleId(saved?.ruleId ?? ''); setFeedbackKey(saved?.feedbackKey ?? uid('feedback')); setMessage(''); setError('');
    setProposalId(id);
  }
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const path = `/api/decks/${deckId}/learning`;
    setLoadError('');
    async function load() {
      if (expanded) {
        const value = await api<LearningOverview>(path, { signal });
        if (!controller.signal.aborted) {
          setData(value);
          setActiveCount(value.experiences.filter(e => e.status === 'active').length);
        }
      } else {
        const value = await api<{ activeCount: number }>(path + '?view=summary', { signal });
        if (!controller.signal.aborted) setActiveCount(value.activeCount);
      }
    }
    void load().catch(e => { if (!controller.signal.aborted) setLoadError(e.message || '读取失败'); });
    return () => controller.abort();
  }, [expanded, deckId, userId, revision, activity, refresh]);
  useEffect(() => { if (!proposalId && proposals[0]) setProposalId(proposals[0].id); }, [proposalId, proposals]);
  const selected = proposals.find(p => p.id === proposalId);
  const contextId = selected?.learningContextId;
  const context = data?.contexts.find(c => c.id === contextId) ?? (olderContext?.id === contextId ? olderContext : undefined);
  const missingContextId = expanded && data && !context ? contextId : undefined;
  useEffect(() => {
    setContextError('');
    if (!missingContextId) return;
    const controller = new AbortController();
    void api<LearningContext>(`/api/learning/contexts/${missingContextId}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    }).then(value => { if (!controller.signal.aborted) setOlderContext(value); })
      .catch(e => { if (!controller.signal.aborted) setContextError(e.message || '读取使用依据失败'); });
    return () => controller.abort();
  }, [missingContextId, deckId, userId, contextAttempt]);
  function editFeedback(change: () => void) { change(); setFeedbackKey(uid('feedback')); setMessage(''); }
  async function perform<T>(action: () => Promise<T>, success: string): Promise<T | undefined> {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { const result = await action(); setMessage(success); setRefresh(v => v + 1); return result; }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败'); }
    finally { setBusy(false); }
  }
  // Keep dirty editors mounted on collapse, including their saved base version for conflict checks.
  const editors = expanded ? data?.experiences : data?.experiences.filter(e => dirtyExperienceIds.current.has(e.id));
  return <details className="learning-panel" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>技能与经验 <span>{activeCount !== null ? `${activeCount} 条个人经验` : loadError ? '读取失败' : '加载中'}</span></summary>
    {(expanded || Boolean(editors?.length)) && <div className="learning-body">
      {expanded && <>
      <p className="learning-help">自动总结反馈与 Agent 改稿后的相关人工修正。当前要求优先，自动合入不算满意反馈。</p>
      <div className="learning-controls"><button disabled={busy} onClick={() => setRefresh(v => v + 1)}>刷新技能与经验</button></div>
      {loadError && <p className="learning-error" role="alert">{loadError} <button onClick={() => setRefresh(v => v + 1)}>重新读取技能与经验</button></p>}
      {error && <p className="learning-error" role="alert">{error}</p>}{message && <p className="learning-message" role="status">{message}</p>}
      {proposalId && !selected && proposals.length > 0 && <p className="learning-help">原反馈提案已不在最近列表中。<button disabled={busy} onClick={() => selectProposal(proposals[0].id)}>重新选择反馈提案</button></p>}
      <details><summary>平台技能 · {data?.skills.length ?? 0}</summary>{data?.skills.map(s => <p key={s.id}>{s.name} <span className="learning-meta">v{s.version}</span></p>)}</details>
      <details><summary>跨任务经验总结 · {data?.knowledge.length ?? 0}</summary>
        <p className="learning-help">相同偏好汇总证据，原始记录可单独纠正。冲突偏好会按本次要求、明确程度、适用范围和时间选择。</p>
        {data?.knowledge.map(g => <article className="experience-card" data-knowledge-id={g.id} key={g.id}><strong>{g.claim?.label ?? g.summary}</strong><p>{g.supportingTasks} 次任务 · {g.members.length} 条记录 · {{active:'可参与检索',disabled:'已停用',expired:'已过期',review:'需要复核'}[g.status]}</p><p className="learning-meta">{conditionsText(g.conditions)} · 具体评价：有效 {g.positiveTasks} / 不适用 {g.negativeTasks}</p>{g.conflictCount > 0 && <p className="learning-reason">存在 {g.conflictCount} 条相反建议，执行时按适用场景处理。</p>}<details><summary>来源记录</summary>{g.members.map(m => <p className="learning-meta" key={m.id}>{m.id} · v{m.version}</p>)}</details></article>)}
      </details>
      {canFeedback && <form onSubmit={e => { e.preventDefault(); void perform(async () => { setProbeResult(await api<LearningContext>(`/api/decks/${deckId}/learning/preview`, { method: 'POST', body: JSON.stringify({ prompt: probe, slideId }) })); }, '已按当前页和任务目标查询经验。'); }}>
        <strong>试查本次会采用哪些经验</strong><textarea aria-label="经验检索试查" placeholder="例如：美化这页封面，保留原文。" value={probe} maxLength={4000} disabled={busy} onChange={e => setProbe(e.target.value)} /><button disabled={busy || !probe.trim()}>查看匹配依据</button>
        {probeResult && <div className="learning-probe"><RetrievalDetails value={probeResult} />{!probeResult.experiences.length && <p>没有匹配的经验，将使用基础技能。</p>}</div>}
      </form>}
      <details open><summary>本次及近期使用依据</summary>{!data?.contexts.length && <p className="learning-help">新任务开始时记录技能与经验；外部 Agent 先调用 task_context。</p>}{data?.contexts.slice(0, 3).map(c => <article className="learning-context" key={c.id}>
        <div className="learning-meta">{new Date(c.createdAt).toLocaleString()} · 文稿 v{c.revision}</div>
        <p>{c.skills.map(s => `${s.name}@${s.version}`).join('、')}</p>
        <RetrievalDetails value={c} />{!c.experiences.length && <p className="learning-help">本次使用基础技能，未命中经验。</p>}
        <small className="learning-meta">{c.id}</small>
      </article>)}</details>
      {contextError && <p className="learning-error" role="alert">{contextError} <button onClick={() => setContextAttempt(v => v + 1)}>重新读取使用依据</button></p>}
      {canFeedback && selected && <form onSubmit={e => { e.preventDefault(); void perform(() => api(`/api/decks/${deckId}/learning/feedback`, { method: 'POST', body: JSON.stringify({ idempotencyKey: feedbackKey, proposalId: selected.id, verdict, comment, scope, ...(ruleId.startsWith('personal:') ? { personalExperienceId: ruleId.slice(9) } : ruleId ? { publicRuleId: ruleId } : {}) }) }), comment.trim() ? '反馈已记录并提炼为个人经验，下次匹配任务会参考。' : '评价已记录；没有将应用状态当作偏好。'); }}>
        <strong>反馈这次改稿</strong>
        <select aria-label="反馈对应提案" disabled={busy} value={selected.id} onChange={e => selectProposal(e.target.value)}>{proposals.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
        <select aria-label="改稿评价" value={verdict} disabled={busy} onChange={e => editFeedback(() => setVerdict(e.target.value))}><option value="needs_work">需要改进</option><option value="helpful">对我有帮助</option></select>
        <textarea aria-label="改稿反馈与偏好" placeholder="例如：今后美化时保留原标题字号，增加留白。" maxLength={1000} value={comment} disabled={busy} onChange={e => editFeedback(() => setComment(e.target.value))} />
        <select aria-label="反馈经验范围" value={scope} disabled={busy} onChange={e => editFeedback(() => setScope(e.target.value))}><option value="user">用于我的同类任务</option><option value="deck">仅用于这份文稿</option></select>
        {Boolean(context?.experiences.length) && <select aria-label="具体评价使用的经验" value={ruleId} disabled={busy} onChange={e => editFeedback(() => setRuleId(e.target.value))}><option value="">评价整体结果</option>{context!.experiences.map(e => <option key={`${e.scope}:${e.id}`} value={e.scope === 'personal' ? `personal:${e.id}` : e.id}>{e.scope === 'personal' ? '个人' : '公共'}：{e.summary}</option>)}</select>}
        <button type="submit" disabled={busy}>{busy ? '正在保存…' : '提交反馈并积累经验'}</button>
      </form>}
      </>}
      <details open><summary>我的经验 · {data?.experiences.length ?? 0}</summary>{!data?.experiences.length && <p className="learning-help">还没有经验。提交具体反馈，或在 Agent 改稿后调整相关文本框，即可开始积累。</p>}{editors?.map(e => <ExperienceEditor key={e.id} value={e} busy={busy} dirtyIds={dirtyExperienceIds.current} save={patch => perform(() => api<Experience>(`/api/learning/experiences/${e.id}`, { method: 'POST', body: JSON.stringify({ expectedVersion: e.version, ...patch }) }), '经验已更新，后续检索使用最新状态。')} />)}</details>
      {expanded && <>
      <details><summary>使用成效 · 最近 {data?.effects.length ?? 0} 次应用</summary><p className="learning-help">记录生成耗时、布局提醒与 24 小时内相关字段的人工修正。应用不代表满意，修正也不一定是错误；不同任务的统计不能单独证明因果。</p>{data?.effects.map(e => <article className="experience-card" key={e.proposalId}><strong>{scenarios[e.scenario as keyof typeof scenarios] ?? e.scenario} · {e.hasPersonal ? '采用个人经验' : '基础 / 公共技能'}</strong><p>生成 {(e.generationMs / 1000).toFixed(1)} 秒 · 布局提醒 {e.beforeWarnings} → {e.afterWarnings}</p><p>相关人工修正 {e.corrections} 次 · {e.undone ? '应用已撤销' : '应用仍保留'} · {e.verdict === 'helpful' ? '用户评价有帮助' : e.verdict === 'needs_work' ? '用户评价需改进' : '尚未评价'}</p><small className="learning-meta">{e.proposalId} · {new Date(e.appliedAt).toLocaleString()}</small></article>)}</details>
      <details><summary>公共经验 · {data?.publicExperiences.filter(e => e.status === 'published').length ?? 0} 条已发布</summary><p className="learning-help">首批评测文字溢出、对象出界修复。至少两位用户的有效修复证据，加独立样例评测通过，才会自动发布。</p>{data?.publicExperiences.map(e => <article className="experience-card" key={e.id}><strong>{e.status === 'published' ? `已发布 v${e.version}` : e.status === 'paused' ? '已回退至基础技能' : '积累证据中'}</strong><p>{e.summary}</p><p className="learning-meta">独立样例 {e.evaluation.cases} 个 · 改善 {e.evaluation.improved} 个 · 退化 {e.evaluation.regressions} 个 · {e.evaluation.passed ? '评测通过' : '评测未通过'} · 来源用户 {e.supportUsers} 位</p>{e.canRollback && <button disabled={busy} onClick={() => void perform(() => api(`/api/learning/public/${e.id}`, { method: 'POST', body: JSON.stringify({ action: e.status === 'published' ? 'rollback' : 'reevaluate', expectedVersion: e.version }) }), '公共经验版本状态已更新。')}>{e.status === 'published' ? '回退到基础技能' : '重新评测并尝试发布'}</button>}</article>)}</details>
      </>}
    </div>}
  </details>;
}
