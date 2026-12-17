import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Deck, Element, Slide } from '@suslide/document';
import type { Experience, ExperienceUse } from './learning.ts';
import type { Scenario } from './skills.ts';

export const retrievalVersion = '2.0.0';
export const conditionSchema = z.object({
  pages: z.array(z.enum(['cover', 'content', 'data', 'closing'])).max(4).default([]),
  objects: z.array(z.enum(['text', 'image', 'chart', 'table', 'shape'])).max(5).default([]),
  roles: z.array(z.enum(['title', 'body', 'chart-label'])).max(3).default([]),
  styles: z.array(z.enum(['minimal', 'business', 'academic', 'vivid', 'dark', 'light'])).max(6).default([]),
  goals: z.array(z.enum(['typography', 'palette', 'layout', 'copy', 'data', 'quality'])).max(6).default([]),
});
export type Conditions = z.infer<typeof conditionSchema>;
export type TaskProfile = Conditions & { scenario: Scenario };
export type PreferenceClaim = { key: string; value: string; label: string; role?: Conditions['roles'][number] };
export type MemoryMetadata = { conditions: Conditions; claim?: PreferenceClaim; signature: string; expiresAt?: string | null; confirmedAt?: string; strictScenario?: boolean };
export type MemorySignal = { proposalId: string; taskId?: string; contextId?: string; verdict: 'helpful' | 'needs_work'; refs: { id: string; version: number }[]; at: string };
export type KnowledgeGroup = {
  id: string; summary: string; scenario: Scenario; scope: Experience['scope']; deckId: string | null; conditions: Conditions; claim?: PreferenceClaim;
  members: { id: string; version: number }[]; supportingTasks: number; positiveTasks: number; negativeTasks: number;
  status: 'active' | 'disabled' | 'expired' | 'review'; updatedAt: string; conflicts: string[]; conflictCount: number;
};
export type RankedExperience = ExperienceUse & { score: number; reasons: string[]; supportingTasks: number; positiveTasks: number; negativeTasks: number; sources: { id: string; version: number }[] };
const unique = <T>(values: T[]) => [...new Set(values)];
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);
const empty = (): Conditions => ({ pages: [], objects: [], roles: [], styles: [], goals: [] });
const normal = (text: string) => text.normalize('NFKC').toLowerCase().replace(/^用户(?:认可并补充|指出需要改进)：/, '').replace(/[\s，。；、：:;,.!！?？“”"'（）()]/g, '');

export function textConditions(text: string): Conditions {
  const c = empty();
  if (/封面|标题页|cover/i.test(text)) c.pages.push('cover');
  if (/内容页|正文页/.test(text)) c.pages.push('content');
  if (/数据页|图表页/.test(text)) c.pages.push('data');
  if (/结束页|结尾页/.test(text)) c.pages.push('closing');
  if (/图表.*(?:标签|刻度)|(?:标签|刻度).*图表/.test(text)) { c.roles.push('chart-label'); c.objects.push('chart'); }
  if (/标题|heading|headline/i.test(text) && !c.roles.includes('chart-label')) { c.roles.push('title'); c.objects.push('text'); }
  if (/正文|body text/i.test(text)) { c.roles.push('body'); c.objects.push('text'); }
  if (/图片|照片|配图|image|photo/i.test(text)) c.objects.push('image');
  if (/图表|柱状|折线|饼图|chart/i.test(text)) c.objects.push('chart');
  if (/表格|单元格|table/i.test(text)) c.objects.push('table');
  if (/文本框|文字框|文本|文字/.test(text)) c.objects.push('text');
  if (/字体|字号|行距|font|typograph/i.test(text)) c.goals.push('typography');
  if (/颜色|配色|色彩|color|palette/i.test(text)) c.goals.push('palette');
  if (/布局|排版|对齐|间距|留白|版式|layout/i.test(text)) c.goals.push('layout');
  if (/改写|改词|文字|文案|措辞|rewrite/i.test(text)) c.goals.push('copy');
  if (/数据|数值|百分比|data/i.test(text)) c.goals.push('data');
  if (/检查|溢出|出界|质检|check/i.test(text)) c.goals.push('quality');
  if (/简洁|极简|minimal/i.test(text)) c.styles.push('minimal');
  if (/商务|汇报|商业|business/i.test(text)) c.styles.push('business');
  if (/学术|科研|论文|academic/i.test(text)) c.styles.push('academic');
  if (/活泼|鲜艳|vivid/i.test(text)) c.styles.push('vivid');
  // A request to switch dark/light styles mentions both; do not turn it into a false hard condition.
  if (/深色|暗色|dark/i.test(text) !== /浅色|亮色|light/i.test(text)) c.styles.push(/深色|暗色|dark/i.test(text) ? 'dark' : 'light');
  for (const key of Object.keys(c) as (keyof Conditions)[]) (c[key] as string[]) = unique(c[key]);
  return c;
}
export function elementRole(element: Element): 'title' | 'body' | undefined {
  if (element.type !== 'text') return undefined;
  return /标题|title|heading/i.test(element.name) || element.geometry.y < 220 && element.style.fontSizePt >= 30 ? 'title' : 'body';
}
function pageKind(slide: Slide, index: number): Conditions['pages'][number] {
  if (slide.layout?.type === 'title') return 'cover';
  if (slide.layout?.type === 'closing') return 'closing';
  if (slide.layout?.type === 'data' || slide.elements.some(e => e.chart || e.table)) return 'data';
  return index === 0 && slide.elements.filter(e => e.type === 'text').length <= 3 ? 'cover' : 'content';
}
export function taskProfile(deck: Deck, prompt: string, scenario: Scenario, target?: { slideIds?: string[] | null; objectIds?: string[] | null }): TaskProfile {
  const intent = textConditions(prompt), slides = deck.slides.filter(s => !target?.slideIds || target.slideIds.includes(s.id));
  const elements = slides.flatMap(s => s.elements.filter(e => !e.hidden && (!target?.objectIds || target.objectIds.includes(e.id))));
  const roles: Conditions['roles'] = unique(elements.map(elementRole).filter((r): r is 'title' | 'body' => Boolean(r)));
  if (elements.some(e => e.chart)) roles.push('chart-label');
  const objects = unique(elements.map(e => ['text','image','chart','table'].includes(e.type) ? e.type : 'shape')) as Conditions['objects'];
  const styles = textConditions(`${prompt} ${deck.theme?.name ?? ''}`).styles;
  return { scenario, pages: intent.pages.length ? intent.pages : unique(slides.map(s => pageKind(s, deck.slides.indexOf(s)))), roles: intent.roles.length ? intent.roles : roles, objects: intent.objects.length ? intent.objects : objects, goals: intent.goals.length ? intent.goals : scenario === 'design' ? ['layout', 'palette', 'typography'] : scenario === 'quality' ? ['quality'] : [], styles };
}

/** Conservative extraction of a single exact preference. Negations and ranges remain free-form evidence. */
export function preferenceClaim(text: string): { claim: PreferenceClaim; span: string } | undefined {
  const candidates: { claim: PreferenceClaim; span: string }[] = [];
  const roles: [string, 'title' | 'body' | 'chart-label', string][] = [['图表(?:分类)?标签', 'chart-label', '图表分类标签'], ['标题', 'title', '标题'], ['正文', 'body', '正文']];
  for (const [pattern, role, label] of roles) {
    const regex = new RegExp(`(${pattern}(?:字号)?[^。；;\\n，,]{0,18}?(\\d{1,3}(?:\\.\\d+)?)\\s*(?:pt|磅|号|(?=[，。；;]|$)))`, 'gi');
    for (const match of text.matchAll(regex)) {
      if (/不要|不使用|不想|不能|避免|别|至少|最多|小于|大于|到|至|从|[~～—-]/.test(match[1]) || !/用|为|设|保持|字号|统一/.test(match[1])) continue;
      if (!/pt|磅|号/i.test(match[1].slice(-3)) && !/字号/.test(match[1])) continue;
      const value = Number(match[2]); if (value < 6 || value > 144) continue;
      candidates.push({ claim: { key: `${role}.fontSizePt`, value: String(value), label: `${label}字号 ${value}pt`, role }, span: match[1] });
    }
  }
  for (const match of text.matchAll(/((标题|正文)(?:文字)?(?:颜色|配色)?[^。；;\n，,]{0,12}?(#[0-9a-f]{6}))/gi)) {
    if (/不要|避免|不使用|别/.test(match[1])) continue;
    const role = match[2] === '标题' ? 'title' : 'body'; candidates.push({ claim: { key: `${role}.color`, value: match[3].toUpperCase(), label: `${match[2]}颜色 ${match[3].toUpperCase()}`, role }, span: match[1] });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
export function memoryMetadata(summary: string, expiresAt?: string | null): MemoryMetadata {
  const conditions = textConditions(summary), extracted = preferenceClaim(summary);
  if (extracted) conditions.goals = unique([...conditions.goals, extracted.claim.key.endsWith('.color') ? 'palette' : 'typography']);
  // Keep additional instructions in the signature so equal font sizes do not merge incompatible advice.
  const remainder = normal(extracted ? summary.replace(extracted.span, '') : summary).replace(/以后|今后|后续|同类|任务|请|建议|继续|还是/g, '');
  return { conditions, claim: extracted?.claim, signature: digest({ claim: extracted?.claim, remainder, conditions }), ...(expiresAt !== undefined ? { expiresAt } : {}) };
}
function expiry(e: Experience) { return e.memory && Object.hasOwn(e.memory, 'expiresAt') ? e.memory.expiresAt ?? undefined : e.confidence === 'observed' ? new Date(Date.parse(e.updatedAt) + 30 * 86400000).toISOString() : undefined; }
function compatible(a: Conditions, b: Conditions) { return (['pages','roles','objects','styles'] as const).every(key => !a[key].length || !b[key].length || a[key].some(v => (b[key] as string[]).includes(v))); }
export function knowledgeGroups(experiences: Experience[], signals: MemorySignal[] = [], now = Date.now()): KnowledgeGroup[] {
  const buckets = new Map<string, Experience[]>();
  for (const e of experiences) {
    if (e.status === 'deleted') continue;
    const meta = e.memory ?? memoryMetadata(e.summary), expired = expiry(e), lifecycle = e.status === 'disabled' ? 'disabled' : expired && Date.parse(expired) <= now ? 'expired' : 'active';
    const key = digest({ signature: meta.signature, conditions: meta.conditions, strict: meta.strictScenario, scenario: meta.claim && !meta.strictScenario ? 'all' : e.scenario, scope: e.scope, deck: e.scope === 'deck' ? e.deckId : null, lifecycle });
    buckets.set(key, [...(buckets.get(key) ?? []), e]);
  }
  const groups: KnowledgeGroup[] = [...buckets.entries()].map(([id, values]) => {
    values.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    const last = values[0], metadata = last.memory ?? memoryMetadata(last.summary), until = expiry(last), members = values.map(e => ({ id: e.id, version: e.version }));
    const confirmedAt = values.map(e => e.memory?.confirmedAt ?? '').sort().at(-1) ?? '';
    const matched = signals.filter(s => s.at > confirmedAt && s.refs.some(r => members.some(m => m.id === r.id && m.version === r.version)));
    const latest = new Map<string, MemorySignal>(); for (const s of matched.sort((a,b) => a.at.localeCompare(b.at))) latest.set(s.taskId ?? s.contextId ?? s.proposalId, s);
    const positiveTasks = [...latest.values()].filter(s => s.verdict === 'helpful').length, negativeTasks = latest.size - positiveTasks;
    const status = last.status === 'disabled' ? 'disabled' : until && Date.parse(until) <= now ? 'expired' : negativeTasks >= 2 && negativeTasks > positiveTasks ? 'review' : 'active';
    return { id, summary: last.summary, scenario: metadata.claim && !metadata.strictScenario ? 'all' : last.scenario, scope: last.scope, deckId: last.deckId, conditions: metadata.conditions, claim: metadata.claim, members, supportingTasks: new Set(values.map(e => e.source.taskId ?? e.source.contextId ?? e.source.proposalId)).size, positiveTasks, negativeTasks, status, updatedAt: last.updatedAt, conflicts: [], conflictCount: 0 } satisfies KnowledgeGroup;
  });
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i], b = groups[j];
    if (a.status !== 'active' || b.status !== 'active' || !a.claim || a.claim.key !== b.claim?.key || a.claim.value === b.claim.value || !compatible(a.conditions, b.conditions) || a.scope === 'deck' && b.scope === 'deck' && a.deckId !== b.deckId) continue;
    a.conflictCount++; b.conflictCount++;
    if (a.conflicts.length < 5) a.conflicts.push(b.id);
    if (b.conflicts.length < 5) b.conflicts.push(a.id);
  }
  return groups;
}
const overlap = (a: string[], b: string[]) => a.some(v => b.includes(v));
export function retrieveExperiences(experiences: Experience[], profile: TaskProfile, prompt: string, signals: MemorySignal[] = [], now = Date.now()) {
  const groups = knowledgeGroups(experiences, signals, now), byId = new Map(experiences.map(e => [e.id, e])), explicit = preferenceClaim(prompt)?.claim;
  const excluded: { id: string; reason: string }[] = [], ranked: { group: KnowledgeGroup; score: number; reasons: string[]; exemplar: Experience }[] = [];
  for (const group of groups) {
    const skip = (reason: string) => excluded.push({ id: group.id, reason });
    if (group.status !== 'active') { skip({ expired: '经验已过期', disabled: '经验已停用', review: '多次具体负面反馈，需要复核' }[group.status]); continue; }
    const c = group.conditions, e = byId.get(group.members[0].id)!;
    if (group.scenario !== 'all' && group.scenario !== profile.scenario && (!group.claim || e.memory?.strictScenario)) { skip('任务类型不匹配'); continue; }
    if ((['pages','objects','roles'] as const).some(key => c[key].length && !overlap(c[key], profile[key]))) { skip('页面或对象类型不匹配'); continue; }
    if (c.styles.length && profile.styles.length && !overlap(c.styles, profile.styles)) { skip('风格条件不匹配'); continue; }
    if (explicit && group.claim?.key === explicit.key && group.claim.value !== explicit.value) { skip('与本次明确要求冲突'); continue; }
    let score = 10, reasons: string[] = [];
    if (group.scenario === profile.scenario) { score += 12; reasons.push('任务类型匹配'); }
    if (group.scope === 'deck') { score += 12; reasons.push('来源于当前文稿'); }
    for (const [key, points, label] of [['pages',16,'页面类型'],['objects',10,'对象类型'],['roles',16,'对象角色'],['styles',10,'风格'],['goals',14,'任务目标']] as const) {
      if (c[key].length && overlap(c[key], profile[key])) { score += points; reasons.push(`${label}匹配`); }
    }
    const age = Math.max(0, (now - Date.parse(group.updatedAt)) / 86400000);
    score += Math.max(0, 6 - age / 30) + Math.min(12, (group.supportingTasks - 1) * 4) + Math.min(9, group.positiveTasks * 3) - group.negativeTasks * 6;
    if (e.confidence === 'explicit') { score += 8; reasons.push('用户明确反馈'); } else reasons.push('单次人工修正，仅供参考');
    if (group.supportingTasks > 1) reasons.push(`${group.supportingTasks} 次不同任务的重复证据`);
    if (group.positiveTasks || group.negativeTasks) reasons.push(`具体评价：有效 ${group.positiveTasks} / 不适用 ${group.negativeTasks}`);
    ranked.push({ group, score, reasons, exemplar: e });
  }
  // Resolve only exact, overlapping typed claims. Free-form or different scene advice remains separate.
  const winners: typeof ranked = [];
  for (const candidate of ranked.sort((a,b) => Number(b.exemplar.confidence === 'explicit') - Number(a.exemplar.confidence === 'explicit') || Number(b.group.scope === 'deck') - Number(a.group.scope === 'deck') || b.group.updatedAt.localeCompare(a.group.updatedAt) || b.score-a.score)) {
    const conflict = winners.find(w => w.group.claim && candidate.group.claim && w.group.claim.key === candidate.group.claim.key && w.group.claim.value !== candidate.group.claim.value && compatible(w.group.conditions, candidate.group.conditions));
    if (conflict) { excluded.push({ id: candidate.group.id, reason: '采用更新或更明确的适用偏好', }); continue; }
    winners.push(candidate);
  }
  const selected = winners.sort((a,b) => b.score-a.score || b.group.updatedAt.localeCompare(a.group.updatedAt)).slice(0, 8);
  const uses: RankedExperience[] = selected.map(({group,score,reasons,exemplar}) => ({ id: exemplar.id, version: exemplar.version, summary: group.summary, scope: 'personal', confidence: exemplar.confidence, conditions: group.conditions, score: Math.round(score), reasons, supportingTasks: group.supportingTasks, positiveTasks: group.positiveTasks, negativeTasks: group.negativeTasks, sources: group.members }));
  return { uses, groups, trace: { version: retrievalVersion, candidates: groups.length, selected: uses.length, excluded, profile } };
}
