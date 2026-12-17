import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { applyBatch, checkDependencies, dependenciesFor, dependencySchema, designModeSchema, fieldVersion, idSchema, layoutWarnings, maxOperationsPerBatch, operationSchema, parseDeck, DocumentError, type BlockState, type Deck, type Dependency, type Operation, type OperationDetail } from '@suslide/document';
import { assertAgentOps, assertAgentReadSet, assertDeck, type Access, type DB } from './auth.ts';
import { appendEvent, checkAssets, evaluateProposalOnDeck, nextProposalSlot, pool, transaction, type Proposal } from './store.ts';
import { proposalContext } from './learning.ts';
import { measurePreviewText } from './fonts.ts';
import { guardQualityTask } from './quality.ts';
import { assertPostApplyDraftLockedInvariants } from './design-blocks-core.ts';
import { assertSemanticOpsAuthorized, mergeReadDependencies, pruneSemanticOpsForDeck } from './semantics.ts';
import { guardDraftFinishGate, guardDraftWriteGate, onDraftBegun, syncWorkflowAfterDraftWrite } from './visual-workflow.ts';

export type DraftProgress = { ownerId: string; taskId?: string; phase: 'planning' | 'editing' | 'checking' | 'ready' | 'stopped' | 'conflict'; label: string; groups: number; baseRevision: number; lastDetails: OperationDetail[]; startedAt: string; firstChangeAt?: string; finishedAt?: string; blocks?: BlockState };
export type ProposalRebaseDelta =
  | { kind: 'slideField'; previousBaseRevision: number; baseRevision: number; slideId: string; field: 'notes' | 'name'; value: string; fieldVersion: number; slideVersionDelta: number }
  | { kind: 'deckTitle'; previousBaseRevision: number; baseRevision: number; title: string; fieldVersion: number };
export const beginDraftSchema = z.object({ title: z.string().trim().min(1).max(200), idempotencyKey: idSchema, contextId: idSchema.optional(), designMode: designModeSchema.optional(), blockMode: z.boolean().optional() });
export const updateDraftSchema = z.object({ expectedVersion: z.number().int().positive(), idempotencyKey: idSchema, label: z.string().trim().min(1).max(160), phase: z.enum(['planning', 'editing', 'checking']).default('editing'), readSet: z.array(dependencySchema).max(5000).default([]), ops: z.array(operationSchema).max(60).default([]) });
export const finishDraftSchema = z.object({ expectedVersion: z.number().int().positive(), idempotencyKey: idSchema });
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type DraftHeader = Pick<Proposal, 'id' | 'deckId' | 'actor' | 'status' | 'version' | 'stream' | 'warnings' | 'error'>;
function summary(p: DraftHeader, count: number, access?: Access) {
  return { draftId: p.id, proposalId: p.id, deckId: p.deckId, status: p.status, version: p.version, progress: p.stream,
    operationCount: count, warnings: p.warnings.filter(w => !access?.agent?.slideIds || access.agent.slideIds.includes(w.slideId)), error: p.error };
}
export function draftSummary(p: Proposal, access?: Access) { return summary(p, p.ops.length + (p.semanticOps?.length ?? 0), access); }

function checkDraftOwner(p: DraftHeader | undefined, access: Access): asserts p is DraftHeader {
  if (!p?.stream) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到增量草稿');
  if (access.agent && p.actor.id !== access.actor.id) throw new DocumentError(403, 'DRAFT_SCOPE', '只能操作自己的增量草稿');
}
export async function readDraftSummary(deckId: string, id: string, access: Access) {
  await assertDeck(pool, deckId, access, 'read');
  const row = (await pool.query(`SELECT p.record - ARRAY['draft','readSet','ops','details','semanticOps','semanticReadSet'] AS header,
    jsonb_array_length(p.record->'ops') + COALESCE(jsonb_array_length(p.record->'semanticOps'), 0) AS count,
    COALESCE((d.catalog->>'revision')::int, (d.state->>'revision')::int) AS deck_revision
    FROM proposals p JOIN decks d ON d.id = p.deck_id WHERE p.id=$1 AND p.deck_id=$2`, [id, deckId])).rows[0];
  checkDraftOwner(row?.header, access);
  if ((row.header.status === 'pending' || row.header.status === 'stopped')
    && (row.header.baseRevision ?? row.header.stream?.baseRevision) !== row.deck_revision) {
    return draftSummary(await readDraft(deckId, id, access), access);
  }
  return summary(row.header, row.count, access);
}
async function save(db: DB, p: Proposal, kind: string, slideIdHint?: string) {
  p.version = (p.version ?? 1) + 1; p.updatedAt = new Date().toISOString();
  const data = { proposalId: p.id, status: p.status, version: p.version, label: p.stream?.label,
    slideId: slideIdHint ?? p.stream?.lastDetails.find(d => d.slideId)?.slideId ?? p.stream?.blocks?.activeSlideId };
  await db.query(`WITH saved AS (
      UPDATE proposals SET record=$2::jsonb WHERE id=$1 RETURNING record
    )
    INSERT INTO events(deck_id,kind,actor,data) SELECT $3,$4,$5::jsonb,
      $6::jsonb || jsonb_build_object('proposal',record) FROM saved`, [p.id, p, p.deckId, kind, p.actor, data]);
}
export { save as saveDraftProposal };
async function locked(db: DB, deckId: string, id: string, access: Access) {
  await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
  await assertDeck(db, deckId, access, 'edit', true);
  const row = (await db.query('SELECT p.record FROM proposals p JOIN proposal_streams s ON s.proposal_id=p.id WHERE p.id=$1 AND p.deck_id=$2 FOR UPDATE OF p,s', [id, deckId])).rows[0];
  if (!row) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到增量草稿');
  const p = row.record as Proposal;
  checkDraftOwner(p, access);
  return p;
}
export { locked as lockDraft };
export async function readDraft(deckId: string, id: string, access: Access) {
  await assertDeck(pool, deckId, access, 'read');
  const row = (await pool.query<{ record: Proposal; deck_state: Deck | null }>(`
    SELECT p.record,
      CASE WHEN p.record->>'status' IN ('pending', 'stopped') THEN d.state ELSE NULL END AS deck_state
    FROM proposals p
    JOIN decks d ON d.id = p.deck_id
    WHERE p.id = $1 AND p.deck_id = $2`, [id, deckId])).rows[0];
  const p: Proposal | undefined = row?.record;
  checkDraftOwner(p, access);
  if (!row.deck_state) return p;
  return evaluateProposalOnDeck(pool, p, parseDeck(row.deck_state));
}
export async function beginDraft(deckId: string, input: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '增量草稿由 Agent 发起');
  const value = beginDraftSchema.parse(input);
  const { designMode, blockMode, ...legacyBegin } = value;
  const requestHash = hash({
    stream:
      designMode !== undefined || blockMode !== undefined
        ? {
            ...legacyBegin,
            ...(designMode !== undefined ? { designMode } : {}),
            ...(blockMode !== undefined ? { blockMode } : {}),
          }
        : legacyBegin,
  });
  return transaction(async db => {
    const deck: Deck | undefined = (await db.query('SELECT state FROM decks WHERE id=$1 FOR UPDATE', [deckId])).rows[0]?.state;
    await assertDeck(db, deckId, access, 'edit', true);
    const old = (await db.query('SELECT record,request_hash FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, access.actor.id, value.idempotencyKey])).rows[0];
    if (old) { if (old.request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '草稿请求编号已用于不同内容'); return draftSummary(old.record, access); }
    const count = Number((await db.query("SELECT count(*) AS n FROM proposals WHERE actor_id=$1 AND (record->>'status'='building' OR $2::boolean)", [access.actor.id, Boolean(access.agent?.taskId)])).rows[0].n);
    if (count >= 3) throw new DocumentError(422, 'TASK_PROPOSAL_LIMIT', '每个网页任务最多三份提案，外部 Agent 最多同时生成三份草稿');
    const slot = await nextProposalSlot(db);
    const now = slot.isoNow, id = 'proposal_' + randomUUID().replaceAll('-', '');
    const p: Proposal = { id, deckId, title: value.title, actor: access.actor, status: 'building', version: 1, seq: slot.seq, baseRevision: deck!.revision, originRevision: deck!.revision, ...(access.agent?.restructureScope ? { reviewRequired: true } : {}), ops: [], readSet: [], draft: deck!, details: [], warnings: [], createdAt: now, updatedAt: now, learningContextId: await proposalContext(db, deckId, access, value.contextId), stream: { ownerId: access.user.id, taskId: access.agent?.taskId ?? undefined, phase: 'planning', label: '正在分析页面与规划修改', groups: 0, baseRevision: deck!.revision, lastDetails: [], startedAt: now } };
    await db.query('INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record,seq,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)', [id, deckId, access.actor.id, value.idempotencyKey, requestHash, p, slot.seq, now]);
    await db.query('INSERT INTO proposal_streams(proposal_id,base) SELECT $1,state FROM decks WHERE id=$2', [id, deckId]);
    await onDraftBegun(db, p, designMode, access, blockMode);
    if (p.stream?.blocks) {
      await db.query('UPDATE proposals SET record=$2::jsonb WHERE id=$1', [id, p]);
    }
    await appendEvent(db, deckId, 'proposal.started', access.actor, { proposalId: id, status: p.status, version: 1, proposal: p });
    return draftSummary(p, access);
  });
}
async function previousRequest(db: DB, id: string, key: string, requestHash: string) {
  const old = (await db.query('SELECT request_hash FROM proposal_stream_requests WHERE proposal_id=$1 AND idempotency_key=$2', [id, key])).rows[0];
  if (old && old.request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一步请求编号携带了不同内容');
  return Boolean(old);
}
function writable(p: Proposal, version: number) {
  if (p.status !== 'building') throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已停止、完成或冲突，请查看最新状态', { draftId: p.id, status: p.status, version: p.version });
  if (p.version !== version) throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿已更新，请重新读取草稿及目标字段版本', { expectedVersion: version, actualVersion: p.version });
}
async function readStreamBase(db: DB, deckId: string, p: Proposal): Promise<Deck> {
  const baseRevision = p.stream?.baseRevision;
  const current: Deck | undefined = (await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0]?.state;
  if (current && current.revision === baseRevision) return current;
  if (baseRevision !== undefined) {
    const historical: Deck | undefined = (await db.query('SELECT state FROM deck_versions WHERE deck_id=$1 AND revision=$2', [deckId, baseRevision])).rows[0]?.state;
    if (historical) return historical;
  }
  return (await db.query('SELECT base FROM proposal_streams WHERE proposal_id=$1', [p.id])).rows[0].base;
}
export { readStreamBase as readDraftStreamBase };
/** Translate checked draft reads back to formal-field baselines; new draft-only IDs have no formal dependency. */
export function canonicalReads(base: Deck, previous: Dependency[], reads: Dependency[], ops: Operation[]) {
  const result = new Map(previous.map(d => [`${d.targetId}:${d.field}`, d]));
  for (const d of reads) {
    try { const key = `${d.targetId}:${d.field}`; if (!result.has(key)) result.set(key, { ...d, version: fieldVersion(base, d.targetId, d.field) }); }
    catch (e) { if (!(e instanceof DocumentError) || e.code !== 'TARGET_DELETED') throw e; }
  }
  for (const d of dependenciesFor(base, ops)) if (!result.has(`${d.targetId}:${d.field}`)) result.set(`${d.targetId}:${d.field}`, d);
  return [...result.values()];
}
export type DraftUpdateInternalOptions = {
  allowControlOverride?: boolean;
  viaBlockProtocol?: boolean;
  countGroup?: boolean;
  toolName?: string;
  beforeSave?: (p: Proposal) => void;
};
export async function resolveDraftStepLimit(
  db: DB,
  p: Proposal,
  access: Access,
  options?: DraftUpdateInternalOptions,
): Promise<number> {
  const isBlockDraft = Boolean(options?.viaBlockProtocol || p.stream?.blocks);
  if (!isBlockDraft || access.agent?.objectIds?.length) return 100;
  if (access.agent?.slideIds) {
    return Math.min(600, Math.max(100, access.agent.slideIds.length * 14));
  }
  const wfPlanned = (
    await db
      .query<{ n: number | null }>(
        "SELECT jsonb_array_length(COALESCE(record->'slides', '[]'::jsonb)) AS n FROM visual_workflows WHERE draft_id=$1",
        [p.id],
      )
      .catch(() => ({ rows: [] as { n: number | null }[] }))
  ).rows[0]?.n ?? 0;
  const planSlides = new Set((p.stream?.blocks?.plans ?? []).map(pl => pl.slideId)).size;
  const effectiveSlides = wfPlanned > 0
    ? Math.max(wfPlanned, planSlides, p.draft.slides.length)
    : Math.max(planSlides, p.draft.slides.length, 8);
  return Math.min(600, Math.max(100, effectiveSlides * 14));
}
export async function applyDraftUpdate(db: DB, deckId: string, id: string, input: unknown, access: Access, current?: Proposal, options?: DraftUpdateInternalOptions) {
  const value = updateDraftSchema.parse(input), requestHash = hash({ update: value });
  const p = current ?? await locked(db, deckId, id, access);
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '草稿增量由原 Agent 提交');
  const old = await previousRequest(db, id, value.idempotencyKey, requestHash); if (old) return draftSummary(p, access);
  writable(p, value.expectedVersion);
  await guardDraftWriteGate(db, deckId, p, value.ops, access, options);
  const stepLimit = await resolveDraftStepLimit(db, p, access, options);
  if ((await db.query('SELECT count(*)::integer AS n FROM proposal_stream_requests WHERE proposal_id=$1', [id])).rows[0].n >= stepLimit) throw new DocumentError(422, 'DRAFT_STEP_LIMIT', `单份草稿最多 ${stepLimit} 次增量请求`);
  const ops = [...p.ops, ...value.ops];
  if (ops.length > maxOperationsPerBatch) throw new DocumentError(422, 'DRAFT_OPERATION_LIMIT', `单份草稿最多 ${maxOperationsPerBatch} 个操作`);
  const preloadedBase = access.agent?.restructureScope ? await readStreamBase(db, deckId, p) : undefined;
  if (access.agent?.restructureScope) {
    await assertAgentOps(db, deckId, access, ops, preloadedBase);
  } else {
    await assertAgentOps(db, deckId, access, value.ops, p.draft);
  }
  assertSemanticOpsAuthorized(p.draft, access, value.ops, p.draft, ops);
  assertAgentReadSet(p.draft, access, value.readSet); await checkAssets(db, value.ops, access);
  let details: OperationDetail[] = [];
  if (value.ops.length) {
    // Check exactly the intermediate state the Agent read before constructing the single final batch.
    checkDependencies(p.draft, value.readSet, value.ops);
    const base = preloadedBase ?? await readStreamBase(db, deckId, p);
    const readSet = canonicalReads(base, p.readSet, value.readSet, ops);
    let result = applyBatch(base, { idempotencyKey: id, ops, readSet }, { actorRole: 'agent' });
    assertPostApplyDraftLockedInvariants(p, p.draft, result.deck, value.ops);
    const keptSemOps = pruneSemanticOpsForDeck(p.semanticOps, result.deck);
    if (p.semanticOps) p.semanticOps = keptSemOps;
    if (keptSemOps.length) {
      const combinedOps = [...ops, ...keptSemOps];
      const combinedReads = mergeReadDependencies(base, combinedOps, readSet, p.semanticReadSet);
      result = applyBatch(base, { idempotencyKey: id, ops: combinedOps, readSet: combinedReads }, { actorRole: 'agent' });
    }
    await guardQualityTask(db,access.actor.id,base,result.deck);
    details = result.details.slice(p.details.length);
    p.ops = ops; p.readSet = readSet; p.draft = result.deck; p.details = result.details;
    p.warnings = layoutWarnings(p.draft, measurePreviewText);
    if (options?.countGroup !== false) {
      p.stream!.groups++;
      p.stream!.firstChangeAt ??= new Date().toISOString();
    }
  } else if (value.readSet.length) throw new DocumentError(422, 'EMPTY_DRAFT_STEP', '仅报告进度时请省略 readSet');
  p.stream!.phase = value.phase; p.stream!.label = value.label; p.stream!.lastDetails = details;
  options?.beforeSave?.(p);
  await save(db, p, 'proposal.progress');
  if (value.ops.length) {
    await syncWorkflowAfterDraftWrite(db, p, value.ops, access.actor);
  }
  const result = draftSummary(p, access);
  await db.query('INSERT INTO proposal_stream_requests(proposal_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)', [id, value.idempotencyKey, requestHash, result]);
  return result;
}
export async function updateDraft(deckId: string, id: string, input: unknown, access: Access) {
  const value = updateDraftSchema.parse(input);
  return transaction(db => applyDraftUpdate(db, deckId, id, value, access));
}
export async function finishDraft(deckId: string, id: string, input: unknown, access: Access) {
  const value = finishDraftSchema.parse(input), requestHash = hash({ finish: value });
  return transaction(async db => {
    const p = await locked(db, deckId, id, access);
    if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '生成结束由原 Agent 声明');
    const old = await previousRequest(db, id, value.idempotencyKey, requestHash); if (old) return draftSummary(p, access);
    writable(p, value.expectedVersion);
    const deck: Deck = (await db.query('SELECT state FROM decks WHERE id=$1', [deckId])).rows[0].state;
    await assertAgentOps(db, deckId, access, p.ops, deck); assertSemanticOpsAuthorized(deck, access, p.ops, deck, p.ops); assertAgentReadSet(deck, access, p.readSet); await checkAssets(db, p.ops, access);
    const prelimVisual = p.ops.length
      ? applyBatch(deck, { idempotencyKey: id, ops: p.ops, readSet: p.readSet }, { actorRole: 'agent' })
      : null;
    const keptSemOps = pruneSemanticOpsForDeck(p.semanticOps, prelimVisual?.deck ?? deck);
    if (keptSemOps.length) {
      assertSemanticOpsAuthorized(deck, access, keptSemOps, prelimVisual?.deck ?? deck, p.ops);
      p.semanticOps = keptSemOps;
    } else if (p.semanticOps) {
      p.semanticOps = [];
    }
    const totalOps = [...p.ops, ...keptSemOps];
    if (totalOps.length) {
      const combinedReads = mergeReadDependencies(deck, totalOps, p.readSet, keptSemOps.length ? p.semanticReadSet : undefined);
      const applied = keptSemOps.length || !prelimVisual
        ? applyBatch(deck, { idempotencyKey: id, ops: totalOps, readSet: combinedReads }, { actorRole: 'agent' })
        : prelimVisual;
      p.draft = applied.deck;
      p.details = applied.details;
      p.warnings = layoutWarnings(p.draft, measurePreviewText);
    } else {
      p.draft = deck;
    }
    await guardQualityTask(db,access.actor.id,deck,p.draft);
    const wfGate = await guardDraftFinishGate(db, deckId, p, access);
    const requiresExplicitReview = Boolean(wfGate?.requiresHumanReview || access.agent?.restructureScope);
    if (requiresExplicitReview) {
      p.reviewRequired = true;
    }
    p.baseRevision = deck.revision;
    p.originRevision = deck.revision;
    p.stream!.baseRevision = deck.revision;
    p.status = totalOps.length ? 'pending' : 'rejected';
    p.stream!.phase = 'ready';
    p.stream!.label = !totalOps.length
      ? '检查结束，没有需要提交的修改'
      : wfGate?.requiresHumanReview
        ? '部分视觉证据待人工复核，禁止自动批准，请人工审阅确认'
        : access.agent?.restructureScope
          ? '选区内重构已完成，请人工审阅确认后合入（合入后可一键撤销）'
          : '生成与检查结束，等待整批应用';
    p.stream!.finishedAt = new Date().toISOString();
    await save(db, p, p.ops.length ? 'proposal.ready' : 'proposal.rejected');
    const result = draftSummary(p, access);
    await db.query('INSERT INTO proposal_stream_requests(proposal_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)', [id, value.idempotencyKey, requestHash, result]);
    return result;
  });
}
export async function stopDraft(deckId: string, id: string, access: Access) {
  return transaction(async db => {
    const p = await locked(db, deckId, id, access), permission = await assertDeck(db, deckId, access, 'edit');
    if (!access.agent && !permission.canManage && p.stream?.ownerId !== access.user.id) throw new DocumentError(403, 'FORBIDDEN', '只能停止自己的草稿，文稿管理者可停止其他草稿');
    if (p.status !== 'building' && p.status !== 'pending') return p;
    p.status = 'stopped'; p.stream!.phase = 'stopped'; p.stream!.label = '已停止，已完成部分保留供审阅'; p.stream!.finishedAt = new Date().toISOString();
    await save(db, p, 'proposal.stopped'); return p;
  });
}
export async function stopAgentDrafts(db: DB, deckId: string, actorId: string, reason: string, includeReady = false) {
  const rows = (await db.query("SELECT record FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND record ? 'stream' AND (record->>'status'='building' OR ($3::boolean AND record->>'status'='pending')) FOR UPDATE", [deckId, actorId, includeReady])).rows;
  for (const row of rows) { const p = row.record as Proposal; p.status = 'stopped'; p.stream!.phase = 'stopped'; p.stream!.label = reason; p.stream!.finishedAt = new Date().toISOString(); await save(db, p, 'proposal.stopped'); }
}
const structuralDraftOps = new Set<Operation['type']>(['addSlide', 'deleteSlide', 'reorderSlides', 'applyLayout', 'setTheme']);
function detectFastSync(previous: { deck: Deck; ops: Operation[] } | undefined, deck: Deck): ProposalRebaseDelta | null {
  if (!previous?.ops.length || deck.revision !== previous.deck.revision + 1) return null;
  if (previous.deck.slides.length !== deck.slides.length) return null;
  const first = previous.ops[0];
  if (first.type === 'setNotes' && previous.ops.every(op => op.type === 'setNotes' && op.slideId === first.slideId)) {
    const oldSlide = previous.deck.slides.find(s => s.id === first.slideId);
    const newSlide = deck.slides.find(s => s.id === first.slideId);
    if (!oldSlide || !newSlide || typeof newSlide.notes !== 'string' || typeof newSlide.fieldVersions.notes !== 'number') return null;
    const slideVersionDelta = newSlide.version - oldSlide.version;
    if (slideVersionDelta <= 0) return null;
    return { kind: 'slideField', previousBaseRevision: previous.deck.revision, baseRevision: deck.revision,
      slideId: first.slideId, field: 'notes', value: newSlide.notes, fieldVersion: newSlide.fieldVersions.notes, slideVersionDelta };
  }
  if (first.type === 'renameSlide' && previous.ops.every(op => op.type === 'renameSlide' && op.slideId === first.slideId)) {
    const oldSlide = previous.deck.slides.find(s => s.id === first.slideId);
    const newSlide = deck.slides.find(s => s.id === first.slideId);
    if (!oldSlide || !newSlide || typeof newSlide.name !== 'string' || typeof newSlide.fieldVersions.name !== 'number') return null;
    const slideVersionDelta = newSlide.version - oldSlide.version;
    if (slideVersionDelta <= 0) return null;
    return { kind: 'slideField', previousBaseRevision: previous.deck.revision, baseRevision: deck.revision,
      slideId: first.slideId, field: 'name', value: newSlide.name, fieldVersion: newSlide.fieldVersions.name, slideVersionDelta };
  }
  if (first.type === 'renameDeck' && previous.ops.every(op => op.type === 'renameDeck')) {
    return { kind: 'deckTitle', previousBaseRevision: previous.deck.revision, baseRevision: deck.revision,
      title: deck.title, fieldVersion: deck.fieldVersions.title };
  }
  return null;
}
type FastCandidateRow = { id: string; ops: Operation[]; read_set: Dependency[]; base_revision: number | null; slide_idx: number | null; slide_count: number | null };
function canFastSyncDraft(deckId: string, slideCount: number, delta: ProposalRebaseDelta, row: FastCandidateRow): boolean {
  if (row.base_revision !== delta.previousBaseRevision || row.slide_count !== slideCount) return false;
  if (row.ops.some(op => structuralDraftOps.has(op.type))) return false;
  if (row.read_set.some(d => d.targetId === deckId && d.field === 'all')) return false;
  if (delta.kind === 'slideField') {
    if (row.slide_idx === null || row.slide_idx < 0) return false;
    if (row.read_set.some(d => d.targetId === delta.slideId && (d.field === delta.field || d.field === 'all'))) return false;
    const editType = delta.field === 'notes' ? 'setNotes' : 'renameSlide';
    if (row.ops.some(op => op.type === editType && op.slideId === delta.slideId)) return false;
    return true;
  }
  if (row.read_set.some(d => d.targetId === deckId && (d.field === 'title' || d.field === 'all'))) return false;
  if (row.ops.some(op => op.type === 'renameDeck')) return false;
  return true;
}
const fastRebaseEventProjection = `jsonb_strip_nulls(jsonb_build_object(
    'proposalId', saved.record->>'id',
    'status', saved.record->>'status',
    'version', saved.record->'version',
    'label', saved.record->'stream'->'label',
    'slideId', (
      SELECT d->'slideId'
      FROM jsonb_array_elements(COALESCE(saved.record->'stream'->'lastDetails', '[]'::jsonb)) WITH ORDINALITY AS t(d, ord)
      WHERE jsonb_typeof(d->'slideId') = 'string' AND (d->>'slideId') <> ''
      ORDER BY ord
      LIMIT 1
    )
  )) || jsonb_build_object(
    'proposal', ((saved.record - ARRAY['draft', 'ops', 'warnings', 'readSet', 'semanticOps', 'semanticReadSet']) || jsonb_build_object(
      'operationCount', jsonb_array_length(saved.record->'ops') + COALESCE(jsonb_array_length(saved.record->'semanticOps'), 0),
      'warningCount', jsonb_array_length(saved.record->'warnings')
    ))`;
async function replayDraft(db: DB, deck: Deck, p: Proposal) {
  try {
    const prelimVisual = p.ops.length
      ? applyBatch(deck, { idempotencyKey: p.id, ops: p.ops, readSet: p.readSet }, { actorRole: 'agent' })
      : null;
    const keptSemOps = pruneSemanticOpsForDeck(p.semanticOps, prelimVisual?.deck ?? deck);
    if (p.semanticOps) p.semanticOps = keptSemOps;
    const totalOps = [...p.ops, ...keptSemOps];
    if (totalOps.length) {
      const combinedReads = mergeReadDependencies(deck, totalOps, p.readSet, keptSemOps.length ? p.semanticReadSet : undefined);
      const rebased = keptSemOps.length || !prelimVisual
        ? applyBatch(deck, { idempotencyKey: p.id, ops: totalOps, readSet: combinedReads }, { actorRole: 'agent' })
        : prelimVisual;
      p.draft = rebased.deck; p.details = rebased.details;
      p.warnings = layoutWarnings(p.draft, measurePreviewText);
    } else {
      p.draft = deck;
      p.originRevision = deck.revision;
    }
    p.baseRevision = deck.revision;
    p.stream!.baseRevision = deck.revision;
    await save(db, p, 'proposal.rebased');
  } catch (e) {
    if (!(e instanceof DocumentError)) throw e;
    p.status = 'conflict'; p.error = `正式稿变化与草稿重叠：${e.message}`; p.stream!.phase = 'conflict'; p.stream!.label = '已暂停，请基于最新正式稿重新生成'; p.stream!.finishedAt = new Date().toISOString();
    await save(db, p, 'proposal.conflict');
  }
}
/** Called under the formal deck lock. Unrelated human edits are rebased; overlapping reads stop the stream. */
export async function syncDrafts(db: DB, deck: Deck, previous?: { deck: Deck; ops: Operation[] }) {
  const delta = detectFastSync(previous, deck);
  if (!delta) {
    const rows = (await db.query("SELECT record FROM proposals WHERE deck_id=$1 AND record->>'status'='building' ORDER BY created_at, id FOR UPDATE", [deck.id])).rows;
    for (const row of rows) await replayDraft(db, deck, row.record as Proposal);
    return;
  }
  const targetSlideId = delta.kind === 'slideField' ? delta.slideId : null;
  const expectedSlideIdx = delta.kind === 'slideField' ? deck.slides.findIndex(s => s.id === delta.slideId) : -1;
  const candidates = (await db.query<FastCandidateRow>(`SELECT id,
      record->'ops' AS ops,
      record->'readSet' AS read_set,
      (record->'stream'->>'baseRevision')::int AS base_revision,
      CASE
        WHEN $2::text IS NULL THEN NULL
        WHEN $3::int >= 0 AND (record #>> ARRAY['draft', 'slides', $3::text, 'id']) = $2 THEN $3::int
        ELSE (
          SELECT (ordinality - 1)::int
          FROM jsonb_array_elements(record->'draft'->'slides') WITH ORDINALITY AS s(slide, ordinality)
          WHERE slide->>'id' = $2
          LIMIT 1
        )
      END AS slide_idx,
      jsonb_array_length(record->'draft'->'slides') AS slide_count
    FROM proposals
    WHERE deck_id=$1 AND record->>'status'='building'
    ORDER BY created_at, id
    FOR UPDATE`, [deck.id, targetSlideId, expectedSlideIdx])).rows;
  if (!candidates.length) return;
  const fast: FastCandidateRow[] = [];
  const fallbackIds: string[] = [];
  for (const row of candidates) {
    if (canFastSyncDraft(deck.id, deck.slides.length, delta, row)) fast.push(row);
    else fallbackIds.push(row.id);
  }
  if (fast.length) {
    const now = new Date().toISOString();
    if (delta.kind === 'slideField') {
      await db.query(`WITH targets AS (
          SELECT * FROM unnest($1::text[], $2::int[]) WITH ORDINALITY AS t(id, slide_idx, ord)
        ), saved AS (
          UPDATE proposals p
          SET record = (p.record) || jsonb_build_object(
            'version', COALESCE((p.record->>'version')::int, 1) + 1,
            'updatedAt', $3::text,
            'baseRevision', $4::int,
            'stream', (p.record->'stream') || jsonb_build_object('baseRevision', $4::int),
            'draft', (p.record->'draft') || jsonb_build_object(
              'revision', CASE WHEN jsonb_array_length(p.record->'ops') > 0 THEN $4::int + 1 ELSE $4::int END,
              'slides', jsonb_set(
                p.record->'draft'->'slides',
                ARRAY[targets.slide_idx::text],
                (p.record #> ARRAY['draft', 'slides', targets.slide_idx::text]) || jsonb_build_object(
                  $5::text, $6::text,
                  'version', ((p.record #>> ARRAY['draft', 'slides', targets.slide_idx::text, 'version'])::int + $8::int),
                  'fieldVersions', (p.record #> ARRAY['draft', 'slides', targets.slide_idx::text, 'fieldVersions']) || jsonb_build_object($5::text, $7::int)
                ),
                true
              )
            )
          ) || CASE WHEN jsonb_array_length(p.record->'ops') > 0 THEN '{}'::jsonb ELSE jsonb_build_object('originRevision', $4::int) END
          FROM targets
          WHERE p.id = targets.id
          RETURNING targets.ord, p.deck_id, p.record
        )
        INSERT INTO events(deck_id, kind, actor, data)
        SELECT saved.deck_id, 'proposal.rebased', saved.record->'actor',
          ${fastRebaseEventProjection}, 'rebase', $9::jsonb)
        FROM saved
        ORDER BY saved.ord`,
        [fast.map(r => r.id), fast.map(r => r.slide_idx!), now, deck.revision, delta.field, delta.value, delta.fieldVersion, delta.slideVersionDelta, delta]);
    } else {
      await db.query(`WITH targets AS (
          SELECT * FROM unnest($1::text[]) WITH ORDINALITY AS t(id, ord)
        ), saved AS (
          UPDATE proposals p
          SET record = (p.record) || jsonb_build_object(
            'version', COALESCE((p.record->>'version')::int, 1) + 1,
            'updatedAt', $2::text,
            'baseRevision', $3::int,
            'stream', (p.record->'stream') || jsonb_build_object('baseRevision', $3::int),
            'draft', jsonb_set(
              jsonb_set(
                jsonb_set(p.record->'draft', '{revision}', to_jsonb(CASE WHEN jsonb_array_length(p.record->'ops') > 0 THEN $3::int + 1 ELSE $3::int END), true),
                '{title}', to_jsonb($4::text), true
              ),
              '{fieldVersions,title}', to_jsonb($5::int), true
            )
          ) || CASE WHEN jsonb_array_length(p.record->'ops') > 0 THEN '{}'::jsonb ELSE jsonb_build_object('originRevision', $3::int) END
          FROM targets
          WHERE p.id = targets.id
          RETURNING targets.ord, p.deck_id, p.record
        )
        INSERT INTO events(deck_id, kind, actor, data)
        SELECT saved.deck_id, 'proposal.rebased', saved.record->'actor',
          ${fastRebaseEventProjection}, 'rebase', $6::jsonb)
        FROM saved
        ORDER BY saved.ord`,
        [fast.map(r => r.id), now, deck.revision, delta.title, delta.fieldVersion, delta]);
    }
  }
  if (fallbackIds.length) {
    const rows = (await db.query('SELECT record FROM proposals WHERE id = ANY($1::text[]) ORDER BY created_at, id', [fallbackIds])).rows;
    for (const row of rows) await replayDraft(db, deck, row.record as Proposal);
  }
}
