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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import { ruleOperations } from '../apps/api/src/learning-rules.ts';
import type { LearningContext, LearningOverview } from '../apps/api/src/learning.ts';

const nonce = randomUUID().replaceAll('-', ''), database = 'suslide_learning_' + nonce;
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const root = fs.mkdtempSync(path.join(tmpdir(), 'mappt-learning-')), clients: Client[] = [], taskIds: string[] = [];
let server: ChildProcess | undefined, db: pg.Client, base: string;
type User = { id: string; cookie: string; workspaceId: string };
let alice: User, bob: User, newcomer: User;
const uid = () => randomUUID().replaceAll('-', '');
async function until(check: () => Promise<boolean>, message: string) { const end = Date.now() + 20000; while (Date.now() < end) { if (await check()) return; await new Promise(r => setTimeout(r, 60)); } throw new Error(message); }
async function request(user: User | null, route: string, body?: unknown, expected = 200, platform = false) {
  const response = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', ...(user ? { Cookie: user.cookie } : platform ? { Authorization: `Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json(); assert.equal(response.status, expected, JSON.stringify(data)); return { data, response };
}
async function account(name: string): Promise<User> { const { data, response } = await request(null, '/api/auth/register', { username: 'learn_' + uid().slice(0, 16), name, password: 'Test-' + uid() }); return { id: data.user.id, workspaceId: data.user.defaultWorkspaceId, cookie: response.headers.get('set-cookie')!.split(';')[0] }; }
async function apply(user: User, deck: Deck, ops: Operation[]) { return (await request(user, `/api/decks/${deck.id}/operations`, { idempotencyKey: 'edit_' + uid(), ops, readSet: dependenciesFor(deck, ops) })).data; }
async function fixture(user: User, title = 'Learning test'): Promise<Deck> {
  const deck = (await request(user, '/api/decks', { title })).data as Deck;
  return (await apply(user, deck, [{ type: 'addElement', slideId: deck.slides[0].id, element: makeElement({ id: 'title_' + uid(), type: 'text', text: 'Independent user content', geometry: { x: 80, y: 80, width: 500, height: 160, rotation: 0 } }) }])).deck;
}
async function agent(user: User, deck: Deck, slideIds: string[] | null = null) {
  const credential = (await request(user, `/api/decks/${deck.id}/agents`, { name: 'Learning external agent', slideIds })).data;
  const client = new Client({ name: 'learning-integration', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${credential.token}` } } })); clients.push(client); return client;
}
async function tool(client: Client, name: string, args: Record<string, unknown>, error = false) { const result = await client.callTool({ name, arguments: args }); assert.equal(Boolean(result.isError), error, JSON.stringify(result)); return JSON.parse((result.content as { type: string; text: string }[]).find(c => c.type === 'text')!.text); }
async function context(client: Client, deck: Deck, prompt = '修改标题'): Promise<LearningContext> { return tool(client, 'task_context', { deckId: deck.id, prompt }); }
async function proposal(client: Client, deck: Deck, ctx?: LearningContext, ops: Operation[] = [{ type: 'setStyle', slideId: deck.slides[0].id, objectId: deck.slides[0].elements[0].id, style: { fontSizePt: 24 } }]) { return tool(client, 'proposal_create', { deckId: deck.id, title: '修改标题', idempotencyKey: 'proposal_' + uid(), ops, readSet: dependenciesFor(deck, ops), ...(ctx ? { contextId: ctx.id } : {}) }); }
async function overview(user: User, deck: Deck): Promise<LearningOverview> { return (await request(user, `/api/decks/${deck.id}/learning`)).data; }
async function feedback(user: User, deck: Deck, proposalId: string, extra: Record<string, unknown> = {}) { return (await request(user, `/api/decks/${deck.id}/learning/feedback`, { idempotencyKey: 'feedback_' + uid(), proposalId, verdict: 'needs_work', comment: '', ...extra })).data; }

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(process.env.DATABASE_URL!); url.pathname = '/' + database; db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  const listener = net.createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening'); const port = (listener.address() as net.AddressInfo).port; await new Promise<void>(resolve => listener.close(() => resolve())); base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(path.join(root, 'auth.json'), '{}', { mode: 0o600 }); fs.writeFileSync(path.join(root, 'config.toml'), 'model="fixture-model"\n');
  const log = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url.toString(), API_PORT: String(port), SUSLIDE_CODEX_BIN: path.resolve('tests/fixtures/codex-learning.mjs'), SUSLIDE_CODEX_PROFILE_DIR: root }, stdio: ['ignore', log, log] }); fs.closeSync(log);
  await until(async () => { if (server?.exitCode !== null) throw new Error('Isolated server exited; log: ' + path.join(root, 'server.log')); try { return (await fetch(base + '/health')).ok; } catch { return false; } }, 'Isolated API failed to start');
  alice = await account('Learner A'); bob = await account('Learner B'); newcomer = await account('New user');
});
after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await stopTestServer(server);
  await db?.end();
  try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); }
  for (const id of taskIds) fs.rmSync(path.resolve('.local/codex-tasks', id), { recursive: true, force: true });
});

test('外部 MCP 获取版本化技能、关联实际上下文；应用提案本身不生成个人经验', async () => {
  const d = await fixture(alice), c = await agent(alice, d), ctx = await context(c, d);
  assert.equal((await tool(c, 'skill_list', { deckId: d.id })).skills.length, 5);
  assert.match((await tool(c, 'skill_get', { deckId: d.id, skillId: 'local-edit' })).instructions, /完成标准/);
  const p = await proposal(c, d, ctx); const applied = (await request(alice, `/api/proposals/${p.proposalId}/apply`, { idempotencyKey: 'apply_' + uid() })).data;
  assert.equal(applied.proposal.learningContextId, ctx.id);
  assert.equal((await request(alice, `/api/learning/contexts/${ctx.id}`)).data.id, ctx.id);
  await request(bob, `/api/learning/contexts/${ctx.id}`, undefined, 404);
  assert.equal((await overview(alice, d)).experiences.length, 0);
  const unlinked = await proposal(c, applied.deck);
  assert.equal((await request(alice, `/api/proposals/${unlinked.proposalId}`)).data.learningContextId, undefined, 'An external proposal without contextId must not claim it used the latest context');
  const foreign = await agent(alice, d);
  const ops: Operation[] = [{ type: 'setStyle', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, style: { bold: true } }];
  assert.equal((await tool(foreign, 'proposal_create', { deckId: d.id, title: 'Forged context', contextId: ctx.id, idempotencyKey: 'forged_' + uid(), ops, readSet: dependenciesFor(applied.deck, ops) }, true)).code, 'LEARNING_CONTEXT_SCOPE');
});
test('明确反馈进入个人库，网页任务进程真实通过 MCP 使用经验生成下一份提案', async () => {
  let d = await fixture(alice), c = await agent(alice, d), ctx = await context(c, d), p = await proposal(c, d, ctx);
  const requestBody = { idempotencyKey: 'feedback_' + uid(), proposalId: p.proposalId, verdict: 'needs_work', comment: '今后标题字号设为28，保留原始事实。' };
  const saved = (await request(alice, `/api/decks/${d.id}/learning/feedback`, requestBody)).data;
  assert.equal((await request(alice, `/api/decks/${d.id}/learning/feedback`, requestBody)).data.id, saved.id);
  await request(alice, `/api/decks/${d.id}/learning/feedback`, { ...requestBody, comment: 'Different request' }, 409);
  assert.ok((await context(c, d)).experiences.some(e => e.id === saved.experienceId));
  const task = (await request(alice, `/api/decks/${d.id}/tasks`, { idempotencyKey: 'task_' + uid(), prompt: '修改标题字号', scope: { kind: 'pages', slideIds: [d.slides[0].id] } })).data; taskIds.push(task.id);
  let done: any;
  await until(async () => { done = (await request(alice, `/api/decks/${d.id}/tasks/${task.id}`)).data; return !['queued', 'running'].includes(done.status); }, 'Learning task did not complete');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.equal(JSON.parse(done.summary).fontSizePt, 28); assert.equal(JSON.parse(done.summary).skillInjected, true);
  const next = (await request(alice, `/api/proposals/${done.proposalIds[0]}`)).data;
  assert.equal(next.ops[0].style.fontSizePt, 28); assert.equal(next.learningContextId, done.learningContextId);
  const applied = (await request(alice, `/api/proposals/${next.id}/apply`, { idempotencyKey: 'apply_' + uid() })).data; d = applied.deck;
  const changed = await apply(alice, d, [{ type: 'setStyle', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, style: { fontSizePt: 32 } }]);
  const memory = (await overview(alice, d)).experiences.find(e => e.source.operationId === changed.operation.id)!;
  assert.equal(memory.confidence, 'observed'); assert.equal(memory.scope, 'deck'); assert.match(memory.summary, /32/);
  await request(alice, `/api/decks/${d.id}/undo/${changed.operation.id}`, { idempotencyKey: 'undo_' + uid() });
  assert.ok(!(await context(c, d)).experiences.some(e => e.id === memory.id));
});
test('经验纠正、停用、删除和版本冲突影响后续检索，其他用户及无权限文稿不可读取', async () => {
  const d = await fixture(alice), c = await agent(alice, d), ctx = await context(c, d), p = await proposal(c, d, ctx);
  const saved = await feedback(alice, d, p.proposalId, { comment: '私人偏好标记 PRIVATE_LEARNING_42', scope: 'deck' });
  const memory = (await overview(alice, d)).experiences.find(e => e.id === saved.experienceId)!;
  await request(bob, `/api/decks/${d.id}/learning`, undefined, 403);
  await request(bob, `/api/learning/experiences/${memory.id}`, { expectedVersion: memory.version, summary: 'forged' }, 404);
  const updated = (await request(alice, `/api/learning/experiences/${memory.id}`, { expectedVersion: memory.version, summary: '纠正后的个人偏好', scenario: 'all' })).data;
  await request(alice, `/api/learning/experiences/${memory.id}`, { expectedVersion: memory.version, status: 'disabled' }, 409);
  assert.equal((await context(c, d)).experiences.find(e => e.id === memory.id)?.summary, '纠正后的个人偏好');
  const disabled = (await request(alice, `/api/learning/experiences/${memory.id}`, { expectedVersion: updated.version, status: 'disabled' })).data;
  assert.ok(!(await context(c, d)).experiences.some(e => e.id === memory.id));
  const restored = (await request(alice, `/api/learning/experiences/${memory.id}`, { expectedVersion: disabled.version, status: 'active' })).data;
  await request(alice, `/api/learning/experiences/${memory.id}`, { expectedVersion: restored.version, status: 'deleted' });
  assert.ok(!(await context(c, d)).experiences.some(e => e.id === memory.id));
  const b = await fixture(bob), bc = await agent(bob, b), bctx = await context(bc, b);
  assert.ok(!JSON.stringify(bctx).includes('PRIVATE_LEARNING')); assert.ok(!JSON.stringify(await overview(bob, b)).includes(alice.id));
});
test('同文稿协作者仍只有自己的经验；限定页 Agent 不读取其他页的文稿范围经验', async () => {
  let d = await fixture(alice); d = (await apply(alice, d, [{ type: 'addSlide', slideId: 'second_' + uid(), name: 'Another page' }])).deck;
  const c = await agent(alice, d), p = await proposal(c, d, await context(c, d));
  const saved = await feedback(alice, d, p.proposalId, { comment: '仅第一页的私有调整依据', scope: 'deck' });
  const scoped = await agent(alice, d, [d.slides[1].id]); assert.ok(!(await context(scoped, d)).experiences.some(e => e.id === saved.experienceId));
  const invite = (await request(alice, `/api/workspaces/${alice.workspaceId}/invites`, { role: 'editor' })).data;
  await request(bob, '/api/invites/accept', { token: invite.token });
  const bctx = await context(await agent(bob, d), d); assert.ok(!bctx.experiences.some(e => e.id === saved.experienceId));
  assert.ok(!(await overview(bob, d)).contexts.some(v => v.id === p.learningContextId));
});
test('跨用户修复经独立评测自动发布，新用户只得到抽象规则；明确负面归因触发回退', async () => {
  const samples: { user: User; deck: Deck; client: Client }[] = [];
  for (const user of [alice, bob]) {
    let d = await fixture(user, 'PRIVATE_SOURCE_' + user.id); const c = await agent(user, d), ctx = await context(c, d, '检查文字溢出');
    const ops: Operation[] = [{ type: 'setGeometry', slideId: d.slides[0].id, objectId: d.slides[0].elements[0].id, geometry: { height: 10 } }];
    const p = await proposal(c, d, ctx, ops); d = (await request(user, `/api/proposals/${p.proposalId}/apply`, { idempotencyKey: 'apply_' + uid() })).data.deck;
    const repairs = ruleOperations('text-fit', d); assert.equal(repairs.length, 1);
    d = (await apply(user, d, repairs)).deck; samples.push({ user, deck: d, client: c });
    if (user === alice) assert.equal((await overview(user, d)).publicExperiences.find(e => e.id === 'text-fit')?.status, 'candidate');
  }
  const d = await fixture(newcomer), c = await agent(newcomer, d), ctx = await context(c, d, '检查文字溢出');
  const shared = ctx.experiences.find(e => e.id === 'text-fit')!; assert.equal(shared.scope, 'public'); assert.equal(shared.version, 1);
  const publicView = (await overview(newcomer, d)).publicExperiences.find(e => e.id === 'text-fit')!;
  assert.equal(publicView.evaluation.passed, true); assert.equal(publicView.supportUsers, 2);
  for (const privateValue of ['PRIVATE_SOURCE', alice.id, bob.id, 'Independent user content']) assert.ok(!JSON.stringify(ctx).includes(privateValue));
  const p = await proposal(c, d, ctx); await feedback(newcomer, d, p.proposalId, { publicRuleId: 'text-fit' });
  await feedback(newcomer, d, p.proposalId, { publicRuleId: 'text-fit' });
  assert.equal((await overview(newcomer, d)).publicExperiences.find(e => e.id === 'text-fit')?.status, 'published', 'One user cannot count as two independent failures');
  await feedback(newcomer, d, p.proposalId, { publicRuleId: 'text-fit', verdict: 'helpful' });
  const other = samples[0], otherContext = await context(other.client, other.deck, '检查文字溢出'), otherProposal = await proposal(other.client, other.deck, otherContext);
  await feedback(other.user, other.deck, otherProposal.proposalId, { publicRuleId: 'text-fit' });
  assert.equal((await overview(newcomer, d)).publicExperiences.find(e => e.id === 'text-fit')?.status, 'published', 'A corrected positive evaluation replaces an old negative signal');
  await feedback(newcomer, d, p.proposalId, { publicRuleId: 'text-fit' });
  assert.ok(!(await context(c, d)).experiences.some(e => e.id === 'text-fit'));
  assert.equal((await overview(newcomer, d)).publicExperiences.find(e => e.id === 'text-fit')?.status, 'paused');
  await request(newcomer, '/api/learning/public/text-fit', { action: 'reevaluate', expectedVersion: null }, 403);
  await request(null, '/api/learning/public/text-fit', { action: 'reevaluate', expectedVersion: null }, 200, true);
  assert.equal((await context(c, d)).experiences.find(e => e.id === 'text-fit')?.version, 2);
});

test('v2 跨任务汇总与场景检索保留来源，当前要求和用户有效期可改变选择', async () => {
  const user = await account('v2 consolidation'), d = await fixture(user), c = await agent(user, d);
  const ids: string[] = [];
  for (const comment of ['以后标题字号用28pt', '标题字号保持28pt']) {
    const ctx = await context(c, d, '美化封面标题'), p = await proposal(c, d, ctx);
    ids.push((await feedback(user, d, p.proposalId, { comment })).experienceId);
  }
  const view = await overview(user, d), group = view.knowledge.find(g => g.members.some(m => m.id === ids[0]))!;
  assert.equal(group.members.length, 2); assert.equal(group.supportingTasks, 2);
  const chosen = await context(c, d, '美化封面标题');
  const use = chosen.experiences.find(e => e.scope === 'personal')!;
  assert.equal(use.sources?.length, 2); assert.ok(use.reasons?.includes('对象角色匹配')); assert.equal(chosen.retrieval?.version, '2.0.0');
  const override = (await request(user, `/api/decks/${d.id}/learning/preview`, { prompt: '本次标题字号用33pt', slideId: d.slides[0].id })).data;
  assert.equal(override.experiences.filter((e: any) => e.scope === 'personal').length, 0); assert.ok(override.retrieval.excluded.some((e: any) => e.reason.includes('明确要求')));
  for (const memory of view.experiences) await request(user, `/api/learning/experiences/${memory.id}`, { expectedVersion: memory.version, expiresAt: '2020-01-01T00:00:00.000Z' });
  assert.equal((await context(c, d)).experiences.filter(e => e.scope === 'personal').length, 0);
  assert.ok((await overview(user,d)).knowledge.every(g => g.status === 'expired'));
});

test('v2 具体负面归因按已使用的版本记录，复核可恢复，整体负面不连坐所有经验', async () => {
  const user = await account('v2 attributed feedback'), d = await fixture(user), c = await agent(user, d);
  const first = await proposal(c, d, await context(c,d));
  const saved = await feedback(user,d,first.proposalId,{comment:'标题字号用29pt'});
  let ctx = await context(c,d), p = await proposal(c,d,ctx);
  await feedback(user,d,p.proposalId); assert.ok((await context(c,d)).experiences.some(e=>e.id===saved.experienceId));
  for (let i=0;i<2;i++) {
    ctx = await context(c,d); p = await proposal(c,d,ctx);
    await feedback(user,d,p.proposalId,{personalExperienceId:saved.experienceId});
  }
  assert.ok(!(await context(c,d)).experiences.some(e=>e.id===saved.experienceId));
  const view = await overview(user,d); assert.equal(view.knowledge.find(g=>g.members.some(m=>m.id===saved.experienceId))?.status,'review');
  const memory = view.experiences.find(e=>e.id===saved.experienceId)!;
  await request(user,`/api/learning/experiences/${memory.id}`,{expectedVersion:memory.version,confirmed:true});
  assert.ok((await context(c,d)).experiences.some(e=>e.id===memory.id));
  await request(user,`/api/decks/${d.id}/learning/feedback`,{idempotencyKey:'forged_'+uid(),proposalId:first.proposalId,verdict:'needs_work',personalExperienceId:memory.id},422);
});

test('v2 使用成效跟踪真实同字段修正，撤销与重做更新计数，独立字段不误计', async () => {
  const user=await account('v2 effects'); let d=await fixture(user); const c=await agent(user,d), ctx=await context(c,d), p=await proposal(c,d,ctx);
  const applied=(await request(user,`/api/proposals/${p.proposalId}/apply`,{idempotencyKey:'apply_'+uid()})).data; d=applied.deck;
  let effects=(await overview(user,d)).effects; assert.equal(effects.length,1); assert.equal(effects[0].corrections,0); assert.equal(effects[0].hasPersonal,false);
  d=(await apply(user,d,[{type:'setStyle',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,style:{color:'#FF0000'}}])).deck;
  assert.equal((await overview(user,d)).effects[0].corrections,0);
  const correction=await apply(user,d,[{type:'setStyle',slideId:d.slides[0].id,objectId:d.slides[0].elements[0].id,style:{fontSizePt:33}}]); d=correction.deck;
  assert.equal((await overview(user,d)).effects[0].corrections,1);
  const undone=(await request(user,`/api/decks/${d.id}/undo/${correction.operation.id}`,{idempotencyKey:'undo_'+uid()})).data;
  assert.equal((await overview(user,d)).effects[0].corrections,0);
  await request(user,`/api/decks/${d.id}/undo/${undone.operation.id}`,{idempotencyKey:'redo_'+uid()});
  assert.equal((await overview(user,d)).effects[0].corrections,1);
  const foreign=await fixture(newcomer);
  assert.ok(!(await overview(newcomer,foreign)).effects.some(e=>e.proposalId===p.proposalId));
});
test('v2 来源文稿删除后不再列出孤立的文稿经验，用户选择跨文稿的偏好仍可复用', async () => {
  const user=await account('v2 deleted source'),source=await fixture(user),target=await fixture(user),c=await agent(user,source);
  const p=await proposal(c,source,await context(c,source)),local=await feedback(user,source,p.proposalId,{comment:'只用于来源文稿的调整',scope:'deck'});
  const q=await proposal(c,source,await context(c,source)),global=await feedback(user,source,q.proposalId,{comment:'标题字号用27pt',scope:'user'});
  for(const table of ['events','proposals','operations'])await db.query(`DELETE FROM ${table} WHERE deck_id=$1`,[source.id]);
  await db.query('DELETE FROM decks WHERE id=$1',[source.id]);
  const view=await overview(user,target);
  assert.ok(!view.experiences.some(e=>e.id===local.experienceId));assert.ok(view.experiences.some(e=>e.id===global.experienceId));
  assert.ok((await context(await agent(user,target),target)).experiences.some(e=>e.id===global.experienceId));
});

test('折叠经验计数与最近 1000 条可见记录中的启用数量一致', async () => {
  const user = await account('经验计数'), deck = await fixture(user);
  const source = { kind: 'feedback', proposalId: 'history', revision: 1, slideIds: [deck.slides[0].id], objectIds: [] };
  const template = {
    version: 1, scenario: 'all', scope: 'user', confidence: 'explicit',
    summary: '保留标题字号', source, createdAt: '2026-01-01T00:00:00Z',
  };
  // The seven oldest active items fall outside the window. The newest three
  // disabled items are visible in the full list but do not count in the badge.
  await db.query(`INSERT INTO learning_experiences(id,user_id,deck_id,dedupe_key,record)
    SELECT $1||i, $2, $3, $1||i, $4::jsonb || jsonb_build_object(
      'id',$1||i,'deckId',$3::text,'status',CASE WHEN i>1004 THEN 'disabled' ELSE 'active' END,
      'updatedAt',to_char(timestamp '2026-01-01' + i*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    FROM generate_series(1,1007) i`, ['exp_' + uid(), user.id, deck.id, template]);
  const path = `/api/decks/${deck.id}/learning`;
  const full = (await request(user, path)).data as LearningOverview;
  const summary = (await request(user, path + '?view=summary')).data;
  assert.equal(full.experiences.length, 1000);
  assert.equal(full.experiences.filter(e => e.status === 'active').length, 997);
  assert.deepEqual(summary, { activeCount: 997 });
});
