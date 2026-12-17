import { apiBase as base } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import type { CommentAction, CommentThread } from '../apps/api/src/comments.ts';
import { pool } from '../apps/api/src/store.ts';
type User = { cookie: string; id: string; workspaceId: string };
const users: User[] = [], deckIds: string[] = [], clients: Client[] = [];
const uid = () => 'comment_' + randomUUID().replaceAll('-', '');
async function request(user: User, path: string, data?: unknown, expected = 200) {
  const r = await fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers: { Cookie: user.cookie, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) }), body = await r.json();
  assert.equal(r.status, expected, `${path}: ${JSON.stringify(body)}`); return body;
}
async function account(name: string) { const r = await fetch(base + '/api/auth/register', { method: 'POST', headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: uid(), name, password: 'Test-' + randomUUID() }) }); assert.equal(r.status, 200); const b = await r.json(), u = { cookie: r.headers.get('set-cookie')!.split(';')[0], id: b.user.id, workspaceId: b.user.defaultWorkspaceId }; users.push(u); return u; }
let owner: User, editor: User, commenter: User, other: User, viewer: User, outsider: User;
before(async () => { owner = await account('评论所有者'); editor = await account('评论编辑者'); commenter = await account('评论作者'); other = await account('另一评论者'); viewer = await account('只读成员'); outsider = await account('外部成员'); for (const [u, role] of [[editor, 'editor'], [commenter, 'commenter'], [other, 'commenter'], [viewer, 'viewer']] as const) { const i = await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role }); await request(u, '/api/invites/accept', { token: i.token }); } });
after(async () => { for (const c of clients) await c.close().catch(() => {}); for (const t of ['events', 'proposals', 'operations']) await pool.query(`DELETE FROM ${t} WHERE deck_id=ANY($1::text[])`, [deckIds]); await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])', [deckIds]); await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])', [users.map(u => u.workspaceId)]); await pool.query('DELETE FROM users WHERE id=ANY($1::text[])', [users.map(u => u.id)]); await pool.end(); });
async function apply(deck: Deck, ops: Operation[]) { return request(owner, `/api/decks/${deck.id}/operations`, { idempotencyKey: uid(), readSet: dependenciesFor(deck, ops), ops }); }
async function fixture() { let d: Deck = await request(owner, '/api/decks', { title: '评论独立验收' }); deckIds.push(d.id); d = (await apply(d, [{ type: 'addElement', slideId: d.slides[0].id, element: makeElement({ id: 'title_' + d.id, type: 'text', text: '正文原稿' }) }, { type: 'addSlide', slideId: 'second_' + d.id, name: '第二页', elements: [] }])).deck; return d; }
async function change(user: User, deck: Deck, action: CommentAction, expected = 200, key = uid()) { return request(user, `/api/decks/${deck.id}/comments`, { idempotencyKey: key, action }, expected); }
async function create(deck: Deck, user = commenter, text = '需要补充例子', slideId = deck.slides[0].id) { return (await change(user, deck, { type: 'create', slideId, text, anchorRevision: deck.revision })).thread as CommentThread; }
async function get(deck: Deck, id: string, user = owner) { return request(user, `/api/decks/${deck.id}/comments/${id}`) as Promise<CommentThread>; }
async function exported(deck: Deck, suffix = '') { const r = await fetch(`${base}/api/decks/${deck.id}/export.pptx${suffix}`, { headers: { Cookie: owner.cookie } }); assert.equal(r.status, 200); return JSZip.loadAsync(await r.arrayBuffer()); }
test('评论者可发表/回复而不能修改正文；读者只读，其他作者不能编辑或管理删除', async () => {
  const d = await fixture(), t = await create(d), root = t.posts[0]; assert.equal(t.canResolve, true); assert.equal(t.canReply, true);
  const reply = await change(other, d, { type: 'reply', threadId: t.id, text: '另一位成员回复', expectedStateVersion: 1 }); assert.equal(reply.thread.posts.length, 2);
  for (const u of [viewer, outsider]) await change(u, d, { type: 'create', slideId: d.slides[0].id, text: '拒绝', anchorRevision: d.revision }, 403);
  assert.equal((await get(d, t.id, viewer)).canReply, false);
  for (const type of ['edit', 'delete', 'restore'] as const) await change(other, d, { type, threadId: t.id, postId: root.id, text: '越权', expectedVersion: root.version }, 403);
  await change(other, d, { type: 'resolve', threadId: t.id, resolved: true, expectedStateVersion: 1 }, 403);
  const op: Operation[] = [{ type: 'renameDeck', title: '不得修改' }]; await request(commenter, `/api/decks/${d.id}/operations`, { idempotencyKey: uid(), readSet: dependenciesFor(d, op), ops: op }, 403);
  const before = await request(owner, `/api/decks/${d.id}/versions`); await change(editor, d, { type: 'resolve', threadId: t.id, resolved: true, expectedStateVersion: 1 }); assert.deepEqual(await request(owner, `/api/decks/${d.id}`), d); assert.deepEqual(await request(owner, `/api/decks/${d.id}/versions`), before);
});
test('并发创建及不确定重试保持幂等，复用请求号携带不同正文被拒绝；回复独立追加', async () => {
  const d = await fixture(), key = uid(), action: CommentAction = { type: 'create', slideId: d.slides[0].id, text: '只创建一条', anchorRevision: d.revision };
  const [a, b] = await Promise.all([change(commenter, d, action, 200, key), change(commenter, d, action, 200, key)]); assert.equal(a.thread.id, b.thread.id); assert.ok(a.duplicate || b.duplicate);
  assert.equal((await change(commenter, d, { ...action, text: '不同内容' }, 409, key)).code, 'IDEMPOTENCY_MISMATCH');
  await Promise.all([change(commenter, d, { type: 'reply', threadId: a.thread.id, text: '并发甲', expectedStateVersion: 1 }), change(other, d, { type: 'reply', threadId: a.thread.id, text: '并发乙', expectedStateVersion: 1 })]);
  const t = await get(d, a.thread.id); assert.deepEqual(new Set(t.posts.slice(1).map(p => p.text)), new Set(['并发甲', '并发乙'])); assert.equal(t.stateVersion, 1); assert.equal((await request(owner, `/api/decks/${d.id}/comments/summary`)).total, 1);
  await request(owner, `/api/decks/${d.id}/members/${commenter.id}`, { role: 'viewer' }); await change(commenter, d, action, 403, key); await request(owner, `/api/decks/${d.id}/members/${commenter.id}`, { role: null });
});
test('同一评论并发编辑只成功一方，状态冲突不会吞掉旧回复，解决/重开需新基线', async () => {
  const d = await fixture(), t = await create(d), p = t.posts[0];
  const edit = (text: string) => fetch(`${base}/api/decks/${d.id}/comments`, { method: 'POST', headers: { Cookie: commenter.cookie, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotencyKey: uid(), action: { type: 'edit', threadId: t.id, postId: p.id, text, expectedVersion: 1 } }) });
  const rs = await Promise.all([edit('候选甲'), edit('候选乙')]); assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]); const saved = await get(d, t.id); assert.ok(['候选甲', '候选乙'].includes(saved.posts[0].text)); assert.equal(saved.posts[0].version, 2);
  await change(editor, d, { type: 'resolve', threadId: t.id, resolved: true, expectedStateVersion: 1 }); assert.equal((await change(commenter, d, { type: 'reply', threadId: t.id, text: '保留候选', expectedStateVersion: 1 }, 409)).code, 'COMMENT_STATE_CONFLICT');
  assert.equal((await change(commenter, d, { type: 'reply', threadId: t.id, text: '已解决不能回复', expectedStateVersion: 2 }, 409)).code, 'COMMENT_RESOLVED');
  await change(commenter, d, { type: 'resolve', threadId: t.id, resolved: false, expectedStateVersion: 2 }); await change(other, d, { type: 'reply', threadId: t.id, text: '新基线回复', expectedStateVersion: 3 }); assert.equal((await get(d, t.id)).posts.length, 2);
});
test('删除文字在列表/详情/事件/MCP/导出中遮蔽，所有者可恢复但不能改写他人正文', async () => {
  const d = await fixture(), secret = '删除后不可泄漏的文本-<&>', t = await create(d, commenter, secret), p = t.posts[0];
  await change(other, d, { type: 'reply', threadId: t.id, text: '保留的回复', expectedStateVersion: 1 }); await change(owner, d, { type: 'edit', threadId: t.id, postId: p.id, text: '改写他人', expectedVersion: 1 }, 403);
  await change(owner, d, { type: 'delete', threadId: t.id, postId: p.id, expectedVersion: 1 });
  for (const suffix of ['/comments', `/comments/${t.id}`, '/events']) assert.ok(!JSON.stringify(await request(viewer, `/api/decks/${d.id}${suffix}`)).includes(secret));
  const zip = await exported(d), xml = await zip.file('ppt/comments/comment1.xml')!.async('string'); assert.doesNotMatch(xml, /删除后不可泄漏/); assert.match(xml, /已删除的评论/);
  const credential = await request(owner, `/api/decks/${d.id}/agents`, { name: '评论只读验收', slideIds: null }), c = new Client({ name: 'comments-test', version: '1.0' }); await c.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${credential.token}` } } })); clients.push(c);
  for (const name of ['comments_list', 'comments_get']) { const r = await c.callTool({ name, arguments: { deckId: d.id, threadId: t.id } }); assert.equal(Boolean(r.isError), false); assert.ok(!JSON.stringify(r).includes(secret)); }
  assert.deepEqual((await c.listTools()).tools.filter(t => t.name.startsWith('comments_')).map(t => t.name).sort(), ['comments_get', 'comments_list']);
  await change(owner, d, { type: 'restore', threadId: t.id, postId: p.id, expectedVersion: 2 }); assert.equal((await get(d, t.id)).posts[0].text, secret);
});
test('评论锚定真实历史版本，删页保留讨论/阻止回复，撤销重挂稳定页面，恢复副本不混入原讨论', async () => {
  let d = await fixture(); const old = d, t = await create(d); d = (await apply(d, [{ type: 'setText', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, text: '后来修改' }])).deck;
  const later = await create({ ...d, revision: old.revision }); assert.equal(later.anchorRevision, old.revision); const version = await request(owner, `/api/decks/${d.id}/versions/${later.anchorVersionId}`); assert.equal(version.deck.slides[0].elements[0].text, '正文原稿');
  await change(commenter, d, { type: 'create', slideId: d.slides[0].id, text: '无效版本', anchorRevision: 999999 }, 422);
  const deleted = await apply(d, [{ type: 'deleteSlide', slideId: old.slides[0].id }]); d = deleted.deck; assert.equal((await get(d, t.id)).pageDeleted, true); assert.equal((await get(d, t.id)).canReply, false);
  await change(commenter, old, { type: 'create', slideId: old.slides[0].id, text: '删页后的旧候选', anchorRevision: old.revision }, 410); await change(commenter, d, { type: 'reply', threadId: t.id, text: '旧候选', expectedStateVersion: 1 }, 410);
  assert.equal((await exported(d)).file('ppt/comments/comment1.xml'), null);
  const restored = await request(owner, `/api/decks/${d.id}/undo/${deleted.operation.id}`, { idempotencyKey: uid() }); d = restored.deck; assert.equal((await get(d, t.id)).pageDeleted, false); await change(commenter, d, { type: 'reply', threadId: t.id, text: '撤销后可回复', expectedStateVersion: 1 });
  const fork = await request(owner, `/api/decks/${d.id}/versions/${t.anchorVersionId}/fork`, { idempotencyKey: uid(), title: '历史独立副本' }); deckIds.push(fork.deck.id); assert.equal((await request(owner, `/api/decks/${fork.deck.id}/comments/summary`)).total, 0);
});
test('讨论分页与摘要计数稳定，预览只含末三条回复，详情完整；历史导出保持固定正文', async () => {
  const d = await fixture(), first = await create(d), second = await create(d, other, '第二页反馈', d.slides[1].id), third = await create(d, owner, '最新反馈');
  for (let n = 0; n < 5; n++) await change(other, d, { type: 'reply', threadId: first.id, text: '回复 ' + n, expectedStateVersion: 1 });
  const page = await request(viewer, `/api/decks/${d.id}/comments?limit=2`); assert.deepEqual(page.threads.map((t: CommentThread) => t.id), [third.id, second.id]); const older = await request(viewer, `/api/decks/${d.id}/comments?before=${page.nextBefore}&limit=2`); assert.equal(older.threads[0].posts.length, 4); assert.equal(older.nextBefore, null); assert.equal((await get(d, first.id)).posts.length, 6);
  await change(owner, d, { type: 'resolve', threadId: second.id, resolved: true, expectedStateVersion: 1 }); const summary = await request(viewer, `/api/decks/${d.id}/comments/summary`); assert.equal(summary.total, 3); assert.equal(summary.open, 2); assert.deepEqual(summary.pages[d.slides[1].id], { total: 1, open: 0 });
  assert.ok((await exported(d)).file('ppt/comments/comment1.xml')); const history = await exported(d, '?versionId=' + first.anchorVersionId); assert.equal(history.file('ppt/commentAuthors.xml'), null); assert.equal((await request(owner, `/api/decks/${d.id}`)).revision, d.revision);
});
test('限定页面的 Agent 只读授权讨论，跨页面详情失败有完整工具生命周期且事件不含评论正文', async () => {
  const d = await fixture(), allowed = await create(d), hidden = await create(d, commenter, '另一页敏感反馈', d.slides[1].id), credential = await request(owner, `/api/decks/${d.id}/agents`, { name: '第一页评论读取', slideIds: [d.slides[0].id] });
  const c = new Client({ name: 'comments-scope-test', version: '1.0' }); await c.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${credential.token}` } } })); clients.push(c);
  const list = await c.callTool({ name: 'comments_list', arguments: { deckId: d.id } }); assert.ok(JSON.stringify(list).includes(allowed.id)); assert.ok(!JSON.stringify(list).includes(hidden.id));
  const denied = await c.callTool({ name: 'comments_get', arguments: { deckId: d.id, threadId: hidden.id } }); assert.equal(denied.isError, true); assert.ok(!JSON.stringify(denied).includes('敏感反馈'));
  const { events } = await request(owner, `/api/decks/${d.id}/events`), lifecycle = events.filter((e: any) => e.actor.id === credential.id && e.data.tool === 'comments_get'); assert.equal(lifecycle.filter((e: any) => e.kind === 'agent.tool.started').length, 1); assert.equal(lifecycle.filter((e: any) => e.kind === 'agent.tool.failed').length, 1); assert.ok(!JSON.stringify(events).includes('敏感反馈'));
  await request(owner, `/api/decks/${d.id}/members/${commenter.id}`, { role: 'viewer' }); await change(commenter, d, { type: 'edit', threadId: allowed.id, postId: allowed.posts[0].id, text: '降权后旧候选', expectedVersion: 1 }, 403); await request(owner, `/api/decks/${d.id}/members/${commenter.id}`, { role: null });
});
