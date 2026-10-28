import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  applyBatch, batchSchema, dependenciesFor, dependencyValue, fieldVersion, operationAffectsDependency, DocumentError, layoutWarnings,
  makeElement, newDeck,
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
async function transaction<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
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
  return rows[0].state;
}
async function checkAssets(db: DB, ops: Operation[]) {
  const ids = ops.flatMap(op => op.type === 'setLogo' ? [op.logo?.assetId] : op.type === 'addElement' ? [op.element.assetId] : op.type === 'setImage' ? [op.image.assetId] : op.type === 'addSlide' ? (op.elements ?? []).map(e => e.assetId) : []).filter((id): id is string => Boolean(id));
  for (const id of new Set(ids)) {
    const { rowCount } = await db.query('SELECT id FROM assets WHERE id=$1', [id]);
    if (!rowCount) throw new DocumentError(422, 'ASSET_NOT_FOUND', '图片资源不存在', { assetId: id });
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
}
export async function listDecks() {
  const { rows } = await pool.query("SELECT id,state->>'title' AS title,(state->>'revision')::int AS revision,jsonb_array_length(state->'slides') AS slide_count,updated_at FROM decks ORDER BY updated_at DESC");
  return rows;
}
export async function getDeck(id: string) { return readDeck(pool, id); }
export async function createDeck(title: string, actor: Actor) {
  const deck = newDeck(uid('deck'), title, uid('slide'));
  await transaction(async db => {
    await db.query('INSERT INTO decks(id,state) VALUES($1,$2)', [deck.id, deck]);
    await appendEvent(db, deck.id, 'deck.created', actor, { title });
  });
  return deck;
}
async function commitInTransaction(db: DB, deck: Deck, batch: Batch, actor: Actor, restore = false, operationRole = actor.role, undoOf?: string) {
  const requestHash = hash(batch);
  const { rows } = await db.query('SELECT request_hash,record FROM operations WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deck.id, actor.id, batch.idempotencyKey]);
  if (rows[0]) {
    if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一个请求编号携带了不同内容');
    return { deck, operation: rows[0].record, duplicate: true };
  }
  await checkAssets(db, batch.ops);
  const result = applyBatch(deck, batch, { restore, actorRole: operationRole });
  const operation = { id: uid('operation'), actor, deckId: deck.id, revision: result.deck.revision,
    ops: batch.ops, inverse: result.inverse, undoReadSet: result.undoReadSet,
    undoValues: result.undoReadSet.map(dependency => ({ targetId: dependency.targetId, field: dependency.field, value: dependencyValue(result.deck, dependency) })),
    ...(undoOf ? { undoOf } : {}), details: result.details, createdAt: new Date().toISOString() };
  await db.query('UPDATE decks SET state=$2,updated_at=now() WHERE id=$1', [deck.id, result.deck]);
  await db.query('INSERT INTO operations(id,deck_id,actor_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6)',
    [operation.id, deck.id, actor.id, batch.idempotencyKey, requestHash, operation]);
  await appendEvent(db, deck.id, 'operation.committed', actor, { operationId: operation.id, revision: result.deck.revision, details: result.details, deck: result.deck });
  return { deck: result.deck, operation, duplicate: false };
}
export async function commit(deckId: string, input: Batch, actor: Actor) {
  const batch = batchSchema.parse(input);
  return transaction(async db => commitInTransaction(db, await readDeck(db, deckId, true), batch, actor));
}
export async function undo(deckId: string, operationId: string, key: string, actor: Actor) {
  return transaction(async db => {
    const deck = await readDeck(db, deckId, true);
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
    return commitInTransaction(db, deck, { idempotencyKey: key, readSet, ops: operation.inverse }, actor, true, actor.role, operationId);
  });
}
export async function createProposal(deckId: string, title: string, input: Batch, actor: Actor) {
  const batch = batchSchema.parse(input);
  return transaction(async db => {
    const deck = await readDeck(db, deckId, true);
    const requestHash = hash({ ...batch, title });
    const { rows } = await db.query('SELECT request_hash,record FROM proposals WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId, actor.id, batch.idempotencyKey]);
    if (rows[0]) {
      if (rows[0].request_hash !== requestHash) throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '提案编号已用于不同内容');
      return rows[0].record as Proposal;
    }
    await checkAssets(db, batch.ops);
    const result = applyBatch(deck, batch, { actorRole: actor.role });
    const now = new Date().toISOString();
    const proposal: Proposal = { id: uid('proposal'), deckId, title, actor, status: 'pending',
      ops: batch.ops, readSet: batch.readSet, draft: result.deck, details: result.details,
      warnings: layoutWarnings(result.deck), createdAt: now, updatedAt: now };
    await db.query('INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record) VALUES($1,$2,$3,$4,$5,$6)',
      [proposal.id, deckId, actor.id, batch.idempotencyKey, requestHash, proposal]);
    await appendEvent(db, deckId, 'proposal.ready', actor, { proposalId: proposal.id, title, details: proposal.details, status: proposal.status });
    return proposal;
  });
}
export async function getProposal(id: string): Promise<Proposal> {
  const { rows } = await pool.query('SELECT record FROM proposals WHERE id=$1', [id]);
  if (!rows[0]) throw new DocumentError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
  return rows[0].record;
}
export async function listProposals(deckId: string): Promise<Proposal[]> {
  const { rows } = await pool.query('SELECT record FROM proposals WHERE deck_id=$1 ORDER BY created_at DESC LIMIT 100', [deckId]);
  return rows.map(row => row.record);
}
export async function decideProposal(id: string, action: 'apply' | 'reject', key: string, actor: Actor) {
  const initial = await getProposal(id);
  return transaction(async db => {
    const deck = await readDeck(db, initial.deckId, true);
    const { rows } = await db.query('SELECT record FROM proposals WHERE id=$1 FOR UPDATE', [id]);
    const proposal = rows[0].record as Proposal;
    if (proposal.status === 'applied' && action === 'apply') return { proposal, deck };
    if (proposal.status === 'rejected' && action === 'reject') return { proposal, deck };
    if (proposal.status !== 'pending') throw new DocumentError(409, 'PROPOSAL_CLOSED', '该提案已处理或发生冲突');
    let nextDeck = deck;
    if (action === 'reject') proposal.status = 'rejected';
    else {
      try {
        const committed = await commitInTransaction(db, deck,
          { idempotencyKey: key, readSet: proposal.readSet, ops: proposal.ops }, actor, false, proposal.actor.role);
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
export function startEventDelivery(deliver: (event: EventRecord) => void) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { rows } = await pool.query('SELECT * FROM events WHERE broadcast_at IS NULL ORDER BY id LIMIT 100');
      for (const row of rows) {
        deliver(eventRow(row));
        await pool.query('UPDATE events SET broadcast_at=now() WHERE id=$1', [row.id]);
      }
    } catch (error) { console.error('Event delivery failed:', error instanceof Error ? error.message : 'unknown error'); }
    finally { busy = false; }
  }, 200);
  return () => clearInterval(timer);
}
export async function saveAsset(name: string, mime: string, data: Buffer) {
  const id = uid('asset');
  await pool.query('INSERT INTO assets(id,name,mime,data) VALUES($1,$2,$3,$4)', [id, name, mime, data]);
  return { id, name, mime };
}
export async function getAsset(id: string): Promise<{ id: string; name: string; mime: string; data: Buffer }> {
  const { rows } = await pool.query('SELECT * FROM assets WHERE id=$1', [id]);
  if (!rows[0]) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  return rows[0];
}
