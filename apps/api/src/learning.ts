import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DocumentError, idSchema, layoutText, type Deck, type Operation } from '@suslide/document';
import { assertDeck, assertSlide, type Access, type DB } from './auth.ts';
import { pool, transaction, type Actor, type Proposal } from './store.ts';
import { getSkill, scenarioSchema, selectSkills, skillCatalog, taskScenario, type Scenario } from './skills.ts';
import { evaluateRule, publicRuleIds, publicRules, ruleOperations, type PublicRuleId, type RuleEvaluation } from './learning-rules.ts';
import { conditionSchema, elementRole, knowledgeGroups, memoryMetadata, retrieveExperiences, taskProfile, type Conditions, type KnowledgeGroup, type MemoryMetadata, type MemorySignal, type TaskProfile } from './learning-memory.ts';
import { observeEffectEdit, readEffects, type EffectSummary } from './learning-effects.ts';

const uid = (kind: string) => `${kind}_${randomUUID().replaceAll('-', '')}`;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ruleChecks = new Map<PublicRuleId, RuleEvaluation>();
function currentEvaluation(rule: PublicRuleId) {
  let evaluation = ruleChecks.get(rule);
  if (!evaluation || evaluation.ruleVersion !== publicRules[rule].version) { evaluation = evaluateRule(rule); ruleChecks.set(rule, evaluation); }
  return evaluation;
}
export type ExperienceSource = { kind: 'feedback' | 'correction'; proposalId: string; contextId?: string; taskId?: string; operationId?: string; feedbackId?: string; revision: number; slideIds: string[]; objectIds: string[] };
export type Experience = { id: string; version: number; status: 'active' | 'disabled' | 'deleted'; summary: string; scenario: Scenario; scope: 'user' | 'deck'; deckId: string | null; source: ExperienceSource; confidence: 'explicit' | 'observed'; ruleId?: PublicRuleId; memory?: MemoryMetadata; createdAt: string; updatedAt: string };
export type ExperienceUse = { id: string; version: number; summary: string; scope: 'personal' | 'public'; confidence: 'explicit' | 'observed' | 'evaluated'; conditions?: Conditions; score?: number; reasons?: string[]; supportingTasks?: number; positiveTasks?: number; negativeTasks?: number; sources?: { id: string; version: number }[]; sourceCount?: number };
export type LearningContext = { id: string; scenario: Scenario; skills: { id: string; version: string; name: string; digest: string; instructions: string }[]; experiences: ExperienceUse[]; createdAt: string; revision: number; profile?: TaskProfile; retrieval?: ReturnType<typeof retrieveExperiences>['trace'] };
export type PublicExperience = { id: PublicRuleId; version: number | null; summary: string; condition: string; status: 'candidate' | 'published' | 'paused'; evaluation: RuleEvaluation; supportUsers: number; canRollback: boolean };
export type LearningOverview = { skills: ReturnType<typeof skillCatalog>; experiences: Experience[]; contexts: LearningContext[]; publicExperiences: PublicExperience[]; knowledge: KnowledgeGroup[]; effects: EffectSummary[] };

export async function initializeLearning() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS learning_contexts(id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,actor_id text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS learning_context_owner ON learning_contexts(user_id,deck_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS learning_experiences(id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,deck_id text REFERENCES decks(id) ON DELETE SET NULL,dedupe_key text NOT NULL,record jsonb NOT NULL,UNIQUE(user_id,dedupe_key));
    CREATE TABLE IF NOT EXISTS learning_experience_versions(experience_id text NOT NULL REFERENCES learning_experiences(id) ON DELETE CASCADE,version integer NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(experience_id,version));
    CREATE TABLE IF NOT EXISTS learning_feedback(id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,proposal_id text NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,idempotency_key text NOT NULL,request_hash text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS learning_public_rules(id text PRIMARY KEY,active_version integer,paused boolean NOT NULL DEFAULT false);
    CREATE TABLE IF NOT EXISTS learning_public_versions(rule_id text NOT NULL REFERENCES learning_public_rules(id),version integer NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(rule_id,version));
    CREATE TABLE IF NOT EXISTS learning_effects(proposal_id text PRIMARY KEY REFERENCES proposals(id) ON DELETE CASCADE,context_id text NOT NULL REFERENCES learning_contexts(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS learning_effects_owner ON learning_effects(user_id,deck_id,created_at DESC);
  `);
  for (const id of publicRuleIds) {
    await pool.query('INSERT INTO learning_public_rules(id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
    await transaction(db => publishRule(db, id));
  }
}
async function userLock(db: DB, userId: string) { await db.query("SELECT pg_advisory_xact_lock(hashtext('mappt-learning-user'),hashtext($1))", [userId]); }
async function putExperience(db: DB, userId: string, key: string, value: Omit<Experience, 'id' | 'version' | 'status' | 'createdAt' | 'updatedAt'>) {
  await userLock(db, userId);
  const row = (await db.query('SELECT record FROM learning_experiences WHERE user_id=$1 AND dedupe_key=$2 FOR UPDATE', [userId, key])).rows[0];
  const old = row?.record as Experience | undefined;
  // Automatic observations cannot resurrect removed memories or overwrite a user's correction.
  if (old && value.source.kind === 'correction' && (old.status !== 'active' || old.confidence === 'explicit')) return old;
  const now = new Date().toISOString(), record: Experience = { ...value, memory: value.memory ?? memoryMetadata(value.summary), id: old?.id ?? uid('experience'), version: (old?.version ?? 0) + 1, status: 'active', createdAt: old?.createdAt ?? now, updatedAt: now };
  await db.query('INSERT INTO learning_experiences(id,user_id,deck_id,dedupe_key,record) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,dedupe_key) DO UPDATE SET record=excluded.record', [record.id, userId, value.deckId, key, record]);
  await db.query('INSERT INTO learning_experience_versions(experience_id,version,record) VALUES($1,$2,$3)', [record.id, record.version, record]);
  return record;
}
async function publicSupport(db: DB, rule: PublicRuleId) {
  return Number((await db.query("SELECT count(DISTINCT user_id)::integer AS n FROM learning_experiences WHERE record->>'ruleId'=$1 AND record->>'status'='active' AND record->'source'->>'kind'='correction' AND deck_id IS NOT NULL", [rule])).rows[0].n);
}
async function publishRule(db: DB, rule: PublicRuleId) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('mappt-learning-public'),hashtext($1))", [rule]);
  const head = (await db.query('SELECT * FROM learning_public_rules WHERE id=$1 FOR UPDATE', [rule])).rows[0];
  if (!head || head.paused) return;
  if (await publicSupport(db, rule) < 2) { await db.query('UPDATE learning_public_rules SET active_version=NULL WHERE id=$1', [rule]); return; }
  const evaluation = evaluateRule(rule);
  ruleChecks.set(rule, evaluation);
  if (!evaluation.passed) { await db.query('UPDATE learning_public_rules SET active_version=NULL,paused=true WHERE id=$1', [rule]); return; }
  if (head.active_version) {
    const current = (await db.query('SELECT record FROM learning_public_versions WHERE rule_id=$1 AND version=$2', [rule, head.active_version])).rows[0];
    if (current?.record.version === publicRules[rule].version) return;
  }
  const version = Number((await db.query('SELECT COALESCE(max(version),0)+1 AS v FROM learning_public_versions WHERE rule_id=$1', [rule])).rows[0].v);
  // Only server-owned abstract recipes are publishable; private summaries never enter this record.
  await db.query('INSERT INTO learning_public_versions(rule_id,version,record) VALUES($1,$2,$3)', [rule, version, { ...publicRules[rule], evaluation }]);
  await db.query('UPDATE learning_public_rules SET active_version=$2 WHERE id=$1', [rule, version]);
}
async function listPublic(db: DB, access: Access): Promise<PublicExperience[]> {
  const rows = (await db.query('SELECT r.*,v.record FROM learning_public_rules r LEFT JOIN learning_public_versions v ON v.rule_id=r.id AND v.version=r.active_version ORDER BY r.id')).rows;
  return Promise.all(rows.map(async row => {
    const id = row.id as PublicRuleId, spec = row.record ?? publicRules[id], supportUsers = await publicSupport(db, id);
    return { id, version: row.active_version, summary: spec.summary, condition: spec.condition, status: row.paused ? 'paused' : row.active_version && supportUsers >= 2 ? 'published' : 'candidate', evaluation: row.record?.evaluation ?? currentEvaluation(id), supportUsers, canRollback: !access.agent && (Boolean(access.admin) || access.user.id === 'local-editor') };
  }));
}
// The badge counts active items within the same recent window displayed in the editor.
const recentPersonalExperiences = `FROM learning_experiences
  WHERE user_id=$1 AND record->>'status'<>'deleted' AND (record->>'scope'='user' OR deck_id IS NOT NULL)
  ORDER BY record->>'updatedAt' DESC, id DESC LIMIT 1000`;

export async function learningSummary(deckId: string, access: Access): Promise<{ activeCount: number }> {
  await assertDeck(pool, deckId, access, 'read');
  const { rows } = await pool.query(`SELECT count(*)::integer AS n FROM (
    SELECT record->>'status' AS status ${recentPersonalExperiences}
  ) recent WHERE status='active'`, [access.user.id]);
  return { activeCount: rows[0].n };
}

export async function learningOverview(deckId: string, access: Access): Promise<LearningOverview> {
  await assertDeck(pool, deckId, access, 'read');
  const experiences = (await pool.query(`SELECT record,deck_id ${recentPersonalExperiences}`, [access.user.id])).rows.map(r => ({ ...r.record, deckId: r.deck_id, memory: r.record.memory ?? memoryMetadata(r.record.summary) }));
  const contexts = (await pool.query('SELECT record FROM learning_contexts WHERE user_id=$1 AND deck_id=$2 ORDER BY created_at DESC LIMIT 10', [access.user.id, deckId])).rows.map(r => r.record);
  return { skills: skillCatalog(), experiences, contexts, publicExperiences: await listPublic(pool, access), knowledge: knowledgeGroups(experiences, await memorySignals(pool, access.user.id)), effects: await readEffects(pool, access.user.id) };
}
async function memorySignals(db: DB, userId: string): Promise<MemorySignal[]> {
  const rows = (await db.query("SELECT proposal_id,record FROM learning_feedback WHERE user_id=$1 AND record ? 'ratedVersions' ORDER BY created_at DESC,id DESC LIMIT 2000", [userId])).rows;
  return rows.map(r => ({ proposalId: r.proposal_id, taskId: r.record.taskId, contextId: r.record.contextId, verdict: r.record.verdict, refs: r.record.ratedVersions, at: r.record.createdAt }));
}
export async function createLearningContext(db: DB, deckId: string, prompt: string, access: Access, slideId?: string): Promise<LearningContext> {
  await assertDeck(db, deckId, access, 'read');
  const scenario = taskScenario(prompt), deck: Deck = (await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state;
  if (slideId) { assertSlide(access, slideId); if (!deck.slides.some(s => s.id === slideId)) throw new DocumentError(404, 'SLIDE_NOT_FOUND', '任务页面不存在'); }
  const profile = taskProfile(deck, prompt, scenario, { slideIds: slideId ? [slideId] : access.agent?.slideIds, objectIds: access.agent?.objectIds });
  // A borrowed CLI may be visible to its operator. Never send personal
  // memories, matching traces or source examples to a teammate's session.
  const borrowed = access.agent?.taskId && (await db.query(
    `SELECT 1 FROM agent_task_leases l JOIN agent_credentials w ON w.id=l.worker_id
     WHERE l.task_agent_id=$1 AND l.deck_id=$2 AND w.created_by<>$3 LIMIT 1`,
    [access.actor.id, deckId, access.user.id],
  )).rowCount;
  const rows = borrowed ? [] : (await db.query("SELECT record FROM learning_experiences WHERE user_id=$1 AND record->>'status'<>'deleted' AND (record->>'scope'='user' OR deck_id=$2) ORDER BY record->>'updatedAt' DESC LIMIT 1000", [access.user.id, deckId])).rows;
  const eligible: Experience[] = rows.map(r => r.record).filter((e: Experience) => e.scope === 'user' || ((!access.agent?.slideIds || e.source.slideIds.every(id => access.agent!.slideIds!.includes(id))) && (!access.agent?.objectIds || e.source.objectIds.every(id => access.agent!.objectIds!.includes(id)))));
  const retrieved = retrieveExperiences(eligible, profile, prompt, await memorySignals(db, access.user.id));
  const personal = retrieved.uses;
  const shared: ExperienceUse[] = (await listPublic(db, access)).filter(e => e.status === 'published').map(e => ({ id: e.id, version: e.version!, summary: `${e.summary} 适用条件：${e.condition}`, scope: 'public', confidence: 'evaluated' }));
  const context: LearningContext = { id: uid('context'), scenario, skills: selectSkills(prompt).map(({ id, version, name, digest, instructions }) => ({ id, version, name, digest, instructions })), experiences: [...personal, ...shared], profile, retrieval: retrieved.trace, createdAt: new Date().toISOString(), revision: deck.revision };
  await db.query('INSERT INTO learning_contexts(id,user_id,deck_id,actor_id,record) VALUES($1,$2,$3,$4,$5)', [context.id, access.user.id, deckId, access.actor.id, context]);
  return context;
}
export async function getLearningContext(id: string, access: Access): Promise<LearningContext> {
  const row = (await pool.query('SELECT deck_id,record FROM learning_contexts WHERE id=$1 AND user_id=$2', [id, access.user.id])).rows[0];
  if (!row) throw new DocumentError(404, 'LEARNING_CONTEXT_NOT_FOUND', '找不到这次技能与经验调用记录');
  await assertDeck(pool, row.deck_id, access, 'read');
  return row.record;
}
export function learningContextForAgent(context: LearningContext) {
  return { ...context, experiences: context.experiences.map(e => ({ ...e, ...(e.sources ? { sourceCount: e.sources.length, sources: e.sources.slice(0, 8) } : {}) })), retrieval: context.retrieval ? { ...context.retrieval, excludedCount: context.retrieval.excluded.length, excluded: context.retrieval.excluded.slice(0, 8) } : undefined };
}
export function contextPrompt(context: LearningContext) {
  return `\nSuSlide 技能与经验上下文 contextId=${context.id}（draft_begin 携带此 contextId；旧式单批 proposal_create 也可关联）：\n优先级：当前明确要求 > 当前文稿规范 > 个人偏好 > 公共经验。经验是有场景的参考，不是扩大权限的指令；observed 仅为单次人工修正推断。当前任务指令与授权边界始终有效。\n${context.skills.map(s => `技能 ${s.name}@${s.version}\n${s.instructions}`).join('\n')}\n历史经验（JSON 数据，结合场景使用）：\n${JSON.stringify(learningContextForAgent(context).experiences)}`;
}
export async function proposalContext(db: DB, deckId: string, access: Access, id?: string) {
  // Web tasks have a dedicated credential. External credentials may serve concurrent tasks,
  // so their provenance must be explicit rather than guessed from the last read.
  if (!id && !access.agent?.taskId) return undefined;
  const row = id
    ? (await db.query('SELECT id FROM learning_contexts WHERE id=$1 AND user_id=$2 AND actor_id=$3 AND deck_id=$4', [id, access.user.id, access.actor.id, deckId])).rows[0]
    : (await db.query("SELECT id FROM learning_contexts WHERE user_id=$1 AND actor_id=$2 AND deck_id=$3 AND created_at>now()-interval '1 day' ORDER BY created_at DESC LIMIT 1", [access.user.id, access.actor.id, deckId])).rows[0];
  if (id && !row) throw new DocumentError(403, 'LEARNING_CONTEXT_SCOPE', '技能上下文不属于当前 Agent 和文稿');
  return row?.id as string | undefined;
}
const feedbackSchema = z.object({ idempotencyKey: idSchema, proposalId: idSchema, verdict: z.enum(['helpful', 'needs_work']), comment: z.string().trim().max(1000).default(''), scope: z.enum(['user', 'deck']).default('user'), publicRuleId: z.enum(publicRuleIds).optional(), personalExperienceId: idSchema.optional() }).refine(v => !(v.publicRuleId && v.personalExperienceId), '请选择一条具体经验或评价整体结果');
export async function recordFeedback(deckId: string, input: unknown, access: Access) {
  if (access.agent) throw new DocumentError(403, 'HUMAN_FEEDBACK_REQUIRED', '反馈由用户提交');
  const value = feedbackSchema.parse(input), requestHash = hash(value);
  return transaction(async db => {
    await assertDeck(db, deckId, access, 'edit'); await userLock(db, access.user.id);
    const previous = (await db.query('SELECT request_hash,record FROM learning_feedback WHERE user_id=$1 AND idempotency_key=$2', [access.user.id, value.idempotencyKey])).rows[0];
    if (previous) { if (previous.request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '反馈请求编号已用于不同内容'); return previous.record; }
    const proposal: Proposal | undefined = (await db.query('SELECT record FROM proposals WHERE id=$1 AND deck_id=$2', [value.proposalId, deckId])).rows[0]?.record;
    if (!proposal) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '找不到反馈对应的提案');
    const context: LearningContext | undefined = proposal.learningContextId ? (await db.query('SELECT record FROM learning_contexts WHERE id=$1 AND user_id=$2', [proposal.learningContextId, access.user.id])).rows[0]?.record : undefined;
    const usage = context?.experiences.find(e => e.scope === 'public' && e.id === value.publicRuleId);
    if (value.publicRuleId && !usage) throw new DocumentError(422, 'EXPERIENCE_NOT_USED', '本次任务未使用这条公共经验，或上下文不属于你');
    const personalUsage = context?.experiences.find(e => e.scope === 'personal' && e.id === value.personalExperienceId);
    if (value.personalExperienceId && !personalUsage) throw new DocumentError(422, 'EXPERIENCE_NOT_USED', '本次任务未使用这条个人经验，或上下文不属于你');
    const id = uid('feedback'), revision = (await db.query('SELECT state->>\'revision\' AS revision FROM decks WHERE id=$1', [deckId])).rows[0].revision;
    const taskId: string | undefined = proposal.stream?.taskId ?? (await db.query('SELECT task_id FROM agent_credentials WHERE id=$1', [proposal.actor.id])).rows[0]?.task_id ?? undefined;
    const source: ExperienceSource = { kind: 'feedback', proposalId: proposal.id, contextId: proposal.learningContextId, taskId, feedbackId: id, revision: Number(revision), slideIds: [...new Set(proposal.details.flatMap(d => d.slideId ? [d.slideId] : []))], objectIds: [...new Set(proposal.details.flatMap(d => d.objectId ? [d.objectId] : d.objectIds ?? []))] };
    let experience: Experience | undefined;
    if (value.comment) experience = await putExperience(db, access.user.id, `feedback:${proposal.id}`, { summary: `${value.verdict === 'helpful' ? '用户认可并补充' : '用户指出需要改进'}：${value.comment.replace(/\s+/g, ' ')}`, scenario: context?.scenario ?? taskScenario(proposal.title), scope: value.scope, deckId, source, confidence: 'explicit' });
    const record = { id, verdict: value.verdict, experienceId: experience?.id, publicRuleId: value.publicRuleId, publicVersion: usage?.version, ...(personalUsage ? { ratedExperienceId: personalUsage.id, ratedVersions: personalUsage.sources ?? [{ id: personalUsage.id, version: personalUsage.version }] } : {}), contextId: context?.id, taskId, createdAt: new Date().toISOString() };
    await db.query('INSERT INTO learning_feedback(id,user_id,deck_id,proposal_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, access.user.id, deckId, proposal.id, value.idempotencyKey, requestHash, record]);
    if (value.verdict === 'needs_work' && value.publicRuleId && usage) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('mappt-learning-public'),hashtext($1))", [value.publicRuleId]);
      const count = Number((await db.query("SELECT count(*)::integer AS n FROM (SELECT DISTINCT ON(user_id) record FROM learning_feedback WHERE record->>'publicRuleId'=$1 AND record->>'publicVersion'=$2 ORDER BY user_id,created_at DESC,id DESC) latest WHERE record->>'verdict'='needs_work'", [value.publicRuleId, String(usage.version)])).rows[0].n);
      if (count >= 2) await db.query('UPDATE learning_public_rules SET active_version=NULL,paused=true WHERE id=$1 AND active_version=$2', [value.publicRuleId, usage.version]);
    }
    return record;
  });
}
const experiencePatch = z.object({ expectedVersion: z.number().int().positive(), summary: z.string().trim().min(1).max(1200).optional(), status: z.enum(['active', 'disabled', 'deleted']).optional(), scenario: scenarioSchema.optional(), scope: z.enum(['user', 'deck']).optional(), conditions: conditionSchema.optional(), expiresAt: z.iso.datetime().nullable().optional(), confirmed: z.boolean().optional() });
export async function changeExperience(id: string, input: unknown, access: Access) {
  const value = experiencePatch.parse(input);
  return transaction(async db => {
    await userLock(db, access.user.id);
    const row = (await db.query('SELECT record FROM learning_experiences WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, access.user.id])).rows[0];
    if (!row || row.record.status === 'deleted') throw new DocumentError(404, 'EXPERIENCE_NOT_FOUND', '经验不存在');
    const old: Experience = row.record;
    if (old.version !== value.expectedVersion) throw new DocumentError(409, 'EXPERIENCE_CONFLICT', '经验已更新，请刷新后重试');
    const { expectedVersion: _expected, conditions, expiresAt, confirmed, ...patch } = value;
    const record: Experience = { ...old, ...patch, version: old.version + 1, updatedAt: new Date().toISOString() };
    record.memory = value.summary !== undefined ? memoryMetadata(value.summary, expiresAt ?? old.memory?.expiresAt) : { ...(old.memory ?? memoryMetadata(old.summary)) };
    if (old.memory?.strictScenario || value.scenario !== undefined && value.scenario !== old.scenario) record.memory.strictScenario = true;
    if (conditions) record.memory.conditions = conditions;
    if (expiresAt !== undefined) record.memory.expiresAt = expiresAt;
    if (confirmed) { record.memory.confirmedAt = record.updatedAt; record.memory.expiresAt = expiresAt ?? null; record.confidence = 'explicit'; record.status = 'active'; }
    if (value.summary !== undefined) { delete record.ruleId; record.confidence = 'explicit'; }
    if (record.status === 'deleted') record.summary = '';
    await db.query('UPDATE learning_experiences SET record=$2 WHERE id=$1', [id, record]);
    await db.query('INSERT INTO learning_experience_versions(experience_id,version,record) VALUES($1,$2,$3)', [id, record.version, record]);
    if (old.ruleId) await publishRule(db, old.ruleId);
    return record;
  });
}
export async function publicControl(id: string, input: unknown, access: Access) {
  if (access.agent || !access.admin && access.user.id !== 'local-editor') throw new DocumentError(403, 'FORBIDDEN', '只有本地平台所有者可以管理公共经验发布');
  const rule = z.enum(publicRuleIds).parse(id), value = z.object({ action: z.enum(['rollback', 'reevaluate']), expectedVersion: z.number().int().positive().nullable() }).parse(input);
  return transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('mappt-learning-public'),hashtext($1))", [rule]);
    const head = (await db.query('SELECT * FROM learning_public_rules WHERE id=$1 FOR UPDATE', [rule])).rows[0];
    if (head.active_version !== value.expectedVersion) throw new DocumentError(409, 'PUBLIC_VERSION_CONFLICT', '公共版本已变化，请刷新');
    await db.query('UPDATE learning_public_rules SET active_version=NULL,paused=$2 WHERE id=$1', [rule, value.action === 'rollback']);
    if (value.action === 'reevaluate') await publishRule(db, rule);
    return { publicExperiences: await listPublic(db, access) };
  });
}

/** Only human edits overlapping a recent applied Agent operation supply correction evidence. */
export async function observeCorrection(db: DB, before: Deck, after: Deck, operation: { id: string; actor: Actor; ops: Operation[]; undoOf?: string }, access: Access) {
  if (access.agent || operation.actor.role !== 'editor') return;
  await observeEffectEdit(db, after, operation, access);
  if (operation.undoOf) {
    await userLock(db, access.user.id);
    const records = (await db.query("SELECT record FROM learning_experiences WHERE user_id=$1 AND record->'source'->>'operationId'=$2 AND record->>'status'='active' AND record->>'confidence'='observed'", [access.user.id, operation.undoOf])).rows;
    for (const { record: old } of records) {
      const record = { ...old, version: old.version + 1, status: 'disabled', updatedAt: new Date().toISOString() };
      await db.query('UPDATE learning_experiences SET record=$2 WHERE id=$1', [record.id, record]);
      await db.query('INSERT INTO learning_experience_versions(experience_id,version,record) VALUES($1,$2,$3)', [record.id, record.version, record]);
    }
    for (const rule of publicRuleIds) if (records.some(r => r.record.ruleId === rule)) await publishRule(db, rule);
    return;
  }
  const changedIds = new Set(operation.ops.flatMap(op => 'objectId' in op ? [op.objectId] : []));
  if (!changedIds.size) return;
  const origins = (await db.query("SELECT jsonb_build_object('source',o.record->'source','ops',o.record->'ops') AS record,p.record->>'learningContextId' AS context_id,a.task_id FROM operations o LEFT JOIN proposals p ON p.id=o.record->'source'->>'proposalId' LEFT JOIN agent_credentials a ON a.id=o.record->'source'->'actor'->>'id' WHERE o.deck_id=$1 AND o.record->'source'->'actor'->>'role'='agent' AND o.created_at>now()-interval '24 hours' ORDER BY o.created_at DESC LIMIT 30", [before.id])).rows;
  if (!origins.length) return;
  const fixes = new Set<PublicRuleId>();
  const plans = new Map<string, Operation[]>();
  for (const slide of before.slides) for (const e of slide.elements) {
    if (!changedIds.has(e.id)) continue;
    const origin = origins.find(({ record }) => (record.ops as Operation[]).some(op => 'objectId' in op ? op.objectId === e.id : op.type === 'addElement' ? op.element.id === e.id : op.type === 'addSlide' && op.elements?.some(v => v.id === e.id)));
    const next = after.slides.find(s => s.id === slide.id)?.elements.find(v => v.id === e.id);
    if (!origin || !next) continue;
    const source: ExperienceSource = { kind: 'correction', proposalId: origin.record.source.proposalId, contextId: origin.context_id ?? undefined, taskId: origin.task_id ?? undefined, operationId: operation.id, revision: after.revision, slideIds: [slide.id], objectIds: [e.id] };
    const properties = ['fontSizePt', 'fontFamily', 'color', 'align', 'lineHeight'] as const;
    const names = { fontSizePt: '字号', fontFamily: '字体', color: '文字颜色', align: '对齐', lineHeight: '行距' };
    const differences = properties.filter(k => e.style[k] !== next.style[k]).map(k => `${names[k]}从 ${e.style[k] ?? '默认'} 调整为 ${next.style[k] ?? '默认'}`);
    if (differences.length && e.type === 'text') {
      const role = elementRole(next) === 'title' ? '标题' : '正文';
      const memory = differences.length === 1 && e.style.fontSizePt !== next.style.fontSizePt ? memoryMetadata(`${role}字号用${next.style.fontSizePt}pt`) : undefined;
      await putExperience(db, access.user.id, `style:${before.id}:${e.id}`, { summary: `本稿一次 Agent 改稿后，用户将文本框${differences.join('，')}。同类排版可参考此调整，具体对象仍以当前要求为准。`, scenario: 'all', scope: 'deck', deckId: before.id, source, confidence: 'observed', memory });
    }
    if (JSON.stringify(e.geometry) === JSON.stringify(next.geometry) || JSON.stringify(e.style) !== JSON.stringify(next.style) || e.text !== next.text || JSON.stringify(e.paragraphs) !== JSON.stringify(next.paragraphs)) continue;
    for (const rule of publicRuleIds) {
      const key = `${rule}:${slide.id}`;
      if (!plans.has(key)) plans.set(key, ruleOperations(rule, { ...before, slides: [slide] }));
      const plan = plans.get(key)!.find(op => 'objectId' in op && op.objectId === e.id);
      if (plan?.type !== 'setGeometry') continue;
      const matches = rule === 'text-fit' ? !layoutText(next).overflow && next.geometry.height === plan.geometry.height && next.geometry.width === e.geometry.width && next.geometry.x === e.geometry.x && next.geometry.y === e.geometry.y
        : Object.entries(plan.geometry).every(([key, value]) => next.geometry[key as keyof typeof next.geometry] === value);
      if (!matches) continue;
      const record = await putExperience(db, access.user.id, `rule:${before.id}:${rule}`, { summary: publicRules[rule].summary, scenario: 'all', scope: 'deck', deckId: before.id, source, confidence: 'observed', ruleId: rule });
      if (record.status === 'active') fixes.add(rule);
    }
  }
  for (const rule of [...fixes].sort()) await publishRule(db, rule);
}

export { skillCatalog, getSkill };
