import { stopTestServer } from './stop-test-server.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import type { AutoApproveState, Proposal, ProposalFeed, ProposalSummary } from '../apps/api/src/store.ts';
import {
  isEligibleForAutoApprove,
  isProposalNeedsReview,
  isProposalPreviewStale,
  mergeProposals,
  proposalSummary,
  reconcileProposalFeed,
} from '../apps/web/src/proposalState.ts';

const uid = () => randomUUID().replaceAll('-', ''), database = 'suslide_stream_' + uid();
const root = fs.mkdtempSync(path.join(tmpdir(), 'mappt-stream-')), admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [], sockets: WebSocket[] = [], taskIds: string[] = [];
let db: pg.Client, server: ChildProcess, base: string, environment: NodeJS.ProcessEnv;
type User = { id: string; cookie: string; workspaceId: string };
let owner: User, peer: User, outsider: User;
async function until(check: () => boolean | Promise<boolean>, message: string) { const end = Date.now() + 18000; while (Date.now() < end) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); } throw Error(message); }
async function request(user: User | null, route: string, body?: unknown, status = 200) {
  const response = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json', ...(user ? { Cookie: user.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return { data, response };
}
async function account(): Promise<User> { const { data, response } = await request(null, '/api/auth/register', { username: 'stream_' + uid().slice(0, 12), name: 'Streaming test user', password: 'Test-' + uid() }); return { id: data.user.id, workspaceId: data.user.defaultWorkspaceId, cookie: response.headers.get('set-cookie')!.split(';')[0] }; }
async function start() {
  const log = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], { env: environment, stdio: ['ignore', log, log] }); fs.closeSync(log);
  await until(async () => { if (server.exitCode !== null) throw Error('Isolated stream server exited: ' + root); try { return (await fetch(base + '/health')).ok; } catch { return false; } }, 'Isolated API not ready');
}
before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`); const url = new URL(process.env.DATABASE_URL!); url.pathname = '/' + database; db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  const listener = net.createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening'); const port = (listener.address() as net.AddressInfo).port; await new Promise<void>(resolve => listener.close(() => resolve())); base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(root, 'auth.json'), '{}', { mode: 0o600 }); fs.writeFileSync(path.join(root, 'config.toml'), 'model="fixture-model"\n');
  environment = { ...process.env, DATABASE_URL: url.toString(), API_PORT: String(port), SUSLIDE_CODEX_BIN: path.resolve('tests/fixtures/codex-stream.mjs'), SUSLIDE_CODEX_PROFILE_DIR: root };
  await start(); owner = await account(); peer = await account(); outsider = await account();
  const invitation = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role: 'editor' })).data; await request(peer, '/api/invites/accept', { token: invitation.token });
});
after(async () => {
  for (const c of clients) await c.close().catch(() => {}); for (const s of sockets) s.close();
  await stopTestServer(server);
  await db?.end();
  try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); }
  for (const id of taskIds) fs.rmSync(path.resolve('.local/codex-tasks', id), { recursive: true, force: true });
});
async function edit(deck: Deck, ops: Operation[], user = owner) { return (await request(user, `/api/decks/${deck.id}/operations`, { idempotencyKey: 'edit_' + uid(), readSet: dependenciesFor(deck, ops), ops })).data; }
async function fixture() {
  const d: Deck = (await request(owner, '/api/decks', { title: 'Independent incremental draft' })).data, s = d.slides[0].id;
  return (await edit(d, [{ type: 'addElement', slideId: s, element: makeElement({ id: 'title_' + uid(), type: 'text', text: 'Original title' }) }, { type: 'addElement', slideId: s, element: makeElement({ id: 'body_' + uid(), type: 'text', text: 'Original body' }) }])).deck as Deck;
}
async function client(deck: Deck, user = owner, slideIds: string[] | null = null) {
  const a = (await request(user, `/api/decks/${deck.id}/agents`, { name: 'External streaming test', slideIds })).data;
  const c = new Client({ name: 'stream-test', version: '1.0' }); await c.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + a.token } } })); clients.push(c); return { c, credential: a };
}
async function tool(c: Client, name: string, args: Record<string, unknown>, error = false): Promise<any> { const result = await c.callTool({ name, arguments: args }); assert.equal(Boolean(result.isError), error, JSON.stringify(result)); return JSON.parse((result.content as any[]).find(v => v.type === 'text').text); }
const begin = (c: Client, d: Deck) => tool(c, 'draft_begin', { deckId: d.id, title: 'Live editing', idempotencyKey: 'begin_' + uid() });
const get = async (id: string) => (await request(owner, `/api/proposals/${id}`)).data as Proposal;
async function update(c: Client, d: Deck, id: string, ops: Operation[], key = 'step_' + uid()) { const p = await get(id); return tool(c, 'draft_update', { deckId: d.id, draftId: id, expectedVersion: p.version, idempotencyKey: key, label: '实际完成一组', ops, readSet: dependenciesFor(p.draft, ops) }); }
async function finish(c: Client, d: Deck, id: string) { return tool(c, 'draft_finish', { deckId: d.id, draftId: id, expectedVersion: (await get(id)).version, idempotencyKey: 'finish_' + uid() }); }
async function socket(user = owner) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/events/ws', { headers: { Cookie: user.cookie, Origin: 'http://localhost:5173' } }), events: any[] = [];
  sockets.push(ws); ws.on('message', data => events.push(JSON.parse(data.toString()))); await once(ws, 'open'); ws.send(JSON.stringify({ kind: 'authenticate' })); await until(() => events.some(e => e.kind === 'connected'), 'WebSocket authentication'); return { ws, events };
}
test('两组修改分别经真实 WebSocket 到达，正式稿在 finish 前后均等待应用，整批只产生一次撤销', async () => {
  const d = await fixture(), { c } = await client(d), { events } = await socket(), outside = await socket(outsider), state = await begin(c, d), id = state.draftId, s = d.slides[0];
  await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'early' }, 409);
  const first = await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'First live result' }]);
  await until(() => events.some(e => e.kind === 'proposal.progress' && e.data.version === first.version && e.data.proposalId === id), 'First group must arrive before second exists');
  const snapshot = events.find(e => e.kind === 'proposal.progress' && e.data.proposalId === id).data.proposal;
  assert.equal(snapshot.draft.slides[0].elements[0].text, 'First live result'); assert.equal(snapshot.draft.slides[0].elements[1].text, 'Original body');
  const eventId = events.find(e => e.kind === 'proposal.progress' && e.data.version === first.version && e.data.proposalId === id).id;
  // Delivery is acknowledged after the socket send, so wait for the durable history projection.
  let persisted = (await db.query('SELECT data,broadcast_at FROM events WHERE id=$1', [eventId])).rows[0];
  const deadline = Date.now() + 5000;
  while (!persisted.broadcast_at && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
    persisted = (await db.query('SELECT data,broadcast_at FROM events WHERE id=$1', [eventId])).rows[0];
  }
  assert.ok(persisted.broadcast_at);
  const { proposal: _snapshot, ...activity } = events.find(e => e.id === eventId).data;
  assert.deepEqual(persisted.data, activity);
  assert.equal((await get(id)).draft.slides[0].elements[0].text, 'First live result');
  assert.deepEqual((await request(owner, `/api/decks/${d.id}`)).data, d);
  await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[1].id, text: 'Second live result' }]);
  assert.equal((await get(id)).stream?.groups, 2); assert.equal((await finish(c, d, id)).status, 'pending');
  assert.deepEqual((await request(owner, `/api/decks/${d.id}`)).data, d);
  const applied = (await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'apply_' + uid(), expectedVersion: (await get(id)).version })).data;
  assert.equal(applied.deck.revision, d.revision + 1); assert.equal(applied.deck.slides[0].elements[1].text, 'Second live result');
  const undo = (await request(owner, `/api/decks/${d.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_' + uid() })).data.deck;
  assert.deepEqual(undo.slides[0].elements.map((e: any) => e.text), s.elements.map(e => e.text));
  assert.ok(!outside.events.some(e => e.deckId === d.id));
});
test('同一字段多次读取写入及先新增后编辑，最后正式结果与逐组草稿一致', async () => {
  const d = await fixture(), { c } = await client(d), { draftId: id } = await begin(c, d), s = d.slides[0], objectId = 'new_' + uid();
  await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'one' }, { type: 'addElement', slideId: s.id, element: makeElement({ id: objectId, type: 'text', text: 'new one' }) }]);
  const read = await tool(c, 'object_get', { deckId: d.id, draftId: id, slideId: s.id, objectId: s.elements[0].id }); assert.equal(read.object.text, 'one');
  assert.equal((await tool(c, 'object_get', { deckId: d.id, slideId: s.id, objectId: s.elements[0].id })).object.text, 'Original title');
  await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'two' }, { type: 'setText', slideId: s.id, objectId, text: 'new two' }]);
  await finish(c, d, id); const p = await get(id), final = (await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'apply_' + uid(), expectedVersion: p.version })).data.deck;
  assert.deepEqual(final, p.draft);
});
test('幂等重试不重复组，同版本并发只有一方成功，过期及无效增量不污染草稿', async () => {
  const d = await fixture(), { c } = await client(d), state = await begin(c, d), id = state.draftId, s = d.slides[0];
  const ops: Operation[] = [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'once' }];
  const args = { deckId: d.id, draftId: id, expectedVersion: state.version, idempotencyKey: 'once', label: '第一组', ops, readSet: dependenciesFor(d, ops) };
  const [a, b] = await Promise.all([tool(c, 'draft_update', args), tool(c, 'draft_update', args)]); assert.equal(a.version, b.version); assert.equal((await get(id)).stream?.groups, 1);
  assert.equal((await tool(c, 'draft_update', { ...args, label: 'changed' }, true)).code, 'IDEMPOTENCY_MISMATCH');
  assert.equal((await tool(c, 'draft_update', { ...args, idempotencyKey: 'stale' }, true)).code, 'DRAFT_VERSION_CONFLICT');
  const p = await get(id), next = { ...args, expectedVersion: p.version, readSet: dependenciesFor(p.draft, ops) };
  const results = await Promise.all(['a','b'].map(key => c.callTool({ name: 'draft_update', arguments: { ...next, idempotencyKey: key } })));
  assert.equal(results.filter(r => !r.isError).length, 1);
  const before = await get(id); await tool(c, 'draft_update', { ...next, expectedVersion: before.version, idempotencyKey: 'invalid', ops: [{ type: 'deleteElement', slideId: s.id, objectId: 'missing' }], readSet: [] }, true); assert.deepEqual(await get(id), before);
});
test('独立人工字段自动合并入实时草稿；基于新草稿读取可继续编辑，同字段变化立即冲突', async () => {
  let d = await fixture(); const { c } = await client(d), { draftId: id } = await begin(c, d), s = d.slides[0];
  await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'Agent title' }]); const before = await get(id);
  d = (await edit(d, [{ type: 'setText', slideId: s.id, objectId: s.elements[1].id, text: 'Human body' }], peer)).deck;
  let p = await get(id); assert.equal(p.status, 'building'); assert.ok(p.version! > before.version!); assert.equal(p.draft.slides[0].elements[1].text, 'Human body');
  await update(c, d, id, [{ type: 'setStyle', slideId: s.id, objectId: s.elements[1].id, style: { bold: true } }]);
  d = (await edit(d, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'Human overrides title' }], peer)).deck;
  p = await get(id); assert.equal(p.status, 'conflict');
  assert.equal((await tool(c, 'draft_finish', { deckId: d.id, draftId: id, expectedVersion: p.version, idempotencyKey: 'closed' }, true)).code, 'DRAFT_CLOSED');
  await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'no_overwrite' }, 409); assert.deepEqual((await request(owner, `/api/decks/${d.id}`)).data, d);
});
test('人工移动引起的版面警告立即同步到草稿，恢复后同步消失', async () => {
  let d = await fixture();
  const { c } = await client(d), { draftId } = await begin(c, d), slide = d.slides[0], body = slide.elements[1];
  await update(c, d, draftId, [{ type: 'setNotes', slideId: slide.id, notes: 'Agent notes' }]);
  const warningForBody = (warnings: Proposal['warnings']) => warnings.filter(w => w.objectId === body.id);
  const initial = warningForBody((await get(draftId)).warnings);
  d = (await edit(d, [{ type: 'setGeometry', slideId: slide.id, objectId: body.id, geometry: { x: -200 } }], peer)).deck;
  const rebased = await get(draftId), current = await tool(c, 'draft_get', { deckId: d.id, draftId });
  assert.equal(rebased.status, 'building'); assert.ok(warningForBody(rebased.warnings).length > initial.length);
  assert.deepEqual(current.warnings, rebased.warnings);
  d = (await edit(d, [{ type: 'setGeometry', slideId: slide.id, objectId: body.id, geometry: { x: body.geometry.x } }], peer)).deck;
  assert.deepEqual(warningForBody((await get(draftId)).warnings), initial);
});
test('用户停止阻止后续追加和 finish，保留部分草稿可显式采纳并一次撤销', async () => {
  const d = await fixture(), { c } = await client(d), { draftId: id } = await begin(c, d), s = d.slides[0];
  await update(c, d, id, [{ type: 'setText', slideId: s.id, objectId: s.elements[0].id, text: 'Partial' }]);
  await request(peer, `/api/proposals/${id}/stop`, {}, 403);
  const stopped = (await request(owner, `/api/proposals/${id}/stop`, {})).data.proposal;
  assert.equal(stopped.status, 'stopped'); assert.equal((await request(owner, `/api/proposals/${id}/stop`, {})).data.proposal.version, stopped.version);
  await tool(c, 'draft_update', { deckId: d.id, draftId: id, expectedVersion: stopped.version, idempotencyKey: 'late', label: 'late' }, true);
  const applied = (await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'partial_' + uid(), expectedVersion: stopped.version })).data;
  assert.equal(applied.deck.slides[0].elements[0].text, 'Partial'); assert.equal(applied.deck.slides[0].elements[1].text, 'Original body');
});
test('页面授权、跨 Agent 草稿、凭据撤销均受服务端约束，进度消息不能扩大权限', async () => {
  let d = await fixture(); d = (await edit(d, [{ type: 'addSlide', slideId: 'other_' + uid(), name: 'Private page' }])).deck;
  const { c, credential } = await client(d, owner, [d.slides[0].id]), other = await client(d), { draftId: id } = await begin(c, d);
  const inspect = await tool(c, 'presentation_inspect', { deckId: d.id, draftId: id }); assert.equal(inspect.slides.length, 1);
  const page = await tool(c, 'presentation_inspect', { deckId: d.id, slideId: d.slides[0].id, draftId: id });
  assert.deepEqual(page, inspect);
  assert.equal((await tool(other.c, 'slide_notes_get', { deckId: d.id, slideId: d.slides[0].id, draftId: id }, true)).code, 'DRAFT_SCOPE');
  assert.equal((await tool(other.c, 'draft_get', { deckId: d.id, draftId: id }, true)).code, 'DRAFT_SCOPE');
  const p = await get(id), ops: Operation[] = [{ type: 'setBackground', slideId: d.slides[1].id, background: '#123456' }];
  assert.equal((await tool(c, 'draft_update', { deckId: d.id, draftId: id, expectedVersion: p.version, idempotencyKey: 'outside', label: 'outside', ops, readSet: dependenciesFor(d, ops) }, true)).code, 'AGENT_SCOPE');
  await request(owner, `/api/decks/${d.id}/agents/${credential.id}/revoke`, {});
  await assert.rejects(() => c.callTool({ name: 'draft_finish', arguments: { deckId: d.id, draftId: id, expectedVersion: p.version, idempotencyKey: 'revoked' } }));
});
test('停止与结束生成竞态以最新状态为准，停止已就绪草稿后重试 finish 不会恢复自动应用', async () => {
  const d = await fixture(), { c } = await client(d), { draftId: id } = await begin(c, d);
  await update(c, d, id, [{ type: 'setText', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, text: 'Completed but not applied' }]);
  const args = { deckId: d.id, draftId: id, expectedVersion: (await get(id)).version, idempotencyKey: 'final_request' };
  const ready = await tool(c, 'draft_finish', args); assert.equal(ready.status, 'pending');
  await request(owner, `/api/proposals/${id}/stop`, {});
  assert.equal((await tool(c, 'draft_finish', args)).status, 'stopped');
  await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'late_auto_apply', expectedVersion: ready.version }, 409);
  assert.deepEqual((await request(owner, `/api/decks/${d.id}`)).data, d);
});
test('断线重新读取恢复最新草稿，旧 HTTP/事件不能覆盖已完成或已应用状态', async () => {
  const d = await fixture(), { c } = await client(d), { draftId: id } = await begin(c, d), initial = await get(id), ws = await socket(); ws.ws.close();
  await update(c, d, id, [{ type: 'setText', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, text: 'Recovered' }]);
  const fresh = (await request(owner, `/api/decks/${d.id}/proposals`)).data.proposals.find((p: Proposal) => p.id === id);
  assert.equal(fresh.draft.slides[0].elements[0].text, 'Recovered');
  await finish(c, d, id); const ready = await get(id);
  assert.equal(mergeProposals([ready], [initial, fresh])[0].status, 'pending');
  await request(owner, `/api/proposals/${id}/apply`, { idempotencyKey: 'apply_' + uid(), expectedVersion: ready.version }); const applied = await get(id);
  assert.equal(mergeProposals([applied], [ready])[0].status, 'applied');
});
async function task(d: Deck, mode: string) { const t = (await request(owner, `/api/decks/${d.id}/tasks`, { idempotencyKey: 'task_' + uid(), prompt: 'FIXTURE_MODE=' + mode, scope: { kind: 'deck' } })).data; taskIds.push(t.id); return t; }
async function partial(d: Deck) { let p: Proposal | undefined; await until(async () => { p = (await request(owner, `/api/decks/${d.id}/proposals`)).data.proposals.find((v: Proposal) => v.stream?.groups === 1); return Boolean(p); }, 'Worker did not emit first group'); return p!; }
test('真实网页 worker 在结束前产生草稿，停止后凭证关闭；未 finish 的成功任务仍保留为停止草稿', async () => {
  const d = await fixture(), t = await task(d, 'hang'), p = await partial(d); assert.equal(p.status, 'building');
  await request(owner, `/api/decks/${d.id}/tasks/${t.id}/stop`, {}); assert.equal((await get(p.id)).status, 'stopped');
  assert.deepEqual((await request(owner, `/api/decks/${d.id}`)).data, d);
  const second = await fixture(), unfinished = await task(second, 'unfinished');
  await until(async () => (await request(owner, `/api/decks/${second.id}/tasks/${unfinished.id}`)).data.status === 'completed', 'Worker did not complete');
  assert.equal((await partial(second)).status, 'stopped');
});
test('服务硬重启停止网页任务草稿，外部 Agent 的已持久化草稿可以继续', async () => {
  const d = await fixture(), t = await task(d, 'hang'), p = await partial(d), external = await fixture(), { c } = await client(external), stream = await begin(c, external);
  server.kill('SIGKILL'); await once(server, 'close'); await start();
  assert.equal((await request(owner, `/api/decks/${d.id}/tasks/${t.id}`)).data.status, 'interrupted'); assert.equal((await get(p.id)).status, 'stopped');
  const recovered = await tool(c, 'draft_get', { deckId: external.id, draftId: stream.draftId }); assert.equal(recovered.status, 'building');
  await update(c, external, stream.draftId, [{ type: 'setText', slideId: external.slides[0].id, objectId: external.slides[0].elements[0].id, text: 'After restart' }]);
  assert.equal((await finish(c, external, stream.draftId)).status, 'pending');
});

test('两框并发移向同一位置时惰性重放预览/诊断/PNG并提示新文字重叠，过期基线及复审中再变更均拒绝写入并保留审批历史', async () => {
  const baseDeck: Deck = (await request(owner, '/api/decks', { title: '两框并发移动复审验证' })).data;
  const slideId = baseDeck.slides[0].id;
  const boxA = makeElement({
    id: 'box_a_' + uid(),
    type: 'text',
    name: '甲结论框',
    text: '甲框核心结论内容需要保持清晰可读',
    geometry: { x: 100, y: 100, width: 420, height: 90, rotation: 0 },
  });
  const boxB = makeElement({
    id: 'box_b_' + uid(),
    type: 'text',
    name: '乙说明框',
    text: '乙框关键数据说明同样需要清晰展示',
    geometry: { x: 100, y: 340, width: 420, height: 90, rotation: 0 },
  });
  const seeded: Deck = (await edit(baseDeck, [
    { type: 'addElement', slideId, element: boxA },
    { type: 'addElement', slideId, element: boxB },
  ])).deck;

  const { c } = await client(seeded);
  const moveA: Operation = { type: 'setGeometry', slideId, objectId: boxA.id, geometry: { x: 520, y: 220 } };

  // 1. Create ordinary proposal, pending streaming draft, and stopped streaming draft at seeded.revision.
  const ordinary = await tool(c, 'proposal_create', {
    deckId: seeded.id,
    title: '普通提案移动甲框',
    idempotencyKey: 'ord_move_' + uid(),
    ops: [moveA],
    readSet: dependenciesFor(seeded, [moveA]),
  });
  const streamReady = await begin(c, seeded);
  await update(c, seeded, streamReady.draftId, [moveA]);
  await finish(c, seeded, streamReady.draftId);

  const streamStopped = await begin(c, seeded);
  await update(c, seeded, streamStopped.draftId, [moveA]);
  await request(owner, `/api/proposals/${streamStopped.draftId}/stop`, {});

  const pngBeforeResp = await fetch(`${base}/api/decks/${seeded.id}/slides/${slideId}/preview?proposalId=${ordinary.proposalId}`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(pngBeforeResp.status, 200);
  const pngBefore = Buffer.from(await pngBeforeResp.arrayBuffer());

  // 2. Collaborator concurrently moves Box B to the SAME coordinates (520, 220).
  const afterHuman: Deck = (await edit(seeded, [
    { type: 'setGeometry', slideId, objectId: boxB.id, geometry: { x: 520, y: 220 } },
  ], peer)).deck;
  assert.equal(afterHuman.revision, seeded.revision + 1);

  // Formal save does not eagerly rewrite historical pending/stopped snapshots in DB.
  const rawStored = (await db.query("SELECT (record->>'baseRevision')::int AS base_rev FROM proposals WHERE id=$1", [ordinary.proposalId])).rows[0];
  assert.equal(rawStored.base_rev, seeded.revision);

  // 3. Lazy replay on GET /api/proposals/:id unifies ordinary, pending stream, and stopped stream.
  for (const pid of [ordinary.proposalId, streamReady.draftId, streamStopped.draftId]) {
    const replayed = await get(pid);
    assert.equal(replayed.baseRevision, afterHuman.revision);
    assert.equal(replayed.originRevision, seeded.revision);
    assert.equal(replayed.reviewRequired, true);
    const elemA = replayed.draft.slides[0].elements.find(e => e.id === boxA.id)!;
    const elemB = replayed.draft.slides[0].elements.find(e => e.id === boxB.id)!;
    assert.deepEqual([elemA.geometry.x, elemA.geometry.y], [520, 220]);
    assert.deepEqual([elemB.geometry.x, elemB.geometry.y], [520, 220]);
    assert.ok(replayed.overlaps && replayed.overlaps.length >= 1);
    assert.deepEqual([...replayed.overlaps[0].objectIds].sort(), [boxA.id, boxB.id].sort());
    assert.match(replayed.overlaps[0].message, /文字区域可能相互遮挡/);
    assert.equal(isProposalPreviewStale({ status: replayed.status, baseRevision: seeded.revision }, afterHuman.revision), true);
    assert.equal(isProposalPreviewStale(proposalSummary(replayed), afterHuman.revision), false);
    assert.equal(isProposalNeedsReview(proposalSummary(replayed), afterHuman.revision), true);
  }

  // 4. Quality diagnosis and slide preview PNG both observe the replayed merged draft.
  const diag = (await request(owner, `/api/decks/${seeded.id}/quality/diagnose`, {
    profile: 'general',
    proposalId: ordinary.proposalId,
  })).data;
  assert.equal(diag.source.revision, afterHuman.revision + 1);
  assert.ok(diag.analysis.issues.some((i: any) => i.kind === 'text-overlap' && i.objectIds.includes(boxA.id) && i.objectIds.includes(boxB.id)));

  const pngAfterResp = await fetch(`${base}/api/decks/${seeded.id}/slides/${slideId}/preview?proposalId=${ordinary.proposalId}`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(pngAfterResp.status, 200);
  const pngAfter = Buffer.from(await pngAfterResp.arrayBuffer());
  assert.notDeepEqual(pngAfter, pngBefore);

  // 5. Stale baseline reviewedRevision is rejected inside deck lock, refreshes merged preview, preserves formal deck.
  const staleOrdinary = (await request(owner, `/api/proposals/${ordinary.proposalId}/apply`, {
    idempotencyKey: 'stale_ord_' + uid(),
    expectedVersion: 1,
    reviewedRevision: seeded.revision,
  }, 409)).data;
  assert.equal(staleOrdinary.code, 'REVIEW_REQUIRED');
  assert.equal(staleOrdinary.proposal.baseRevision, afterHuman.revision);
  assert.equal(staleOrdinary.proposal.version, 2);
  assert.ok(staleOrdinary.proposal.overlaps?.length >= 1);
  assert.deepEqual((await request(owner, `/api/decks/${seeded.id}`)).data, afterHuman);

  // Old streaming proposal cannot be applied without matching reviewedRevision after real-time review.
  const streamBeforeApply = await get(streamReady.draftId);
  const staleStream = (await request(owner, `/api/proposals/${streamReady.draftId}/apply`, {
    idempotencyKey: 'stale_stream_' + uid(),
    expectedVersion: streamBeforeApply.version,
  }, 409)).data;
  assert.equal(staleStream.code, 'REVIEW_REQUIRED');
  assert.ok(staleStream.proposal.version > streamBeforeApply.version!);
  const outdatedVersionErr = (await request(owner, `/api/proposals/${streamReady.draftId}/apply`, {
    idempotencyKey: 'outdated_ver_' + uid(),
    expectedVersion: streamBeforeApply.version,
    reviewedRevision: afterHuman.revision,
  }, 409)).data;
  assert.equal(outdatedVersionErr.code, 'DRAFT_VERSION_CONFLICT');

  // 6. Another formal edit arrives DURING re-review -> rejects again and refreshes to new revision.
  const afterSecondHuman: Deck = (await edit(afterHuman, [
    { type: 'setNotes', slideId, notes: '复审期间新增备注' },
  ], peer)).deck;
  const changedDuringReview = (await request(owner, `/api/proposals/${ordinary.proposalId}/apply`, {
    idempotencyKey: 'changed_again_' + uid(),
    expectedVersion: 2,
    reviewedRevision: afterHuman.revision,
  }, 409)).data;
  assert.equal(changedDuringReview.code, 'REVIEW_REQUIRED');
  assert.equal(changedDuringReview.proposal.baseRevision, afterSecondHuman.revision);
  assert.equal(changedDuringReview.proposal.version, 3);
  assert.deepEqual((await request(owner, `/api/decks/${seeded.id}`)).data, afterSecondHuman);

  // 7. Reviewer confirms latest baseline -> applies cleanly; subsequent formal changes keep archived approval snapshot immutable.
  const confirmed = (await request(owner, `/api/proposals/${ordinary.proposalId}/apply`, {
    idempotencyKey: 'confirm_final_' + uid(),
    expectedVersion: 3,
    reviewedRevision: afterSecondHuman.revision,
  })).data;
  assert.equal(confirmed.proposal.status, 'applied');
  assert.equal(confirmed.deck.revision, afterSecondHuman.revision + 1);
  const archivedSnapshot = confirmed.proposal.draft;

  await edit(confirmed.deck, [{ type: 'renameDeck', title: '审批后再次修改正式稿' }], owner);
  const historical = await get(ordinary.proposalId);
  assert.equal(historical.status, 'applied');
  assert.deepEqual(historical.draft, archivedSnapshot);
});

test('免审核自动合入按账号与文稿持久化服务端游标，阻止存量、更早建立与需复审草稿，兼容旧标志并隔离跨账号权限', async () => {
  let d = await fixture();
  const otherDeck = await fixture();
  const { c } = await client(d);
  const slideId = d.slides[0].id;

  // 1. Existing pending proposal and earlier-started building draft BEFORE enabling auto-approve.
  const noteOp: Operation = { type: 'setNotes', slideId, notes: '开启前的存量提案' };
  const existingPending = await tool(c, 'proposal_create', {
    deckId: d.id,
    title: '存量待审提案',
    idempotencyKey: 'pre_pending_' + uid(),
    ops: [noteOp],
    readSet: dependenciesFor(d, [noteOp]),
  });
  const earlierStream = await begin(c, d);
  await update(c, d, earlierStream.draftId, [
    { type: 'setText', slideId, objectId: d.slides[0].elements[0].id, text: '开启前已建立的流式草稿' },
  ]);

  // Outsider has no permission to inspect or toggle auto-approve.
  await request(outsider, `/api/decks/${d.id}/auto-approve`, undefined, 403);
  await request(outsider, `/api/decks/${d.id}/auto-approve`, { enabled: true }, 403);

  const initial: AutoApproveState = (await request(owner, `/api/decks/${d.id}/auto-approve`)).data;
  assert.equal(initial.configured, false);
  assert.equal(initial.enabled, false);

  // 2. Legacy localStorage "true" migration via onlyIfUnconfigured, then toggle race protection.
  const migrated: AutoApproveState = (await request(owner, `/api/decks/${d.id}/auto-approve`, {
    enabled: true,
    onlyIfUnconfigured: true,
  })).data;
  assert.equal(migrated.configured, true);
  assert.equal(migrated.enabled, true);
  assert.equal(migrated.version, 1);

  const turnedOff: AutoApproveState = (await request(owner, `/api/decks/${d.id}/auto-approve`, {
    enabled: false,
    expectedVersion: 1,
  })).data;
  assert.equal(turnedOff.enabled, false);
  assert.equal(turnedOff.version, 2);

  // Another tab carrying stale legacy localStorage="true" cannot override configured=true, enabled=false.
  const staleTabMigration: AutoApproveState = (await request(owner, `/api/decks/${d.id}/auto-approve`, {
    enabled: true,
    onlyIfUnconfigured: true,
  })).data;
  assert.equal(staleTabMigration.enabled, false);
  assert.equal(staleTabMigration.version, 2);

  // Stale expectedVersion is rejected with 409.
  await request(owner, `/api/decks/${d.id}/auto-approve`, { enabled: true, expectedVersion: 0 }, 409);

  const enabledState: AutoApproveState = (await request(owner, `/api/decks/${d.id}/auto-approve`, {
    enabled: true,
    expectedVersion: 2,
  })).data;
  assert.equal(enabledState.enabled, true);
  assert.equal(enabledState.version, 3);

  // Scoped strictly to (account, deck).
  assert.equal((await request(peer, `/api/decks/${d.id}/auto-approve`)).data.enabled, false);
  assert.equal((await request(owner, `/api/decks/${otherDeck.id}/auto-approve`)).data.enabled, false);

  // 3. Finish earlierStream AFTER enabling auto-approve -> still blocked because draft was created before cursor!
  await finish(c, d, earlierStream.draftId);
  const existingFull = await get(existingPending.proposalId);
  const earlierFull = await get(earlierStream.draftId);
  assert.equal(isEligibleForAutoApprove(proposalSummary(existingFull), enabledState, d.revision), false);
  assert.equal(isEligibleForAutoApprove(proposalSummary(earlierFull), enabledState, d.revision), false);

  const blockExisting = (await request(owner, `/api/proposals/${existingPending.proposalId}/apply`, {
    idempotencyKey: 'auto_pre_' + uid(),
    expectedVersion: existingFull.version,
    reviewedRevision: d.revision,
    autoApproved: true,
  }, 409)).data;
  assert.equal(blockExisting.code, 'AUTO_APPROVE_BLOCKED');
  assert.equal((await get(existingPending.proposalId)).status, 'pending');

  const blockEarlierStream = (await request(owner, `/api/proposals/${earlierStream.draftId}/apply`, {
    idempotencyKey: 'auto_earlier_' + uid(),
    expectedVersion: earlierFull.version,
    reviewedRevision: d.revision,
    autoApproved: true,
  }, 409)).data;
  assert.equal(blockEarlierStream.code, 'AUTO_APPROVE_BLOCKED');
  assert.equal((await get(earlierStream.draftId)).status, 'pending');

  // 4. Newly created proposal AFTER enabling auto-approve succeeds for owner, but is blocked for peer (who didn't enable).
  const postOp: Operation = { type: 'setText', slideId, objectId: d.slides[0].elements[1].id, text: '开启后新建提案' };
  const postCreated = await tool(c, 'proposal_create', {
    deckId: d.id,
    title: '开启后新提案',
    idempotencyKey: 'post_enable_' + uid(),
    ops: [postOp],
    readSet: dependenciesFor(d, [postOp]),
  });
  const postFull = await get(postCreated.proposalId);
  assert.equal(isEligibleForAutoApprove(proposalSummary(postFull), enabledState, d.revision), true);

  await request(peer, `/api/proposals/${postCreated.proposalId}/apply`, {
    idempotencyKey: 'peer_auto_' + uid(),
    expectedVersion: postFull.version,
    reviewedRevision: d.revision,
    autoApproved: true,
  }, 409);

  const autoApplied = (await request(owner, `/api/proposals/${postCreated.proposalId}/apply`, {
    idempotencyKey: 'owner_auto_' + uid(),
    expectedVersion: postFull.version,
    reviewedRevision: d.revision,
    autoApproved: true,
  })).data;
  assert.equal(autoApplied.proposal.status, 'applied');
  d = autoApplied.deck;
  assert.equal(d.slides[0].elements[1].text, '开启后新建提案');

  // 5. Proposal created after enable becomes needs-review due to concurrent formal edit -> auto-approve forbidden!
  const reReviewOp: Operation = { type: 'setNotes', slideId, notes: '开启后但正式稿又变化' };
  const reReviewProp = await tool(c, 'proposal_create', {
    deckId: d.id,
    title: '需复审不可自动采纳',
    idempotencyKey: 'post_rereview_' + uid(),
    ops: [reReviewOp],
    readSet: dependenciesFor(d, [reReviewOp]),
  });
  d = (await edit(d, [{ type: 'renameDeck', title: '并发改标题触发复审' }], peer)).deck;
  assert.equal(isEligibleForAutoApprove(proposalSummary(await get(reReviewProp.proposalId)), enabledState, d.revision), false);
  const blockedAutoReview = (await request(owner, `/api/proposals/${reReviewProp.proposalId}/apply`, {
    idempotencyKey: 'auto_rereview_' + uid(),
    expectedVersion: 1,
    autoApproved: true,
  }, 409)).data;
  assert.equal(blockedAutoReview.code, 'REVIEW_REQUIRED');
  assert.equal((await get(reReviewProp.proposalId)).status, 'pending');
});

test('独立活跃队列在超过100条待审与超过100条关闭历史下不丢失旧草稿，游标分页跨并发稳定不重漏', async () => {
  const d = await fixture();
  const slideId = d.slides[0].id;
  const actor = { id: 'codex', role: 'agent' as const, name: 'Codex' };
  const op: Operation = { type: 'setNotes', slideId, notes: 'Queue test' };
  const readSet = dependenciesFor(d, [op]);
  async function insertSeed(id: string, status: Proposal['status'], createdAt: string) {
    const seq = Number((await db.query("SELECT nextval(pg_get_serial_sequence('proposals', 'seq'))::text AS seq")).rows[0].seq);
    const record: Proposal = {
      id,
      deckId: d.id,
      title: `Queue ${id}`,
      actor,
      status,
      version: status === 'applied' || status === 'rejected' || status === 'conflict' ? 2 : 1,
      seq,
      baseRevision: d.revision,
      originRevision: d.revision,
      ops: [op],
      readSet,
      draft: d,
      details: [{ type: 'setNotes', slideId, label: '修改演讲者备注', after: 'Queue test' }],
      warnings: [],
      createdAt,
      updatedAt: createdAt,
    };
    await db.query(
      'INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record,seq,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)',
      [id, d.id, actor.id, `k_${id}`, `h_${id}`, record, seq, createdAt],
    );
  }

  const earliestIds = [`early_pending_${uid().slice(0, 6)}`, `early_building_${uid().slice(0, 6)}`, `early_stopped_${uid().slice(0, 6)}`];
  await insertSeed(earliestIds[0], 'pending', '2026-01-01T00:00:01.000000Z');
  await insertSeed(earliestIds[1], 'building', '2026-01-01T00:00:02.000000Z');
  await insertSeed(earliestIds[2], 'stopped', '2026-01-01T00:00:03.000000Z');

  // Insert 105 more pending items (total 108 active items) and 110 closed items.
  for (let i = 0; i < 105; i++) {
    const ts = new Date(Date.UTC(2026, 0, 2, 0, Math.floor(i / 60), i % 60)).toISOString();
    await insertSeed(`active_${String(i).padStart(3, '0')}_${uid().slice(0, 5)}`, 'pending', ts);
  }
  const closedIds: string[] = [];
  const closedKinds: Proposal['status'][] = ['applied', 'rejected', 'conflict'];
  for (let i = 0; i < 110; i++) {
    const sec = Math.floor(i / 3);
    const ts = new Date(Date.UTC(2026, 1, 1, 0, Math.floor(sec / 60), sec % 60, 250)).toISOString();
    const id = `hist_${String(i).padStart(3, '0')}_${uid().slice(0, 5)}`;
    await insertSeed(id, closedKinds[i % 3], ts);
    closedIds.push(id);
  }

  // Legacy endpoint stays capped at 100 items.
  assert.equal((await request(owner, `/api/decks/${d.id}/proposals?view=summary`)).data.proposals.length, 100);

  // Separated feed returns all 108 active items (including the 3 earliest) + paginated closed history.
  const firstPage: ProposalFeed<ProposalSummary> = (await request(owner, `/api/decks/${d.id}/proposals/feed?view=summary&limit=40`)).data;
  assert.equal(firstPage.active.length, 108);
  for (const earlyId of earliestIds) {
    assert.ok(firstPage.active.some(p => p.id === earlyId), `Missing early active draft ${earlyId}`);
  }

  // Insert new closed records concurrently while paginating.
  await insertSeed(`concurrent_closed_a_${uid().slice(0, 5)}`, 'applied', '2026-04-01T00:00:01.000000Z');
  await insertSeed(`concurrent_closed_b_${uid().slice(0, 5)}`, 'rejected', '2026-04-01T00:00:02.000000Z');

  const historyItems = [...firstPage.history];
  let cursor = firstPage.nextCursor;
  while (cursor) {
    const page: ProposalFeed<ProposalSummary> = (await request(
      owner,
      `/api/decks/${d.id}/proposals/feed?view=summary&includeActive=false&limit=40&cursor=${encodeURIComponent(cursor)}`,
    )).data;
    assert.equal(page.active.length, 0);
    historyItems.push(...page.history);
    cursor = page.nextCursor;
  }
  assert.equal(historyItems.length, closedIds.length);
  assert.equal(new Set(historyItems.map(p => p.id)).size, closedIds.length);
  assert.deepEqual(new Set(historyItems.map(p => p.id)), new Set(closedIds));

  const mergedUi = reconcileProposalFeed([], firstPage, null, 40);
  assert.equal(mergedUi.length, 148);
  assert.ok(earliestIds.every(id => mergedUi.some(p => p.id === id)));
});
async function summarySocket(deckId: string, revision: number, user = owner) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/events/ws', { headers: { Cookie: user.cookie, Origin: 'http://localhost:5173' } }), events: any[] = [];
  sockets.push(ws); ws.on('message', data => events.push(JSON.parse(data.toString()))); await once(ws, 'open');
  ws.send(JSON.stringify({ kind: 'authenticate', eventScope: 'active-deck', proposalView: 'summary' }));
  await until(() => events.some(e => e.kind === 'connected'), 'Summary WebSocket authentication');
  ws.send(JSON.stringify({ kind: 'presence', deckId, revision }));
  await until(() => events.some(e => e.kind === 'subscription.ready' && e.deckId === deckId), 'Summary WebSocket subscription');
  return { ws, events };
}

test('纯 setNotes/标题批量增量仅修改目标字段与版本，保留草稿顺序与警告，支持协商摘要事件及后续继续提交', async () => {
  let d = await fixture();
  const s1 = d.slides[0], s2Id = 'slide2_' + uid(), s2ObjId = 's2_obj_' + uid(), addedId = 'added_' + uid();
  d = (await edit(d, [
    { type: 'addSlide', slideId: s2Id, name: 'Second page', elements: [makeElement({ id: s2ObjId, type: 'text', text: 'Original page 2', geometry: { x: -220, y: 120, width: 400, height: 100, rotation: 0 } })] },
  ])).deck;
  const { c } = await client(d);
  const { draftId: idA } = await begin(c, d);
  const { draftId: idB } = await begin(c, d);
  const { draftId: idC } = await begin(c, d);
  await update(c, d, idA, [
    { type: 'setText', slideId: s1.id, objectId: s1.elements[0].id, text: 'Agent heading' },
    { type: 'addElement', slideId: s1.id, element: makeElement({ id: addedId, type: 'text', text: 'Inserted badge', geometry: { x: 120, y: 460, width: 360, height: 80, rotation: 0 } }) },
    { type: 'reorderElements', slideId: s1.id, objectIds: [addedId, s1.elements[1].id, s1.elements[0].id] },
  ]);
  await update(c, d, idC, [{ type: 'setText', slideId: s2Id, objectId: s2ObjId, text: 'Agent page 2' }]);

  const legacy = await socket(), summary = await summarySocket(d.id, d.revision);
  const connected = summary.events.find(e => e.kind === 'connected');
  assert.equal(connected.eventScope, 'active-deck');
  assert.equal(connected.proposalView, 'summary');

  const beforeA = await get(idA), beforeB = await get(idB), beforeC = await get(idC);
  assert.ok(beforeA.warnings.length > 0);
  const initialBaseRevision = (await db.query("SELECT (base->>'revision')::int AS rev FROM proposal_streams WHERE proposal_id=$1", [idA])).rows[0].rev;

  d = (await edit(d, [{ type: 'setNotes', slideId: s1.id, notes: 'Speaker intro notes' }], peer)).deck;
  const afterA = await get(idA), afterB = await get(idB), afterC = await get(idC);

  const expectedA = structuredClone(beforeA);
  expectedA.version = beforeA.version! + 1;
  expectedA.updatedAt = afterA.updatedAt;
  expectedA.baseRevision = d.revision;
  expectedA.stream!.baseRevision = d.revision;
  expectedA.draft.revision = d.revision + 1;
  expectedA.draft.slides[0].notes = 'Speaker intro notes';
  expectedA.draft.slides[0].version = beforeA.draft.slides[0].version + 1;
  expectedA.draft.slides[0].fieldVersions.notes = d.slides[0].fieldVersions.notes;
  assert.ok(afterA.updatedAt >= beforeA.updatedAt);
  assert.deepEqual(afterA, expectedA);

  const expectedB = structuredClone(beforeB);
  expectedB.version = beforeB.version! + 1;
  expectedB.updatedAt = afterB.updatedAt;
  expectedB.baseRevision = d.revision;
  expectedB.originRevision = d.revision;
  expectedB.stream!.baseRevision = d.revision;
  expectedB.draft = d;
  assert.deepEqual(afterB, expectedB);

  const expectedC = structuredClone(beforeC);
  expectedC.version = beforeC.version! + 1;
  expectedC.updatedAt = afterC.updatedAt;
  expectedC.baseRevision = d.revision;
  expectedC.stream!.baseRevision = d.revision;
  expectedC.draft.revision = d.revision + 1;
  expectedC.draft.slides[0].notes = 'Speaker intro notes';
  expectedC.draft.slides[0].version = beforeC.draft.slides[0].version + 1;
  expectedC.draft.slides[0].fieldVersions.notes = d.slides[0].fieldVersions.notes;
  assert.deepEqual(afterC, expectedC);

  const persistedBaseRevision = (await db.query("SELECT (base->>'revision')::int AS rev FROM proposal_streams WHERE proposal_id=$1", [idA])).rows[0].rev;
  assert.equal(persistedBaseRevision, initialBaseRevision);

  await until(() => summary.events.some(e => e.kind === 'proposal.rebased' && e.data.proposalId === idA && e.data.version === afterA.version), 'Summary rebased event');
  await until(() => legacy.events.some(e => e.kind === 'proposal.rebased' && e.data.proposalId === idA && e.data.version === afterA.version), 'Legacy rebased event');

  const summaryEvent = summary.events.find(e => e.kind === 'proposal.rebased' && e.data.proposalId === idA && e.data.version === afterA.version);
  assert.equal('draft' in summaryEvent.data.proposal, false);
  assert.equal('ops' in summaryEvent.data.proposal, false);
  assert.equal('warnings' in summaryEvent.data.proposal, false);
  assert.equal('readSet' in summaryEvent.data.proposal, false);
  assert.equal(summaryEvent.data.proposal.operationCount, afterA.ops.length);
  assert.equal(summaryEvent.data.proposal.warningCount, afterA.warnings.length);
  assert.equal(summaryEvent.data.proposal.stream.baseRevision, d.revision);
  assert.equal(summaryEvent.data.rebase.field, 'notes');
  assert.equal(summaryEvent.data.rebase.value, 'Speaker intro notes');

  const legacyEvent = legacy.events.find(e => e.kind === 'proposal.rebased' && e.data.proposalId === idA && e.data.version === afterA.version);
  assert.equal('rebase' in legacyEvent.data, false);
  assert.deepEqual(legacyEvent.data.proposal, afterA);

  await until(async () => Boolean((await db.query('SELECT broadcast_at FROM events WHERE id=$1', [legacyEvent.id])).rows[0]?.broadcast_at), 'Rebase event broadcast_at');
  const storedEvent = (await db.query('SELECT data FROM events WHERE id=$1', [legacyEvent.id])).rows[0].data;
  const { proposal: _legacyProposal, ...expectedActivity } = legacyEvent.data;
  assert.deepEqual(storedEvent, expectedActivity);

  d = (await edit(d, [{ type: 'setNotes', slideId: s1.id, notes: '' }], peer)).deck;
  d = (await edit(d, [{ type: 'renameSlide', slideId: s1.id, name: 'Cover renamed' }], peer)).deck;
  d = (await edit(d, [{ type: 'renameDeck', title: 'Deck renamed' }], peer)).deck;

  await update(c, d, idA, [{ type: 'setStyle', slideId: s1.id, objectId: addedId, style: { bold: true } }]);
  assert.equal((await finish(c, d, idA)).status, 'pending');
  const readyA = await get(idA);
  assert.equal(readyA.draft.slides[0].notes, '');
  assert.equal(readyA.draft.slides[0].name, 'Cover renamed');
  assert.equal(readyA.draft.title, 'Deck renamed');

  const applied = (await request(owner, `/api/proposals/${idA}/apply`, { idempotencyKey: 'apply_' + uid(), expectedVersion: readyA.version })).data;
  assert.deepEqual(applied.deck, readyA.draft);
  assert.equal((await get(idB)).status, 'building');
  assert.deepEqual((await get(idB)).draft, applied.deck);

  const undone = (await request(owner, `/api/decks/${d.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_' + uid() })).data.deck as Deck;
  assert.equal(undone.slides[0].notes, '');
  assert.equal(undone.slides[0].name, 'Cover renamed');
  assert.equal(undone.title, 'Deck renamed');
  assert.deepEqual(undone.slides[0].elements.map(e => e.id), s1.elements.map(e => e.id));
});

test('草稿已编辑或读取 notes/all、结构变化或目标删除时回退完整重放并准确冲突', async () => {
  let d = await fixture();
  const s1 = d.slides[0], s2Id = 'slide2_' + uid(), coverId = 'cover_' + uid();
  d = (await edit(d, [{ type: 'addSlide', slideId: s2Id, name: 'Deletable page', elements: [makeElement({ id: 'p2_el_' + uid(), type: 'text', text: 'Page 2' })] }])).deck;
  const agent1 = await client(d), agent2 = await client(d);

  const { draftId: editNotesId } = await begin(agent1.c, d);
  await update(agent1.c, d, editNotesId, [{ type: 'setNotes', slideId: s1.id, notes: 'Agent speaker script' }]);

  const { draftId: readNotesId } = await begin(agent1.c, d);
  const pReadNotes = await get(readNotesId);
  const readNotesOps: Operation[] = [{ type: 'setText', slideId: s1.id, objectId: s1.elements[0].id, text: 'Derived from notes' }];
  await tool(agent1.c, 'draft_update', {
    deckId: d.id, draftId: readNotesId, expectedVersion: pReadNotes.version, idempotencyKey: 'read_notes_' + uid(), label: '读取讲稿后编辑',
    ops: readNotesOps,
    readSet: [...dependenciesFor(pReadNotes.draft, readNotesOps), { targetId: s1.id, field: 'notes', version: pReadNotes.draft.slides[0].fieldVersions.notes ?? 1 }],
  });

  const { draftId: readAllId } = await begin(agent1.c, d);
  const pReadAll = await get(readAllId);
  const readAllOps: Operation[] = [{ type: 'setBackground', slideId: s2Id, background: '#EFEFEF' }];
  await tool(agent1.c, 'draft_update', {
    deckId: d.id, draftId: readAllId, expectedVersion: pReadAll.version, idempotencyKey: 'read_all_' + uid(), label: '读取整页基准',
    ops: readAllOps,
    readSet: [...dependenciesFor(pReadAll.draft, readAllOps), { targetId: s1.id, field: 'all', version: pReadAll.draft.slides[0].version }],
  });

  const { draftId: structuralId } = await begin(agent2.c, d);
  await update(agent2.c, d, structuralId, [{ type: 'addSlide', slideId: coverId, name: 'Inserted cover', index: 0 }]);

  const { draftId: page2DraftId } = await begin(agent2.c, d);
  await update(agent2.c, d, page2DraftId, [{ type: 'setNotes', slideId: s2Id, notes: 'Page 2 agent notes' }]);

  d = (await edit(d, [{ type: 'setNotes', slideId: s1.id, notes: 'Human overrides notes' }], peer)).deck;

  assert.equal((await get(editNotesId)).status, 'conflict');
  assert.equal((await get(readNotesId)).status, 'conflict');
  assert.equal((await get(readAllId)).status, 'conflict');

  const rebasedStructural = await get(structuralId);
  assert.equal(rebasedStructural.status, 'building');
  assert.equal(rebasedStructural.draft.slides[0].id, coverId);
  assert.equal(rebasedStructural.draft.slides[1].id, s1.id);
  assert.equal(rebasedStructural.draft.slides[1].notes, 'Human overrides notes');

  assert.equal((await get(page2DraftId)).status, 'building');
  assert.equal((await get(page2DraftId)).draft.slides[0].notes, 'Human overrides notes');
  assert.equal((await get(page2DraftId)).draft.slides[1].notes, 'Page 2 agent notes');

  d = (await edit(d, [{ type: 'setText', slideId: s1.id, objectId: s1.elements[1].id, text: 'Human body edit triggers full replay' }], peer)).deck;
  assert.equal((await get(structuralId)).draft.slides[1].elements[1].text, 'Human body edit triggers full replay');
  assert.equal((await get(page2DraftId)).draft.slides[0].elements[1].text, 'Human body edit triggers full replay');

  d = (await edit(d, [{ type: 'deleteSlide', slideId: s2Id }], peer)).deck;
  assert.equal((await get(page2DraftId)).status, 'conflict');
  assert.equal((await get(structuralId)).status, 'conflict');
});
