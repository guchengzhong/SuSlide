import { stopTestServer } from './stop-test-server.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  applyBatch,
  compileNativeIllustration,
  createChart,
  defaultStyle,
  dependenciesFor,
  DocumentError,
  makeElement,
  type Deck,
  type Dependency,
  type Operation,
} from '@suslide/document';
import { exportPptx } from '@suslide/pptx';
import { pptxMime } from '../packages/pptx/src/fileFormat.ts';
import { taskTools } from '../apps/api/src/codex.ts';
import type { Access } from '../apps/api/src/auth.ts';
import type { Proposal } from '../apps/api/src/store.ts';
import { assertSemanticOpsAuthorized, buildApprovedProposalSemanticBatch } from '../apps/api/src/semantics.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_sem07_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mappt-sem07-'));
const fixtureBin = path.join(root, 'codex-sem07-fixture.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let wsUrl: string;
let owner: User;
let editor: User;
let viewer: User;

function writeNoopFixtureBinary() {
  const script = `#!/usr/bin/env node
if (process.argv.includes('--help')) {
  process.stdout.write('--ignore-user-config --ignore-rules --ephemeral --strict-config\\n');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } }) + '\\n' + JSON.stringify({ type: 'turn.completed' }) + '\\n');
`;
  fs.writeFileSync(fixtureBin, script, { mode: 0o755 });
}

async function freePort(): Promise<number> {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => srv.close(() => resolve()));
  return port;
}

async function until(check: () => Promise<boolean>, message: string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error(message);
}

async function request(user: User | null, route: string, body?: unknown, expectedStatus = 200) {
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(user ? { Cookie: user.cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, `${route} -> ${JSON.stringify(data)}`);
  return { data, response };
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 'sem_' + uid().slice(0, 14),
    name,
    password: 'Test-' + uid(),
  });
  return {
    id: data.user.id,
    workspaceId: data.user.defaultWorkspaceId,
    cookie: response.headers.get('set-cookie')!.split(';')[0],
  };
}

async function mcpClient(
  deckId: string,
  user = owner,
  slideIds: string[] | null = null,
  objectIds: string[] | null = null,
) {
  const cred = (await request(user, `/api/decks/${deckId}/agents`, { name: 'v0.7 语义测试 Agent', slideIds })).data as {
    id: string;
    token: string;
  };
  if (objectIds) {
    await db.query('UPDATE agent_credentials SET object_ids=$2::jsonb WHERE id=$1', [
      cred.id,
      JSON.stringify(objectIds),
    ]);
  }
  const c = new Client({ name: 'sem-v07-test', version: '1.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + cred.token } },
    }),
  );
  clients.push(c);
  return { client: c, credential: cred };
}

async function callMcpText(c: Client, name: string, args: Record<string, unknown>, expectError = false): Promise<any> {
  const res = await c.callTool({ name, arguments: args });
  assert.equal(Boolean(res.isError), expectError, `${name}: ${JSON.stringify(res)}`);
  const content = res.content as { type: string; text?: string }[];
  return JSON.parse(content.find(item => item.type === 'text')!.text!);
}

async function editFormalDeck(deck: Deck, ops: Operation[], user = owner) {
  const res = (
    await request(user, `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'fop_' + uid(),
      readSet: dependenciesFor(deck, ops),
      ops,
    })
  ).data;
  return { deck: res.deck as Deck, operationId: res.operation.id as string };
}

before(async () => {
  writeNoopFixtureBinary();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.pathname = '/' + database;
  db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/api/events/ws`;
  fs.writeFileSync(path.join(root, 'auth.json'), '{"access_token":"fixture"}', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'config.toml'), 'model = "gpt-5.4-fixture"\n', { mode: 0o600 });

  const logFd = fs.openSync(path.join(root, 'api.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      API_PORT: String(port),
      SUSLIDE_CODEX_BIN: fixtureBin,
      SUSLIDE_CODEX_PROFILE_DIR: root,
    },
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);

  await until(async () => {
    if (server?.exitCode !== null) {
      throw new Error('v0.7 API exited early: ' + fs.readFileSync(path.join(root, 'api.log'), 'utf8'));
    }
    try {
      const r = await fetch(base + '/health');
      return r.ok;
    } catch {
      return false;
    }
  }, 'v0.7 API server did not become ready');

  owner = await registerUser('语义所有者');
  editor = await registerUser('语义编辑者');
  viewer = await registerUser('语义只读者');
  for (const [u, role] of [
    [editor, 'editor'],
    [viewer, 'viewer'],
  ] as const) {
    const inv = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role })).data;
    await request(u, '/api/invites/accept', { token: inv.token });
  }
});

after(async () => {
  await Promise.all(clients.map(c => c.close().catch(() => {})));
  await stopTestServer(server, 8000);
  await db?.end();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  } finally {
    await admin.end();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('1. Web HTTP GET/POST /api/decks/:id/semantics: 推断、确认保留角色与连接关系、WS 刷新、幂等、多用户并发、撤销与 PPTX 导入推断', async () => {
  let deck = (
    await request(owner, '/api/decks', {
      title: '算力架构语义协同文稿',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 's2_metrics';

  const heading = makeElement({
    id: 'el_hdr',
    type: 'text',
    name: '标题',
    text: '多级缓存一致性与实验评估',
    geometry: { x: 80, y: 48, width: 960, height: 60, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 30, bold: true },
  });
  const cacheIll = compileNativeIllustration(
    {
      id: 'diagram-cache-hierarchy',
      x: 80,
      y: 160,
      width: 820,
      height: 380,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
    { idPrefix: 'ill_cache' },
  );
  let cSeq = 0;
  const chart = createChart('el_s2_chart', 'line', () => `ser_${++cSeq}`);
  chart.chart!.options.title = 'L1 缓存命中率曲线';

  deck = (
    await editFormalDeck(deck, [
      { type: 'addElement', slideId: s1Id, element: heading },
      ...cacheIll.elements.map((element): Operation => ({ type: 'addElement', slideId: s1Id, element })),
      ...cacheIll.groups.map(
        (g): Operation => ({
          type: 'groupElements',
          slideId: s1Id,
          groupId: g.id,
          name: g.name,
          objectIds: g.objectIds,
        }),
      ),
      { type: 'addSlide', slideId: s2Id, name: '命中率实测页', elements: [chart] },
    ])
  ).deck;
  const revBeforeGet = deck.revision;

  // Read-only GET infers native diagram + header + chart without mutating formal deck
  const semView = (await request(viewer, `/api/decks/${deck.id}/semantics`)).data;
  assert.equal(semView.revision, revBeforeGet);
  assert.equal(semView.slides.length, 2);
  const inferredDiagram = semView.slides[0].blocks.find((b: any) => b.kind === 'diagram');
  assert.ok(inferredDiagram);
  assert.equal(inferredDiagram.source, 'native');
  assert.ok(inferredDiagram.roles?.length >= 4);
  assert.ok(inferredDiagram.relations?.length >= 3);

  // Query filter ?slideId & ?q
  const qHits = (await request(viewer, `/api/decks/${deck.id}/semantics?q=${encodeURIComponent('命中率')}`)).data;
  assert.equal(qHits.slides.length, 1);
  assert.equal(qHits.slides[0].slideId, s2Id);
  assert.equal(qHits.slides[0].blocks[0].kind, 'chart');

  const deckAfterGet = (await request(viewer, `/api/decks/${deck.id}`)).data as Deck;
  assert.equal(deckAfterGet.revision, revBeforeGet, 'GET /semantics must never mutate formal deck');

  // Viewer and Agent token are forbidden from POST /api/decks/:id/semantics
  await request(
    viewer,
    `/api/decks/${deck.id}/semantics`,
    {
      slideId: s1Id,
      blockId: inferredDiagram.id,
      objectIds: inferredDiagram.objectIds,
      title: '越权写语义',
      intent: '不应成功',
      kind: 'diagram',
      expectedRevision: revBeforeGet,
      idempotencyKey: 'viewer_denied_' + uid(),
    },
    403,
  );
  const { credential: agentCred } = await mcpClient(deck.id, owner);
  const agentHttpPost = await fetch(`${base}/api/decks/${deck.id}/semantics`, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + agentCred.token,
    },
    body: JSON.stringify({
      slideId: s1Id,
      blockId: inferredDiagram.id,
      objectIds: inferredDiagram.objectIds,
      title: 'Agent 绕过草稿直写',
      intent: '不应成功',
      kind: 'diagram',
      expectedRevision: revBeforeGet,
      idempotencyKey: 'agent_denied_' + uid(),
    }),
  });
  assert.equal(agentHttpPost.status, 403);

  // Open real WebSocket to verify existing WS `operation.committed` refresh on POST /api/decks/:id/semantics
  const ws = new WebSocket(wsUrl, {
    headers: { Origin: 'http://localhost:5173', Cookie: viewer.cookie },
  });
  const wsMessages: any[] = [];
  ws.on('message', raw => {
    try {
      wsMessages.push(JSON.parse(raw.toString()));
    } catch {}
  });
  await once(ws, 'open');
  ws.send(JSON.stringify({ eventScope: 'active-deck', proposalView: 'summary' }));
  ws.send(JSON.stringify({ kind: 'presence', deckId: deck.id, revision: revBeforeGet }));
  await until(
    async () => wsMessages.some(m => m.kind === 'subscription.ready' || m.kind === 'presence.changed'),
    'WS did not subscribe',
  );

  // Human owner confirms/corrects inferred diagram block WITHOUT resending roles/relations -> roles & relations preserved!
  const confirmKey = 'confirm_diag_' + uid();
  const postRes = (
    await request(owner, `/api/decks/${deck.id}/semantics`, {
      slideId: s1Id,
      blockId: inferredDiagram.id,
      objectIds: inferredDiagram.objectIds,
      title: '四级存储局部性金字塔',
      intent: '阐明寄存器/L1 至 SSD 的延迟与容量权衡层次',
      kind: 'diagram',
      expectedRevision: revBeforeGet,
      idempotencyKey: confirmKey,
    })
  ).data;
  assert.equal(postRes.revision, revBeforeGet + 1);
  assert.equal(postRes.block.id, inferredDiagram.id);
  assert.equal(postRes.block.source, 'human');
  assert.equal(postRes.block.status, 'valid');
  assert.equal(postRes.block.roles?.length, inferredDiagram.roles.length, 'Existing roles must be preserved');
  assert.equal(postRes.block.relations?.length, inferredDiagram.relations.length, 'Existing relations must be preserved');

  await until(
    async () => wsMessages.some(m => m.kind === 'operation.committed' && m.data?.revision === postRes.revision),
    'WS must broadcast operation.committed for human semantic confirmation',
  );
  ws.close();

  // Exact retry is idempotent; same key with changed title fails 409 IDEMPOTENCY_MISMATCH
  const retryRes = (
    await request(owner, `/api/decks/${deck.id}/semantics`, {
      slideId: s1Id,
      blockId: inferredDiagram.id,
      objectIds: inferredDiagram.objectIds,
      title: '四级存储局部性金字塔',
      intent: '阐明寄存器/L1 至 SSD 的延迟与容量权衡层次',
      kind: 'diagram',
      expectedRevision: revBeforeGet,
      idempotencyKey: confirmKey,
    })
  ).data;
  assert.equal(retryRes.duplicate, true);
  assert.equal(retryRes.revision, postRes.revision);

  const mismatchRes = await request(
    owner,
    `/api/decks/${deck.id}/semantics`,
    {
      slideId: s1Id,
      blockId: inferredDiagram.id,
      objectIds: inferredDiagram.objectIds,
      title: '篡改同幂等键标题',
      intent: '阐明寄存器/L1 至 SSD 的延迟与容量权衡层次',
      kind: 'diagram',
      expectedRevision: revBeforeGet,
      idempotencyKey: confirmKey,
    },
    409,
  );
  assert.equal(mismatchRes.data.code, 'IDEMPOTENCY_MISMATCH');

  // Multi-user concurrency: editor submitting stale expectedRevision is rejected (409 VERSION_CONFLICT);
  // editor submitting latest revision on sibling header block succeeds without overwriting owner's diagram block!
  const staleRes = await request(
    editor,
    `/api/decks/${deck.id}/semantics`,
    {
      slideId: s1Id,
      blockId: 'sem_inf_el_hdr',
      objectIds: ['el_hdr'],
      title: '缓存评估总标题',
      intent: '统领本页缓存实验主题',
      kind: 'header',
      expectedRevision: revBeforeGet,
      idempotencyKey: 'stale_editor_' + uid(),
    },
    409,
  );
  assert.equal(staleRes.data.code, 'VERSION_CONFLICT');

  const editorRes = (
    await request(editor, `/api/decks/${deck.id}/semantics`, {
      slideId: s1Id,
      blockId: 'sem_inf_el_hdr',
      objectIds: ['el_hdr'],
      title: '缓存评估总标题',
      intent: '统领本页缓存实验主题',
      kind: 'header',
      expectedRevision: postRes.revision,
      idempotencyKey: 'fresh_editor_' + uid(),
    })
  ).data;
  assert.equal(editorRes.revision, postRes.revision + 1);
  const s1BlocksAfterBoth = editorRes.slides.find((s: any) => s.slideId === s1Id).blocks;
  assert.ok(s1BlocksAfterBoth.some((b: any) => b.id === inferredDiagram.id && b.title === '四级存储局部性金字塔'));
  assert.ok(s1BlocksAfterBoth.some((b: any) => b.id === 'sem_inf_el_hdr' && b.title === '缓存评估总标题'));

  // Native text edit marks sem_inf_el_hdr stale; single Undo restores 'valid'!
  const latestDeck = (await request(owner, `/api/decks/${deck.id}`)).data as Deck;
  const textMutation = await editFormalDeck(
    latestDeck,
    [{ type: 'setText', slideId: s1Id, objectId: 'el_hdr', text: '更新后的异构内存层次标题' }],
    editor,
  );
  const afterTextSem = (await request(viewer, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  assert.equal(
    afterTextSem.slides[0].blocks.find((b: any) => b.id === 'sem_inf_el_hdr').status,
    'stale',
  );
  assert.equal(
    afterTextSem.slides[0].blocks.find((b: any) => b.id === inferredDiagram.id).status,
    'valid',
  );

  await request(editor, `/api/decks/${deck.id}/undo/${textMutation.operationId}`, {
    idempotencyKey: 'undo_txt_' + uid(),
  });
  const afterUndoSem = (await request(viewer, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  assert.equal(
    afterUndoSem.slides[0].blocks.find((b: any) => b.id === 'sem_inf_el_hdr').status,
    'valid',
  );

  // Real PPTX binary import -> read-only GET /semantics infers imported slides cleanly
  const currentForExport = (await request(owner, `/api/decks/${deck.id}`)).data as Deck;
  const pptxBytes = await exportPptx(currentForExport, new Map());
  const impResp = await fetch(`${base}/api/imports/pptx`, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      Cookie: owner.cookie,
      'Content-Type': pptxMime,
      'X-Mappt-Workspace': owner.workspaceId,
      'Idempotency-Key': 'imp_sem_' + uid(),
      'X-Mappt-Filename': encodeURIComponent('缓存架构导入测试.pptx'),
    },
    body: new Uint8Array(pptxBytes),
  });
  assert.equal(impResp.status, 200);
  const importedDeck = (await impResp.json()).deck as Deck;
  const importedSem = (await request(viewer, `/api/decks/${importedDeck.id}/semantics`)).data;
  assert.equal(importedSem.slides.length, 2);
  assert.ok(importedSem.slides[0].blocks.length >= 2);
});

test('2. Agent 四个语义 MCP 工具、草稿审批落稿（过滤未采纳候选与过时块）、选区/单页权限隔离及并发冲突保护', async () => {
  for (const toolName of ['semantic_inspect', 'semantic_search', 'semantic_block_get', 'semantic_update']) {
    assert.ok(taskTools.includes(toolName), `codex.ts taskTools missing ${toolName}`);
  }

  let deck = (
    await request(owner, '/api/decks', {
      title: 'v0.7 Agent 语义与权限测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2SecretId = 's2_secret_page';

  const pubTitle = makeElement({
    id: 'obj_pub_title',
    type: 'text',
    name: '公开标题',
    text: '公开模块：编译器优化路径',
    geometry: { x: 80, y: 54, width: 900, height: 60, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 30, bold: true },
  });
  const s1SiblingSecret = makeElement({
    id: 'obj_s1_sibling_secret',
    type: 'text',
    name: '未选中敏感框',
    text: '同页未选中机密代号：FALCON-7749',
    geometry: { x: 80, y: 240, width: 800, height: 60, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 20 },
  });
  const s2SecretEl = makeElement({
    id: 'obj_s2_secret',
    type: 'text',
    name: '二页机密',
    text: '第二页绝密预算：9650 万',
    geometry: { x: 80, y: 120, width: 800, height: 60, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 26, bold: true },
  });
  deck = (
    await editFormalDeck(deck, [
      { type: 'addElement', slideId: s1Id, element: pubTitle },
      { type: 'addElement', slideId: s1Id, element: s1SiblingSecret },
      { type: 'addSlide', slideId: s2SecretId, name: '机密财务页', elements: [s2SecretEl] },
    ])
  ).deck;

  // A. Object-scoped Agent (`slideIds: [s1Id], objectIds: ['obj_pub_title']`)
  const { client: objClient } = await mcpClient(deck.id, owner, [s1Id], ['obj_pub_title']);
  const listed = (await objClient.listTools()).tools.map(t => t.name);
  for (const t of ['semantic_inspect', 'semantic_search', 'semantic_block_get', 'semantic_update']) {
    assert.ok(listed.includes(t));
  }

  const objInspect = await callMcpText(objClient, 'semantic_inspect', { deckId: deck.id });
  const objInspectStr = JSON.stringify(objInspect);
  assert.ok(objInspectStr.includes('编译器优化路径'));
  assert.ok(!objInspectStr.includes('FALCON-7749'), 'Object-scoped Agent must not see sibling unselected text');
  assert.ok(!objInspectStr.includes('9650'), 'Object-scoped Agent must not see unauthorized slide text');
  assert.ok(!objInspectStr.includes('机密财务页'));
  assert.equal(objInspect.objects?.length, 1);
  assert.equal(objInspect.objects[0].id, 'obj_pub_title');
  assert.equal(objInspect.objects[0].slideId, s1Id);
  assert.equal(objInspect.objects[0].text, '公开模块：编译器优化路径');
  assert.deepEqual(
    Object.keys(objInspect.objects[0]).sort(),
    ['fieldVersions', 'geometry', 'id', 'locked', 'name', 'slideId', 'text', 'type'],
  );
  assert.deepEqual(objInspect.groupDependency, { targetId: s1Id, field: 'groups', version: 1 });
  assert.deepEqual(objInspect.slides[0].groupsDependency, { targetId: s1Id, field: 'groups', version: 1 });
  assert.ok(typeof objInspect.readSetHint === 'string' && objInspect.readSetHint.includes('"groups"'));

  const secretSearch = await callMcpText(objClient, 'semantic_search', {
    deckId: deck.id,
    query: 'FALCON-7749',
  });
  assert.equal(secretSearch.total, 0);

  // Object-scoped Agent cannot inspect sibling objectId or other slideId
  const outOfScopeObjErr = await callMcpText(
    objClient,
    'semantic_inspect',
    { deckId: deck.id, slideId: s1Id, objectIds: ['obj_s1_sibling_secret'] },
    true,
  );
  assert.equal(outOfScopeObjErr.code, 'AGENT_OBJECT_SCOPE');

  const outOfScopeSlideErr = await callMcpText(
    objClient,
    'semantic_inspect',
    { deckId: deck.id, slideId: s2SecretId },
    true,
  );
  assert.equal(outOfScopeSlideErr.code, 'AGENT_SCOPE');

  // Object-scoped Agent updates authorized object semantics via draft_begin -> semantic_update -> draft_finish
  const objDraft = await callMcpText(objClient, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'obj_sem_begin_' + uid(),
    title: '标注公开标题语义',
  });

  // Attempting to annotate sibling unselected object or whole-deck intent must fail 403!
  const forbiddenDeckSem = await callMcpText(
    objClient,
    'semantic_update',
    {
      deckId: deck.id,
      draftId: objDraft.draftId,
      expectedVersion: objDraft.version,
      idempotencyKey: 'forbid_deck_sem_' + uid(),
      deckIntent: '越权篡改整稿意图',
    },
    true,
  );
  assert.equal(forbiddenDeckSem.code, 'AGENT_SCOPE');

  const forbiddenSiblingSem = await callMcpText(
    objClient,
    'semantic_update',
    {
      deckId: deck.id,
      draftId: objDraft.draftId,
      expectedVersion: objDraft.version,
      idempotencyKey: 'forbid_sib_sem_' + uid(),
      slideId: s1Id,
      blockId: 'sem_illegal',
      objectIds: ['obj_s1_sibling_secret'],
      title: '越权标注',
      intent: '不应成功',
      kind: 'content',
    },
    true,
  );
  assert.equal(forbiddenSiblingSem.code, 'AGENT_OBJECT_SCOPE');

  const semUpd = await callMcpText(objClient, 'semantic_update', {
    deckId: deck.id,
    draftId: objDraft.draftId,
    expectedVersion: objDraft.version,
    idempotencyKey: 'ok_obj_sem_' + uid(),
    slideId: s1Id,
    blockId: 'sem_pub_hdr',
    objectIds: ['obj_pub_title'],
    title: '编译器优化主命题',
    intent: '定义图算融合与指令调度的核心优化方向',
    kind: 'header',
  });
  assert.deepEqual(semUpd.updatedBlockIds, ['sem_pub_hdr']);

  // Draft view sees it; formal deck does NOT have it yet!
  const draftBlkDetail = await callMcpText(objClient, 'semantic_block_get', {
    deckId: deck.id,
    draftId: objDraft.draftId,
    blockId: 'sem_pub_hdr',
  });
  assert.equal(draftBlkDetail.block.source, 'agent');
  assert.equal(draftBlkDetail.elements[0].id, 'obj_pub_title');

  const formalBeforeApply = (await request(owner, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  assert.equal(
    formalBeforeApply.slides[0].blocks.some((b: any) => b.id === 'sem_pub_hdr'),
    false,
    'semantic_update must stay pending in draft until human approval',
  );

  const finishedObjDraft = await callMcpText(objClient, 'draft_finish', {
    deckId: deck.id,
    draftId: objDraft.draftId,
    expectedVersion: semUpd.version,
    idempotencyKey: 'obj_sem_fin_' + uid(),
  });
  assert.equal(finishedObjDraft.status, 'pending');

  const appliedObj = (
    await request(owner, `/api/proposals/${objDraft.draftId}/apply`, {
      idempotencyKey: 'app_obj_sem_' + uid(),
      expectedVersion: finishedObjDraft.version,
      reviewedRevision: deck.revision,
    })
  ).data;
  const formalAfterApply = (await request(owner, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  const landedBlk = formalAfterApply.slides[0].blocks.find((b: any) => b.id === 'sem_pub_hdr');
  assert.ok(landedBlk);
  assert.equal(landedBlk.source, 'agent');
  assert.equal(landedBlk.status, 'valid');
  assert.equal(landedBlk.title, '编译器优化主命题');

  // Single Undo rolls back the applied Agent semantic proposal!
  await request(owner, `/api/decks/${deck.id}/undo/${appliedObj.proposal.operationId}`, {
    idempotencyKey: 'undo_agent_sem_' + uid(),
  });
  const afterAgentUndo = (await request(owner, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  assert.equal(afterAgentUndo.slides[0].blocks.some((b: any) => b.id === 'sem_pub_hdr'), false);

  // B. Block-mode creation approval lands adopted blocks & design_plan while filtering out unadopted candidates!
  const blankDeck = (
    await request(owner, '/api/decks', {
      title: '逐块创作自动落语义测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const coverId = blankDeck.slides[0].id;
  const { client: fullClient } = await mcpClient(blankDeck.id, owner);

  const started = await callMcpText(fullClient, 'design_start', {
    deckId: blankDeck.id,
    slideId: coverId,
    idempotencyKey: 'dstart_sem_' + uid(),
    designMode: 'studio',
    title: '异构张量编译架构报告',
    subtitle: '跨硬件中间表示与自动调度实证',
    intent: '建立异构张量编译器技术路线总览',
    audience: '编译系统研究同行',
    direction: 'left-hero',
    nextBlocks: ['visual', 'meta'],
    variants: [
      { variantId: 'v_a', label: '候选 A · 左主标右流水线', direction: 'left-hero' },
      { variantId: 'v_b', label: '候选 B · 顶栏标题', direction: 'top-band' },
    ],
  });
  const bDraftId = started.draftId as string;

  // Populate Candidate A (`v_a`) and Candidate B (`v_b`) with distinct blocks, then early-adopt Candidate A (`v_a`)!
  await callMcpText(fullClient, 'block_update', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    slideId: coverId,
    variantId: 'v_a',
    blockId: 'visual',
    action: 'finish',
    idempotencyKey: 'va_vis_' + uid(),
    illustration: {
      id: 'diagram-pipeline-5stage',
      x: 560,
      y: 170,
      width: 640,
      height: 300,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
  });
  const vaMeta = await callMcpText(fullClient, 'block_update', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    slideId: coverId,
    variantId: 'v_a',
    blockId: 'meta',
    action: 'finish',
    idempotencyKey: 'va_meta_' + uid(),
    items: [{ type: 'text', text: '系统架构组 · 2026 年度研究综述', x: 88, y: 610, w: 520, h: 36, fontSizePt: 14 }],
  });

  const vbVis = await callMcpText(fullClient, 'block_update', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    slideId: coverId,
    variantId: 'v_b',
    blockId: 'visual',
    action: 'finish',
    idempotencyKey: 'vb_vis_' + uid(),
    items: [{ type: 'roundRect', text: '未采纳候选B专属模块_DO_NOT_LAND', x: 120, y: 310, w: 920, h: 220, fill: '#FEF3C7', color: '#0F172A', fontSizePt: 20 }],
  });

  // Human early-adopts Candidate A (`v_a`), retiring `v_b`
  await request(owner, `/api/decks/${blankDeck.id}/visual-workflows/${bDraftId}/blocks`, {
    slideId: coverId,
    variantId: 'v_a',
    blockId: 'visual',
    expectedVersion: vbVis.blockVersion ?? vaMeta.blockVersion,
    idempotencyKey: 'adopt_va_sem_' + uid(),
    action: 'adoptVariant',
  });

  // Visual render + review + contact sheet + PVR (visionAvailable:false -> human review gate, then human apply)
  const rendered = await callMcpText(fullClient, 'slide_render', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    slideId: coverId,
  });
  await callMcpText(fullClient, 'slide_design_review', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    slideId: coverId,
    renderId: rendered.renderId,
    idempotencyKey: 'sdr_sem_' + uid(),
    visionAvailable: false,
    scores: {
      expression: 18,
      hierarchy: 13,
      composition: 13,
      graphics: 13,
      typography: 9,
      color: 9,
      creativity: 8,
      coherence: 4,
    },
    evidence: ['左标题右五级流水线结构清晰', '版面留白充足无溢出'],
    critique: '左主标与右侧五级流水线层次分明，符合科研封面规范。',
    decision: 'pass',
  });
  const sheet = await callMcpText(fullClient, 'slides_contact_sheet', {
    deckId: blankDeck.id,
    draftId: bDraftId,
  });
  await callMcpText(fullClient, 'presentation_visual_review', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    contactSheetId: sheet.contactSheetId,
    idempotencyKey: 'pvr_sem_' + uid(),
    visionAvailable: false,
    overallScore: 88,
    rhythmCritique: '单页封面焦点明确，留白均衡。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '单页无重复', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '配色字体一致' },
    decision: 'pass',
  });

  const dSummary = await callMcpText(fullClient, 'draft_get', { deckId: blankDeck.id, draftId: bDraftId });
  const dFinished = await callMcpText(fullClient, 'draft_finish', {
    deckId: blankDeck.id,
    draftId: bDraftId,
    expectedVersion: dSummary.version,
    idempotencyKey: 'dfin_sem_' + uid(),
  });
  assert.equal(dFinished.status, 'pending');

  await request(owner, `/api/proposals/${bDraftId}/apply`, {
    idempotencyKey: 'apply_bsem_' + uid(),
    expectedVersion: dFinished.version,
    reviewedRevision: blankDeck.revision,
  });

  const landedCoverSem = (await request(viewer, `/api/decks/${blankDeck.id}/semantics`)).data;
  const landedJson = JSON.stringify(landedCoverSem);
  assert.ok(landedCoverSem.deck.intent?.includes('异构张量编译'));
  assert.equal(landedCoverSem.deck.audience, '编译系统研究同行');
  assert.ok(!landedJson.includes('DO_NOT_LAND'), 'Unadopted candidate v_b semantics must never land on formal deck');
  const agentBlocks = landedCoverSem.slides[0].blocks.filter((b: any) => b.source === 'agent');
  assert.ok(agentBlocks.length >= 3, `Expected >=3 adopted agent blocks (title, visual, meta), got ${agentBlocks.length}`);
  assert.ok(agentBlocks.every((b: any) => b.status === 'valid'));
  const diagLanded = agentBlocks.find((b: any) => b.kind === 'diagram');
  assert.ok(diagLanded && (diagLanded.relations?.length ?? 0) === 7);
});

test('3. 多用户多 Agent 原生 setSlideSemantics 并发拦截、同批新建 ID、无关对象可复审、restructureScope 自建对象归属与跨页目标防泄露', async () => {
  let deck = (
    await request(owner, '/api/decks', {
      title: 'v0.7 多用户多 Agent 并发语义测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;

  const headlineEl = makeElement({
    id: 'headline',
    type: 'text',
    name: '主标题',
    text: '初版标题：低精度量化无损加速',
    geometry: { x: 80, y: 54, width: 920, height: 64, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 30, bold: true },
  });
  const footerEl = makeElement({
    id: 'unrelated_footer',
    type: 'text',
    name: '页脚备注',
    text: '初版页脚：内部评审稿 v1',
    geometry: { x: 80, y: 636, width: 520, height: 36, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 14 },
  });
  deck = (
    await editFormalDeck(deck, [
      { type: 'addElement', slideId: s1Id, element: headlineEl },
      { type: 'addElement', slideId: s1Id, element: footerEl },
    ])
  ).deck;

  // Two parallel real MCP clients on the same deck
  const [{ client: agentA }, { client: agentB }] = await Promise.all([
    mcpClient(deck.id, owner),
    mcpClient(deck.id, editor),
  ]);

  // A. Agent A submits `draft_update` carrying native `setSlideSemantics.upsertBlocks` (`objectIds:['headline']`) + `dependenciesFor`
  const draftA = await callMcpText(agentA, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'race_a_begin_' + uid(),
    title: 'Agent A 标注初版标题语义',
    designMode: 'quick',
  });
  const staleSemOps: Operation[] = [
    {
      type: 'setSlideSemantics',
      slideId: s1Id,
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_hl_race',
            title: '无损加速旧主张',
            intent: '基于初版无损结论的旧语义标注',
            kind: 'header',
            objectIds: ['headline'],
          },
        ],
      },
    },
  ];
  const updA = await callMcpText(agentA, 'draft_update', {
    deckId: deck.id,
    draftId: draftA.draftId,
    expectedVersion: draftA.version,
    idempotencyKey: 'race_a_upd_' + uid(),
    label: '原生 setSlideSemantics 写入标题意图',
    readSet: dependenciesFor(deck, staleSemOps),
    ops: staleSemOps,
  });
  const finA = await callMcpText(agentA, 'draft_finish', {
    deckId: deck.id,
    draftId: draftA.draftId,
    expectedVersion: updA.version,
    idempotencyKey: 'race_a_fin_' + uid(),
  });
  assert.equal(finA.status, 'pending');

  // Colleague (`editor`) edits `headline` text on formal deck BEFORE Agent A's proposal is applied
  deck = (
    await editFormalDeck(
      deck,
      [{ type: 'setText', slideId: s1Id, objectId: 'headline', text: '修订结论：超长序列量化存在 3.8% 精度回退' }],
      editor,
    )
  ).deck;

  // Applying Agent A's stale proposal MUST be rejected with 409 VERSION_CONFLICT (`proposal.status === 'conflict'`)
  const conflictRes = (
    await request(
      owner,
      `/api/proposals/${draftA.draftId}/apply`,
      {
        idempotencyKey: 'apply_race_a_' + uid(),
        expectedVersion: finA.version,
        reviewedRevision: deck.revision,
      },
      409,
    )
  ).data;
  assert.equal(conflictRes.code, 'VERSION_CONFLICT');
  assert.equal(conflictRes.proposal.status, 'conflict');

  const semAfterConflict = (await request(viewer, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  assert.equal(
    semAfterConflict.slides[0].blocks.some((b: any) => b.id === 'sem_hl_race'),
    false,
    'Stale native setSlideSemantics proposal must never land as valid after target headline text changed',
  );

  // B. Unrelated object edit (`unrelated_footer`) remains rebaseable / re-reviewable (`REVIEW_REQUIRED`) without false conflict
  const baseBeforeFooter = deck;
  const draftB = await callMcpText(agentB, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'race_b_begin_' + uid(),
    title: 'Agent B 标注修订版标题语义',
    designMode: 'quick',
  });
  const freshSemOps: Operation[] = [
    {
      type: 'setSlideSemantics',
      slideId: s1Id,
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_hl_fresh',
            title: '长序列量化权衡主张',
            intent: '准确表达 3.8% 精度回退与吞吐收益的边界',
            kind: 'header',
            objectIds: ['headline'],
          },
        ],
      },
    },
  ];
  const updB = await callMcpText(agentB, 'draft_update', {
    deckId: deck.id,
    draftId: draftB.draftId,
    expectedVersion: draftB.version,
    idempotencyKey: 'race_b_upd_' + uid(),
    label: '标注修订后标题意图',
    readSet: dependenciesFor(baseBeforeFooter, freshSemOps),
    ops: freshSemOps,
  });
  const finB = await callMcpText(agentB, 'draft_finish', {
    deckId: deck.id,
    draftId: draftB.draftId,
    expectedVersion: updB.version,
    idempotencyKey: 'race_b_fin_' + uid(),
  });

  // Colleague edits `unrelated_footer` (NOT `headline`)
  deck = (
    await editFormalDeck(
      deck,
      [{ type: 'setText', slideId: s1Id, objectId: 'unrelated_footer', text: '页脚更新：内部评审稿 v2' }],
      owner,
    )
  ).deck;

  const reviewReqRes = (
    await request(
      owner,
      `/api/proposals/${draftB.draftId}/apply`,
      {
        idempotencyKey: 'apply_race_b1_' + uid(),
        expectedVersion: finB.version,
        reviewedRevision: baseBeforeFooter.revision,
      },
      409,
    )
  ).data;
  assert.equal(reviewReqRes.code, 'REVIEW_REQUIRED');
  assert.equal(reviewReqRes.proposal.status, 'pending');

  const appliedB = (
    await request(owner, `/api/proposals/${draftB.draftId}/apply`, {
      idempotencyKey: 'apply_race_b2_' + uid(),
      expectedVersion: reviewReqRes.proposal.version,
      reviewedRevision: deck.revision,
    })
  ).data;
  assert.equal(appliedB.proposal.status, 'applied');
  deck = appliedB.deck as Deck;

  // C. Same-batch `addElement` + `setSlideSemantics` in `draft_update` does NOT demand pre-existing version & ignores forged source
  const draftSame = await callMcpText(agentA, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'same_batch_begin_' + uid(),
    title: '同批新建元素并标注语义',
    designMode: 'quick',
  });
  const newCallout = makeElement({
    id: 'agent_new_callout',
    type: 'roundRect',
    name: '补充结论卡',
    text: '混合精度补偿可恢复 3.5% 精度',
    geometry: { x: 80, y: 180, width: 520, height: 84, rotation: 0 },
  });
  const sameBatchOps: Operation[] = [
    { type: 'addElement', slideId: s1Id, element: newCallout },
    {
      type: 'setSlideSemantics',
      slideId: s1Id,
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_new_callout',
            title: '混合精度补偿卡',
            intent: '补充长序列精度恢复手段',
            kind: 'callout',
            objectIds: ['agent_new_callout'],
            source: 'human',
          },
        ],
      },
    },
  ];
  const updSame = await callMcpText(agentA, 'draft_update', {
    deckId: deck.id,
    draftId: draftSame.draftId,
    expectedVersion: draftSame.version,
    idempotencyKey: 'same_batch_upd_' + uid(),
    label: '同批创建并写入语义',
    readSet: dependenciesFor(deck, sameBatchOps),
    ops: sameBatchOps,
  });
  const finSame = await callMcpText(agentA, 'draft_finish', {
    deckId: deck.id,
    draftId: draftSame.draftId,
    expectedVersion: updSame.version,
    idempotencyKey: 'same_batch_fin_' + uid(),
  });
  const appliedSame = (
    await request(owner, `/api/proposals/${draftSame.draftId}/apply`, {
      idempotencyKey: 'apply_same_batch_' + uid(),
      expectedVersion: finSame.version,
      reviewedRevision: deck.revision,
    })
  ).data;
  deck = appliedSame.deck as Deck;
  const semAfterSame = (await request(viewer, `/api/decks/${deck.id}/semantics?slideId=${s1Id}`)).data;
  const landedCalloutSem = semAfterSame.slides[0].blocks.find((b: any) => b.id === 'sem_new_callout');
  assert.ok(landedCalloutSem);
  assert.equal(landedCalloutSem.status, 'valid');
  assert.equal(landedCalloutSem.source, 'agent', 'Agent proposal must stamp source=agent even if op payload forged human');

  // D. Human `setDeckSemantics` + `addSlide.semantics` source unforgeability & cross-slide deck goal non-leakage
  const s2Title = makeElement({
    id: 's2_confidential_hdr',
    type: 'text',
    text: '第二页跨部门预算规划',
    geometry: { x: 80, y: 60, width: 700, height: 60, rotation: 0 },
  });
  deck = (
    await editFormalDeck(
      deck,
      [
        {
          type: 'setDeckSemantics',
          semantics: {
            intent: '跨页全稿绝密战略目标_TOP_SECRET_GOAL',
            audience: '核心决策委员会_SECRET_AUDIENCE',
          },
        },
        {
          type: 'addSlide',
          slideId: 's2_extra',
          name: '第二页预算',
          elements: [s2Title],
          semantics: {
            intent: '第二页专属机密意图_S2_ONLY',
            blocks: [
              {
                id: 'sem_s2_forged',
                title: '二页标题块',
                intent: '测试人类操作不能伪造 agent 来源',
                kind: 'header',
                objectIds: ['s2_confidential_hdr'],
                source: 'agent',
                status: 'valid',
              },
            ],
          },
        },
      ],
      editor,
    )
  ).deck;

  const fullViewerSem = (await request(viewer, `/api/decks/${deck.id}/semantics`)).data;
  assert.equal(
    fullViewerSem.slides.find((s: any) => s.slideId === 's2_extra').blocks[0].source,
    'human',
    'Human addSlide.semantics must stamp source=human',
  );

  // Whole-deck overview without `objectIds` must stay compact (no `objects` or `groupDependency` attached)
  const fullOverviewInspect = await callMcpText(agentA, 'semantic_inspect', { deckId: deck.id });
  assert.equal(fullOverviewInspect.objects, undefined);
  assert.equal(fullOverviewInspect.groupDependency, undefined);

  // Grouped selection `semantic_inspect({ deckId, slideId, objectIds })` provides `objects` + `groupDependency` for 0-extra-call setStyle/setText
  deck = (
    await editFormalDeck(
      deck,
      [
        {
          type: 'groupElements',
          slideId: s1Id,
          groupId: 'grp_hl_callout',
          name: '标题与补偿卡编组',
          objectIds: ['headline', 'agent_new_callout'],
        },
      ],
      owner,
    )
  ).deck;
  const selInspect = await callMcpText(agentA, 'semantic_inspect', {
    deckId: deck.id,
    slideId: s1Id,
    objectIds: ['headline', 'agent_new_callout'],
  });
  assert.equal(selInspect.objects.length, 2);
  assert.equal(selInspect.groupDependency.targetId, s1Id);
  assert.equal(selInspect.groupDependency.field, 'groups');
  assert.ok(!JSON.stringify(selInspect.objects).includes('内部评审稿'), 'Unselected footer text must not appear in objects');

  const directEditDraft = await callMcpText(agentA, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'sel_direct_edit_begin_' + uid(),
    title: '使用 semantic_inspect 返回版本直接改组内样式与文字',
    designMode: 'quick',
  });
  const hlObj = selInspect.objects.find((o: any) => o.id === 'headline');
  const calloutObj = selInspect.objects.find((o: any) => o.id === 'agent_new_callout');
  await callMcpText(agentA, 'draft_update', {
    deckId: deck.id,
    draftId: directEditDraft.draftId,
    expectedVersion: directEditDraft.version,
    idempotencyKey: 'sel_direct_edit_upd_' + uid(),
    label: '免 object_get 直接更新组内对象样式与文字',
    readSet: [
      { targetId: hlObj.id, field: 'style', version: hlObj.fieldVersions.style },
      { targetId: calloutObj.id, field: 'text', version: calloutObj.fieldVersions.text },
      selInspect.groupDependency,
    ],
    ops: [
      { type: 'setStyle', slideId: s1Id, objectId: hlObj.id, style: { color: '#1E3A8A' } },
      { type: 'setText', slideId: s1Id, objectId: calloutObj.id, text: '混合精度补偿可恢复 3.6% 精度' },
    ],
  });
  await callMcpText(agentA, 'draft_stop', { deckId: deck.id, draftId: directEditDraft.draftId });

  const [{ client: slideScopedAgent }, { client: objScopedAgent }] = await Promise.all([
    mcpClient(deck.id, owner, [s1Id]),
    mcpClient(deck.id, owner, [s1Id], ['headline']),
  ]);
  for (const [idx, scopedClient] of [slideScopedAgent, objScopedAgent].entries()) {
    const inspected = await callMcpText(scopedClient, 'semantic_inspect', { deckId: deck.id });
    const inspectedStr = JSON.stringify(inspected);
    assert.ok(!inspectedStr.includes('TOP_SECRET_GOAL'), 'Scoped Agent must never see cross-slide deck.intent');
    assert.ok(!inspectedStr.includes('SECRET_AUDIENCE'), 'Scoped Agent must never see cross-slide deck.audience');
    assert.ok(!inspectedStr.includes('S2_ONLY'), 'Scoped Agent must never see unauthorized slide intent');
    if (idx === 0) {
      assert.equal(inspected.objects, undefined, 'Slide-scoped overview without objectIds must not attach objects');
    } else {
      assert.equal(inspected.objects?.length, 1, 'Object-scoped Agent must receive its authorized object summary');
      assert.equal(inspected.objects[0].id, 'headline');
    }

    const searched = await callMcpText(scopedClient, 'semantic_search', {
      deckId: deck.id,
      query: 'TOP_SECRET_GOAL',
    });
    assert.equal(searched.total, 0);
    const { query: _echoedQuery, ...searchedWithoutQuery } = searched;
    assert.ok(!JSON.stringify(searchedWithoutQuery).includes('TOP_SECRET_GOAL'));
    assert.ok(!JSON.stringify(searchedWithoutQuery).includes('SECRET_AUDIENCE'));
  }

  // Slide-scoped Agent attempting `draft_update` with `setDeckSemantics` must be rejected with 403 AGENT_SCOPE
  const scopedDraft = await callMcpText(slideScopedAgent, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'scoped_forbid_begin_' + uid(),
    title: '单页授权禁止写全稿语义',
    designMode: 'quick',
  });
  const forbidDeckOp: Operation[] = [{ type: 'setDeckSemantics', semantics: { intent: '越权篡改全稿目标' } }];
  const forbidDeckErr = await callMcpText(
    slideScopedAgent,
    'draft_update',
    {
      deckId: deck.id,
      draftId: scopedDraft.draftId,
      expectedVersion: scopedDraft.version,
      idempotencyKey: 'scoped_forbid_upd_' + uid(),
      label: '尝试越权写全稿意图',
      readSet: [],
      ops: forbidDeckOp,
    },
    true,
  );
  assert.equal(forbidDeckErr.code, 'AGENT_SCOPE');

  // E. `agent.restructureScope` own-created object attribution vs colleague-created object isolation
  const ownCreatedCard = makeElement({
    id: 'own_created_card',
    type: 'roundRect',
    text: '本 Agent 重构新增卡片',
    geometry: { x: 80, y: 300, width: 320, height: 72, rotation: 0 },
  });
  const colleagueNewCard = makeElement({
    id: 'colleague_new_card',
    type: 'roundRect',
    text: '同事并发新增的无关卡片',
    geometry: { x: 460, y: 300, width: 320, height: 72, rotation: 0 },
  });
  const draftWithBoth: Deck = structuredClone(deck);
  draftWithBoth.slides[0].elements.push(
    { ...ownCreatedCard, version: 1, fieldVersions: { text: 1, geometry: 1, style: 1 } },
    { ...colleagueNewCard, version: 1, fieldVersions: { text: 1, geometry: 1, style: 1 } },
  );
  const ownProposalOps: Operation[] = [{ type: 'addElement', slideId: s1Id, element: ownCreatedCard }];

  const realRestructureScope = {
    slideId: s1Id,
    objectIds: ['headline'],
    externalObjectIds: ['unrelated_footer', 'agent_new_callout'],
    bounds: { x: 80, y: 54, width: 920, height: 64 },
    deckRevision: deck.revision,
    slideVersion: deck.slides[0].version,
    elementVersions: {
      headline: deck.slides[0].elements.find(e => e.id === 'headline')!.version,
    } as Record<string, number>,
    groupVersions: {
      grp_hl_callout: deck.slides[0].groups?.[0]?.version ?? 1,
    } as Record<string, number>,
  };
  const rsField = { restructureScope: realRestructureScope };

  for (const baseObjIds of [['headline'], null] as (string[] | null)[]) {
    const rsAccess: Access = {
      user: { id: owner.id, username: 'rs_owner', name: '所有者', defaultWorkspaceId: owner.workspaceId },
      actor: { id: 'agent_rs_1', name: '选区重构 Agent', role: 'agent' },
      agent: {
        id: 'agent_rs_1',
        deckId: deck.id,
        slideIds: [s1Id],
        objectIds: baseObjIds,
        ...rsField,
      },
    };

    // Own newly created object (`own_created_card` in `ownProposalOps`) + selected `'headline'` IS allowed
    assert.doesNotThrow(() =>
      assertSemanticOpsAuthorized(
        deck,
        rsAccess,
        [
          {
            type: 'setSlideSemantics',
            slideId: s1Id,
            semantics: {
              upsertBlocks: [
                {
                  id: 'sem_rs_own',
                  title: '重构后标题组',
                  intent: '标注原选区与本任务自建对象',
                  kind: 'header',
                  objectIds: ['headline', 'own_created_card'],
                },
              ],
            },
          },
        ],
        draftWithBoth,
        ownProposalOps,
      ),
    );

    // Colleague's newly added object (`colleague_new_card` NOT in `ownProposalOps`) MUST be rejected (`403 AGENT_OBJECT_SCOPE`)
    assert.throws(
      () =>
        assertSemanticOpsAuthorized(
          deck,
          rsAccess,
          [
            {
              type: 'setSlideSemantics',
              slideId: s1Id,
              semantics: {
                upsertBlocks: [
                  {
                    id: 'sem_rs_hijack',
                    title: '误收他人新增对象',
                    intent: '不应允许标注他人并发新建元素',
                    kind: 'content',
                    objectIds: ['headline', 'colleague_new_card'],
                  },
                ],
              },
            },
          ],
          draftWithBoth,
          ownProposalOps,
        ),
      (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'AGENT_OBJECT_SCOPE',
    );
  }

  // Without `restructureScope`, an object-scoped Agent cannot annotate any newly added object
  const nonRestructureAccess: Access = {
    user: { id: owner.id, username: 'rs_owner', name: '所有者', defaultWorkspaceId: owner.workspaceId },
    actor: { id: 'agent_no_rs', name: '普通选区 Agent', role: 'agent' },
    agent: {
      id: 'agent_no_rs',
      deckId: deck.id,
      slideIds: [s1Id],
      objectIds: ['headline'],
    },
  };
  assert.throws(
    () =>
      assertSemanticOpsAuthorized(
        deck,
        nonRestructureAccess,
        [
          {
            type: 'setSlideSemantics',
            slideId: s1Id,
            semantics: {
              upsertBlocks: [
                {
                  id: 'sem_no_rs_new',
                  title: '无重构权限却标新对象',
                  intent: '必须拦截',
                  kind: 'header',
                  objectIds: ['headline', 'own_created_card'],
                },
              ],
            },
          },
        ],
        draftWithBoth,
        ownProposalOps,
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 403 && err.code === 'AGENT_OBJECT_SCOPE',
  );

  // F. Approval boundaries: ① explicit `proposal.ops` / `semanticOps` & human-confirmed semantics never overwritten; ② 600 ops & 5000 readSet caps
  await request(owner, `/api/decks/${deck.id}/semantics`, {
    slideId: s1Id,
    blockId: 'sem_human_confirmed_footer',
    objectIds: ['unrelated_footer'],
    title: '人工确认页脚块',
    intent: '人工审定的页脚版本说明',
    kind: 'footer',
    slideIntent: '人工已审第一页核心意图',
    expectedRevision: deck.revision,
    idempotencyKey: 'human_confirm_footer_' + uid(),
  });
  deck = (await request(owner, `/api/decks/${deck.id}`)).data as Deck;

  const simProposalId = 'proposal_sim_' + uid();
  await db.query(
    `INSERT INTO proposals(id, deck_id, actor_id, idempotency_key, request_hash, record, seq)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 999991)`,
    [simProposalId, deck.id, 'ag_full', 'ik_' + uid(), 'rh_' + uid(), JSON.stringify({ id: simProposalId })],
  );
  await db.query(
    `INSERT INTO visual_workflows(draft_id, deck_id, user_id, actor_id, design_mode, record)
     VALUES ($1, $2, $3, $4, 'fine', $5::jsonb)`,
    [
      simProposalId,
      deck.id,
      owner.id,
      'ag_full',
      JSON.stringify({
        plan: { goal: '旧 design_plan 目标_DO_NOT_OVERWRITE', audience: '旧受众_DO_NOT_OVERWRITE' },
        slides: [{ boundSlideId: s1Id, planned: { primaryMessage: '旧页面计划_DO_NOT_OVERWRITE' } }],
      }),
    ],
  );

  const explicitInProposalOps: Operation[] = [
    {
      type: 'setSlideSemantics',
      slideId: s1Id,
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_explicit_from_ops',
            title: 'draft_update 显式标题块',
            intent: '由 proposal.ops 显式指定的标题语义',
            kind: 'header',
            objectIds: ['headline'],
          },
        ],
      },
    },
  ];
  const replayedForSim = applyBatch(
    deck,
    { idempotencyKey: 'sim_rep', readSet: dependenciesFor(deck, explicitInProposalOps), ops: explicitInProposalOps },
    { actorRole: 'agent' },
  ).deck;
  const fullAgentAccess: Access = {
    user: { id: owner.id, username: 'full_owner', name: '所有者', defaultWorkspaceId: owner.workspaceId },
    actor: { id: 'ag_full', name: '全稿 Agent', role: 'agent' },
    agent: { id: 'ag_full', deckId: deck.id, slideIds: null },
  };
  const baseSimProposal = {
    id: simProposalId,
    deckId: deck.id,
    title: '边界测试提案',
    actor: fullAgentAccess.actor,
    status: 'pending',
    version: 1,
    ops: explicitInProposalOps,
    readSet: dependenciesFor(deck, explicitInProposalOps),
    draft: replayedForSim,
    details: [],
    warnings: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stream: {
      ownerId: owner.id,
      phase: 'ready',
      label: '待审',
      groups: 1,
      baseRevision: deck.revision,
      lastDetails: [],
      startedAt: new Date().toISOString(),
      blocks: {
        version: 3,
        updatedAt: new Date().toISOString(),
        plans: [
          {
            slideId: s1Id,
            blocks: [
              { id: 'title', title: '自动标题_不应覆盖显式ops', intent: '旧自动标题', status: 'done', objectIds: ['headline'] },
              { id: 'footer', title: '自动页脚_不应覆盖人工确认', intent: '旧自动页脚', status: 'done', objectIds: ['unrelated_footer'] },
              { id: 'callout', title: '自动补全补偿卡', intent: '未被占用的新块应自动归集', status: 'done', objectIds: ['agent_new_callout'] },
            ],
          },
        ],
      },
    },
  } as unknown as Proposal;

  const batch1 = await buildApprovedProposalSemanticBatch(db, deck, replayedForSim, baseSimProposal, fullAgentAccess);
  assert.equal(batch1.ops.some(op => op.type === 'setDeckSemantics'), false, 'Existing confirmed deck.semantics must not be overwritten by wf.plan');
  assert.equal(
    JSON.stringify(batch1.ops).includes('sem_explicit_from_ops'),
    false,
    'proposal.ops must not be duplicated into buildApprovedProposalSemanticBatch return',
  );
  const autoSlideOp = batch1.ops.find((op): op is Extract<Operation, { type: 'setSlideSemantics' }> => op.type === 'setSlideSemantics');
  assert.ok(autoSlideOp);
  assert.equal(autoSlideOp.semantics.intent, undefined, 'Existing human-confirmed slide intent must not be overwritten by wf.slides');
  assert.deepEqual(
    autoSlideOp.semantics.upsertBlocks?.map(b => b.objectIds),
    [['agent_new_callout']],
    'Only uncovered block may be auto-harvested; explicit proposal.ops block and human-confirmed block must be preserved',
  );

  // Explicit `setDeckSemantics` in `proposal.ops` on a deck without prior deck.semantics excludes `wf.plan.goal` while allowing unset `audience`
  const cleanDeckForExplicitGoal: Deck = { ...structuredClone(deck), semantics: undefined };
  const explicitGoalOps: Operation[] = [{ type: 'setDeckSemantics', semantics: { intent: 'proposal.ops 显式全稿目标' } }];
  const replayedGoalDeck = applyBatch(
    cleanDeckForExplicitGoal,
    { idempotencyKey: 'sim_goal', readSet: dependenciesFor(cleanDeckForExplicitGoal, explicitGoalOps), ops: explicitGoalOps },
    { actorRole: 'agent' },
  ).deck;
  const batchGoal = await buildApprovedProposalSemanticBatch(
    db,
    cleanDeckForExplicitGoal,
    replayedGoalDeck,
    { ...baseSimProposal, ops: explicitGoalOps, readSet: dependenciesFor(cleanDeckForExplicitGoal, explicitGoalOps) },
    fullAgentAccess,
  );
  const autoDeckOp = batchGoal.ops.find((op): op is Extract<Operation, { type: 'setDeckSemantics' }> => op.type === 'setDeckSemantics');
  assert.equal(autoDeckOp?.semantics.intent, undefined, 'Explicit setDeckSemantics.intent in proposal.ops must not be overwritten by wf.plan.goal');
  assert.equal(autoDeckOp?.semantics.audience, '旧受众_DO_NOT_OVERWRITE');

  // Partial quota (598 visual ops + 1 explicit semanticOp = 599 -> at most 1 auto op accepted, total <= 600, readSet consistent)
  const ops598: Operation[] = Array.from({ length: 598 }, (_, i) => ({
    type: 'setText',
    slideId: s1Id,
    objectId: 'unrelated_footer',
    text: `页脚批量文本_${i}`,
  }));
  const explicitSem1: Operation[] = [
    {
      type: 'setSlideSemantics',
      slideId: s1Id,
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_explicit_599',
            title: '显式优先保留块',
            intent: '在接近600上限时显式语义必须优先保留',
            kind: 'header',
            objectIds: ['headline'],
          },
        ],
      },
    },
  ];
  const batch599 = await buildApprovedProposalSemanticBatch(
    db,
    cleanDeckForExplicitGoal,
    cleanDeckForExplicitGoal,
    {
      ...baseSimProposal,
      ops: ops598,
      readSet: dependenciesFor(cleanDeckForExplicitGoal, ops598),
      semanticOps: explicitSem1,
      semanticReadSet: dependenciesFor(cleanDeckForExplicitGoal, explicitSem1),
    },
    fullAgentAccess,
  );
  assert.equal(ops598.length + batch599.ops.length, 600, '598 visual + 1 explicit + 1 capped auto must equal 600');
  assert.equal(
    batch599.ops[0].type === 'setSlideSemantics' && batch599.ops[0].semantics.upsertBlocks?.[0]?.id,
    'sem_explicit_599',
    'Explicit semanticOp must come first and be preserved',
  );
  assert.equal(
    batch599.readSet.some(d => d.targetId === 'agent_new_callout'),
    false,
    'Dropped auto-harvested op must not leave dangling dependencies in readSet',
  );

  // Near-5000 readSet cap: when 4999 readSet entries are already used, auto-harvest requiring >=2 new deps is skipped cleanly
  const fillerReadSet: Dependency[] = [
    ...dependenciesFor(cleanDeckForExplicitGoal, explicitInProposalOps),
    ...Array.from({ length: 4999 - dependenciesFor(cleanDeckForExplicitGoal, explicitInProposalOps).length }, (_, i) => ({
      targetId: `synthetic_dep_${i}`,
      field: 'text' as const,
      version: 1,
    })),
  ];
  assert.equal(fillerReadSet.length, 4999);
  const batchReadCap = await buildApprovedProposalSemanticBatch(
    db,
    cleanDeckForExplicitGoal,
    replayedForSim,
    { ...baseSimProposal, readSet: fillerReadSet },
    fullAgentAccess,
  );
  const mergedReadCount = new Set([
    ...fillerReadSet.map(d => `${d.targetId}:${d.field}`),
    ...batchReadCap.readSet.map(d => `${d.targetId}:${d.field}`),
  ]).size;
  assert.ok(mergedReadCount <= 5000, `Expected merged readSet <= 5000, got ${mergedReadCount}`);

  // Full 600 visual ops end-to-end HTTP `/api/proposals/:id/apply` must succeed without being blocked by extra auto-harvested semantics
  const draft600 = await callMcpText(agentA, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'd600_begin_' + uid(),
    title: '满 600 视觉操作审批不阻断回归',
    designMode: 'quick',
  });
  let ver600 = draft600.version as number;
  const latestBefore600 = (await request(owner, `/api/decks/${deck.id}`)).data as Deck;
  const baseFooterTextVer = latestBefore600.slides[0].elements.find(e => e.id === 'unrelated_footer')!.fieldVersions.text;
  for (let step = 0; step < 10; step++) {
    const stepOps: Operation[] = Array.from({ length: 60 }, (_, j) => ({
      type: 'setText',
      slideId: s1Id,
      objectId: 'unrelated_footer',
      text: `满额第 ${step * 60 + j + 1} 次编辑`,
    }));
    const upd600 = await callMcpText(agentA, 'draft_update', {
      deckId: deck.id,
      draftId: draft600.draftId,
      expectedVersion: ver600,
      idempotencyKey: `d600_step_${step}_` + uid(),
      label: `批量编辑 ${step + 1}/10`,
      readSet: [{ targetId: 'unrelated_footer', field: 'text', version: baseFooterTextVer + step * 60 }],
      ops: stepOps,
    });
    ver600 = upd600.version;
  }
  const fin600 = await callMcpText(agentA, 'draft_finish', {
    deckId: deck.id,
    draftId: draft600.draftId,
    expectedVersion: ver600,
    idempotencyKey: 'd600_fin_' + uid(),
  });
  // Attach visual_workflows & stream.blocks metadata onto the 600-op pending proposal to verify auto-harvest yields to the 600 limit
  await db.query(
    `INSERT INTO visual_workflows(draft_id, deck_id, user_id, actor_id, design_mode, record)
     VALUES ($1, $2, $3, $4, 'fine', $5::jsonb)`,
    [
      draft600.draftId,
      deck.id,
      owner.id,
      (await db.query('SELECT actor_id FROM proposals WHERE id=$1', [draft600.draftId])).rows[0].actor_id,
      JSON.stringify({
        plan: { goal: '满600步附加计划目标', audience: '评审专家' },
        slides: [{ boundSlideId: s1Id, planned: { primaryMessage: '满600步附加页意图' } }],
      }),
    ],
  );
  await db.query(
    `UPDATE proposals
     SET record = jsonb_set(record, '{stream,blocks}', $2::jsonb)
     WHERE id = $1`,
    [
      draft600.draftId,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        plans: [
          {
            slideId: s1Id,
            blocks: [{ id: 'callout', title: '满额附加块', intent: '满额时不阻塞审批', status: 'done', objectIds: ['agent_new_callout'] }],
          },
        ],
      }),
    ],
  );
  const applied600 = (
    await request(owner, `/api/proposals/${draft600.draftId}/apply`, {
      idempotencyKey: 'apply_600_' + uid(),
      expectedVersion: fin600.version,
      reviewedRevision: latestBefore600.revision,
    })
  ).data;
  assert.equal(applied600.proposal.status, 'applied');
});
