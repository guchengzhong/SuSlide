import { measurePreviewText } from './fonts.ts';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { ImportedAsset, PptxSource } from '../../../packages/pptx/src/import.ts';
import { assertAgentOps, assertAgentReadSet, assertAsset, assertDeck, assertWorkspace, canEdit, defaultWorkspaceId, proposalAgentAccess, scopedDeck, type Access } from './auth.ts';
import {
  applyBatch, batchSchema, dependenciesFor, dependencyValue, fieldVersion, operationAffectsDependency, DocumentError, layoutWarnings,
  forkDeck, makeElement, newDeck, parseDeck,
  type Batch, type Deck, type Dependency, type Operation, type OperationDetail,
} from '@mappt/document';

export type Actor = { id: string; name: string; role: 'editor' | 'agent' };
export type EventRecord = { id: string; deckId: string; kind: string; actor: Actor; at: string; data: Record<string, unknown> };
export type Proposal = {
  id: string; deckId: string; title: string; actor: Actor;
  status: 'pending' | 'applied' | 'rejected' | 'conflict';
  ops: Operation[]; readSet: Dependency[]; draft: Deck;
  details: OperationDetail[]; warnings: ReturnType<typeof layoutWarnings>;
  createdAt: string; updatedAt: string; error?: string; operationId?: string;
};
export type VersionMetadata = { actor: Actor; kind: 'created' | 'edit' | 'undo' | 'baseline' | 'fork'; summary: string;
  operationId?: string; undoOf?: string; sourceActor?: Actor; proposalId?: string;
  source?: { deckId: string; versionId: string; revision: number; title: string } };
export type VersionSummary = VersionMetadata & { id: string; deckId: string; revision: number; title: string; slideCount: number; objectCount: number; createdAt: string };
export type DocumentVersion = VersionSummary & { deck: Deck };
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8,
  connectionTimeoutMillis: 5000, statement_timeout: 10000 });
type DB = Pick<pg.PoolClient, 'query'>;
const uid = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(k => `${JSON.stringify(k)}:${stable(object[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
function hash(value: unknown) { return createHash('sha256').update(stable(value)).digest('hex'); }
export async function transaction<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
export async function appendEvent(db: DB, deckId: string, kind: string, actor: Actor, data: Record<string, unknown>) {
  const { rows } = await db.query('INSERT INTO events(deck_id,kind,actor,data) VALUES($1,$2,$3,$4) RETURNING id::text,created_at', [deckId, kind, actor, data]);
  return { id: rows[0].id, deckId, kind, actor, data, at: rows[0].created_at.toISOString() } satisfies EventRecord;
}
async function readDeck(db: DB, id: string, lock = false): Promise<Deck> {
  const { rows } = await db.query(`SELECT state FROM decks WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
  return parseDeck(rows[0].state);
}
export async function checkAssets(db: DB, ops: Operation[], access?: Access) {
  const ids = ops.flatMap(op => op.type === 'setLogo' ? [op.logo?.assetId] : op.type === 'addElement' ? [op.element.assetId] : op.type === 'setImage' ? [op.image.assetId] : op.type === 'addSlide' ? (op.elements ?? []).map(e => e.assetId) : []).filter((id): id is string => Boolean(id));
  for (const id of new Set(ids)) {
    const { rowCount } = await db.query('SELECT id FROM assets WHERE id=$1', [id]);
    if (!rowCount) throw new DocumentError(422, 'ASSET_NOT_FOUND', '图片资源不存在', { assetId: id });
    if (access) await assertAsset(db, id, access);
  }
}
export async function initializeStore() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS decks(id text PRIMARY KEY,state jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS assets(id text PRIMARY KEY,name text NOT NULL,mime text NOT NULL,data bytea NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS operations(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id),actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,actor_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS proposals(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id),actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,actor_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS events(id bigserial PRIMARY KEY,deck_id text NOT NULL,kind text NOT NULL,actor jsonb NOT NULL,data jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),broadcast_at timestamptz);
    CREATE INDEX IF NOT EXISTS events_pending ON events(id) WHERE broadcast_at IS NULL;
    CREATE INDEX IF NOT EXISTS events_deck ON events(deck_id,id);
    CREATE TABLE IF NOT EXISTS deck_versions(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,revision integer NOT NULL,state jsonb NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,revision));
    CREATE TABLE IF NOT EXISTS version_forks(source_deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,copy_deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,PRIMARY KEY(source_deck_id,actor_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS pptx_sources(id text PRIMARY KEY,name text NOT NULL,data bytea NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS pptx_imports(actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,PRIMARY KEY(actor_id,idempotency_key));
  `);
  const seed = newDeck('deck_welcome', '我的第一份演示', 'slide_welcome');
  const title = makeElement({ id: 'object_title', type: 'text', name: '标题', text: '让想法，成为演示。',
    geometry: { x: 96, y: 208, width: 1080, height: 100, rotation: 0 },
    style: { fill: '#FFFFFF', stroke: '#FFFFFF', strokeWidth: 0, color: '#17213B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 44, bold: true, align: 'left', opacity: 1 } });
  const subtitle = makeElement({ id: 'object_subtitle', type: 'text', name: '副标题', text: '自由编辑，与 Agent 一起完成下一页。',
    geometry: { x: 100, y: 330, width: 1000, height: 70, rotation: 0 },
    style: { ...title.style, color: '#68748D', fontSizePt: 21, bold: false } });
  const accent = makeElement({ id: 'object_accent', type: 'rect', name: '装饰线',
    geometry: { x: 100, y: 160, width: 72, height: 7, rotation: 0 }, style: { ...title.style, fill: '#5273E8' } });
  const built = applyBatch(seed, { idempotencyKey: 'seed', readSet: dependenciesFor(seed, [{ type: 'addElement', slideId: 'slide_welcome', element: title }]),
    ops: [title, subtitle, accent].map(element => ({ type: 'addElement' as const, slideId: 'slide_welcome', element })) }).deck;
  await pool.query('INSERT INTO decks(id,state) VALUES($1,$2) ON CONFLICT DO NOTHING', [built.id, built]);
  // Recover only actual recorded states. Unrecorded old revisions are never invented.
  await pool.query(`WITH locked_decks AS MATERIALIZED (SELECT id FROM decks FOR KEY SHARE)
    INSERT INTO deck_versions(id,deck_id,revision,state,record,created_at)
    SELECT DISTINCT ON (e.deck_id,(e.data->'deck'->>'revision')::integer)
      'version_' || md5(e.deck_id || ':' || (e.data->'deck'->>'revision')),e.deck_id,(e.data->'deck'->>'revision')::integer,e.data->'deck',
      jsonb_strip_nulls(jsonb_build_object('actor',e.actor,'kind',CASE WHEN o.record ? 'undoOf' THEN 'undo' ELSE 'edit' END,
        'summary',COALESCE(o.record->'details'->0->>'label','历史修改'),'operationId',e.data->'operationId','undoOf',o.record->'undoOf',
        'sourceActor',o.record->'source'->'actor','proposalId',o.record->'source'->'proposalId')),e.created_at
    FROM events e JOIN locked_decks d ON d.id=e.deck_id LEFT JOIN operations o ON o.id=e.data->>'operationId'
    WHERE e.kind='operation.committed' AND jsonb_typeof(e.data->'deck')='object' AND e.data->'deck'->>'id'=e.deck_id
    ORDER BY e.deck_id,(e.data->'deck'->>'revision')::integer,e.id
    ON CONFLICT(deck_id,revision) DO NOTHING`);
  await pool.query(`WITH locked_decks AS MATERIALIZED (SELECT id,state,updated_at FROM decks FOR KEY SHARE)
    INSERT INTO deck_versions(id,deck_id,revision,state,record,created_at)
    SELECT 'version_' || md5(id || ':' || (state->>'revision')),id,(state->>'revision')::integer,state,
      jsonb_build_object('actor',jsonb_build_object('id','system','name','系统','role','editor'),'kind','baseline','summary','接入版本记录时的文稿'),updated_at
    FROM locked_decks WHERE true ON CONFLICT(deck_id,revision) DO NOTHING`);
}
export async function listDecks(access?: Access) {
  const { rows } = access ? await pool.query(`SELECT d.id,d.state->>'title' AS title,(d.state->>'revision')::int AS revision,jsonb_array_length(d.state->'slides') AS slide_count,d.updated_at,d.workspace_id,w.name AS workspace_name,
    CASE WHEN $2 OR w.owner_id=$1 OR d.owner_id=$1 AND m.role IN ('owner','editor') THEN 'owner' ELSE COALESCE(g.role,m.role) END AS role
    FROM decks d JOIN workspaces w ON w.id=d.workspace_id LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$1 LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=$1
    WHERE ($2 OR w.owner_id=$1 OR m.user_id IS NOT NULL) AND ($3::text IS NULL OR d.workspace_id=$3) AND ($4::text IS NULL OR d.id=$4) ORDER BY d.updated_at DESC`, [access.user.id, Boolean(access.admin), access.agent?.legacy ? defaultWorkspaceId : null, access.agent?.deckId ?? null]) : await pool.query("SELECT id,state->>'title' AS title,(state->>'revision')::int AS revision,jsonb_array_length(state->'slides') AS slide_count,updated_at FROM decks ORDER BY updated_at DESC");
  if (access?.agent) { const allowed = []; for (const row of rows) { try { await assertDeck(pool, row.id, access, 'read'); allowed.push(row); } catch (e) { if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e; } } return allowed; }
  return rows;
}
export async function getDeck(id: string, access?: Access) { if (access) await assertDeck(pool, id, access, 'read'); const deck = await readDeck(pool, id); return access ? scopedDeck(deck, access) : deck; }
async function saveVersion(db: DB, deck: Deck, metadata: VersionMetadata) {
  await db.query('INSERT INTO deck_versions(id,deck_id,revision,state,record) VALUES($1,$2,$3,$4,$5)', [uid('version'), deck.id, deck.revision, deck, metadata]);
}
function versionSummary(row: Record<string, any>): VersionSummary {
  return { ...row.record, id: row.id, deckId: row.deck_id, revision: row.revision, title: row.title,
    slideCount: row.slide_count, objectCount: row.object_count, createdAt: row.created_at.toISOString() };
}
const versionColumns = `id,deck_id,revision,record,created_at,state->>'title' AS title,jsonb_array_length(state->'slides') AS slide_count,
  (SELECT COALESCE(sum(jsonb_array_length(s->'elements')),0)::integer FROM jsonb_array_elements(state->'slides') s) AS object_count`;
export async function listVersions(deckId: string, limit = 30, beforeRevision?: number, access?: Access) {
  await getDeck(deckId, access);
  const { rows } = await pool.query(`SELECT ${versionColumns} FROM deck_versions WHERE deck_id=$1 AND ($2::integer IS NULL OR revision<$2) ORDER BY revision DESC LIMIT $3`, [deckId, beforeRevision ?? null, limit + 1]);
  return { versions: rows.slice(0, limit).map(versionSummary), nextBeforeRevision: rows.length > limit ? rows[limit - 1].revision as number : null };
}
async function readVersion(db: DB, deckId: string, versionId: string): Promise<DocumentVersion> {
  const { rows } = await db.query(`SELECT ${versionColumns},state FROM deck_versions WHERE id=$1 AND deck_id=$2`, [versionId, deckId]);
  if (!rows[0]) throw new DocumentError(404, 'VERSION_NOT_FOUND', '找不到这份文稿的指定版本');
  return { ...versionSummary(rows[0]), deck: parseDeck(rows[0].state) };
}
export async function getVersion(deckId: string, versionId: string, access?: Access) { await getDeck(deckId, access); const version = await readVersion(pool, deckId, versionId); return access ? { ...version, deck: scopedDeck(version.deck, access) } : version; }
export async function restoreVersionCopy(deckId: string, versionId: string, title: string, key: string, actor: Actor, access?: Access) {
  return transaction(async db => {
    await readDeck(db, deckId, true);
    const permissions = access ? await assertDeck(db, deckId, access, 'edit', true) : undefined;
    const requestHash = hash({ versionId, title }), { rows } = await db.query('SELECT request_hash,copy_deck_id FROM version_forks WHERE source_deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, actor.id, key]);
    if (rows[0]) {
      if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一个恢复编号携带了不同内容');
      if (access) await assertDeck(db, rows[0].copy_deck_id, access, 'read');
      return { deck: await readDeck(db, rows[0].copy_deck_id), duplicate: true };
    }
    const snapshot = await readVersion(db, deckId, versionId), source = { deckId, versionId, revision: snapshot.revision, title: snapshot.title };
    await checkAssets(db, [...(snapshot.deck.logo ? [{ type: 'setLogo' as const, logo: snapshot.deck.logo }] : []), ...snapshot.deck.slides.map(s => ({ type: 'addSlide' as const, slideId: s.id, name: s.name, elements: s.elements }))], access);
    const deck = forkDeck(snapshot.deck, uid('deck'), title);
    const workspaceId = permissions && canEdit(permissions.workspaceRole) ? permissions.workspaceId : access?.user.defaultWorkspaceId ?? defaultWorkspaceId;
    if (access) await assertWorkspace(db, workspaceId, access, 'edit', true);
    await db.query('INSERT INTO decks(id,state,workspace_id,owner_id) VALUES($1,$2,$3,$4)', [deck.id, deck, workspaceId, access?.user.id ?? 'local-editor']);
    await saveVersion(db, deck, { actor, kind: 'fork', summary: `从版本 ${snapshot.revision} 恢复`, source });
    await db.query('INSERT INTO version_forks(source_deck_id,actor_id,idempotency_key,request_hash,copy_deck_id) VALUES($1,$2,$3,$4,$5)', [deckId, actor.id, key, requestHash, deck.id]);
    await appendEvent(db, deck.id, 'deck.created', actor, { title, source });
    await appendEvent(db, deckId, 'version.copied', actor, { versionId, revision: snapshot.revision, copyDeckId: deck.id });
    return { deck, duplicate: false };
  });
}
export async function createDeck(title: string, actor: Actor, access?: Access, workspaceId = access?.user.defaultWorkspaceId ?? defaultWorkspaceId) {
  const deck = newDeck(uid('deck'), title, uid('slide'));
  await transaction(async db => {
    if (access) await assertWorkspace(db, workspaceId, access, 'edit', true);
    await db.query('INSERT INTO decks(id,state,workspace_id,owner_id) VALUES($1,$2,$3,$4)', [deck.id, deck, workspaceId, access?.user.id ?? 'local-editor']);
    await saveVersion(db, deck, { actor, kind: 'created', summary: '新建文稿' });
    await appendEvent(db, deck.id, 'deck.created', actor, { title });
  });
  return deck;
}
async function importedDeck(db: DB, access: Access, key: string, requestHash: string) {
  const {rows}=await db.query('SELECT deck_id,request_hash FROM pptx_imports WHERE actor_id=$1 AND idempotency_key=$2',[access.actor.id,key]);
  if(!rows[0])return null;
  if(rows[0].request_hash!==requestHash)throw new DocumentError(409,'IDEMPOTENCY_MISMATCH','同一个导入编号携带了不同文件或目标工作空间');
  await assertDeck(db,rows[0].deck_id,access,'read');return readDeck(db,rows[0].deck_id);
}
export const findPptxImport=(access:Access,key:string,requestHash:string)=>importedDeck(pool,access,key,requestHash);
export async function savePptxImport(deck:Deck,assets:ImportedAsset[],data:Buffer,source:PptxSource,workspaceId:string,key:string,requestHash:string,access:Access){
  return transaction(async db=>{
    await assertWorkspace(db,workspaceId,access,'edit',true);
    if(access.sessionHash&&!(await db.query('SELECT 1 FROM user_sessions WHERE token_hash=$1 AND expires_at>now()',[access.sessionHash])).rowCount)throw new DocumentError(401,'SESSION_CHANGED','登录状态已变化，请重新导入');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[access.actor.id+':'+key]);
    const existing=await importedDeck(db,access,key,requestHash);if(existing)return existing;
    const state=parseDeck(deck);
    if(!state.pptxSource)throw new DocumentError(422,'PPTX_SOURCE_MISSING','导入结果缺少原始文件关联');
    await db.query('INSERT INTO pptx_sources(id,name,data,record) VALUES($1,$2,$3,$4)',[state.pptxSource.id,state.pptxSource.name,data,source]);
    await db.query('INSERT INTO decks(id,state,workspace_id,owner_id) VALUES($1,$2,$3,$4)',[state.id,state,workspaceId,access.user.id]);
    for(const asset of assets)await db.query('INSERT INTO assets(id,name,mime,data,workspace_id,created_by,deck_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[asset.id,asset.name,asset.mime,asset.data,workspaceId,access.actor.id,state.id]);
    await saveVersion(db,state,{actor:access.actor,kind:'created',summary:'从 PPTX 导入，保留原生文件结构'});
    await db.query('INSERT INTO pptx_imports(actor_id,idempotency_key,request_hash,deck_id) VALUES($1,$2,$3,$4)',[access.actor.id,key,requestHash,state.id]);
    await appendEvent(db,state.id,'deck.created',access.actor,{title:state.title});return state;
  });
}
/** The caller authorizes the deck/version first. Source files have no independent public URL. */
export async function getPptxSource(deck:Deck):Promise<{data:Buffer;source:PptxSource}|null>{
  if(!deck.pptxSource)return null;
  const {rows}=await pool.query('SELECT data,record FROM pptx_sources WHERE id=$1',[deck.pptxSource.id]);
  if(!rows[0])throw new DocumentError(422,'PPTX_SOURCE_MISSING','原始 PPTX 不可用，无法保真导出');
  return {data:rows[0].data,source:rows[0].record};
}
async function commitInTransaction(db: DB, deck: Deck, batch: Batch, actor: Actor, restore = false, operationRole = actor.role, undoOf?: string, origin?: Proposal, access?: Access) {
  if (access) await assertDeck(db, deck.id, access, 'edit', true);
  const requestHash = hash(batch);
  const { rows } = await db.query('SELECT request_hash,record FROM operations WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deck.id, actor.id, batch.idempotencyKey]);
  if (rows[0]) {
    if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一个请求编号携带了不同内容');
    return { deck, operation: rows[0].record, duplicate: true };
  }
  await checkAssets(db, batch.ops, access);
  const result = applyBatch(deck, batch, { restore, actorRole: operationRole });
  const operation = { id: uid('operation'), actor, deckId: deck.id, revision: result.deck.revision,
    ops: batch.ops, inverse: result.inverse, undoReadSet: result.undoReadSet,
    undoValues: result.undoReadSet.map(dependency => ({ targetId: dependency.targetId, field: dependency.field, value: dependencyValue(result.deck, dependency) })),
    ...(undoOf ? { undoOf } : {}), ...(origin ? { source: { actor: origin.actor, proposalId: origin.id, title: origin.title } } : {}), details: result.details, createdAt: new Date().toISOString() };
  await db.query('UPDATE decks SET state=$2,updated_at=now() WHERE id=$1', [deck.id, result.deck]);
  await db.query('INSERT INTO operations(id,deck_id,actor_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6)',
    [operation.id, deck.id, actor.id, batch.idempotencyKey, requestHash, operation]);
  await saveVersion(db, result.deck, { actor, kind: undoOf ? 'undo' : 'edit', operationId: operation.id,
    summary: (origin?.title ?? result.details.slice(0, 4).map(d => d.label).join('；')).slice(0, 600),
    ...(undoOf ? { undoOf } : {}), ...(origin ? { sourceActor: origin.actor, proposalId: origin.id } : {}) });
  await appendEvent(db, deck.id, 'operation.committed', actor, { operationId: operation.id, revision: result.deck.revision, details: result.details, deck: result.deck });
  return { deck: result.deck, operation, duplicate: false };
}
export async function commit(deckId: string, input: Batch, actor: Actor, access?: Access) {
  const batch = batchSchema.parse(input);
  return transaction(async db => commitInTransaction(db, await readDeck(db, deckId, true), batch, actor, false, actor.role, undefined, undefined, access));
}
export async function undo(deckId: string, operationId: string, key: string, actor: Actor, access?: Access) {
  return transaction(async db => {
    const deck = await readDeck(db, deckId, true);
    if (access) await assertDeck(db, deckId, access, 'edit', true);
    const { rows } = await db.query('SELECT record FROM operations WHERE id=$1 AND deck_id=$2', [operationId, deckId]);
    if (!rows[0]) throw new DocumentError(404, 'OPERATION_NOT_FOUND', '修改记录不存在');
    const operation = rows[0].record;
    const originalBatch = { idempotencyKey: key, readSet: operation.undoReadSet, ops: operation.inverse };
    const { rows: duplicate } = await db.query('SELECT request_hash,record FROM operations WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, actor.id, key]);
    if (duplicate[0]) {
      if (duplicate[0].record.undoOf !== operationId && (duplicate[0].record.undoOf || duplicate[0].request_hash !== hash(originalBatch))) {
        throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一个撤销编号用于不同操作');
      }
      return { deck, operation: duplicate[0].record, duplicate: true };
    }
    let readSet: Dependency[] = operation.undoReadSet;
    const mismatches = readSet.filter(dependency => fieldVersion(deck, dependency.targetId, dependency.field) !== dependency.version);
    if (mismatches.length && operation.undoValues) {
      const { rows: later } = await db.query('SELECT record FROM operations WHERE deck_id=$1 AND (record->>\'revision\')::int>$2 ORDER BY (record->>\'revision\')::int', [deckId, operation.revision]);
      const active = new Map<string, { id: string; undoOf?: string; ops: Operation[] }>();
      const canceled: { ops: Operation[] }[] = [];
      for (const { record } of later) {
        const target = record.undoOf ? active.get(record.undoOf) : undefined;
        if (target) { active.delete(target.id); canceled.push(target, record); }
        else active.set(record.id, record);
      }
      for (const dependency of mismatches) {
        const expected = operation.undoValues.find((value: Dependency) => value.targetId === dependency.targetId && value.field === dependency.field);
        const affects = (record: { ops: Operation[] }) => record.ops.some(op => operationAffectsDependency(deck, op, dependency));
        if (!expected || stable(expected.value) !== stable(dependencyValue(deck, dependency)) || !canceled.some(affects) || [...active.values()].some(affects)) {
          throw new DocumentError(409, 'UNDO_CONFLICT', '后续修改尚未撤销，不能覆盖当前内容');
        }
      }
      // Rebase only after both the content fingerprint and the canceled operation lineage agree.
      readSet = readSet.map(dependency => ({ ...dependency, version: fieldVersion(deck, dependency.targetId, dependency.field) }));
    }
    return commitInTransaction(db, deck, { idempotencyKey: key, readSet, ops: operation.inverse }, actor, true, actor.role, operationId, undefined, access);
  });
}
export async function createProposal(deckId: string, title: string, input: Batch, actor: Actor, access?: Access) {
  const batch = batchSchema.parse(input);
  return transaction(async db => {
    const deck = await readDeck(db, deckId, true);
    if (access) { await assertAgentOps(db, deckId, access, batch.ops, deck); assertAgentReadSet(deck, access, batch.readSet); }
    const requestHash = hash({ ...batch, title });
    const { rows } = await db.query('SELECT request_hash,record FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, actor.id, batch.idempotencyKey]);
    if (rows[0]) {
      if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '提案编号已用于不同内容');
      return rows[0].record as Proposal;
    }
    if(access?.agent?.taskId&&(await db.query('SELECT count(*)::integer AS n FROM proposals WHERE actor_id=$1',[actor.id])).rows[0].n>=3)throw new DocumentError(422,'TASK_PROPOSAL_LIMIT','每个网页任务最多提交 3 份修改提案');
    await checkAssets(db, batch.ops, access);
    const result = applyBatch(deck, batch, { actorRole: actor.role });
    const now = new Date().toISOString();
    const proposal: Proposal = { id: uid('proposal'), deckId, title, actor, status: 'pending',
      ops: batch.ops, readSet: batch.readSet, draft: result.deck, details: result.details,
      warnings: layoutWarnings(result.deck,measurePreviewText), createdAt: now, updatedAt: now };
    await db.query('INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6)',
      [proposal.id, deckId, actor.id, batch.idempotencyKey, requestHash, proposal]);
    await appendEvent(db, deckId, 'proposal.ready', actor, { proposalId: proposal.id, title, details: proposal.details, status: proposal.status });
    return proposal;
  });
}
export async function getProposal(id: string, access?: Access): Promise<Proposal> {
  const { rows } = await pool.query('SELECT record FROM proposals WHERE id=$1', [id]);
  if (!rows[0]) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
  if (access) { await assertDeck(pool, rows[0].record.deckId, access, 'read'); if (access.agent?.slideIds) for (const op of rows[0].record.ops as Operation[]) if (!('slideId' in op) || !access.agent.slideIds.includes(op.slideId)) throw new DocumentError(403, 'AGENT_SCOPE', '提案包含未授权页面'); }
  return rows[0].record;
}
export async function listProposals(deckId: string): Promise<Proposal[]> {
  const { rows } = await pool.query('SELECT record FROM proposals WHERE deck_id=$1 ORDER BY created_at DESC LIMIT 100', [deckId]);
  return rows.map(row => row.record);
}
export async function decideProposal(id: string, action: 'apply' | 'reject', key: string, actor: Actor, access?: Access) {
  const initial = await getProposal(id);
  return transaction(async db => {
    const deck = await readDeck(db, initial.deckId, true);
    if (access) await assertDeck(db, deck.id, access, 'edit', true);
    const { rows } = await db.query('SELECT record FROM proposals WHERE id=$1 FOR UPDATE', [id]);
    const proposal = rows[0].record as Proposal;
    if (proposal.status === 'applied' && action === 'apply') return { proposal, deck };
    if (proposal.status === 'rejected' && action === 'reject') return { proposal, deck };
    if (proposal.status !== 'pending') throw new DocumentError(409, 'PROPOSAL_CLOSED', '该提案已处理或发生冲突');
    let nextDeck = deck;
    if (action === 'reject') proposal.status = 'rejected';
    else {
      try {
        const originAccess = await proposalAgentAccess(db, proposal.actor); if (originAccess) { await assertAgentOps(db, deck.id, originAccess, proposal.ops, deck); assertAgentReadSet(deck, originAccess, proposal.readSet); }
        const committed = await commitInTransaction(db, deck,
          { idempotencyKey: key, readSet: proposal.readSet, ops: proposal.ops }, actor, false, proposal.actor.role, undefined, proposal, access);
        proposal.status = 'applied'; proposal.operationId = committed.operation.id; nextDeck = committed.deck;
      } catch (error) {
        if (!(error instanceof DocumentError) || ![409, 410].includes(error.status)) throw error;
        proposal.status = 'conflict'; proposal.error = error.message;
      }
    }
    proposal.updatedAt = new Date().toISOString();
    await db.query('UPDATE proposals SET record=$2 WHERE id=$1', [id, proposal]);
    await appendEvent(db, proposal.deckId, `proposal.${proposal.status}`, actor,
      { proposalId: id, title: proposal.title, details: proposal.details, status: proposal.status, error: proposal.error });
    return { proposal, deck: nextDeck };
  });
}
function eventRow(row: Record<string, any>): EventRecord {
  return { id: String(row.id), deckId: row.deck_id, kind: row.kind, actor: row.actor, data: row.data, at: row.created_at.toISOString() };
}
export async function listEvents(deckId: string): Promise<EventRecord[]> {
  const { rows } = await pool.query('SELECT * FROM events WHERE deck_id=$1 ORDER BY id DESC LIMIT 150', [deckId]);
  return rows.map(eventRow);
}
export function startEventDelivery(deliver: (event: EventRecord) => void | Promise<void>) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { rows } = await pool.query('SELECT * FROM events WHERE broadcast_at IS NULL ORDER BY id LIMIT 100');
      for (const row of rows) {
        await deliver(eventRow(row));
        await pool.query('UPDATE events SET broadcast_at=now() WHERE id=$1', [row.id]);
      }
    } catch (error) { console.error('Event delivery failed:', error instanceof Error ? error.message : 'unknown error'); }
    finally { busy = false; }
  }, 200);
  return () => clearInterval(timer);
}
export async function saveAsset(name: string, mime: string, data: Buffer, access?: Access, deckId?: string, workspaceId = access?.user.defaultWorkspaceId ?? defaultWorkspaceId) {
  const id = uid('asset');
  await transaction(async db => {
    if (access && deckId) workspaceId = (await assertDeck(db, deckId, access, 'edit', true)).workspaceId;
    else if (access) await assertWorkspace(db, workspaceId, access, 'edit', true);
    await db.query('INSERT INTO assets(id,name,mime,data,workspace_id,created_by,deck_id) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, name, mime, data, workspaceId, access?.actor.id ?? 'local-editor', deckId ?? null]);
  });
  return { id, name, mime };
}
export async function getAsset(id: string, access?: Access): Promise<{ id: string; name: string; mime: string; data: Buffer }> {
  if (access) await assertAsset(pool, id, access);
  const { rows } = await pool.query('SELECT * FROM assets WHERE id=$1', [id]);
  if (!rows[0]) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  return rows[0];
}
