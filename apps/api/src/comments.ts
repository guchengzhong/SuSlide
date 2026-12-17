import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DocumentError, idSchema, type Deck } from '@suslide/document';
import { assertDeck, assertSlide, type Access, type DB, type DeckAccess } from './auth.ts';
import { appendEvent, pool, transaction, type Actor } from './store.ts';

const text = z.string().trim().min(1, '请填写评论内容').max(3000, '评论最多 3000 字').refine(t=>!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(t),'评论包含不支持的控制字符');
export const commentActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create'), slideId: idSchema, text, anchorRevision: z.number().int().positive() }),
  z.object({ type: z.literal('reply'), threadId: idSchema, text, expectedStateVersion: z.number().int().positive() }),
  z.object({ type: z.literal('edit'), threadId: idSchema, postId: idSchema, text, expectedVersion: z.number().int().positive() }),
  z.object({ type: z.literal('delete'), threadId: idSchema, postId: idSchema, expectedVersion: z.number().int().positive() }),
  z.object({ type: z.literal('restore'), threadId: idSchema, postId: idSchema, expectedVersion: z.number().int().positive() }),
  z.object({ type: z.literal('resolve'), threadId: idSchema, resolved: z.boolean(), expectedStateVersion: z.number().int().positive() }),
]);
export const commentRequestSchema = z.object({ idempotencyKey: idSchema, action: commentActionSchema });
export type CommentAction = z.infer<typeof commentActionSchema>;
export type CommentPost = { id: string; author: Actor; text: string; version: number; createdAt: string; editedAt?: string; deleted: boolean; deletedBy?: Actor; canEdit?: boolean; canDelete?: boolean; canRestore?: boolean };
export type CommentThread = { id: string; seq: string; deckId: string; slideId: string; slideName: string; anchorRevision: number; anchorVersionId: string; author: Actor; version: number; stateVersion: number; resolved: boolean; resolvedAt?: string; resolvedBy?: Actor; createdAt: string; updatedAt: string; posts: CommentPost[]; postCount: number; pageDeleted: boolean; canReply: boolean; canResolve: boolean };
type StoredThread = Omit<CommentThread, 'seq'|'postCount'|'pageDeleted'|'canReply'|'canResolve'>;
const uid = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
export async function initializeComments() {
  await pool.query(`CREATE TABLE IF NOT EXISTS comment_threads(id text PRIMARY KEY,seq bigserial UNIQUE,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,slide_id text NOT NULL,record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS comment_threads_page ON comment_threads(deck_id,slide_id,seq DESC);
    CREATE TABLE IF NOT EXISTS comment_requests(deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,actor_id text NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,thread_id text NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,PRIMARY KEY(deck_id,actor_id,idempotency_key));`);
}
async function document(db: DB, deckId: string, lock = false): Promise<Deck> { const { rows } = await db.query(`SELECT state FROM decks WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [deckId]); if (!rows[0]) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到这份文稿'); return rows[0].state; }
async function rowFor(db: DB, deckId: string, threadId: string) { const { rows } = await db.query('SELECT * FROM comment_threads WHERE id=$1 AND deck_id=$2', [threadId, deckId]); if (!rows[0]) throw new DocumentError(404, 'COMMENT_NOT_FOUND', '找不到这条讨论'); return rows[0]; }
function publicThread(row: Record<string, any>, deck: Deck, access: Access, permissions: DeckAccess, full: boolean): CommentThread {
  const t = row.record as StoredThread, page = deck.slides.find(s => s.id === t.slideId), comment = permissions.canComment && !access.agent, posts = full ? t.posts : [t.posts[0], ...t.posts.slice(1).slice(-3)];
  return { ...t, seq: String(row.seq), slideName: page?.name ?? t.slideName, pageDeleted: !page, postCount: t.posts.length,
    canReply: Boolean(page && comment && !t.resolved), canResolve: Boolean(comment && (permissions.canEdit || t.author.id === access.user.id)),
    posts: posts.map(p => ({ ...p, text: p.deleted ? '' : p.text, canEdit: Boolean(comment && !p.deleted && p.author.id === access.user.id), canDelete: Boolean(comment && !p.deleted && (p.author.id === access.user.id || permissions.canManage)), canRestore: Boolean(comment && p.deleted && (p.author.id === access.user.id || permissions.canManage)) })) };
}
function pageScope(access: Access) { return access.agent?.slideIds ?? null; }
export async function commentSummary(deckId: string, access: Access) {
  await assertDeck(pool, deckId, access, 'read');
  const { rows } = await pool.query(`SELECT slide_id,count(*)::integer AS total,count(*) FILTER(WHERE NOT (record->>'resolved')::boolean)::integer AS open FROM comment_threads WHERE deck_id=$1 AND ($2::text[] IS NULL OR slide_id=ANY($2)) GROUP BY slide_id`, [deckId, pageScope(access)]);
  return { total: rows.reduce((s,r) => s+r.total,0), open: rows.reduce((s,r) => s+r.open,0), pages: Object.fromEntries(rows.map(r => [r.slide_id, { total: r.total, open: r.open }])) as Record<string,{total:number;open:number}> };
}
export async function listComments(deckId: string, access: Access, input: { slideId?: string; before?: string; limit?: number } = {}) {
  const permissions = await assertDeck(pool, deckId, access, 'read'); if (input.slideId) assertSlide(access, input.slideId); const deck = await document(pool, deckId), limit = input.limit ?? 30;
  const { rows } = await pool.query(`SELECT * FROM comment_threads WHERE deck_id=$1 AND ($2::text IS NULL OR slide_id=$2) AND ($3::bigint IS NULL OR seq<$3) AND ($4::text[] IS NULL OR slide_id=ANY($4)) ORDER BY seq DESC LIMIT $5`, [deckId, input.slideId ?? null, input.before ?? null, pageScope(access), limit + 1]);
  return { threads: rows.slice(0,limit).map(r => publicThread(r,deck,access,permissions,false)), nextBefore: rows.length > limit ? String(rows[limit-1].seq) : null };
}
export async function getComment(deckId: string, threadId: string, access: Access) {
  const permissions = await assertDeck(pool, deckId, access, 'read'), row = await rowFor(pool, deckId, threadId); assertSlide(access, row.slide_id);
  return publicThread(row, await document(pool,deckId), access, permissions, true);
}
export async function changeComment(deckId: string, value: unknown, access: Access) {
  const input = commentRequestSchema.parse(value), action = input.action, requestHash = createHash('sha256').update(JSON.stringify(action)).digest('hex');
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', 'Agent 通过只读评论工具读取反馈，不能直接发表讨论');
  return transaction(async db => {
    // Match formal-write lock order; this also serializes uncertain retries and page deletion.
    const deck = await document(db,deckId,true), permissions = await assertDeck(db,deckId,access,'comment',true);
    const duplicate = (await db.query('SELECT request_hash,thread_id FROM comment_requests WHERE deck_id=$1 AND actor_id=$2 AND idempotency_key=$3', [deckId,access.user.id,input.idempotencyKey])).rows[0];
    if (duplicate) { if (duplicate.request_hash !== requestHash) throw new DocumentError(409,'IDEMPOTENCY_MISMATCH','同一个评论请求编号携带了不同内容'); return { thread: publicThread(await rowFor(db,deckId,duplicate.thread_id),deck,access,permissions,true), duplicate: true }; }
    const now = new Date().toISOString(); let row: any, thread: StoredThread, changed = true;
    if (action.type === 'create') {
      const page = deck.slides.find(s=>s.id===action.slideId); if (!page) throw new DocumentError(410,'COMMENT_PAGE_REMOVED','原页面已删除，评论候选仍可保留或复制');
      const anchor = (await db.query('SELECT id,state FROM deck_versions WHERE deck_id=$1 AND revision=$2',[deckId,action.anchorRevision])).rows[0];
      if (!anchor || !anchor.state.slides.some((s:any)=>s.id===page.id)) throw new DocumentError(422,'COMMENT_ANCHOR','请重新读取评论对应的页面版本');
      if ((await db.query('SELECT count(*)::integer AS count FROM comment_threads WHERE deck_id=$1',[deckId])).rows[0].count>=500) throw new DocumentError(422,'COMMENT_LIMIT','每份文稿最多 500 条讨论');
      thread = { id: uid('thread'), deckId, slideId: page.id, slideName: page.name, anchorRevision: action.anchorRevision, anchorVersionId: anchor.id, author: access.actor, version: 1, stateVersion: 1, resolved: false, createdAt: now, updatedAt: now, posts: [{ id: uid('post'), author: access.actor, text: action.text, version: 1, createdAt: now, deleted: false }] };
    } else {
      row = await rowFor(db,deckId,action.threadId); thread = structuredClone(row.record);
      if (action.type === 'reply' || action.type === 'resolve') {
        if (thread.stateVersion !== action.expectedStateVersion) throw new DocumentError(409,'COMMENT_STATE_CONFLICT','讨论状态已变化，请重新读取；当前候选仍保留');
        if (action.type === 'reply') {
          if (thread.resolved) throw new DocumentError(409,'COMMENT_RESOLVED','讨论已解决，回复候选仍保留');
          if (!deck.slides.some(s=>s.id===thread.slideId)) throw new DocumentError(410,'COMMENT_PAGE_REMOVED','原页面已删除，回复候选仍保留');
          if (thread.posts.length>=101) throw new DocumentError(422,'COMMENT_REPLY_LIMIT','每条讨论最多 100 条回复');
          thread.posts.push({ id: uid('post'), author: access.actor, text: action.text, version: 1, createdAt: now, deleted: false });
        } else {
          if (!permissions.canEdit && thread.author.id!==access.user.id) throw new DocumentError(403,'FORBIDDEN','只有讨论发起者或编辑者可以解决或重新打开讨论');
          changed = thread.resolved !== action.resolved;
          if (changed) { thread.resolved=action.resolved; thread.stateVersion++; if (action.resolved) { thread.resolvedAt=now; thread.resolvedBy=access.actor; } else { delete thread.resolvedAt; delete thread.resolvedBy; } }
        }
      } else {
        const post = thread.posts.find(p=>p.id===action.postId); if (!post) throw new DocumentError(404,'COMMENT_POST_NOT_FOUND','评论已不存在');
        if (post.author.id!==access.user.id && (action.type==='edit' || !permissions.canManage)) throw new DocumentError(403,'FORBIDDEN','只能编辑自己的评论，所有者可以管理删除');
        if (post.version!==action.expectedVersion) throw new DocumentError(409,'COMMENT_CONFLICT','这条评论已变化，请重新读取；编辑候选仍保留');
        if (action.type==='edit') { if (post.deleted) throw new DocumentError(409,'COMMENT_DELETED','评论已删除，可先恢复后编辑'); changed=post.text!==action.text; if (changed) { post.text=action.text; post.editedAt=now; } }
        else { const deleted=action.type==='delete'; changed=post.deleted!==deleted; if (changed) { post.deleted=deleted; if (deleted) post.deletedBy=access.actor; else delete post.deletedBy; } }
        if (changed) post.version++;
      }
      if (changed) { thread.version++; thread.updatedAt=now; }
    }
    if (action.type==='create' || action.type==='reply') {
      const count=(await db.query("SELECT COALESCE(sum(jsonb_array_length(record->'posts')),0)::integer AS count FROM comment_threads WHERE deck_id=$1",[deckId])).rows[0].count;
      if (count>=2000) throw new DocumentError(422,'COMMENT_POST_LIMIT','每份文稿最多 2000 条评论和回复');
    }
    if (action.type==='create') row=(await db.query('INSERT INTO comment_threads(id,deck_id,slide_id,record) VALUES($1,$2,$3,$4) RETURNING *',[thread.id,deckId,thread.slideId,thread])).rows[0];
    else if (changed) { await db.query('UPDATE comment_threads SET record=$2,updated_at=now() WHERE id=$1',[thread.id,thread]); row.record=thread; }
    await db.query('INSERT INTO comment_requests(deck_id,actor_id,idempotency_key,request_hash,thread_id) VALUES($1,$2,$3,$4,$5)',[deckId,access.user.id,input.idempotencyKey,requestHash,thread.id]);
    if (changed) await appendEvent(db,deckId,'comments.changed',access.actor,{ threadId: thread.id, slideId: thread.slideId, version: thread.version, action: action.type });
    return { thread: publicThread(row,deck,access,permissions,true), duplicate: false };
  });
}
export async function commentsForExport(deck: Deck, access: Access) {
  await assertDeck(pool,deck.id,access,'read'); const {rows}=await pool.query('SELECT record FROM comment_threads WHERE deck_id=$1 ORDER BY seq',[deck.id]);
  return rows.flatMap(({record:t}:{record:StoredThread})=>!deck.slides.some(s=>s.id===t.slideId)?[]:t.posts.filter(p=>!p.deleted).map(p=>({slideId:t.slideId,threadId:t.id,text:p.text,authorId:p.author.id,authorName:p.author.name,createdAt:p.createdAt,resolved:t.resolved,reply:p.id!==t.posts[0].id,rootText:t.posts[0].deleted?'已删除的评论':t.posts[0].text})));
}
