import { measurePreviewText } from './fonts.ts';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { observeCorrection, proposalContext } from './learning.ts';
import { recordAppliedEffect } from './learning-effects.ts';
import { guardQualityTask } from './quality.ts';
import { guardProposalCreateBypass } from './visual-workflow.ts';
import { syncDrafts, type DraftProgress } from './drafts.ts';
import {
  assertSemanticOpsAuthorized,
  buildApprovedProposalSemanticBatch,
  mergeReadDependencies,
  pruneSemanticOpsForDeck,
} from './semantics.ts';
import type { ImportedAsset, PptxSource } from '../../../packages/pptx/src/import.ts';
import type { ImageAsset } from '@suslide/pptx';
import { assertAgentOps, assertAgentReadSet, assertAsset, assertDeck, assertSlide, assertWorkspace, canEdit, defaultWorkspaceId, proposalAgentAccess, scopedDeck, type Access } from './auth.ts';
import {
  applyBatch, batchSchema, cellsForBatch, dependenciesFor, dependencyValue, diagnoseDeck, fieldVersion, operationAffectsDependency, DocumentError, layoutWarnings,
  forkDeck, idSchema, makeElement, newDeck, parseDeck,
  type Batch, type Deck, type Dependency, type Operation, type OperationDetail,
} from '@suslide/document';
import { z } from 'zod';

export type Actor = { id: string; name: string; role: 'editor' | 'agent' };
export type EventRecord = { id: string; deckId: string; kind: string; actor: Actor; at: string; data: Record<string, unknown> };
export type ProposalOverlap = {
  id: string;
  slideId: string;
  objectIds: string[];
  title: string;
  evidence: string;
  message: string;
};
export type ProposalReplayConflict = {
  code: string;
  message: string;
  revision: number;
};
export type Proposal = {
  id: string; deckId: string; title: string; actor: Actor;
  status: 'building' | 'stopped' | 'pending' | 'applied' | 'rejected' | 'conflict';
  version?: number; seq?: number; stream?: DraftProgress;
  baseRevision?: number; originRevision?: number; checkedRevision?: number;
  reviewRequired?: boolean; overlaps?: ProposalOverlap[]; replayConflict?: ProposalReplayConflict;
  ops: Operation[]; readSet: Dependency[]; draft: Deck;
  semanticOps?: Operation[]; semanticReadSet?: Dependency[];
  details: OperationDetail[]; warnings: ReturnType<typeof layoutWarnings>;
  createdAt: string; updatedAt: string; error?: string; operationId?: string; learningContextId?: string;
};
export type ProposalSummary = Omit<Proposal, 'draft' | 'ops' | 'warnings' | 'readSet' | 'semanticOps' | 'semanticReadSet'> & { operationCount: number; warningCount: number };
export type ProposalFeed<T = ProposalSummary> = {
  active: T[];
  history: T[];
  nextCursor: string | null;
  asOfSeq: number;
  deckRevision: number;
};
export type AutoApproveState = {
  configured: boolean;
  enabled: boolean;
  version: number;
  afterSeq: number;
  enabledAt: string | null;
};
export function summarizeProposal(p: Proposal): ProposalSummary {
  const { draft: _draft, ops, warnings, readSet: _readSet, semanticOps, semanticReadSet: _semanticReadSet, ...rest } = p;
  return { ...rest, operationCount: ops.length + (semanticOps?.length ?? 0), warningCount: warnings.length };
}
export type VersionMetadata = { actor: Actor; kind: 'created' | 'edit' | 'undo' | 'baseline' | 'fork'; summary: string;
  operationId?: string; undoOf?: string; sourceActor?: Actor; proposalId?: string;
  source?: { deckId: string; versionId: string; revision: number; title: string } };
export type VersionSummary = VersionMetadata & { id: string; deckId: string; revision: number; title: string; slideCount: number; objectCount: number; createdAt: string };
export type DocumentVersion = VersionSummary & { deck: Deck };
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL, max: 8, connectionTimeoutMillis: 5000, statement_timeout: 10000,
  onConnect: async client => {
    // Large JSONB snapshots benefit from LZ4. An explicit server, role, database
    // or connection preference takes precedence; existing values retain their codec.
    await client.query(`SELECT pg_catalog.set_config(name, 'lz4', false) FROM pg_catalog.pg_settings
      WHERE name='default_toast_compression' AND source='default' AND setting='pglz' AND 'lz4'=ANY(enumvals)`);
  },
});
// pg-pool removes a disconnected idle client before emitting this event.
// Log the reason and let the next query acquire a fresh connection.
pool.on('error', (error: Error & { code?: string }) => {
  console.error('PostgreSQL idle connection closed', error.code ?? error.name);
});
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
  let broken: Error | undefined;
  const disconnected = (error: Error) => { broken = error; };
  // A checked-out client can emit a transport error as well as rejecting its active query.
  client.on('error', disconnected);
  try {
    await client.query('BEGIN');
    const result = await run(client);
    if (broken) throw broken;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (!broken) {
      try { await client.query('ROLLBACK'); }
      catch { broken = new Error('PostgreSQL transaction could not roll back'); }
    }
    throw error;
  } finally {
    client.release(Boolean(broken));
    if (!broken) client.off('error', disconnected);
  }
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
async function recoverEventVersions() {
  // Old writers did not record the snapshot revision outside the document. Check each
  // such payload once. Zero marks an event without a recoverable document snapshot.
  let indexed: number | null;
  do {
    const result = await pool.query(`WITH batch AS MATERIALIZED (
        SELECT id,deck_id,data->'deck' AS snapshot FROM events
        WHERE kind='operation.committed' AND snapshot_revision IS NULL ORDER BY id LIMIT 32 FOR UPDATE
      )
      UPDATE events e SET snapshot_revision=CASE WHEN batch.snapshot->>'id'=batch.deck_id
        THEN COALESCE((batch.snapshot->>'revision')::integer,0) ELSE 0 END
      FROM batch WHERE e.id=batch.id`);
    indexed = result.rowCount;
  } while (indexed);

  // Locate gaps using small keys. Fetch document JSON only for snapshots being restored.
  let cursor: string | null = '0';
  while (cursor !== null) {
    const result: pg.QueryResult<{ last_id: string | null }> = await pool.query(`WITH missing AS MATERIALIZED (
        SELECT e.id,e.deck_id,e.snapshot_revision FROM events e
        WHERE e.id>$1 AND e.kind='operation.committed' AND e.snapshot_revision>0
          AND EXISTS (SELECT 1 FROM decks d WHERE d.id=e.deck_id)
          AND NOT EXISTS (SELECT 1 FROM deck_versions v WHERE v.deck_id=e.deck_id AND v.revision=e.snapshot_revision)
        ORDER BY e.id LIMIT 32
      ), parents AS MATERIALIZED (
        SELECT id FROM decks WHERE id IN (SELECT deck_id FROM missing) FOR KEY SHARE
      ), recovered AS (
        INSERT INTO deck_versions(id,deck_id,revision,state,record,created_at)
        SELECT DISTINCT ON (m.deck_id,m.snapshot_revision)
          'version_' || md5(m.deck_id || ':' || m.snapshot_revision),m.deck_id,m.snapshot_revision,e.data->'deck',
          jsonb_strip_nulls(jsonb_build_object('actor',e.actor,'kind',CASE WHEN o.record ? 'undoOf' THEN 'undo' ELSE 'edit' END,
            'summary',COALESCE(o.record->'details'->0->>'label','历史修改'),'operationId',e.data->'operationId','undoOf',o.record->'undoOf',
            'sourceActor',o.record->'source'->'actor','proposalId',o.record->'source'->'proposalId')),e.created_at
        FROM missing m JOIN parents d ON d.id=m.deck_id JOIN events e ON e.id=m.id
          LEFT JOIN operations o ON o.id=e.data->>'operationId'
        ORDER BY m.deck_id,m.snapshot_revision,m.id ON CONFLICT(deck_id,revision) DO NOTHING
      )
      SELECT max(id)::text AS last_id FROM missing`, [cursor]);
    cursor = result.rows[0].last_id;
  }
}
export async function initializeStore(...otherSchemas: (() => Promise<void>)[]) {
  // Keep one initializer per database. A session lock survives the individual
  // recovery batch commits and PostgreSQL releases it if this API process exits.
  const coordinator = new pg.Client({
    connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 0,
  });
  await coordinator.connect();
  try {
    await coordinator.query('SELECT pg_advisory_lock(73781,3)');
    await initializeStoreSchema();
    for (const initialize of otherSchemas) await initialize();
  } finally {
    await coordinator.end();
  }
}
async function initializeStoreSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS decks(id text PRIMARY KEY,state jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE decks ADD COLUMN IF NOT EXISTS catalog jsonb;
    CREATE OR REPLACE FUNCTION mappt_deck_catalog(doc jsonb) RETURNS jsonb
      LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
        SELECT jsonb_build_object('title',doc->>'title','revision',(doc->>'revision')::int,
          'slide_count',jsonb_array_length(doc->'slides'))
      $$;
    CREATE OR REPLACE FUNCTION mappt_sync_deck_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.catalog := mappt_deck_catalog(NEW.state); RETURN NEW; END
      $$;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='decks'::regclass AND tgname='mappt_sync_deck_catalog') THEN
        CREATE TRIGGER mappt_sync_deck_catalog BEFORE INSERT OR UPDATE OF state ON decks
          FOR EACH ROW EXECUTE FUNCTION mappt_sync_deck_catalog();
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS assets(id text PRIMARY KEY,name text NOT NULL,mime text NOT NULL,data bytea NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS operations(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id),actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,actor_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS proposals(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id),actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,actor_id,idempotency_key));
    ALTER TABLE proposals ADD COLUMN IF NOT EXISTS seq bigserial;
    CREATE TABLE IF NOT EXISTS proposal_auto_approvals(user_id text NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,enabled boolean NOT NULL DEFAULT false,version bigint NOT NULL DEFAULT 1,after_seq bigint NOT NULL DEFAULT 0,enabled_at timestamptz,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(user_id,deck_id));
    CREATE TABLE IF NOT EXISTS proposal_streams(proposal_id text PRIMARY KEY REFERENCES proposals(id) ON DELETE CASCADE,base jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS proposal_stream_requests(proposal_id text NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,idempotency_key text NOT NULL,request_hash text NOT NULL,result jsonb NOT NULL,PRIMARY KEY(proposal_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS events(id bigserial PRIMARY KEY,deck_id text NOT NULL,kind text NOT NULL,actor jsonb NOT NULL,data jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),broadcast_at timestamptz);
    ALTER TABLE events ADD COLUMN IF NOT EXISTS snapshot_revision integer;
    CREATE INDEX IF NOT EXISTS events_snapshot_lookup ON events(snapshot_revision,id) INCLUDE (deck_id) WHERE kind='operation.committed';
    CREATE INDEX IF NOT EXISTS events_pending ON events(id) WHERE broadcast_at IS NULL;
    CREATE INDEX IF NOT EXISTS events_deck ON events(deck_id,id);
    CREATE TABLE IF NOT EXISTS deck_versions(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,revision integer NOT NULL,state jsonb NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(deck_id,revision));
    CREATE TABLE IF NOT EXISTS version_forks(source_deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,copy_deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,PRIMARY KEY(source_deck_id,actor_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS pptx_sources(id text PRIMARY KEY,name text NOT NULL,data bytea NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS pptx_imports(actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,PRIMARY KEY(actor_id,idempotency_key));
  `);
  // Normal saves check for open streams while holding the deck lock. Keep closed
  // proposals and their potentially large JSON snapshots out of that lookup.
  if (!(await pool.query("SELECT to_regclass('proposals_building') AS id")).rows[0].id
    || !(await pool.query("SELECT to_regclass('proposals_active_queue') AS id")).rows[0].id
    || !(await pool.query("SELECT to_regclass('proposals_deck_history') AS id")).rows[0].id
    || !(await pool.query("SELECT to_regclass('proposals_deck_seq') AS id")).rows[0].id) {
    await transaction(async db => {
      // Bound the wait for writers. Once the lock is held, a large legacy archive
      // may need longer than the ordinary 10-second request timeout to build its index.
      await db.query('LOCK TABLE proposals IN SHARE ROW EXCLUSIVE MODE');
      await db.query('SET LOCAL statement_timeout=0');
      await db.query("CREATE INDEX IF NOT EXISTS proposals_building ON proposals(deck_id,actor_id) WHERE record->>'status'='building'");
      await db.query("CREATE INDEX IF NOT EXISTS proposals_active_queue ON proposals(deck_id,created_at DESC,id DESC) WHERE (record->>'status') IN ('building','pending','stopped')");
      await db.query('CREATE INDEX IF NOT EXISTS proposals_deck_history ON proposals(deck_id,created_at DESC,id DESC)');
      await db.query('CREATE INDEX IF NOT EXISTS proposals_deck_seq ON proposals(deck_id,seq DESC)');
    });
  }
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
  // Bound migration work per transaction. Locked legacy rows still have an exact read fallback.
  let catalogued: number | null;
  do {
    const result = await pool.query(`WITH batch AS (
        SELECT id FROM decks WHERE catalog IS NULL LIMIT 32 FOR UPDATE SKIP LOCKED
      ) UPDATE decks d SET catalog=mappt_deck_catalog(d.state) FROM batch WHERE d.id=batch.id`);
    catalogued = result.rowCount;
  } while (catalogued);
  await recoverEventVersions();
  await pool.query(`WITH locked_decks AS MATERIALIZED (SELECT id,state,updated_at FROM decks FOR KEY SHARE)
    INSERT INTO deck_versions(id,deck_id,revision,state,record,created_at)
    SELECT 'version_' || md5(id || ':' || (state->>'revision')),id,(state->>'revision')::integer,state,
      jsonb_build_object('actor',jsonb_build_object('id','system','name','系统','role','editor'),'kind','baseline','summary','接入版本记录时的文稿'),updated_at
    FROM locked_decks d WHERE NOT EXISTS (SELECT 1 FROM deck_versions v WHERE v.deck_id=d.id AND v.revision=(d.state->>'revision')::int)
    ON CONFLICT(deck_id,revision) DO NOTHING`);
}
export async function listDecks(access?: Access) {
  const fields = `d.id, COALESCE(d.catalog->>'title', d.state->>'title') AS title,
    COALESCE((d.catalog->>'revision')::int, (d.state->>'revision')::int) AS revision,
    COALESCE((d.catalog->>'slide_count')::int, jsonb_array_length(d.state->'slides')) AS slide_count, d.updated_at`;
  const { rows } = access ? await pool.query(`SELECT ${fields},d.workspace_id,w.name AS workspace_name,
    CASE WHEN $2 OR w.owner_id=$1 OR d.owner_id=$1 AND m.role IN ('owner','editor') THEN 'owner' ELSE COALESCE(g.role,m.role) END AS role
    FROM decks d JOIN workspaces w ON w.id=d.workspace_id LEFT JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$1 LEFT JOIN deck_grants g ON g.deck_id=d.id AND g.user_id=$1
    WHERE ($2 OR w.owner_id=$1 OR m.user_id IS NOT NULL) AND ($3::text IS NULL OR d.workspace_id=$3) AND ($4::text IS NULL OR d.id=$4) ORDER BY d.updated_at DESC`, [access.user.id, Boolean(access.admin), access.agent?.legacy ? defaultWorkspaceId : null, access.agent?.deckId ?? null]) : await pool.query(`SELECT ${fields} FROM decks d ORDER BY d.updated_at DESC`);
  if (access?.agent) { const allowed = []; for (const row of rows) { try { await assertDeck(pool, row.id, access, 'read'); allowed.push(row); } catch (e) { if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e; } } return allowed; }
  return rows;
}
export async function getDeck(id: string, access?: Access) { if (access) await assertDeck(pool, id, access, 'read'); const deck = await readDeck(pool, id); return access ? scopedDeck(deck, access) : deck; }
function versionRecord(deck: Deck, metadata: VersionMetadata) {
  return { ...metadata, title: deck.title, slideCount: deck.slides.length,
    objectCount: deck.slides.reduce((count, slide) => count + slide.elements.length, 0) };
}
async function saveVersion(db: DB, deck: Deck, metadata: VersionMetadata) {
  await db.query('INSERT INTO deck_versions(id,deck_id,revision,state,record) VALUES($1,$2,$3,$4,$5)', [uid('version'), deck.id, deck.revision, deck, versionRecord(deck, metadata)]);
}
function versionSummary(row: Record<string, any>): VersionSummary {
  return { ...row.record, id: row.id, deckId: row.deck_id, revision: row.revision, title: row.title,
    slideCount: row.slide_count, objectCount: row.object_count, createdAt: row.created_at.toISOString() };
}
// Older snapshots carry only source metadata. Read their counts from that historical snapshot.
const versionColumns = `id,deck_id,revision,record,created_at,
  COALESCE(record->>'title', state->>'title') AS title,
  COALESCE((record->>'slideCount')::int, jsonb_array_length(state->'slides')) AS slide_count,
  COALESCE((record->>'objectCount')::int, (SELECT COALESCE(sum(jsonb_array_length(s->'elements')),0)::integer
    FROM jsonb_array_elements(state->'slides') s)) AS object_count`;
async function checkVersionAccess(deckId: string, access?: Access) {
  if (access) { await assertDeck(pool, deckId, access, 'read'); return; }
  if (!(await pool.query('SELECT 1 FROM decks WHERE id=$1', [deckId])).rowCount) {
    throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
  }
}
export async function listVersions(deckId: string, limit = 30, beforeRevision?: number, access?: Access) {
  await checkVersionAccess(deckId, access);
  const { rows } = await pool.query(`SELECT ${versionColumns} FROM deck_versions WHERE deck_id=$1 AND ($2::integer IS NULL OR revision<$2) ORDER BY revision DESC LIMIT $3`, [deckId, beforeRevision ?? null, limit + 1]);
  return { versions: rows.slice(0, limit).map(versionSummary), nextBeforeRevision: rows.length > limit ? rows[limit - 1].revision as number : null };
}
// The enclosing query supplies state and binds the requested page IDs as parameter 2.
// No matching page yields SQL NULL, allowing callers to preserve their empty-page semantics.
export const projectedPageState = `jsonb_set(state, '{slides}', (
  SELECT jsonb_agg(page ORDER BY seq)
  FROM jsonb_array_elements(state->'slides') WITH ORDINALITY AS p(page,seq)
  WHERE page->>'id'=ANY($2::text[])
))`;
async function readVersion(db: DB, deckId: string, versionId: string, pageIds?: string[] | null): Promise<DocumentVersion> {
  const { rows } = pageIds?.length
    ? await db.query(`SELECT ${versionColumns}, COALESCE(${projectedPageState}, state) AS state FROM deck_versions WHERE id=$1 AND deck_id=$3`, [versionId, pageIds, deckId])
    : await db.query(`SELECT ${versionColumns},state FROM deck_versions WHERE id=$1 AND deck_id=$2`, [versionId, deckId]);
  if (!rows[0]) throw new DocumentError(404, 'VERSION_NOT_FOUND', '找不到这份文稿的指定版本');
  const deck = parseDeck(rows[0].state);
  return { ...versionSummary(rows[0]), deck: pageIds ? { ...deck, slides: deck.slides.filter(s => pageIds.includes(s.id)) } : deck };
}
export async function getVersion(deckId: string, versionId: string, access?: Access, slideId?: string) {
  await checkVersionAccess(deckId, access);
  if (access && slideId) assertSlide(access, slideId);
  return readVersion(pool, deckId, versionId, slideId ? [slideId] : access?.agent?.slideIds);
}
// Private render routes check deck read access before looking up the immutable version.
export async function versionRenderSource(deckId: string, versionId: string) {
  const params = [versionId, deckId];
  const { rows } = await pool.query<{ title: string; revision: number }>(
    "SELECT revision, COALESCE(record->>'title',state->>'title') AS title FROM deck_versions WHERE id=$1 AND deck_id=$2", params);
  if (!rows[0]) throw new DocumentError(404, 'VERSION_NOT_FOUND', '找不到这份文稿的指定版本');
  return { id: deckId, ...rows[0], async loadDeck(): Promise<Deck> {
    const result = await pool.query<{ state: Deck }>('SELECT state FROM deck_versions WHERE id=$1 AND deck_id=$2', params);
    if (!result.rows[0]) throw new DocumentError(404, 'VERSION_NOT_FOUND', '找不到这份文稿的指定版本');
    return parseDeck(result.rows[0].state);
  } };
}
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
export async function savePptxImport(deck:Deck,assets:ImportedAsset[],data:Buffer,source:PptxSource,workspaceId:string,key:string,requestHash:string,access:Access,cancelled?:()=>boolean){
  const checkConnection = () => {
    if (cancelled?.()) throw new DocumentError(409, 'IMPORT_CANCELLED', '导入连接已关闭，文稿未创建');
  };
  return transaction(async db=>{
    checkConnection();
    await assertWorkspace(db,workspaceId,access,'edit',true);
    if(access.sessionHash&&!(await db.query('SELECT 1 FROM user_sessions WHERE token_hash=$1 AND expires_at>now()',[access.sessionHash])).rowCount)throw new DocumentError(401,'SESSION_CHANGED','登录状态已变化，请重新导入');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[access.actor.id+':'+key]);
    checkConnection();
    const existing=await importedDeck(db,access,key,requestHash);if(existing)return { deck: existing, duplicate: true };
    const state=parseDeck(deck);
    if(!state.pptxSource)throw new DocumentError(422,'PPTX_SOURCE_MISSING','导入结果缺少原始文件关联');
    await db.query('INSERT INTO pptx_sources(id,name,data,record) VALUES($1,$2,$3,$4)',[state.pptxSource.id,state.pptxSource.name,data,source]);
    await db.query('INSERT INTO decks(id,state,workspace_id,owner_id) VALUES($1,$2,$3,$4)',[state.id,state,workspaceId,access.user.id]);
    for (const asset of assets) {
      checkConnection();
      await db.query('INSERT INTO assets(id,name,mime,data,workspace_id,created_by,deck_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[asset.id,asset.name,asset.mime,asset.data,workspaceId,access.actor.id,state.id]);
    }
    await saveVersion(db,state,{actor:access.actor,kind:'created',summary:'从 PPTX 导入，保留原生文件结构'});
    await db.query('INSERT INTO pptx_imports(actor_id,idempotency_key,request_hash,deck_id) VALUES($1,$2,$3,$4)',[access.actor.id,key,requestHash,state.id]);
    await appendEvent(db,state.id,'deck.created',access.actor,{title:state.title});
    checkConnection();
    return { deck: state, duplicate: false };
  });
}
/** The caller authorizes the deck/version first. Source files have no independent public URL. */
export async function getPptxImportWarnings(sourceId: string): Promise<string[]> {
  const { rows } = await pool.query("SELECT record->'warnings' AS warnings FROM pptx_sources WHERE id=$1", [sourceId]);
  if (!rows[0]) throw new DocumentError(422, 'PPTX_SOURCE_MISSING', '原始 PPTX 不可用，无法保真导出');
  return rows[0].warnings ?? [];
}
export async function getPptxSourceRecord(sourceId: string): Promise<PptxSource> {
  const {rows}=await pool.query('SELECT record FROM pptx_sources WHERE id=$1',[sourceId]);
  if(!rows[0])throw new DocumentError(422,'PPTX_SOURCE_MISSING','原始 PPTX 不可用，无法保真导出');
  return rows[0].record;
}
export async function getPptxSourceBytes(sourceId:string):Promise<Buffer>{
  // pg uses the text protocol. Hex bytea doubles the archived file in transit.
  const {rows}=await pool.query("SELECT encode(data, 'base64') AS encoded FROM pptx_sources WHERE id=$1",[sourceId]);
  if(!rows[0])throw new DocumentError(422,'PPTX_SOURCE_MISSING','原始 PPTX 不可用，无法保真导出');
  return Buffer.from(rows[0].encoded, 'base64');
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
  if (operationRole === 'agent') await guardQualityTask(db,origin?.actor.id??actor.id,deck,result.deck);
  const cells = cellsForBatch(result.deck, result.inverse);
  const operation = { id: uid('operation'), actor, deckId: deck.id, revision: result.deck.revision,
    ops: batch.ops, inverse: result.inverse, undoReadSet: result.undoReadSet, changedTableHeights: result.changedTableHeights,
    undoValues: result.undoReadSet.map(dependency => ({ targetId: dependency.targetId, field: dependency.field, value: dependencyValue(result.deck, dependency, cells) })),
    ...(undoOf ? { undoOf } : {}), ...(origin ? { source: { actor: origin.actor, proposalId: origin.id, title: origin.title } } : {}), details: result.details, createdAt: new Date().toISOString() };
  const version = versionRecord(result.deck, { actor, kind: undoOf ? 'undo' : 'edit', operationId: operation.id,
    summary: (origin?.title ?? result.details.slice(0, 4).map(d => d.label).join('；')).slice(0, 600),
    ...(undoOf ? { undoOf } : {}), ...(origin ? { sourceActor: origin.actor, proposalId: origin.id } : {}) });
  // Send the new state once. The current document, immutable version and WebSocket event
  // all receive the same normalized JSONB value in the enclosing transaction.
  await db.query(`WITH updated AS (
      UPDATE decks SET state=$2::jsonb, updated_at=now() WHERE id=$1 RETURNING state
    ), snapshot AS (
      INSERT INTO deck_versions(id,deck_id,revision,state,record)
        SELECT $3,$1,$4,state,$5::jsonb FROM updated
    )
    INSERT INTO events(deck_id,kind,actor,snapshot_revision,data)
      SELECT $1,'operation.committed',$6::jsonb,$4,$7::jsonb || jsonb_build_object('deck',state) FROM updated`,
    [deck.id, result.deck, uid('version'), result.deck.revision, version, actor,
      { operationId: operation.id, revision: result.deck.revision, details: result.details }]);
  await db.query('INSERT INTO operations(id,deck_id,actor_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6)',
    [operation.id, deck.id, actor.id, batch.idempotencyKey, requestHash, operation]);
  if (access && !origin) await observeCorrection(db, deck, result.deck, operation, access);
  if (origin) await recordAppliedEffect(db, origin, deck, result.deck, operation);
  await syncDrafts(db, result.deck, { deck, ops: batch.ops });
  return { deck: result.deck, operation, duplicate: false };
}
export async function commit(deckId: string, input: Batch, actor: Actor, access?: Access) {
  const batch = batchSchema.parse(input);
  return transaction(async db => commitInTransaction(db, await readDeck(db, deckId, true), batch, actor, false, actor.role, undefined, undefined, access));
}
export async function commitWithLockedDeck(db: DB, deck: Deck, input: Batch, actor: Actor, access?: Access) {
  const batch = batchSchema.parse(input);
  return commitInTransaction(db, deck, batch, actor, false, actor.role, undefined, undefined, access);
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
    const cells = cellsForBatch(deck, operation.inverse);
    const mismatches = readSet.filter(dependency => fieldVersion(deck, dependency.targetId, dependency.field, cells) !== dependency.version);
    if (mismatches.length && operation.undoValues) {
      const { rows: later } = await db.query('SELECT record FROM operations WHERE deck_id=$1 AND (record->>\'revision\')::int>$2 ORDER BY (record->>\'revision\')::int', [deckId, operation.revision]);
      type LaterEdit = { id: string; undoOf?: string; ops: Operation[]; changedTableHeights?: string[] };
      const active = new Map<string, LaterEdit>();
      const canceled: LaterEdit[] = [];
      for (const { record } of later) {
        const target = record.undoOf ? active.get(record.undoOf) : undefined;
        if (target) { active.delete(target.id); canceled.push(target, record); }
        else active.set(record.id, record);
      }
      for (const dependency of mismatches) {
        const expected = operation.undoValues.find((value: Dependency) => value.targetId === dependency.targetId && value.field === dependency.field);
        const affects = (record: LaterEdit) => record.ops.some(op => operationAffectsDependency(deck, op, dependency, record.changedTableHeights));
        if (!expected || stable(expected.value) !== stable(dependencyValue(deck, dependency, cells)) || !canceled.some(affects) || [...active.values()].some(affects)) {
          throw new DocumentError(409, 'UNDO_CONFLICT', '后续修改尚未撤销，不能覆盖当前内容');
        }
      }
      // Rebase only after both the content fingerprint and the canceled operation lineage agree.
      readSet = readSet.map(dependency => ({ ...dependency, version: fieldVersion(deck, dependency.targetId, dependency.field, cells) }));
    }
    return commitInTransaction(db, deck, { idempotencyKey: key, readSet, ops: operation.inverse }, actor, true, actor.role, operationId, undefined, access);
  });
}
export async function nextProposalSlot(db: DB): Promise<{ seq: number; isoNow: string }> {
  const { rows: [row] } = await db.query<{ seq: string; now: Date }>(
    "SELECT nextval(pg_get_serial_sequence('proposals', 'seq'))::text AS seq, clock_timestamp() AS now",
  );
  return { seq: Number(row.seq), isoNow: row.now.toISOString() };
}
export function proposalBaseRevision(p: Pick<Proposal, 'baseRevision' | 'stream' | 'ops' | 'draft'>): number {
  if (typeof p.baseRevision === 'number') return p.baseRevision;
  if (typeof p.stream?.baseRevision === 'number') return p.stream.baseRevision;
  return p.ops.length ? Math.max(1, p.draft.revision - 1) : p.draft.revision;
}
export function proposalOriginRevision(p: Pick<Proposal, 'originRevision' | 'baseRevision' | 'stream' | 'ops' | 'draft'>): number {
  if (typeof p.originRevision === 'number') return p.originRevision;
  return proposalBaseRevision(p);
}
export function computeNewTextOverlaps(beforeDeck: Deck, afterDeck: Deck, ops: Operation[], details: OperationDetail[]): ProposalOverlap[] {
  const touched = new Set<string>();
  for (const op of ops) if ('slideId' in op) touched.add(op.slideId);
  for (const detail of details) if (detail.slideId) touched.add(detail.slideId);
  if (!touched.size) return [];
  const beforeSlides = beforeDeck.slides.filter(s => touched.has(s.id));
  const afterSlides = afterDeck.slides.filter(s => touched.has(s.id));
  if (!afterSlides.length) return [];
  const pairKey = (slideId: string, ids: string[]) => `${slideId}:${[...ids].sort().join(':')}`;
  const beforeOverlaps = new Set(
    (beforeSlides.length ? diagnoseDeck({ ...beforeDeck, slides: beforeSlides }, { measure: measurePreviewText }).issues : [])
      .filter(issue => issue.kind === 'text-overlap')
      .map(issue => pairKey(issue.slideId, issue.objectIds)),
  );
  return diagnoseDeck({ ...afterDeck, slides: afterSlides }, { measure: measurePreviewText }).issues
    .filter(issue => issue.kind === 'text-overlap' && !beforeOverlaps.has(pairKey(issue.slideId, issue.objectIds)))
    .map(issue => {
      const slide = afterDeck.slides.find(s => s.id === issue.slideId);
      const names = issue.objectIds.map(id => slide?.elements.find(e => e.id === id)?.name || id);
      return {
        id: issue.id,
        slideId: issue.slideId,
        objectIds: issue.objectIds,
        title: issue.title,
        evidence: issue.evidence,
        message: `${slide?.name ?? '当前页'}：${names.join(' 与 ')} 文字区域可能相互遮挡`,
      };
    });
}
export async function evaluateProposalOnDeck(db: DB, proposal: Proposal, deck: Deck): Promise<Proposal> {
  if (proposal.status !== 'pending' && proposal.status !== 'stopped') return proposal;
  const baseRev = proposalBaseRevision(proposal);
  const originRev = proposalOriginRevision(proposal);
  if (baseRev === deck.revision && !proposal.reviewRequired && originRev === deck.revision) return proposal;
  if (!proposal.ops.length && !(proposal.semanticOps?.length)) {
    const { replayConflict: _conflict, overlaps: _overlaps, ...rest } = proposal;
    return {
      ...rest,
      originRevision: originRev,
      baseRevision: deck.revision,
      checkedRevision: deck.revision,
      ...(originRev !== deck.revision || proposal.reviewRequired ? { reviewRequired: true } : {}),
      draft: deck,
      details: [],
      warnings: layoutWarnings(deck, measurePreviewText),
      ...(proposal.stream ? { stream: { ...proposal.stream, baseRevision: deck.revision } } : {}),
    };
  }
  try {
    const originAccess = await proposalAgentAccess(db, proposal.actor);
    if (originAccess) {
      await assertAgentOps(db, deck.id, originAccess, proposal.ops, deck);
      assertSemanticOpsAuthorized(deck, originAccess, proposal.ops, deck, proposal.ops);
      assertAgentReadSet(deck, originAccess, proposal.readSet);
    }
    await checkAssets(db, proposal.ops, originAccess ?? undefined);
    const prelimVisual = proposal.ops.length
      ? applyBatch(deck, { idempotencyKey: proposal.id, ops: proposal.ops, readSet: proposal.readSet }, { actorRole: proposal.actor.role })
      : null;
    const keptSemOps = pruneSemanticOpsForDeck(proposal.semanticOps, prelimVisual?.deck ?? deck);
    if (originAccess && keptSemOps.length) {
      assertSemanticOpsAuthorized(deck, originAccess, keptSemOps, prelimVisual?.deck ?? deck, proposal.ops);
    }
    const combinedOps = [...proposal.ops, ...keptSemOps];
    const combinedReads = mergeReadDependencies(deck, combinedOps, proposal.readSet, keptSemOps.length ? proposal.semanticReadSet : undefined);
    const replayed = keptSemOps.length || !prelimVisual
      ? applyBatch(deck, { idempotencyKey: proposal.id, ops: combinedOps, readSet: combinedReads }, { actorRole: proposal.actor.role })
      : prelimVisual;
    if (proposal.actor.role === 'agent') await guardQualityTask(db, proposal.actor.id, deck, replayed.deck);
    const warnings = layoutWarnings(replayed.deck, measurePreviewText);
    const overlaps = computeNewTextOverlaps(deck, replayed.deck, proposal.ops, replayed.details);
    const { replayConflict: _conflict, overlaps: _overlaps, ...rest } = proposal;
    return {
      ...rest,
      originRevision: originRev,
      baseRevision: deck.revision,
      checkedRevision: deck.revision,
      ...(originRev !== deck.revision || proposal.reviewRequired ? { reviewRequired: true } : {}),
      draft: replayed.deck,
      details: replayed.details,
      warnings,
      ...(overlaps.length ? { overlaps } : {}),
      ...(proposal.stream ? { stream: { ...proposal.stream, baseRevision: deck.revision } } : {}),
    };
  } catch (error) {
    if (!(error instanceof DocumentError)) throw error;
    return {
      ...proposal,
      originRevision: originRev,
      baseRevision: baseRev,
      checkedRevision: deck.revision,
      reviewRequired: true,
      replayConflict: { code: error.code, message: error.message, revision: deck.revision },
    };
  }
}
export async function createProposal(deckId: string, title: string, input: Batch, actor: Actor, access?: Access, contextId?: string) {
  const batch = batchSchema.parse(input);
  return transaction(async db => {
    const deck = await readDeck(db, deckId, true);
    if (access) {
      await guardProposalCreateBypass(db, deckId, access);
      await assertAgentOps(db, deckId, access, batch.ops, deck);
      assertSemanticOpsAuthorized(deck, access, batch.ops, deck, batch.ops);
      assertAgentReadSet(deck, access, batch.readSet);
    }
    const requestHash = hash({ ...batch, title, ...(contextId ? { contextId } : {}) });
    const { rows } = await db.query('SELECT request_hash,record FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, actor.id, batch.idempotencyKey]);
    if (rows[0]) {
      if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '提案编号已用于不同内容');
      return rows[0].record as Proposal;
    }
    if(access?.agent?.taskId&&(await db.query('SELECT count(*)::integer AS n FROM proposals WHERE actor_id=$1',[actor.id])).rows[0].n>=3)throw new DocumentError(422,'TASK_PROPOSAL_LIMIT','每个网页任务最多提交 3 份修改提案');
    await checkAssets(db, batch.ops, access);
    const result = applyBatch(deck, batch, { actorRole: actor.role });
    if (actor.role === 'agent') await guardQualityTask(db,actor.id,deck,result.deck);
    const slot = await nextProposalSlot(db);
    const now = slot.isoNow;
    const proposal: Proposal = { id: uid('proposal'), deckId, title, actor, status: 'pending', version: 1, seq: slot.seq,
      baseRevision: deck.revision, originRevision: deck.revision,
      ops: batch.ops, readSet: batch.readSet, draft: result.deck, details: result.details,
      warnings: layoutWarnings(result.deck,measurePreviewText), createdAt: now, updatedAt: now,
      learningContextId: access ? await proposalContext(db, deckId, access, contextId) : undefined };
    await db.query('INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record,seq,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)',
      [proposal.id, deckId, actor.id, batch.idempotencyKey, requestHash, proposal, slot.seq, now]);
    await appendEvent(db, deckId, 'proposal.ready', actor, { proposalId: proposal.id, title, details: proposal.details, status: proposal.status });
    return proposal;
  });
}
export async function getProposal(id: string, access?: Access): Promise<Proposal> {
  const { rows } = await pool.query<{ record: Proposal; deck_state: Deck | null }>(`
    SELECT p.record,
      CASE WHEN p.record->>'status' IN ('pending', 'stopped') THEN d.state ELSE NULL END AS deck_state
    FROM proposals p
    JOIN decks d ON d.id = p.deck_id
    WHERE p.id = $1`, [id]);
  if (!rows[0]) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
  const proposal = rows[0].record;
  if (access) {
    await assertDeck(pool, proposal.deckId, access, 'read');
    if (access.agent?.slideIds) {
      for (const op of proposal.ops) {
        if (!('slideId' in op) || !access.agent.slideIds.includes(op.slideId)) {
          throw new DocumentError(403, 'AGENT_SCOPE', '提案包含未授权页面');
        }
      }
    }
  }
  if (!rows[0].deck_state) return proposal;
  return evaluateProposalOnDeck(pool, proposal, parseDeck(rows[0].deck_state));
}
export async function getProposalDeckId(id: string): Promise<string> {
  const { rows } = await pool.query('SELECT deck_id FROM proposals WHERE id=$1', [id]);
  if (!rows[0]) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
  return rows[0].deck_id;
}
const proposalSummarySql = `(record - ARRAY['draft','ops','warnings','readSet','semanticOps','semanticReadSet']) || jsonb_build_object(
  'operationCount', jsonb_array_length(record->'ops') + COALESCE(jsonb_array_length(record->'semanticOps'), 0), 'warningCount', jsonb_array_length(record->'warnings'))`;
const proposalCursorPayloadSchema = z.object({
  createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/),
  id: idSchema,
});
export function encodeProposalCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}
export function decodeProposalCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return proposalCursorPayloadSchema.parse(parsed);
  } catch {
    throw new DocumentError(422, 'INVALID_CURSOR', '提案分页游标格式不正确');
  }
}
export async function listProposals(deckId: string, view?: 'full'): Promise<Proposal[]>;
export async function listProposals(deckId: string, view: 'summary'): Promise<ProposalSummary[]>;
export async function listProposals(deckId: string, view: 'full' | 'summary'): Promise<(Proposal | ProposalSummary)[]>;
export async function listProposals(deckId: string, view: 'full' | 'summary' = 'full') {
  const projection = view === 'summary' ? proposalSummarySql : 'record';
  const { rows } = await pool.query(`SELECT ${projection} AS record FROM (
    SELECT record,created_at,id FROM proposals WHERE deck_id=$1 ORDER BY created_at DESC, id LIMIT 100
  ) latest ORDER BY created_at DESC, id`, [deckId]);
  return rows.map(row => row.record);
}
export async function listProposalFeed(
  deckId: string,
  options: { view?: 'summary' | 'full'; limit?: number; cursor?: string; includeActive?: boolean } = {},
): Promise<ProposalFeed<Proposal | ProposalSummary>> {
  const view = options.view ?? 'summary';
  const limit = options.limit ?? 50;
  const includeActive = options.includeActive ?? true;
  const decoded = options.cursor ? decodeProposalCursor(options.cursor) : null;
  const projection = view === 'summary' ? proposalSummarySql : 'record';
  const { rows: [row] } = await pool.query<{
    deck_revision: number | null;
    as_of_seq: string | null;
    active: (Proposal | ProposalSummary)[];
    history: { item: Proposal | ProposalSummary; cursorAt: string; id: string }[];
  }>(`
    WITH meta AS (
      SELECT COALESCE((d.catalog->>'revision')::int, (d.state->>'revision')::int) AS deck_revision,
        COALESCE((SELECT max(seq) FROM proposals WHERE deck_id = $1), 0)::bigint AS as_of_seq
      FROM decks d WHERE d.id = $1
    ),
    active_raw AS (
      SELECT record, created_at, id
      FROM proposals
      WHERE $5::boolean AND deck_id = $1 AND (record->>'status') IN ('building', 'pending', 'stopped')
      ORDER BY created_at DESC, id DESC
    ),
    active_page AS (
      SELECT ${projection} AS item, created_at, id FROM active_raw
    ),
    history_raw AS (
      SELECT record, created_at, id
      FROM proposals
      WHERE deck_id = $1
        AND (record->>'status') IN ('applied', 'rejected', 'conflict')
        AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::text))
      ORDER BY created_at DESC, id DESC
      LIMIT $4
    ),
    history_page AS (
      SELECT ${projection} AS item,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
        created_at, id
      FROM history_raw
    )
    SELECT
      (SELECT deck_revision FROM meta) AS deck_revision,
      (SELECT as_of_seq::text FROM meta) AS as_of_seq,
      COALESCE((SELECT jsonb_agg(item ORDER BY created_at DESC, id DESC) FROM active_page), '[]'::jsonb) AS active,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('item', item, 'cursorAt', cursor_at, 'id', id) ORDER BY created_at DESC, id DESC) FROM history_page), '[]'::jsonb) AS history
  `, [deckId, decoded?.createdAt ?? null, decoded?.id ?? null, limit + 1, includeActive]);
  if (row.deck_revision === null) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿');
  const page = row.history.slice(0, limit);
  const last = row.history.length > limit ? page[page.length - 1] : undefined;
  return {
    active: row.active,
    history: page.map(entry => entry.item),
    nextCursor: last ? encodeProposalCursor(last.cursorAt, last.id) : null,
    asOfSeq: Number(row.as_of_seq ?? 0),
    deckRevision: row.deck_revision,
  };
}
export async function getAutoApprove(deckId: string, access: Access): Promise<AutoApproveState> {
  const permissions = await assertDeck(pool, deckId, access, 'read');
  const { rows } = await pool.query<{
    enabled: boolean;
    version: string;
    after_seq: string;
    enabled_at: Date | null;
  }>('SELECT enabled, version::text, after_seq::text, enabled_at FROM proposal_auto_approvals WHERE user_id=$1 AND deck_id=$2', [access.user.id, deckId]);
  const row = rows[0];
  if (!row) return { configured: false, enabled: false, version: 0, afterSeq: 0, enabledAt: null };
  return {
    configured: true,
    enabled: permissions.canEdit && Boolean(row.enabled),
    version: Number(row.version),
    afterSeq: Number(row.after_seq),
    enabledAt: row.enabled_at ? row.enabled_at.toISOString() : null,
  };
}
export async function setAutoApprove(
  deckId: string,
  input: { enabled: boolean; expectedVersion?: number; onlyIfUnconfigured?: boolean },
  access: Access,
): Promise<AutoApproveState> {
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', '免审核设置仅支持网页编辑者修改');
  return transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`auto_approve:${access.user.id}:${deckId}`]);
    await assertDeck(db, deckId, access, 'edit', true);
    const { rows } = await db.query<{
      enabled: boolean;
      version: string;
      after_seq: string;
      enabled_at: Date | null;
    }>('SELECT enabled, version::text, after_seq::text, enabled_at FROM proposal_auto_approvals WHERE user_id=$1 AND deck_id=$2 FOR UPDATE', [access.user.id, deckId]);
    const existing = rows[0];
    if (input.onlyIfUnconfigured && existing) {
      return {
        configured: true,
        enabled: Boolean(existing.enabled),
        version: Number(existing.version),
        afterSeq: Number(existing.after_seq),
        enabledAt: existing.enabled_at ? existing.enabled_at.toISOString() : null,
      };
    }
    if (input.expectedVersion !== undefined && Number(existing?.version ?? 0) !== input.expectedVersion) {
      throw new DocumentError(409, 'AUTO_APPROVE_CONFLICT', '免审核开关状态已在其他页面更新，已同步最新状态', {
        configured: Boolean(existing),
        enabled: Boolean(existing?.enabled),
        version: Number(existing?.version ?? 0),
        afterSeq: Number(existing?.after_seq ?? 0),
        enabledAt: existing?.enabled_at ? existing.enabled_at.toISOString() : null,
      });
    }
    if (existing && Boolean(existing.enabled) === input.enabled) {
      return {
        configured: true,
        enabled: Boolean(existing.enabled),
        version: Number(existing.version),
        afterSeq: Number(existing.after_seq),
        enabledAt: existing.enabled_at ? existing.enabled_at.toISOString() : null,
      };
    }
    if (input.enabled) await readDeck(db, deckId, true);
    const { rows: [cursorRow] } = await db.query<{ max_seq: string; now: Date }>(
      'SELECT COALESCE((SELECT max(seq) FROM proposals WHERE deck_id=$1), 0)::text AS max_seq, clock_timestamp() AS now',
      [deckId],
    );
    const nextVersion = Number(existing?.version ?? 0) + 1;
    const afterSeq = input.enabled ? Number(cursorRow.max_seq) : Number(existing?.after_seq ?? 0);
    const nowIso = cursorRow.now.toISOString();
    const enabledAt = input.enabled ? nowIso : (existing?.enabled_at ? existing.enabled_at.toISOString() : null);
    await db.query(
      `INSERT INTO proposal_auto_approvals(user_id, deck_id, enabled, version, after_seq, enabled_at, updated_at)
       VALUES($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz)
       ON CONFLICT(user_id, deck_id) DO UPDATE
         SET enabled = EXCLUDED.enabled,
             version = EXCLUDED.version,
             after_seq = EXCLUDED.after_seq,
             enabled_at = EXCLUDED.enabled_at,
             updated_at = EXCLUDED.updated_at`,
      [access.user.id, deckId, input.enabled, nextVersion, afterSeq, enabledAt, nowIso],
    );
    return {
      configured: true,
      enabled: input.enabled,
      version: nextVersion,
      afterSeq,
      enabledAt,
    };
  });
}
export type ProposalDecisionOptions = {
  expectedVersion?: number;
  reviewedRevision?: number;
  autoApproved?: boolean;
};
export async function decideProposalInTransaction(
  db: pg.PoolClient,
  deckId: string,
  id: string,
  action: 'apply' | 'reject',
  key: string,
  actor: Actor,
  access?: Access,
  expectedVersion?: number,
  options?: ProposalDecisionOptions,
): Promise<{ proposal: Proposal; deck: Deck; operation?: { id: string; revision: number }; reviewRequired?: boolean; message?: string }> {
  const effectiveExpectedVersion = options?.expectedVersion ?? expectedVersion;
  const reviewedRevision = options?.reviewedRevision;
  const autoApproved = Boolean(options?.autoApproved);
  const deck = await readDeck(db, deckId, true);
  if (access) await assertDeck(db, deck.id, access, 'edit', true);
  const { rows } = await db.query<{ record: Proposal; seq: string; created_at: Date }>(
    'SELECT record, seq::text, created_at FROM proposals WHERE id=$1 AND deck_id=$2 FOR UPDATE',
    [id, deckId],
  );
  if (!rows[0]) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
  const proposal = rows[0].record;
  const rowSeq = Number(rows[0].seq);
  if (proposal.status === 'applied' && action === 'apply') {
    const { rows } = await db.query(
      "SELECT id, (record->>'revision')::int AS revision FROM operations WHERE id=$1 AND deck_id=$2 AND actor_id=$3 AND idempotency_key=$4",
      [proposal.operationId, deck.id, actor.id, key],
    );
    return { proposal, deck, operation: rows[0] as { id: string; revision: number } | undefined };
  }
  if (proposal.status === 'rejected' && action === 'reject') return { proposal, deck };
  if (proposal.stream && action === 'apply' && effectiveExpectedVersion !== proposal.version) {
    throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿状态已变化，请查看最新状态后再应用', { actualVersion: proposal.version });
  }
  if (!proposal.stream && action === 'apply' && effectiveExpectedVersion !== undefined && effectiveExpectedVersion !== (proposal.version ?? 1)) {
    throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '提案状态已变化，请查看最新状态后再应用', { actualVersion: proposal.version ?? 1 });
  }
  if (proposal.status !== 'pending' && proposal.status !== 'stopped') throw new DocumentError(409, 'PROPOSAL_CLOSED', '该提案尚在生成、已处理或发生冲突');
  if (action === 'apply' && !proposal.ops.length && !(proposal.semanticOps?.length)) throw new DocumentError(422, 'EMPTY_PROPOSAL', '没有可应用的修改');
  let nextDeck = deck;
  let operation: { id: string; revision: number } | undefined;
  if (action === 'reject') {
    proposal.status = 'rejected';
    delete proposal.replayConflict;
    delete proposal.reviewRequired;
  } else {
    if (autoApproved) {
      if (proposal.status !== 'pending') {
        throw new DocumentError(409, 'AUTO_APPROVE_BLOCKED', '已停止草稿需人工审阅后才能应用');
      }
      const settingRow = access
        ? (await db.query<{ enabled: boolean; after_seq: string; time_ok: boolean }>(
            'SELECT enabled, after_seq::text, (enabled_at IS NULL OR $3::timestamptz >= enabled_at) AS time_ok FROM proposal_auto_approvals WHERE user_id=$1 AND deck_id=$2',
            [access.user.id, deck.id, rows[0].created_at.toISOString()],
          )).rows[0]
        : undefined;
      if (!settingRow?.enabled) {
        throw new DocumentError(409, 'AUTO_APPROVE_BLOCKED', '当前账号在此文稿未开启免审核自动合入，请人工确认');
      }
      if (!(rowSeq > Number(settingRow.after_seq) && settingRow.time_ok)) {
        throw new DocumentError(409, 'AUTO_APPROVE_BLOCKED', '免审核模式不能自动合入开启前的存量或更早建立的草稿');
      }
    }
    const originRev = proposalOriginRevision(proposal);
    const storedBaseRev = proposalBaseRevision(proposal);
    let replayed: ReturnType<typeof applyBatch> | undefined;
    let finalOps: Operation[] = proposal.ops;
    let finalReadSet: Dependency[] = proposal.readSet;
    const originAccess = await proposalAgentAccess(db, proposal.actor);
    if (autoApproved && originAccess?.agent?.taskId && originAccess.user.id !== access?.user.id) {
      throw new DocumentError(409, 'AUTO_APPROVE_BLOCKED', '只有任务发起人可以自动应用该任务的提案');
    }
    try {
      if (originAccess) {
        await assertAgentOps(db, deck.id, originAccess, proposal.ops, deck);
        assertSemanticOpsAuthorized(deck, originAccess, proposal.ops, deck, proposal.ops);
        assertAgentReadSet(deck, originAccess, proposal.readSet);
      }
      await checkAssets(db, proposal.ops, access);
      const visualReplay = proposal.ops.length
        ? applyBatch(deck, { idempotencyKey: key, readSet: proposal.readSet, ops: proposal.ops }, { actorRole: proposal.actor.role })
        : undefined;
      const harvested = await buildApprovedProposalSemanticBatch(
        db,
        deck,
        visualReplay?.deck ?? deck,
        proposal,
        originAccess,
      );
      finalOps = [...proposal.ops, ...harvested.ops];
      if (!finalOps.length) {
        throw new DocumentError(422, 'EMPTY_PROPOSAL', '没有可应用的有效修改');
      }
      finalReadSet = harvested.ops.length
        ? mergeReadDependencies(deck, finalOps, proposal.readSet, harvested.readSet)
        : proposal.readSet;
      replayed = harvested.ops.length || !visualReplay
        ? applyBatch(deck, { idempotencyKey: key, readSet: finalReadSet, ops: finalOps }, { actorRole: proposal.actor.role })
        : visualReplay;
      if (proposal.actor.role === 'agent') await guardQualityTask(db, proposal.actor.id, deck, replayed.deck);
    } catch (error) {
      if (!(error instanceof DocumentError) || ![409, 410].includes(error.status)) throw error;
      proposal.status = 'conflict';
      proposal.error = error.message;
      delete proposal.replayConflict;
      delete proposal.reviewRequired;
    }
    if (replayed) {
      const autoBlockedByReview = autoApproved && (originRev !== deck.revision || Boolean(proposal.reviewRequired));
      const explicitRevisionStale = reviewedRevision !== undefined && reviewedRevision !== deck.revision;
      const implicitBaselineStale = reviewedRevision === undefined
        && (Boolean(proposal.stream) || effectiveExpectedVersion !== undefined)
        && (originRev !== deck.revision || storedBaseRev !== deck.revision || Boolean(proposal.reviewRequired));
      if (autoBlockedByReview || explicitRevisionStale || implicitBaselineStale) {
        const warnings = layoutWarnings(replayed.deck, measurePreviewText);
        const overlaps = computeNewTextOverlaps(deck, replayed.deck, proposal.ops, replayed.details);
        proposal.draft = replayed.deck;
        proposal.details = replayed.details;
        proposal.warnings = warnings;
        if (overlaps.length) proposal.overlaps = overlaps;
        else delete proposal.overlaps;
        delete proposal.replayConflict;
        proposal.originRevision = originRev;
        proposal.baseRevision = deck.revision;
        proposal.checkedRevision = deck.revision;
        proposal.reviewRequired = true;
        proposal.updatedAt = new Date().toISOString();
        proposal.version = (proposal.version ?? 1) + 1;
        const message = overlaps.length
          ? '正式文稿已更新，合并预览检测到同页新文字重叠，请查看最新预览并再次确认'
          : '正式文稿已更新，已刷新最新合并预览，请检查后再次确认应用';
        if (proposal.stream) {
          proposal.stream.baseRevision = deck.revision;
          proposal.stream.label = overlaps.length ? '正式稿已更新且有文字重叠提醒，请复审确认' : '正式稿已更新，已刷新合并预览，请再次确认';
        }
        await db.query('UPDATE proposals SET record=$2 WHERE id=$1', [id, proposal]);
        await appendEvent(db, proposal.deckId, 'proposal.rebased', actor, {
          proposalId: id,
          title: proposal.title,
          details: proposal.details,
          status: proposal.status,
          version: proposal.version,
          baseRevision: deck.revision,
          reviewRequired: true,
          proposal,
        });
        return { proposal, deck, reviewRequired: true, message };
      }
      try {
        const committed = await commitInTransaction(db, deck,
          { idempotencyKey: key, readSet: finalReadSet, ops: finalOps }, actor, false, proposal.actor.role, undefined, proposal, access);
        operation = { id: committed.operation.id, revision: committed.operation.revision };
        proposal.status = 'applied';
        proposal.operationId = committed.operation.id;
        proposal.draft = committed.deck;
        proposal.details = committed.operation.details;
        proposal.warnings = layoutWarnings(committed.deck, measurePreviewText);
        proposal.originRevision = originRev;
        proposal.baseRevision = deck.revision;
        delete proposal.checkedRevision;
        delete proposal.replayConflict;
        delete proposal.reviewRequired;
        nextDeck = committed.deck;
      } catch (error) {
        if (!(error instanceof DocumentError) || ![409, 410].includes(error.status)) throw error;
        proposal.status = 'conflict';
        proposal.error = error.message;
        delete proposal.replayConflict;
        delete proposal.reviewRequired;
      }
    }
  }
  proposal.updatedAt = new Date().toISOString();
  proposal.version = (proposal.version ?? 1) + 1;
  if (proposal.stream) proposal.stream.label = proposal.status === 'applied' ? '整份修改已统一应用到正式稿' : proposal.status === 'rejected' ? '候选修改已拒绝' : proposal.error ?? proposal.stream.label;
  await db.query('UPDATE proposals SET record=$2 WHERE id=$1', [id, proposal]);
  await appendEvent(db, proposal.deckId, `proposal.${proposal.status}`, actor,
    { proposalId: id, title: proposal.title, details: proposal.details, status: proposal.status, error: proposal.error, proposal });
  return { proposal, deck: nextDeck, operation };
}
export async function decideProposal(
  id: string,
  action: 'apply' | 'reject',
  key: string,
  actor: Actor,
  access?: Access,
  expectedVersion?: number,
  options?: ProposalDecisionOptions,
): Promise<{ proposal: Proposal; deck: Deck; operation?: { id: string; revision: number }; reviewRequired?: boolean; message?: string }> {
  const deckId = await getProposalDeckId(id);
  return transaction(db => decideProposalInTransaction(db, deckId, id, action, key, actor, access, expectedVersion, options));
}
function eventRow(row: Record<string, any>): EventRecord {
  return { id: String(row.id), deckId: row.deck_id, kind: row.kind, actor: row.actor, data: row.data, at: row.created_at.toISOString() };
}
export async function listEvents(deckId: string, view: 'full' | 'activity' = 'full'): Promise<EventRecord[]> {
  const omitted = view === 'activity' ? ['proposal', 'rebase', 'deck'] : ['proposal', 'rebase'];
  // Bound the page before expanding JSONB snapshots, including on a freshly
  // restored database where the planner may choose a bitmap scan and sort.
  const { rows } = await pool.query(`SELECT id,deck_id,kind,actor,data - $2::text[] AS data,created_at
    FROM (SELECT id,deck_id,kind,actor,data,created_at FROM events WHERE deck_id=$1 ORDER BY id DESC LIMIT 150) page
    ORDER BY id DESC`, [deckId, omitted]);
  return rows.map(eventRow);
}
export function startEventDelivery(deliver: (event: EventRecord) => void | Promise<void>, hasSubscribers = () => true) {
  let stopped = false;
  let running: Promise<void> | undefined;
  async function drain() {
    if (!hasSubscribers()) {
      // Select committed IDs before checking subscribers again. A socket joining
      // after this check necessarily synchronizes from a state including these IDs.
      const { rows } = await pool.query('SELECT id FROM events WHERE broadcast_at IS NULL ORDER BY id LIMIT 100');
      if (!rows.length || stopped) return;
      if (!hasSubscribers()) {
        await pool.query(`UPDATE events SET broadcast_at=now(),data=CASE
          WHEN kind LIKE 'proposal.%' THEN data - ARRAY['proposal','rebase'] ELSE data END
          WHERE id=ANY($1::bigint[]) AND broadcast_at IS NULL`, [rows.map(row => row.id)]);
        return;
      }
    }
    // Large snapshot events can expand considerably during JSON decoding. Fetch
    // small batches but keep the same per-poll throughput limit for light events.
    for (let delivered = 0; !stopped && delivered < 100;) {
      const limit = Math.min(8, 100 - delivered);
      const { rows } = await pool.query('SELECT * FROM events WHERE broadcast_at IS NULL ORDER BY id LIMIT $1', [limit]);
      for (const row of rows) {
        if (stopped) return;
        await deliver(eventRow(row));
        // The live WebSocket event needs the full candidate. The history API serves
        // its metadata, and the current draft remains in the proposals table.
        if (row.kind.startsWith('proposal.') && (Object.hasOwn(row.data, 'proposal') || Object.hasOwn(row.data, 'rebase'))) {
          const { proposal: _proposal, rebase: _rebase, ...history } = row.data;
          await pool.query('UPDATE events SET broadcast_at=now(),data=$2 WHERE id=$1 AND broadcast_at IS NULL', [row.id, history]);
        } else {
          await pool.query('UPDATE events SET broadcast_at=now() WHERE id=$1 AND broadcast_at IS NULL', [row.id]);
        }
      }
      delivered += rows.length;
      if (rows.length < limit) break;
    }
  }
  const timer = setInterval(() => {
    if (!running) running = drain()
      .catch(error => console.error('Event delivery failed:', error instanceof Error ? error.message : 'unknown error'))
      .finally(() => { running = undefined; });
  }, 200);
  return () => { stopped = true; clearInterval(timer); return running; };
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
/** Export has already authorized this deck/version. A preserved export passes only regenerated pages. */
export async function loadPptxAssets(deck: Deck): Promise<Map<string, ImageAsset>> {
  const unique = new Set<string>();
  if (deck.logo) unique.add(deck.logo.assetId);
  for (const slide of deck.slides) for (const element of slide.elements) {
    if (element.assetId) unique.add(element.assetId);
  }
  const ids = [...unique];
  const assets = new Map<string, ImageAsset>();
  // Decode a bounded batch at a time before retaining just the binary buffers.
  const batchSize = 8;
  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    const { rows } = await pool.query<{ id: string; mime: string; encoded: string }>(
      "SELECT id, mime, encode(data, 'base64') AS encoded FROM assets WHERE id = ANY($1::text[])", [batch]);
    if (rows.length !== batch.length) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
    for (const { id, mime, encoded } of rows) assets.set(id, { id, mime, data: Buffer.from(encoded, 'base64') });
  }
  return assets;
}
