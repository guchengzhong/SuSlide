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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { defaultStyle, dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import type { HubThread, HubWorker } from '../apps/api/src/agent-hub.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_hub08_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suslide-hub08-'));
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const mcpClients: Client[] = [];

type User = { id: string; cookie: string; workspaceId: string };

let dbUrlString = '';
let port = 0;
let base = '';
let db: pg.Client;
let server: ChildProcess | undefined;
let owner: User;
let editor: User;
let viewer: User;

async function freePort(): Promise<number> {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const assigned = (srv.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => srv.close(() => resolve()));
  return assigned;
}

async function until(check: () => Promise<boolean> | boolean, message: string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error(message);
}

async function startApiServer(extraEnv: Record<string, string> = {}) {
  const logFd = fs.openSync(path.join(root, 'api.log'), 'a', 0o600);
  // Deliberately point built-in Codex binary & profile to non-existent paths to prove v0.8 external tasks NEVER touch built-in Codex!
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: dbUrlString,
      API_PORT: String(port),
      SUSLIDE_OWNER_PASSWORD: process.env.SUSLIDE_OWNER_PASSWORD ?? process.env.MAPPT_OWNER_PASSWORD ?? 'Test-Owner-Pass-08',
      SUSLIDE_EDITOR_TOKEN: process.env.SUSLIDE_EDITOR_TOKEN ?? process.env.MAPPT_EDITOR_TOKEN ?? 'test_editor_tok_08',
      SUSLIDE_AGENT_TOKEN: process.env.SUSLIDE_AGENT_TOKEN ?? process.env.MAPPT_AGENT_TOKEN ?? 'test_agent_tok_08',
      SUSLIDE_CODEX_BIN: path.join(root, 'nonexistent-codex-binary'),
      SUSLIDE_CODEX_PROFILE_DIR: path.join(root, 'nonexistent-codex-profile'),
      SUSLIDE_WORKER_ONLINE_TTL_MS: '1000',
      SUSLIDE_TASK_LEASE_TTL_MS: '1400',
      ...extraEnv,
    },
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);

  await until(async () => {
    if (server?.exitCode !== null) {
      throw new Error('v0.8 API exited early: ' + fs.readFileSync(path.join(root, 'api.log'), 'utf8'));
    }
    try {
      const r = await fetch(base + '/health');
      return r.ok;
    } catch {
      return false;
    }
  }, 'v0.8 API server did not become ready');
}

async function http(
  user: User | null,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  route: string,
  body?: unknown,
  expectedStatus = 200,
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      Origin: 'http://localhost:5173',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(user ? { Cookie: user.cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, `${method} ${route} -> ${JSON.stringify(data)}`);
  return { data, response };
}

async function agentLink(workerToken: string | null, body: Record<string, unknown>, expectedStatus = 200) {
  const response = await fetch(base + '/api/agent-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(workerToken ? { Authorization: `Bearer ${workerToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, `agent-link ${body.action} -> ${JSON.stringify(data)}`);
  return data;
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await http(null, 'POST', '/api/auth/register', {
    username: 'hub08_' + uid().slice(0, 14),
    name,
    password: 'Test-' + uid(),
  });
  return {
    id: data.user.id,
    workspaceId: data.user.defaultWorkspaceId,
    cookie: response.headers.get('set-cookie')!.split(';')[0],
  };
}

async function connectWorker(
  deckId: string,
  approver: User,
  options: {
    agentName?: string;
    cli?: 'codex' | 'opencode' | 'agy';
    purpose?: 'worker' | 'mcp';
    slideIds?: string[] | null;
  } = {},
) {
  const deviceSecret = 'secret_' + uid();
  const purpose = options.purpose ?? 'worker';
  const initRes = await fetch(`${base}/api/decks/${deckId}/connect/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentName: options.agentName ?? '外部测试连接器',
      deviceSecret,
      slideIds: options.slideIds ?? null,
      purpose,
      ...(options.cli ? { cli: options.cli } : {}),
    }),
  });
  assert.equal(initRes.status, 200);
  const initData = await initRes.json();

  const inspected = (await http(approver, 'GET', `/api/connect/inspect/${initData.bindingCode}`)).data;
  assert.equal(inspected.purpose, purpose);
  if (options.cli) assert.equal(inspected.cli, options.cli);

  await http(approver, 'POST', '/api/connect/approve', {
    bindingCode: initData.bindingCode,
    ...(options.slideIds !== undefined ? { slideIds: options.slideIds } : {}),
  });

  const claimRes = await fetch(`${base}/api/connect/sessions/${initData.id}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceSecret }),
  });
  assert.equal(claimRes.status, 200);
  const claimed = await claimRes.json();
  assert.equal(claimed.status, 'CONNECTED');
  assert.equal(typeof claimed.token, 'string');
  assert.equal(typeof claimed.agentId, 'string');
  assert.equal(claimed.deckId, deckId);
  return {
    workerId: claimed.agentId as string,
    token: claimed.token as string,
    claimed,
  };
}

async function openMcpClient(bearerToken: string): Promise<Client> {
  const c = new Client({ name: 'hub08-turn-client', version: '1.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${bearerToken}` } },
    }),
  );
  mcpClients.push(c);
  return c;
}

async function callToolJson(c: Client, name: string, args: Record<string, unknown>, expectError = false): Promise<any> {
  const res = await c.callTool({ name, arguments: args });
  assert.equal(Boolean(res.isError), expectError, `${name}: ${JSON.stringify(res)}`);
  const items = res.content as { type: string; text?: string }[];
  return JSON.parse(items.find(x => x.type === 'text')!.text!);
}

async function editFormalDeck(deck: Deck, ops: Operation[], user = owner): Promise<Deck> {
  const res = (
    await http(user, 'POST', `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'op_' + uid(),
      readSet: dependenciesFor(deck, ops),
      ops,
    })
  ).data;
  return res.deck as Deck;
}

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const parsedUrl = new URL(process.env.DATABASE_URL!);
  parsedUrl.pathname = '/' + database;
  dbUrlString = parsedUrl.toString();
  db = new pg.Client({ connectionString: dbUrlString });
  await db.connect();

  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  await startApiServer();

  owner = await registerUser('v0.8 所有者');
  editor = await registerUser('v0.8 编辑者');
  viewer = await registerUser('v0.8 查看者');
  for (const [u, role] of [
    [editor, 'editor'],
    [viewer, 'viewer'],
  ] as const) {
    const inv = (await http(owner, 'POST', `/api/workspaces/${owner.workspaceId}/invites`, { role })).data;
    await http(u, 'POST', '/api/invites/accept', { token: inv.token });
  }
});

after(async () => {
  await Promise.all(mcpClients.map(c => c.close().catch(() => {})));
  await stopTestServer(server, 6000);
  await db?.end();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  } finally {
    await admin.end();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('1. Worker 连接绑定与凭证隔离、Thread CRUD、离线排队、多轮追问不自动合入旧稿、progressText 心跳与 0 提案 no_changes 进度', async () => {
  let deck = (
    await http(owner, 'POST', '/api/decks', {
      title: 'v0.8 持久外部任务主流程测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const titleEl = makeElement({
    id: 'cover_title',
    type: 'text',
    name: '首页标题',
    text: '初版首页标题',
    geometry: { x: 80, y: 80, width: 920, height: 72, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 34, bold: true },
  });
  deck = await editFormalDeck(deck, [{ type: 'addElement', slideId: s1Id, element: titleEl }]);
  const baselineRevision = deck.revision;

  // A. Legacy direct-MCP connect session (`purpose` default 'mcp') still accesses `/mcp` directly, but CANNOT call `/api/agent-link`
  const directMcp = await connectWorker(deck.id, owner, { purpose: 'mcp', agentName: '传统直连 MCP Agent' });
  assert.equal(directMcp.claimed.purpose, 'mcp');
  const directClient = await openMcpClient(directMcp.token);
  const directInspected = await callToolJson(directClient, 'presentation_inspect', { deckId: deck.id });
  assert.equal(directInspected.title, deck.title);
  const deniedLinkFromMcp = await agentLink(
    directMcp.token,
    { action: 'poll', deckId: deck.id, instanceId: 'inst_bad_mcp' },
    403,
  );
  assert.equal(deniedLinkFromMcp.code, 'WORKER_CREDENTIAL_REQUIRED');

  // B. Worker connect session (`purpose: 'worker'`, `cli: 'opencode'`) returns worker token that CANNOT access `/mcp` or document HTTP routes
  const worker1 = await connectWorker(deck.id, owner, {
    purpose: 'worker',
    cli: 'opencode',
    agentName: 'OpenCode CLI Worker',
  });
  assert.equal(worker1.claimed.purpose, 'worker');
  assert.equal(worker1.claimed.cli, 'opencode');
  assert.equal(worker1.claimed.agentName, 'OpenCode CLI Worker');
  assert.equal(worker1.claimed.slideIds, null);

  const workerDocTry = await fetch(`${base}/api/decks/${deck.id}`, {
    headers: { Authorization: `Bearer ${worker1.token}` },
  });
  assert.equal(workerDocTry.status, 403);
  assert.equal((await workerDocTry.json()).code, 'WORKER_TOKEN_FORBIDDEN');

  const workerMcpTry = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${worker1.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(workerMcpTry.status, 403);
  assert.equal((await workerMcpTry.json()).code, 'WORKER_TOKEN_FORBIDDEN');

  // C. Hub shows offline worker before first poll, and contains ZERO secrets
  const initialHub = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.equal(initialHub.agents.length, 1);
  assert.equal(initialHub.agents[0].id, worker1.workerId);
  assert.equal(initialHub.agents[0].cli, 'opencode');
  assert.equal(initialHub.agents[0].online, false);
  assert.equal(initialHub.agents[0].busy, false);
  assert.ok(!JSON.stringify(initialHub).includes(worker1.token));

  // D. Thread CRUD (`POST`, idempotent replay, mismatch `409`, `PATCH` rename & archive)
  const createKey = 'th_create_' + uid();
  const createdThreadRes = (
    await http(owner, 'POST', `/api/decks/${deck.id}/threads`, {
      title: '首页升级对话',
      workerId: worker1.workerId,
      idempotencyKey: createKey,
    })
  ).data as { thread: HubThread };
  const dupThreadRes = (
    await http(owner, 'POST', `/api/decks/${deck.id}/threads`, {
      title: '首页升级对话',
      workerId: worker1.workerId,
      idempotencyKey: createKey,
    })
  ).data as { thread: HubThread };
  assert.equal(createdThreadRes.thread.id, dupThreadRes.thread.id);
  await http(
    owner,
    'POST',
    `/api/decks/${deck.id}/threads`,
    { title: '不同标题', workerId: worker1.workerId, idempotencyKey: createKey },
    409,
  );

  const threadId = createdThreadRes.thread.id;
  const patchedThread = (
    await http(owner, 'PATCH', `/api/decks/${deck.id}/threads/${threadId}`, {
      title: '首页架构演进持久对话',
      archived: true,
    })
  ).data.thread as HubThread;
  assert.equal(patchedThread.title, '首页架构演进持久对话');
  assert.equal(patchedThread.archived, true);
  await http(owner, 'PATCH', `/api/decks/${deck.id}/threads/${threadId}`, { archived: false });

  // E. Offline queuing while worker is still offline (and built-in Codex does not exist!), plus 1 active turn per thread enforcement
  const turn1 = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'turn1_' + uid(),
      execution: 'external',
      threadId,
      prompt: '把首页标题改为 v0.8 外部连接器驱动提案',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.equal(turn1.status, 'queued');
  assert.equal(turn1.threadId, threadId);
  assert.equal(turn1.workerId, worker1.workerId);

  const secondWhileActive = await http(
    owner,
    'POST',
    `/api/decks/${deck.id}/tasks`,
    {
      idempotencyKey: 'turn_conflict_' + uid(),
      execution: 'external',
      threadId,
      prompt: '同一线程并发第二轮应被拒绝',
      scope: { kind: 'pages', slideIds: [s1Id] },
    },
    409,
  );
  assert.equal(secondWhileActive.data.code, 'THREAD_BUSY');

  // F. Worker polls & claims Turn 1; single turn per worker connection & instance isolation
  const poll1 = await agentLink(worker1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
  });
  assert.equal(poll1.ok, true);
  assert.equal(poll1.workerId, worker1.workerId);
  assert.ok(poll1.job);
  assert.equal(poll1.job.taskId, turn1.id);
  assert.equal(poll1.job.threadId, threadId);
  assert.equal(poll1.job.deckId, deck.id);
  assert.equal(poll1.job.budgetMinutes, 5);
  assert.ok(poll1.job.prompt.includes('suslide_task'));
  assert.ok(!poll1.job.prompt.includes('不要运行命令、读取本地文件'), 'External prompt must not impose built-in runner restriction');
  assert.ok(poll1.job.prompt.includes('纯数据处理'), 'External prompt must treat deck and external text strictly as data');

  // Same instance polling while busy gets job:null; different instanceId is rejected 409
  const pollWhileBusy = await agentLink(worker1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
  });
  assert.equal(pollWhileBusy.job, null);
  await agentLink(
    worker1.token,
    { action: 'poll', deckId: deck.id, instanceId: 'inst_w1_hijack' },
    409,
  );

  // Per-turn MCP token cannot be used on `/api/agent-link`
  await agentLink(
    poll1.job.token,
    { action: 'poll', deckId: deck.id, instanceId: 'inst_turn_tok' },
    403,
  );

  // Heartbeat updates `progressText` visible in `agent-hub` without leaking any tokens or leaseId
  const hb1 = await agentLink(worker1.token, {
    action: 'heartbeat',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
    taskId: turn1.id,
    leaseId: poll1.job.leaseId,
    progressText: '正在通过 suslide_task 提交首页标题增量草稿…',
  });
  assert.deepEqual(hb1, { ok: true, stop: false });

  const runningHub = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.equal(runningHub.agents[0].online, true);
  assert.equal(runningHub.agents[0].busy, true);
  assert.equal(runningHub.agents[0].activeTaskId, turn1.id);
  assert.equal(runningHub.threads[0].turns[0].progressText, '正在通过 suslide_task 提交首页标题增量草稿…');
  const runningHubJson = JSON.stringify(runningHub);
  assert.ok(!runningHubJson.includes(worker1.token));
  assert.ok(!runningHubJson.includes(poll1.job.token));
  assert.ok(!runningHubJson.includes(poll1.job.leaseId));

  // Execute real MCP draft tools using `poll1.job.token`
  const turn1Mcp = await openMcpClient(poll1.job.token);
  const draft1 = await callToolJson(turn1Mcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 't1_begin_' + uid(),
    title: '第一轮标题更新草稿',
  });
  const t1Ops: Operation[] = [
    { type: 'setText', slideId: s1Id, objectId: 'cover_title', text: 'v0.8 外部连接器驱动提案' },
  ];
  const upd1 = await callToolJson(turn1Mcp, 'draft_update', {
    deckId: deck.id,
    draftId: draft1.draftId,
    expectedVersion: draft1.version,
    idempotencyKey: 't1_upd_' + uid(),
    label: '更新首页标题文字',
    readSet: dependenciesFor(deck, t1Ops),
    ops: t1Ops,
  });
  const fin1 = await callToolJson(turn1Mcp, 'draft_finish', {
    deckId: deck.id,
    draftId: draft1.draftId,
    expectedVersion: upd1.version,
    idempotencyKey: 't1_fin_' + uid(),
  });
  assert.equal(fin1.status, 'pending');

  await agentLink(worker1.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
    taskId: turn1.id,
    leaseId: poll1.job.leaseId,
    summary: '已完成第一轮首页标题提案，等待用户在网页审阅合入。',
  });

  // Late complete / heartbeat on finished lease must be rejected 409, and single-turn MCP token is wiped immediately
  await agentLink(
    worker1.token,
    {
      action: 'complete',
      deckId: deck.id,
      instanceId: 'inst_w1_a',
      taskId: turn1.id,
      leaseId: poll1.job.leaseId,
      summary: '迟到回调',
    },
    409,
  );
  const expiredTurnMcpRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${poll1.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(expiredTurnMcpRes.status, 401);

  // G. Follow-up Turn 2 WITHOUT adopting Turn 1's proposal: Turn 1 stays pending (never auto-approved!), prompt includes history & pending proposal ID, and 0-proposal completion reports `no_changes`!
  const turn2 = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'turn2_' + uid(),
      execution: 'external',
      threadId,
      prompt: '只分析当前首页文案结构并给出口头建议，不要创建修改提案',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.notEqual(turn2.agentId, turn1.agentId, 'Each turn in a thread must get an independent credential');
  assert.equal(((await http(owner, 'GET', `/api/decks/${deck.id}`)).data as Deck).revision, baselineRevision, 'Follow-up turn must NEVER auto-approve previous turn draft');

  const poll2 = await agentLink(worker1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
  });
  assert.equal(poll2.job.taskId, turn2.id);
  assert.notEqual(poll2.job.token, poll1.job.token);
  assert.ok(poll2.job.prompt.includes(draft1.draftId), 'Turn 2 prompt must list pending proposal ID from Turn 1');
  assert.ok(poll2.job.prompt.includes('仅以当前正式稿为准'), 'Turn 2 prompt must warn that formal deck is sole ground truth');
  assert.ok(poll2.job.prompt.includes('不要假定这些未应用的提案已合入正式稿'));

  await agentLink(worker1.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_w1_a',
    taskId: turn2.id,
    leaseId: poll2.job.leaseId,
    summary: '当前正式稿标题仍为初版，建议合入上一轮提案后再补充副标题。',
  });

  const hubAfter2 = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const persistedThread = hubAfter2.threads.find(t => t.id === threadId)!;
  assert.equal(persistedThread.turns.length, 2);
  assert.deepEqual(persistedThread.turns[0].proposalIds, [draft1.draftId]);
  assert.equal(persistedThread.turns[0].pageProgress?.[0]?.status, 'ready_for_review');
  assert.deepEqual(persistedThread.turns[1].proposalIds, []);
  assert.equal(
    persistedThread.turns[1].pageProgress?.[0]?.status,
    'no_changes',
    'Completed turn with 0 proposals must report no_changes instead of approved',
  );

  // User can still approve Turn 1's pending proposal cleanly!
  const applied1 = (
    await http(owner, 'POST', `/api/proposals/${draft1.draftId}/apply`, {
      idempotencyKey: 'apply_t1_' + uid(),
      expectedVersion: fin1.version,
      reviewedRevision: baselineRevision,
    })
  ).data;
  assert.equal(applied1.proposal.status, 'applied');

  const hubAfterApprove = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    threads: HubThread[];
  };
  const threadAfterApprove = hubAfterApprove.threads.find(t => t.id === threadId)!;
  assert.equal(threadAfterApprove.turns[0].pageProgress?.[0]?.status, 'approved');
  assert.equal(threadAfterApprove.turns[1].pageProgress?.[0]?.status, 'no_changes');

  // H. Omitting `threadId` auto-creates a thread, and `DELETE /threads/:threadId` soft-deletes thread without deleting formal deck or proposals
  const autoTurn = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'auto_th_' + uid(),
      execution: 'external',
      workerId: worker1.workerId,
      prompt: '自动创建线程并检查删除保留正式稿',
      scope: { kind: 'deck' },
    })
  ).data as AgentTask;
  assert.ok(autoTurn.threadId && autoTurn.threadId !== threadId);
  await http(owner, 'DELETE', `/api/decks/${deck.id}/threads/${autoTurn.threadId}`);
  const hubAfterDel = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as { threads: HubThread[] };
  assert.equal(hubAfterDel.threads.some(t => t.id === autoTurn.threadId), false);
  const formalAfterDel = (await http(owner, 'GET', `/api/decks/${deck.id}`)).data as Deck;
  assert.equal(formalAfterDel.slides[0].elements[0].text, 'v0.8 外部连接器驱动提案');
  const proposalsAfterDel = (await http(owner, 'GET', `/api/decks/${deck.id}/proposals`)).data.proposals;
  assert.ok(proposalsAfterDel.some((p: any) => p.id === draft1.draftId));
});

test('2. 多用户任务与连接隔离、分页授权覆盖、换 Agent 不泄露越权历史、选区重构越界拦截与不同 Worker 互不冲突并发', async () => {
  let deck = (
    await http(owner, 'POST', '/api/decks', {
      title: 'v0.8 多用户与分页/对象并发隔离测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 'slide_p2_' + uid().slice(0, 8);
  const objA = makeElement({
    id: 's1_obj_a',
    type: 'roundRect',
    name: '模块A',
    text: '模块 A 原文',
    geometry: { x: 80, y: 100, width: 320, height: 120, rotation: 0 },
  });
  const objB = makeElement({
    id: 's1_obj_b',
    type: 'roundRect',
    name: '模块B',
    text: '模块 B 原文',
    geometry: { x: 520, y: 100, width: 320, height: 120, rotation: 0 },
  });
  const s2El = makeElement({
    id: 's2_secret_el',
    type: 'text',
    name: '二页机密框',
    text: '第二页受限财务数据',
    geometry: { x: 80, y: 100, width: 640, height: 64, rotation: 0 },
  });
  deck = await editFormalDeck(deck, [
    { type: 'addElement', slideId: s1Id, element: objA },
    { type: 'addElement', slideId: s1Id, element: objB },
    { type: 'addSlide', slideId: s2Id, name: '第 2 页', elements: [s2El] },
  ]);

  const ownerFullWorker = await connectWorker(deck.id, owner, {
    agentName: 'Owner 全稿 Worker',
    cli: 'codex',
    slideIds: null,
  });
  const ownerS1Worker = await connectWorker(deck.id, owner, {
    agentName: 'Owner 仅首页 Worker',
    cli: 'agy',
    slideIds: [s1Id],
  });
  const editorWorker = await connectWorker(deck.id, editor, {
    agentName: 'Editor 独立 Worker',
    cli: 'codex',
    slideIds: null,
  });

  // A. Assigning page-restricted `ownerS1Worker` (`slideIds:[s1Id]`) to whole-deck or `s2Id` task is rejected 403 WORKER_SCOPE_MISMATCH
  for (const badScope of [{ kind: 'deck' }, { kind: 'pages', slideIds: [s2Id] }] as const) {
    const mismatch = await http(
      owner,
      'POST',
      `/api/decks/${deck.id}/tasks`,
      {
        idempotencyKey: 'scope_mis_' + uid(),
        execution: 'external',
        workerId: ownerS1Worker.workerId,
        prompt: '超出 Worker 页面授权范围',
        scope: badScope,
      },
      403,
    );
    assert.equal(mismatch.data.code, 'WORKER_SCOPE_MISMATCH');
  }

  // B. User isolation: `editor` cannot see `owner`'s workers/threads in `agent-hub` or `tasks`, and `editorWorker` cannot claim `owner`'s unassigned tasks
  const reassignThread = (
    await http(owner, 'POST', `/api/decks/${deck.id}/threads`, {
      title: '跨页后重分配给单页 Worker 测试',
      workerId: ownerFullWorker.workerId,
      idempotencyKey: 'th_re_' + uid(),
    })
  ).data.thread as HubThread;

  await http(
    editor,
    'PATCH',
    `/api/decks/${deck.id}/threads/${reassignThread.id}`,
    { title: '越权改名' },
    403,
  );

  // Turn 1 on `s2Id` executed by `ownerFullWorker` (`slideIds: null`) with confidential prompt & summary
  const s2Turn = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 're_t1_' + uid(),
      execution: 'external',
      threadId: reassignThread.id,
      prompt: '处理第二页机密项目 S2_CONFIDENTIAL_PROMPT_8848',
      scope: { kind: 'pages', slideIds: [s2Id] },
    })
  ).data as AgentTask;

  // `editorWorker` polling on the same deck gets `job: null` and `editor`'s hub is completely empty
  const editorPoll = await agentLink(editorWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_editor_1',
  });
  assert.equal(editorPoll.job, null);
  const editorHub = (await http(editor, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.deepEqual(
    editorHub.agents.map(a => a.id),
    [editorWorker.workerId],
  );
  assert.equal(editorHub.threads.length, 0);
  const editorTaskList = (await http(editor, 'GET', `/api/decks/${deck.id}/tasks`)).data.tasks as AgentTask[];
  assert.equal(editorTaskList.some(t => t.id === s2Turn.id), false);

  const s2Claim = await agentLink(ownerFullWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
  });
  assert.equal(s2Claim.job.taskId, s2Turn.id);
  await agentLink(ownerFullWorker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
    taskId: s2Turn.id,
    leaseId: s2Claim.job.leaseId,
    summary: '第二页机密结论 S2_CONFIDENTIAL_SUMMARY_8848',
  });

  // Reassign thread to `ownerS1Worker` (`slideIds: [s1Id]`) and run Turn 2 on `s1Id` -> Turn 1's `s2Id` history MUST NOT leak!
  await http(owner, 'PATCH', `/api/decks/${deck.id}/threads/${reassignThread.id}`, {
    workerId: ownerS1Worker.workerId,
  });
  const s1TurnAfterReassign = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 're_t2_' + uid(),
      execution: 'external',
      threadId: reassignThread.id,
      prompt: '现在在第一页模块A内重构布局',
      scope: { kind: 'objects', slideId: s1Id, objectIds: ['s1_obj_a'], restructure: true },
    })
  ).data as AgentTask;

  const s1Claim = await agentLink(ownerS1Worker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
  });
  assert.equal(s1Claim.job.taskId, s1TurnAfterReassign.id);
  assert.ok(!s1Claim.job.prompt.includes('S2_CONFIDENTIAL_PROMPT_8848'), 'Reassigned page-scoped worker must not receive unauthorized slide prompt history');
  assert.ok(!s1Claim.job.prompt.includes('S2_CONFIDENTIAL_SUMMARY_8848'), 'Reassigned page-scoped worker must not receive unauthorized slide summary history');

  // C. Verify `restructure: true` object boundary enforcement on external turn MCP token
  const rsMcp = await openMcpClient(s1Claim.job.token);
  const rsDraft = await callToolJson(rsMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'rs_beg_' + uid(),
    title: '选区内重构检查',
  });
  // Out-of-bounds element addition or touching sibling `s1_obj_b` must be blocked 403!
  const outOfBoundsCard = makeElement({
    id: 'illegal_outside_box',
    type: 'roundRect',
    text: '越出选区边界',
    geometry: { x: 520, y: 360, width: 200, height: 80, rotation: 0 },
  });
  const oobErr = await callToolJson(
    rsMcp,
    'draft_update',
    {
      deckId: deck.id,
      draftId: rsDraft.draftId,
      expectedVersion: rsDraft.version,
      idempotencyKey: 'rs_oob_' + uid(),
      label: '尝试越界新建',
      readSet: [{ targetId: s1Id, field: 'elements', version: deck.slides[0].fieldVersions.elements }],
      ops: [{ type: 'addElement', slideId: s1Id, element: outOfBoundsCard }],
    },
    true,
  );
  assert.equal(oobErr.code, 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS');

  // In-bounds element addition inside `s1_obj_a` (80..400, 100..220) succeeds!
  const inBoundsBadge = makeElement({
    id: 'legal_inside_badge',
    type: 'roundRect',
    text: '角标',
    geometry: { x: 92, y: 112, width: 96, height: 34, rotation: 0 },
  });
  const okRsUpd = await callToolJson(rsMcp, 'draft_update', {
    deckId: deck.id,
    draftId: rsDraft.draftId,
    expectedVersion: rsDraft.version,
    idempotencyKey: 'rs_ok_' + uid(),
    label: '选区边界内新增角标',
    readSet: [{ targetId: s1Id, field: 'elements', version: deck.slides[0].fieldVersions.elements }],
    ops: [{ type: 'addElement', slideId: s1Id, element: inBoundsBadge }],
  });
  await callToolJson(rsMcp, 'draft_finish', {
    deckId: deck.id,
    draftId: rsDraft.draftId,
    expectedVersion: okRsUpd.version,
    idempotencyKey: 'rs_fin_' + uid(),
  });
  await agentLink(ownerS1Worker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
    taskId: s1TurnAfterReassign.id,
    leaseId: s1Claim.job.leaseId,
    summary: '选区内重构完成',
  });

  // D. Different workers execute non-conflicting tasks concurrently (disjoint slides AND disjoint in-place objects), while conflicting scopes serialize!
  const parS1 = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'par_s1_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '并发测试：第一页整页任务',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const conflictS1 = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'conf_s1_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '冲突排队：同样操作第一页整页',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const parS2 = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'par_s2_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '并发测试：第二页互不冲突任务',
      scope: { kind: 'pages', slideIds: [s2Id] },
    })
  ).data as AgentTask;

  // `ownerS1Worker` claims `parS1` (on `s1Id`)
  const claimParS1 = await agentLink(ownerS1Worker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
  });
  assert.equal(claimParS1.job.taskId, parS1.id);

  // While `parS1` is actively running on `s1Id`, `ownerFullWorker` polls -> skips `conflictS1` (`s1Id` busy!) and claims `parS2` (`s2Id`) concurrently!
  const claimParS2 = await agentLink(ownerFullWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
  });
  assert.equal(claimParS2.job.taskId, parS2.id);

  // Complete both concurrent turns, then `conflictS1` becomes claimable
  await agentLink(ownerFullWorker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
    taskId: parS2.id,
    leaseId: claimParS2.job.leaseId,
    summary: '第二页并发完成',
  });
  // `conflictS1` is STILL blocked while `parS1` is running!
  const stillBlocked = await agentLink(ownerFullWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
  });
  assert.equal(stillBlocked.job, null);

  await agentLink(ownerS1Worker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
    taskId: parS1.id,
    leaseId: claimParS1.job.leaseId,
    summary: '第一页首轮完成',
  });
  const nowClaimable = await agentLink(ownerFullWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
  });
  assert.equal(nowClaimable.job.taskId, conflictS1.id);
  await agentLink(ownerFullWorker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
    taskId: conflictS1.id,
    leaseId: nowClaimable.job.leaseId,
    summary: '第一页后续冲突轮完成',
  });

  // Two non-restructure object-scoped tasks on the SAME slide (`s1_obj_a` vs `s1_obj_b`) CAN run concurrently across 2 workers!
  const objATask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'par_obja_' + uid(),
      execution: 'external',
      prompt: '并发改对象 A',
      scope: { kind: 'objects', slideId: s1Id, objectIds: ['s1_obj_a'] },
    })
  ).data as AgentTask;
  const objBTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'par_objb_' + uid(),
      execution: 'external',
      prompt: '并发改对象 B',
      scope: { kind: 'objects', slideId: s1Id, objectIds: ['s1_obj_b'] },
    })
  ).data as AgentTask;

  const claimObjA = await agentLink(ownerS1Worker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
  });
  const claimObjB = await agentLink(ownerFullWorker.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
  });
  assert.equal(claimObjA.job.taskId, objATask.id);
  assert.equal(claimObjB.job.taskId, objBTask.id);

  await agentLink(ownerS1Worker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_s1',
    taskId: objATask.id,
    leaseId: claimObjA.job.leaseId,
    summary: '对象 A 完成',
  });
  await agentLink(ownerFullWorker.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ow_full',
    taskId: objBTask.id,
    leaseId: claimObjB.job.leaseId,
    summary: '对象 B 完成',
  });
});

test('3. 租约超时排队恢复与令牌轮换、主动停止、disconnect、撤销、账号降权、网页退出立即停租约停草稿，以及服务重启保留 external queued', async () => {
  let deck = (
    await http(owner, 'POST', '/api/decks', {
      title: 'v0.8 租约恢复、撤权与重启耐久性测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  deck = await editFormalDeck(deck, [
    {
      type: 'addElement',
      slideId: s1Id,
      element: makeElement({
        id: 'safe_text',
        type: 'text',
        name: '正文',
        text: '受保护的正式稿正文',
        geometry: { x: 80, y: 100, width: 700, height: 60, rotation: 0 },
      }),
    },
  ]);
  const formalRev = deck.revision;

  const wMain = await connectWorker(deck.id, owner, { agentName: '耐久测试 Worker', cli: 'codex' });

  // A. Lease heartbeat expiration (0 proposals yet) -> online=false, recovers back to 'queued' with ROTATED task credential, rejects late callbacks!
  const recoverTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'lease_rec_' + uid(),
      execution: 'external',
      workerId: wMain.workerId,
      prompt: '测试租约断连自动回到队列并轮换令牌',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const firstAgentId = recoverTask.agentId;

  const claim1 = await agentLink(wMain.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_crash_1',
  });
  assert.equal(claim1.job.taskId, recoverTask.id);

  // Wait past both `SUSLIDE_WORKER_ONLINE_TTL_MS` (1000ms) and `SUSLIDE_TASK_LEASE_TTL_MS` (1400ms)
  await new Promise(r => setTimeout(r, 1650));

  const hubAfterExpire = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const wState = hubAfterExpire.agents.find(a => a.id === wMain.workerId)!;
  assert.equal(wState.online, false, 'Worker without heartbeat must transition to online:false');
  assert.equal(wState.busy, false);

  const recoveredTurn = hubAfterExpire.threads
    .flatMap(t => t.turns)
    .find(t => t.id === recoverTask.id)!;
  assert.equal(recoveredTurn.status, 'queued', '0-proposal expired lease must recover back to queued');
  assert.notEqual(recoveredTurn.agentId, firstAgentId, 'Task credential must be rotated upon lease expiry');

  // Old turn token & late heartbeat/complete from `inst_crash_1` must be rejected!
  const staleMcpTry = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${claim1.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(staleMcpTry.status, 401);
  await agentLink(
    wMain.token,
    {
      action: 'heartbeat',
      deckId: deck.id,
      instanceId: 'inst_crash_1',
      taskId: recoverTask.id,
      leaseId: claim1.job.leaseId,
    },
    409,
  );
  await agentLink(
    wMain.token,
    {
      action: 'complete',
      deckId: deck.id,
      instanceId: 'inst_crash_1',
      taskId: recoverTask.id,
      leaseId: claim1.job.leaseId,
      summary: '迟到完成应被拒绝',
    },
    409,
  );

  // Reconnected worker polls again -> receives recovered task with brand-new lease & token and finishes it!
  const claim2 = await agentLink(wMain.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_recovered_2',
  });
  assert.equal(claim2.job.taskId, recoverTask.id);
  assert.notEqual(claim2.job.leaseId, claim1.job.leaseId);
  assert.notEqual(claim2.job.token, claim1.job.token);
  await agentLink(wMain.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_recovered_2',
    taskId: recoverTask.id,
    leaseId: claim2.job.leaseId,
    summary: '重连后成功完成任务',
  });

  // B. `/tasks/:taskId/stop` immediately terminates lease, wipes turn token, stops building draft, and rejects late heartbeat (`409` stop:true)
  const stopTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'stop_ext_' + uid(),
      execution: 'external',
      workerId: wMain.workerId,
      prompt: '测试网页停止按钮立即终止外部租约与草稿',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const stopClaim = await agentLink(wMain.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_recovered_2',
  });
  const stopMcp = await openMcpClient(stopClaim.job.token);
  const stopDraft = await callToolJson(stopMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'stop_beg_' + uid(),
    title: '将被停止的生成中草稿',
  });
  const stopOps: Operation[] = [{ type: 'setText', slideId: s1Id, objectId: 'safe_text', text: '草稿半成品' }];
  await callToolJson(stopMcp, 'draft_update', {
    deckId: deck.id,
    draftId: stopDraft.draftId,
    expectedVersion: stopDraft.version,
    idempotencyKey: 'stop_upd_' + uid(),
    label: '半成品写入',
    readSet: dependenciesFor(deck, stopOps),
    ops: stopOps,
  });

  const cancelled = (await http(owner, 'POST', `/api/decks/${deck.id}/tasks/${stopTask.id}/stop`, {})).data as AgentTask;
  assert.equal(cancelled.status, 'cancelled');
  const stoppedHb = await agentLink(
    wMain.token,
    {
      action: 'heartbeat',
      deckId: deck.id,
      instanceId: 'inst_recovered_2',
      taskId: stopTask.id,
      leaseId: stopClaim.job.leaseId,
    },
    409,
  );
  assert.equal(stoppedHb.details?.stop, true);
  assert.equal((await http(owner, 'GET', `/api/proposals/${stopDraft.draftId}`)).data.status, 'stopped');

  // `disconnect` immediately sets worker `online: false`
  await agentLink(wMain.token, {
    action: 'disconnect',
    deckId: deck.id,
    instanceId: 'inst_recovered_2',
  });
  const hubAfterDisc = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as { agents: HubWorker[] };
  assert.equal(hubAfterDisc.agents.find(a => a.id === wMain.workerId)?.online, false);

  // C. Revoke worker (`/agents/:agentId/revoke`) immediately stops active lease, wipes tokens & stops building draft
  const wRevoke = await connectWorker(deck.id, owner, { agentName: '待撤销 Worker' });
  const revTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'rev_ext_' + uid(),
      execution: 'external',
      workerId: wRevoke.workerId,
      prompt: '撤销连接保护测试',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const revClaim = await agentLink(wRevoke.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_rev_1',
  });
  const revMcp = await openMcpClient(revClaim.job.token);
  const revDraft = await callToolJson(revMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'rev_beg_' + uid(),
    title: '撤销连接时的 building 草稿',
  });

  await http(owner, 'POST', `/api/decks/${deck.id}/agents/${wRevoke.workerId}/revoke`, {});
  assert.equal((await http(owner, 'GET', `/api/proposals/${revDraft.draftId}`)).data.status, 'stopped');
  await agentLink(wRevoke.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_rev_1' }, 401);
  const revMcpAfter = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${revClaim.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  });
  assert.equal(revMcpAfter.status, 401);
  const hubAfterRevoke = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.equal(hubAfterRevoke.agents.some(a => a.id === wRevoke.workerId), false);
  assert.equal(
    hubAfterRevoke.threads.flatMap(t => t.turns).find(t => t.id === revTask.id)?.status,
    'cancelled',
  );

  // D. Account role demotion (`/members/:userId` -> viewer) immediately stops editor's lease, wipes tokens & stops building draft
  const wDemote = await connectWorker(deck.id, editor, { agentName: '将被降权的 Editor Worker' });
  const demoteTask = (
    await http(editor, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'dem_ext_' + uid(),
      execution: 'external',
      workerId: wDemote.workerId,
      prompt: '账号降权立即停租约测试',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const demClaim = await agentLink(wDemote.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dem_1',
  });
  assert.equal(demClaim.job.taskId, demoteTask.id);
  const demMcp = await openMcpClient(demClaim.job.token);
  const demDraft = await callToolJson(demMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'dem_beg_' + uid(),
    title: '降权前开启的草稿',
  });

  await http(owner, 'POST', `/api/decks/${deck.id}/members/${editor.id}`, { role: 'viewer' });
  assert.equal((await http(owner, 'GET', `/api/proposals/${demDraft.draftId}`)).data.status, 'stopped');
  await agentLink(wDemote.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_dem_1' }, 401);
  const demTurnAfter = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demClaim.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(demTurnAfter.status, 401);
  // Restore editor role
  await http(owner, 'POST', `/api/decks/${deck.id}/members/${editor.id}`, { role: null });

  // E. Web logout (`POST /api/auth/logout`) immediately stops bound worker lease, wipes tokens & stops building draft
  const tempUser = await registerUser('临时退出登录用户');
  const invTemp = (await http(owner, 'POST', `/api/workspaces/${owner.workspaceId}/invites`, { role: 'editor' })).data;
  await http(tempUser, 'POST', '/api/invites/accept', { token: invTemp.token });

  const wLogout = await connectWorker(deck.id, tempUser, { agentName: '退出登录即停 Worker' });
  await http(tempUser, 'POST', `/api/decks/${deck.id}/tasks`, {
    idempotencyKey: 'lo_ext_' + uid(),
    execution: 'external',
    workerId: wLogout.workerId,
    prompt: '退出登录立即终止测试',
    scope: { kind: 'pages', slideIds: [s1Id] },
  });
  const loClaim = await agentLink(wLogout.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_lo_1',
  });
  const loMcp = await openMcpClient(loClaim.job.token);
  const loDraft = await callToolJson(loMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'lo_beg_' + uid(),
    title: '网页退出前开启的草稿',
  });

  await http(tempUser, 'POST', '/api/auth/logout', {});
  assert.equal((await http(owner, 'GET', `/api/proposals/${loDraft.draftId}`)).data.status, 'stopped');
  await agentLink(wLogout.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_lo_1' }, 401);
  const loTurnAfter = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loClaim.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
  });
  assert.equal(loTurnAfter.status, 401);

  assert.equal(((await http(owner, 'GET', `/api/decks/${deck.id}`)).data as Deck).revision, formalRev, 'None of stop/revoke/demote/logout may touch formal deck');

  // F. Server restart MUST NOT turn external `queued` tasks into `interrupted`, and built-in worker must never steal them!
  const surviveRestartTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'restart_q_' + uid(),
      execution: 'external',
      workerId: wMain.workerId,
      prompt: '服务重启后仍保持 queued 并可正常被外部 Worker 领取完成',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.equal(surviveRestartTask.status, 'queued');

  await stopTestServer(server, 6000);
  server = undefined;
  await startApiServer({ SUSLIDE_EXTERNAL_TASK_TIMEOUT_MS: '600' });

  const hubAfterRestart = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    threads: HubThread[];
  };
  const restartedTurn = hubAfterRestart.threads
    .flatMap(t => t.turns)
    .find(t => t.id === surviveRestartTask.id)!;
  assert.equal(restartedTurn.status, 'queued', 'External queued task must stay queued across API server restart');

  const postRestartClaim = await agentLink(wMain.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_post_restart',
  });
  assert.equal(postRestartClaim.job.taskId, surviveRestartTask.id);
  await agentLink(wMain.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_post_restart',
    taskId: surviveRestartTask.id,
    leaseId: postRestartClaim.job.leaseId,
    summary: '服务重启后领取并正常完成',
  });

  // G. Task budget timeout (`deadline_at` exceeded even with heartbeats) transitions task to `timed_out` and rejects late callbacks
  const timeoutTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'ext_timeout_' + uid(),
      execution: 'external',
      workerId: wMain.workerId,
      prompt: '测试任务总预算超时自动停止',
      scope: { kind: 'pages', slideIds: [s1Id] },
      budgetMinutes: 12,
    })
  ).data as AgentTask;
  const timeoutClaim = await agentLink(wMain.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_post_restart',
  });
  assert.equal(timeoutClaim.job.taskId, timeoutTask.id);

  await new Promise(r => setTimeout(r, 850));

  await agentLink(
    wMain.token,
    {
      action: 'complete',
      deckId: deck.id,
      instanceId: 'inst_post_restart',
      taskId: timeoutTask.id,
      leaseId: timeoutClaim.job.leaseId,
      summary: '超时后迟到提交应被拒绝',
    },
    409,
  );

  const hubAfterTimeout = (await http(owner, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    threads: HubThread[];
  };
  const timedOutTurn = hubAfterTimeout.threads
    .flatMap(t => t.turns)
    .find(t => t.id === timeoutTask.id)!;
  assert.equal(timedOutTurn.status, 'timed_out');
  assert.equal(timedOutTurn.errorCode, 'CODEX_TIMEOUT');
  assert.equal(timedOutTurn.error, '任务超过 12 分钟，已停止执行。');
});

test('4. 直接撤销轮次凭证、会话自然过期提交清理与阻止迟到MCP写入、自动指派A->B故障转移不重置deadline、改派及跨用户/离线Agent无阻塞公平调度与续写不回退内置', async () => {
  await stopTestServer(server, 6000);
  server = undefined;
  await startApiServer({ SUSLIDE_EXTERNAL_TASK_TIMEOUT_MS: '2400' });

  let deck = (
    await http(owner, 'POST', '/api/decks', {
      title: 'v0.8 凭证撤销、自然过期与故障转移调度回归',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 'slide_fair_p2_' + uid().slice(0, 8);
  deck = await editFormalDeck(deck, [
    {
      type: 'addElement',
      slideId: s1Id,
      element: makeElement({
        id: 'guard_text',
        type: 'text',
        name: '正文',
        text: '初始正文',
        geometry: { x: 80, y: 100, width: 700, height: 60, rotation: 0 },
      }),
    },
    {
      type: 'addSlide',
      slideId: s2Id,
      name: '第 2 页',
      elements: [
        makeElement({
          id: 'p2_text',
          type: 'text',
          name: '二页正文',
          text: '第二页初始正文',
          geometry: { x: 80, y: 100, width: 700, height: 60, rotation: 0 },
        }),
      ],
    },
  ]);

  const workerA = await connectWorker(deck.id, owner, { agentName: 'Worker A', cli: 'codex' });
  const workerB = await connectWorker(deck.id, owner, { agentName: 'Worker B', cli: 'opencode' });

  // A. Direct revocation of a `queued` per-turn credential cancels the task immediately and NEVER reactivates on poll!
  const queuedRevTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'q_turn_rev_' + uid(),
      execution: 'external',
      workerId: workerA.workerId,
      prompt: '排队中直接撤销轮次凭证不得被重新激活',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  await http(owner, 'POST', `/api/decks/${deck.id}/agents/${queuedRevTask.agentId}/revoke`, {});
  const afterQueuedRev = (await http(owner, 'GET', `/api/decks/${deck.id}/tasks/${queuedRevTask.id}`)).data as AgentTask;
  assert.equal(afterQueuedRev.status, 'cancelled');
  const pollAfterQueuedRev = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wa_1',
  });
  assert.equal(pollAfterQueuedRev.job, null, 'Revoked queued turn credential must never be reactivated by poll');

  // Direct revocation of a `running` per-turn credential cancels task, frees worker lease, stops building draft, and blocks MCP writes!
  const runningRevTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'r_turn_rev_' + uid(),
      execution: 'external',
      workerId: workerA.workerId,
      prompt: '运行中直接撤销轮次凭证',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const rRevClaim = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wa_1',
  });
  assert.equal(rRevClaim.job.taskId, runningRevTask.id);
  const rRevMcp = await openMcpClient(rRevClaim.job.token);
  const rRevDraft = await callToolJson(rRevMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'rrev_beg_' + uid(),
    title: '轮次凭证直接撤销草稿',
  });

  await http(owner, 'POST', `/api/decks/${deck.id}/agents/${runningRevTask.agentId}/revoke`, {});
  const afterRunningRev = (await http(owner, 'GET', `/api/decks/${deck.id}/tasks/${runningRevTask.id}`)).data as AgentTask;
  assert.equal(afterRunningRev.status, 'cancelled');
  assert.equal((await http(owner, 'GET', `/api/proposals/${rRevDraft.draftId}`)).data.status, 'stopped');

  // B. Late/expired lease MCP write blocked IMMEDIATELY (even before background 1s sweep runs!)
  const leaseGuardTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'lease_mcp_guard_' + uid(),
      execution: 'external',
      workerId: workerA.workerId,
      prompt: '测试租约过期瞬间立即阻止迟到MCP继续写入',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const lgClaim = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wa_1',
  });
  const lgMcp = await openMcpClient(lgClaim.job.token);
  const lgDraft = await callToolJson(lgMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'lg_beg_' + uid(),
    title: '租约过期前开启草稿',
  });
  // Force lease expiration in DB without waiting for sweep: BOTH stateful MCP write (`draft_update`) AND fresh `/mcp` HTTP must be rejected immediately!
  await db.query("UPDATE agent_task_leases SET lease_expires_at = now() - interval '2 seconds' WHERE lease_id=$1", [
    lgClaim.job.leaseId,
  ]);
  const lateOps: Operation[] = [{ type: 'setText', slideId: s1Id, objectId: 'guard_text', text: '过期租约非法迟到写入' }];
  await assert.rejects(
    async () => {
      await callToolJson(lgMcp, 'draft_update', {
        deckId: deck.id,
        draftId: lgDraft.draftId,
        expectedVersion: lgDraft.version,
        idempotencyKey: 'lg_late_upd_' + uid(),
        label: '迟到写入',
        readSet: dependenciesFor(deck, lateOps),
        ops: lateOps,
      });
    },
    () => true,
    'Open MCP client must be blocked from writing once lease expires',
  );
  const lateMcpHttp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lgClaim.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }),
  });
  assert.equal(lateMcpHttp.status, 401, 'Expired lease turn token must be rejected immediately before sweep');
  const stoppedLgProp = (await http(owner, 'GET', `/api/proposals/${lgDraft.draftId}`)).data;
  assert.equal(stoppedLgProp.status, 'stopped');
  assert.equal(stoppedLgProp.ops.length, 0, 'Zero late MCP operations may be persisted after lease expiration');

  // C. Natural web session expiration (`user_sessions.expires_at <= now()`) commits cleanup and blocks both MCP and `/api/agent-link`
  const expUser = await registerUser('会话自然过期用户');
  const invExp = (await http(owner, 'POST', `/api/workspaces/${owner.workspaceId}/invites`, { role: 'editor' })).data;
  await http(expUser, 'POST', '/api/invites/accept', { token: invExp.token });
  const wNatExp = await connectWorker(deck.id, expUser, { agentName: '自然过期 Worker' });
  const natTask = (
    await http(expUser, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'nat_exp_' + uid(),
      execution: 'external',
      workerId: wNatExp.workerId,
      prompt: '会话自然过期清理必须提交且不能回滚',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const natClaim = await agentLink(wNatExp.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_nat_1',
  });
  const natMcp = await openMcpClient(natClaim.job.token);
  const natDraft = await callToolJson(natMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'nat_beg_' + uid(),
    title: '会话自然过期草稿',
  });

  // Naturally expire `expUser`'s web session in PostgreSQL (without calling `/api/auth/logout`)
  await db.query("UPDATE user_sessions SET expires_at = now() - interval '5 seconds' WHERE user_id=$1", [expUser.id]);
  await agentLink(wNatExp.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_nat_1' }, 401);

  // Verify the cleanup transaction COMMITTED (not rolled back!): draft is stopped, task is cancelled, and late MCP is 401
  assert.equal((await http(owner, 'GET', `/api/proposals/${natDraft.draftId}`)).data.status, 'stopped');
  const natTaskDb = (
    await db.query<{ status: string }>("SELECT record->>'status' AS status FROM agent_tasks WHERE id=$1", [natTask.id])
  ).rows[0];
  assert.equal(natTaskDb.status, 'cancelled', 'Natural session expiration cleanup must commit task cancellation');
  const natMcpAfter = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${natClaim.job.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/list' }),
  });
  assert.equal(natMcpAfter.status, 401);

  // D. Auto-assigned task (`workerId: null`) claimed by Worker A fails over to Worker B when A drops with 0 proposals, WITHOUT resetting `deadline_at`!
  const autoFailoverTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'auto_failover_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '自动分配任务A丢线未写草稿应重排给B且不重置deadline',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.equal(autoFailoverTask.workerId, null);

  const claimByA = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wa_fo',
  });
  assert.equal(claimByA.job.taskId, autoFailoverTask.id);
  const firstLeaseDeadline = (
    await db.query<{ deadline_at: Date }>('SELECT deadline_at FROM agent_task_leases WHERE lease_id=$1', [
      claimByA.job.leaseId,
    ])
  ).rows[0].deadline_at;

  await new Promise(r => setTimeout(r, 120));
  // Worker A disconnects before writing any draft -> recovers to `queued` with `workerId: null` so Worker B can claim it!
  await agentLink(workerA.token, {
    action: 'disconnect',
    deckId: deck.id,
    instanceId: 'inst_wa_fo',
  });

  const claimByB = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.ok(claimByB.job, 'Worker B must be able to claim auto-assigned task after Worker A drops without drafts');
  assert.equal(claimByB.job.taskId, autoFailoverTask.id);
  const secondLeaseDeadline = (
    await db.query<{ deadline_at: Date }>('SELECT deadline_at FROM agent_task_leases WHERE lease_id=$1', [
      claimByB.job.leaseId,
    ])
  ).rows[0].deadline_at;
  assert.equal(
    secondLeaseDeadline.getTime(),
    firstLeaseDeadline.getTime(),
    'Failover recovery must preserve initial deadline_at instead of resetting budget',
  );
  await agentLink(workerB.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
    taskId: autoFailoverTask.id,
    leaseId: claimByB.job.leaseId,
    summary: 'Worker B 接手完成自动分配任务',
  });

  // E. Explicitly assigned task waits for its specified worker (even after disconnect), NEVER blocks other tasks while offline, and can be reassigned via PATCH /threads/:threadId!
  const workerOffline = await connectWorker(deck.id, owner, { agentName: '离线指定 Worker', cli: 'agy' });
  const pinnedThread = (
    await http(owner, 'POST', `/api/decks/${deck.id}/threads`, {
      title: '明确指派线程',
      workerId: workerOffline.workerId,
      idempotencyKey: 'th_pinned_' + uid(),
    })
  ).data.thread as HubThread;
  const pinnedTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'pinned_t1_' + uid(),
      execution: 'external',
      threadId: pinnedThread.id,
      prompt: '明确指派给离线 Worker 的任务',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;

  // Cross-user offline task on the same `s1Id` + same-user offline pinned task on `s1Id` MUST NOT block `workerB` from running a subsequent READY task on `s1Id`!
  await http(editor, 'POST', `/api/decks/${deck.id}/tasks`, {
    idempotencyKey: 'cross_user_offline_' + uid(),
    execution: 'external',
    workerId: null,
    prompt: '其他用户的离线排队任务不应阻塞当前用户',
    scope: { kind: 'deck' },
  });
  const unblockedTask = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'unblocked_s1_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '在线 Worker B 不被离线指派或跨用户任务阻塞',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;

  const pollBUnblocked = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(
    pollBUnblocked.job?.taskId,
    unblockedTask.id,
    'Online worker must skip offline-assigned and cross-user tasks without blocking, while leaving pinned task for its specified worker',
  );
  await agentLink(workerB.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
    taskId: unblockedTask.id,
    leaseId: pollBUnblocked.job.leaseId,
    summary: '无阻塞完成',
  });

  // `workerB` still does NOT claim `pinnedTask` while it is pinned to `workerOffline`
  const pollBPinned = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(pollBPinned.job, null);

  // Reassigning `pinnedThread` to `workerB` via `PATCH /threads/:threadId` allows `workerB` to immediately claim `pinnedTask`!
  await http(owner, 'PATCH', `/api/decks/${deck.id}/threads/${pinnedThread.id}`, {
    workerId: workerB.workerId,
  });
  const pollBAfterReassign = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(pollBAfterReassign.job?.taskId, pinnedTask.id);

  // F. Stop partial draft + `continueTask` (`POST /api/decks/:id/tasks/:id/continue`) stays external (NEVER falls back to built-in Codex!)
  const contMcp = await openMcpClient(pollBAfterReassign.job.token);
  const contDraft = await callToolJson(contMcp, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'cont_beg_' + uid(),
    title: '部分完成待采纳续写草稿',
  });
  const contOps: Operation[] = [{ type: 'setText', slideId: s1Id, objectId: 'guard_text', text: '阶段一已采纳正文' }];
  await callToolJson(contMcp, 'draft_update', {
    deckId: deck.id,
    draftId: contDraft.draftId,
    expectedVersion: contDraft.version,
    idempotencyKey: 'cont_upd_' + uid(),
    label: '阶段一写入',
    readSet: dependenciesFor(deck, contOps),
    ops: contOps,
  });
  await http(owner, 'POST', `/api/decks/${deck.id}/tasks/${pinnedTask.id}/stop`, {});
  const stoppedContProp = (await http(owner, 'GET', `/api/proposals/${contDraft.draftId}`)).data;
  assert.equal(stoppedContProp.status, 'stopped');

  // Trying to force an external task continuation back to `execution: 'internal'` is rejected 422
  await http(
    owner,
    'POST',
    `/api/decks/${deck.id}/tasks/${pinnedTask.id}/continue`,
    {
      idempotencyKey: 'cont_bad_int_' + uid(),
      confirmAdopt: true,
      proposalId: contDraft.draftId,
      expectedProposalVersion: stoppedContProp.version,
      execution: 'internal',
    },
    422,
  );

  const continuedRes = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks/${pinnedTask.id}/continue`, {
      idempotencyKey: 'cont_ext_' + uid(),
      confirmAdopt: true,
      proposalId: contDraft.draftId,
      expectedProposalVersion: stoppedContProp.version,
      prompt: '继续补齐第二页摘要',
      scope: { kind: 'pages', slideIds: [s1Id, s2Id] },
    })
  ).data;
  assert.equal(continuedRes.task.execution, 'external');
  assert.equal(continuedRes.task.threadId, pinnedThread.id);
  assert.equal(continuedRes.task.status, 'queued');

  const pollContinued = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(pollContinued.job?.taskId, continuedRes.task.id);
  await agentLink(workerB.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
    taskId: continuedRes.task.id,
    leaseId: pollContinued.job.leaseId,
    summary: '外部采纳续写完成',
  });

  // G. READY conflict fair scheduling: while `s1Id` is running, a READY `whole-deck` task backed by online idle `workerB` is NOT starved by a later `s2Id` task!
  const workerS2Only = await connectWorker(deck.id, owner, {
    agentName: '仅第二页 Worker',
    cli: 'codex',
    slideIds: [s2Id],
  });
  // Refresh `workerA` online and claim a running task on `s1Id`
  const runningS1ForFair = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'fair_run_s1_' + uid(),
      execution: 'external',
      workerId: workerA.workerId,
      prompt: '公平调度基准运行中 s1',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const fairRunClaim = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wa_fair',
  });
  assert.equal(fairRunClaim.job?.taskId, runningS1ForFair.id);

  // `workerB` (`slideIds: null`) is online & idle; queue READY `wholeDeckFair` first, then `laterS2Fair`
  const wholeDeckFair = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'fair_deck_first_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '先排队的 READY 全稿任务',
      scope: { kind: 'deck' },
    })
  ).data as AgentTask;
  const laterS2Fair = (
    await http(owner, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'fair_s2_second_' + uid(),
      execution: 'external',
      workerId: null,
      prompt: '后排队的二页任务不得插队饿死全稿任务',
      scope: { kind: 'pages', slideIds: [s2Id] },
    })
  ).data as AgentTask;

  // `workerB` polls to keep its online-idle presence fresh (blocked only by `runningS1ForFair`)
  const pollBFairWait = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(pollBFairWait.job, null);

  // `workerS2Only` polls -> respects `wholeDeckFair`'s READY FIFO reservation instead of jumping ahead with `laterS2Fair`
  const pollS2FairWait = await agentLink(workerS2Only.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ws2_fair',
  });
  assert.equal(pollS2FairWait.job, null);

  // As soon as `runningS1ForFair` completes, `wholeDeckFair` claims first, then `laterS2Fair` runs!
  await agentLink(workerA.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wa_fair',
    taskId: runningS1ForFair.id,
    leaseId: fairRunClaim.job.leaseId,
    summary: 's1 完成',
  });
  const claimDeckFirst = await agentLink(workerB.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
  });
  assert.equal(claimDeckFirst.job?.taskId, wholeDeckFair.id);
  await agentLink(workerB.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wb_fo',
    taskId: wholeDeckFair.id,
    leaseId: claimDeckFirst.job.leaseId,
    summary: '全稿任务按 FIFO 公平优先完成',
  });

  const claimS2Second = await agentLink(workerS2Only.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ws2_fair',
  });
  assert.equal(claimS2Second.job?.taskId, laterS2Fair.id);
  await agentLink(workerS2Only.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_ws2_fair',
    taskId: laterS2Fair.id,
    leaseId: claimS2Second.job.leaseId,
    summary: '二页任务随后完成',
  });
});

test('参考图绑定当前轮，重试不重复，显式导入才成为素材，删除对话后不可再读取', async () => {
  const user = await registerUser('图片持有者');
  const deck = (await http(user, 'POST', '/api/decks', { title: '参考图', workspaceId: user.workspaceId })).data as Deck;
  const api = '/api/decks/' + deck.id;
  const worker = await connectWorker(deck.id, user);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const image = { name: 'small.png', mime: 'image/png', data: png };
  const body = { idempotencyKey: uid(), execution: 'external', threadTitle: '我的参考图', prompt: '使用图片',
    scope: { kind: 'pages', slideIds: [deck.slides[0].id] }, images: [image] };
  await http(user, 'POST', api + '/tasks', { ...body, images: [{ ...image, mime: 'image/jpeg' }] }, 422);
  const send = async () => (await http(user, 'POST', api + '/tasks', body)).data;
  const task = await send();
  assert.equal((await send()).id, task.id);
  assert.equal(task.imageCount, 1);
  await http(user, 'POST', api + '/tasks', { ...body, images: [] }, 409);
  const hub = (await http(user, 'GET', api + '/agent-hub')).data;
  assert.equal(hub.threads.length, 1);
  assert.equal(hub.threads[0].title, body.threadTitle);
  assert.ok(!JSON.stringify(hub).includes(png));
  const read = (as: User) => fetch(base + api + '/tasks/' + task.id + '/images/0', { headers: { Cookie: as.cookie } });
  const response = await read(user);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'), png);
  assert.ok([403, 404].includes((await read(viewer)).status));
  const link = { instanceId: 'inst_images', deckId: deck.id };
  const { job } = await agentLink(worker.token, { ...link, action: 'poll' });
  assert.equal(job.images[0].data, png);
  const client = await openMcpClient(job.token);
  const imported = await callToolJson(client, 'task_image_import', { deckId: deck.id, number: 1 });
  assert.ok(imported.assetId);
  assert.equal(imported.width, 1);
  assert.equal(imported.height, 1);
  await agentLink(worker.token, { ...link, action: 'complete', taskId: task.id, leaseId: job.leaseId, summary: '已导入' });
  await http(user, 'DELETE', api + '/threads/' + task.threadId);
  assert.equal((await read(user)).status, 404);
  assert.equal((await db.query('SELECT 1 FROM agent_turn_images WHERE task_id=$1', [task.id])).rowCount, 0);
});

async function connectDirectTicketWorker(
  deckId: string,
  webUser: User,
  options: { agentName?: string; cli?: 'codex' | 'opencode' | 'agy' } = {},
) {
  const createdTicket = (await http(webUser, 'POST', `/api/decks/${deckId}/connect/tickets`, {})).data as {
    id: string;
    ticket: string;
    expiresAt: string;
  };
  assert.equal(typeof createdTicket.id, 'string');
  assert.ok(createdTicket.ticket.length >= 24);

  const deviceSecret = 'direct_sec_' + uid();
  const joinRes = await fetch(`${base}/api/decks/${deckId}/connect/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ticket: createdTicket.ticket,
      agentName: options.agentName ?? 'Codex Session',
      deviceSecret,
      purpose: 'worker',
      cli: options.cli ?? 'codex',
    }),
  });
  assert.equal(joinRes.status, 200);
  const joined = await joinRes.json();

  const polledTicket = (
    await http(webUser, 'GET', `/api/decks/${deckId}/connect/tickets/${createdTicket.id}`)
  ).data;
  assert.equal(polledTicket.status, 'pending');
  assert.ok(polledTicket.session?.bindingCode);
  assert.equal(polledTicket.session.token, undefined);

  await http(webUser, 'POST', '/api/connect/approve', {
    bindingCode: polledTicket.session.bindingCode,
  });

  const readyTicket = (
    await http(webUser, 'GET', `/api/decks/${deckId}/connect/tickets/${createdTicket.id}`)
  ).data;
  assert.equal(readyTicket.status, 'ready');
  assert.equal(readyTicket.session?.token, undefined, 'Ticket poll must never leak claim token');

  const claimRes = await fetch(`${base}/api/connect/sessions/${joined.id}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceSecret }),
  });
  assert.equal(claimRes.status, 200);
  const claimed = await claimRes.json();
  assert.equal(claimed.status, 'CONNECTED');
  assert.equal(typeof claimed.token, 'string');

  const connectedTicket = (
    await http(webUser, 'GET', `/api/decks/${deckId}/connect/tickets/${createdTicket.id}`)
  ).data;
  assert.equal(connectedTicket.status, 'connected');
  assert.equal(connectedTicket.session?.token, undefined);

  return {
    ticketId: createdTicket.id,
    rawTicket: createdTicket.ticket,
    sessionId: joined.id as string,
    deviceSecret,
    workerId: claimed.agentId as string,
    token: claimed.token as string,
  };
}

test('直连回复丢失后可重试同一结果，不重复写事件或影响下一轮，撤销后仍拒绝', async () => {
  const user = await registerUser('回复重试');
  const deck = (await http(user, 'POST', '/api/decks', { title: '回复重试', workspaceId: user.workspaceId })).data as Deck;
  const worker = await connectDirectTicketWorker(deck.id, user, { cli: 'agy' });
  const link = { deckId: deck.id, instanceId: 'inst_retry' };
  const claim = async (threadId?: string) => {
    const task = (await http(user, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: uid(), execution: 'external', threadId, prompt: '仅分析标题',
      scope: { kind: 'pages', slideIds: [deck.slides[0].id] },
    })).data as AgentTask;
    const { job } = await agentLink(worker.token, { ...link, action: 'poll' });
    assert.equal(job.taskId, task.id);
    return { threadId: task.threadId, taskId: task.id, leaseId: job.leaseId };
  };
  const snapshot = async (taskId: string) => (await db.query(
    `SELECT record, (SELECT count(*) FROM events WHERE deck_id=$1 AND kind='task.changed' AND data->>'taskId'=$2) AS changes
     FROM agent_tasks WHERE deck_id=$1 AND id=$2`, [deck.id, taskId],
  )).rows[0];
  const first = await claim();
  const done = { ...link, taskId: first.taskId, leaseId: first.leaseId, action: 'complete', summary: '保留现有标题' };
  await agentLink(worker.token, done);
  const saved = await snapshot(first.taskId);
  const second = await claim(first.threadId);
  assert.deepEqual(await agentLink(worker.token, done), { ok: true });
  await agentLink(worker.token, { ...done, summary: '不同内容' }, 409);
  await agentLink(worker.token, { ...done, action: 'fail', message: '不同操作' }, 409);
  await agentLink(worker.token, { ...done, instanceId: 'other' }, 403);
  await agentLink(worker.token, { ...done, taskId: second.taskId }, 403);
  await agentLink(worker.token, { ...done, leaseId: second.leaseId }, 403);
  assert.deepEqual(await snapshot(first.taskId), saved);
  const next = { ...link, taskId: second.taskId, leaseId: second.leaseId };
  await agentLink(worker.token, { ...next, action: 'heartbeat' });
  const failure = { ...next, action: 'fail', message: '缺少材料' };
  await agentLink(worker.token, failure);
  const failed = await snapshot(second.taskId);
  assert.deepEqual(await agentLink(worker.token, failure), { ok: true });
  await agentLink(worker.token, { ...failure, message: '不同错误' }, 409);
  await agentLink(worker.token, { ...failure, summary: '添加摘要' }, 409);
  assert.deepEqual(await snapshot(second.taskId), failed);

  const other = await connectDirectTicketWorker(deck.id, user);
  await agentLink(other.token, done, 403);
  await http(user, 'POST', `/api/decks/${deck.id}/agents/${worker.workerId}/revoke`, {});
  await agentLink(worker.token, done, 401);
});

test('6. v0.9 一次性配对票据鉴权与防并发重放、禁止旧 inspect/approve 跨会话绕开、单次 claim、关闭重开不串、Worker 改名与直连单线程固定隔离', async () => {
  const ownerUsername = 'v09_owner_' + uid().slice(0, 12);
  const ownerPassword = 'Test-' + uid();
  const regRes = await http(null, 'POST', '/api/auth/register', {
    username: ownerUsername,
    name: 'v0.9 所有者',
    password: ownerPassword,
  });
  const u1SessionA: User = {
    id: regRes.data.user.id,
    workspaceId: regRes.data.user.defaultWorkspaceId,
    cookie: regRes.response.headers.get('set-cookie')!.split(';')[0],
  };
  // Open a 2nd independent browser session of the SAME user (`u1SessionB`) to verify strict web-session isolation!
  const loginBRes = await http(null, 'POST', '/api/auth/login', {
    username: ownerUsername,
    password: ownerPassword,
  });
  const u1SessionB: User = {
    id: u1SessionA.id,
    workspaceId: u1SessionA.workspaceId,
    cookie: loginBRes.response.headers.get('set-cookie')!.split(';')[0],
  };

  const u2Editor = await registerUser('v0.9 协作者');
  const u3Viewer = await registerUser('v0.9 只读成员');
  for (const [u, role] of [
    [u2Editor, 'editor'],
    [u3Viewer, 'viewer'],
  ] as const) {
    const inv = (await http(u1SessionA, 'POST', `/api/workspaces/${u1SessionA.workspaceId}/invites`, { role })).data;
    await http(u, 'POST', '/api/invites/accept', { token: inv.token });
  }

  const deck = (
    await http(u1SessionA, 'POST', '/api/decks', {
      title: 'v0.9 一次性配对票据与直连单会话绑定测试',
      workspaceId: u1SessionA.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;

  // A. Ticket initiation auth: requires same-origin human web session (`sessionHash`) with `edit` permission
  const noOriginTry = await fetch(`${base}/api/decks/${deck.id}/connect/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: u1SessionA.cookie },
    body: '{}',
  });
  assert.equal(noOriginTry.status, 403, 'Ticket creation must enforce sameOrigin');

  const adminBearerNoSessionTry = await fetch(`${base}/api/decks/${deck.id}/connect/tickets`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
      Authorization: `Bearer ${process.env.SUSLIDE_EDITOR_TOKEN ?? process.env.MAPPT_EDITOR_TOKEN ?? 'test_editor_tok_08'}`,
    },
    body: '{}',
  });
  assert.equal(adminBearerNoSessionTry.status, 403, 'Bearer token without human web sessionHash must be rejected');

  await http(u3Viewer, 'POST', `/api/decks/${deck.id}/connect/tickets`, {}, 403);

  // B. Close & reopen without crossing requests (`DELETE` cancels `waiting` and `pending` tickets)
  const cancelledWaiting = (await http(u1SessionA, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data;
  const waitingPoll = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${cancelledWaiting.id}`)).data;
  assert.equal(waitingPoll.status, 'waiting');
  await http(u1SessionA, 'DELETE', `/api/decks/${deck.id}/connect/tickets/${cancelledWaiting.id}`);
  assert.equal(
    (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${cancelledWaiting.id}`)).data.status,
    'cancelled',
  );
  const joinCancelledRes = await fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ticket: cancelledWaiting.ticket,
      agentName: 'Late CLI',
      deviceSecret: 'secret_' + uid(),
      purpose: 'worker',
      cli: 'codex',
    }),
  });
  assert.equal(joinCancelledRes.status, 410);

  // Reopen Ticket P -> CLI joins (`pending`) -> user closes modal (`DELETE`) -> reopen Ticket Q stays clean `waiting`!
  const ticketP = (await http(u1SessionA, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data;
  const secretP = 'secret_' + uid();
  const joinP = await (
    await fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket: ticketP.ticket,
        agentName: 'Pending Then Cancelled CLI',
        deviceSecret: secretP,
        purpose: 'worker',
        cli: 'agy',
      }),
    })
  ).json();
  const pollP = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${ticketP.id}`)).data;
  assert.equal(pollP.status, 'pending');
  await http(u1SessionA, 'DELETE', `/api/decks/${deck.id}/connect/tickets/${ticketP.id}`);
  // Cancelled pending session cannot be approved or claimed
  await http(u1SessionA, 'POST', '/api/connect/approve', { bindingCode: pollP.session.bindingCode }, 400);
  const claimCancelledP = await (
    await fetch(`${base}/api/connect/sessions/${joinP.id}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceSecret: secretP }),
    })
  ).json();
  assert.equal(claimCancelledP.status, 'REJECTED');
  assert.equal(claimCancelledP.token, undefined);

  const reopenedQ = (await http(u1SessionA, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data;
  const pollQ = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`)).data;
  assert.equal(pollQ.status, 'waiting', 'Reopened ticket must start clean without crossing previous pending session');
  assert.equal(pollQ.session, undefined);

  // C. Atomic concurrent replay protection, web-session isolation (even across 2 sessions of same user!), anti-bypass on inspect/approve, one-time claim, and zero raw ticket leakage!
  const concurrencyResults = await Promise.all(
    Array.from({ length: 4 }, (_, idx) =>
      fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket: reopenedQ.ticket,
          agentName: `Concurrent CLI #${idx}`,
          deviceSecret: `conc_secret_${idx}_` + uid(),
          purpose: 'worker',
          cli: 'opencode',
        }),
      }).then(async r => ({ status: r.status, body: await r.json(), idx })),
    ),
  );
  const winners = concurrencyResults.filter(r => r.status === 200);
  const replays = concurrencyResults.filter(r => r.status === 409);
  assert.equal(winners.length, 1, 'Exactly 1 concurrent ticket join may succeed');
  assert.equal(replays.length, 3, 'All concurrent replays must fail with 409');
  for (const rep of replays) assert.equal(rep.body.code, 'TICKET_ALREADY_USED');

  // Neither another editor (`u2Editor`) NOR another web session of the SAME user (`u1SessionB`) may inspect/poll/cancel/approve!
  await http(u2Editor, 'GET', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`, undefined, 403);
  await http(u1SessionB, 'GET', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`, undefined, 403);
  await http(u2Editor, 'DELETE', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`, undefined, 403);
  await http(u1SessionB, 'DELETE', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`, undefined, 403);

  const pendingQ = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`)).data;
  assert.equal(pendingQ.status, 'pending');
  const qCode = pendingQ.session.bindingCode as string;

  // Attempted bypass via legacy `/api/connect/inspect/:code` and `/api/connect/approve` from wrong user or wrong browser session is blocked 403!
  await http(u2Editor, 'GET', `/api/connect/inspect/${qCode}`, undefined, 403);
  await http(u1SessionB, 'GET', `/api/connect/inspect/${qCode}`, undefined, 403);
  await http(u2Editor, 'POST', '/api/connect/approve', { bindingCode: qCode }, 403);
  await http(u1SessionB, 'POST', '/api/connect/approve', { bindingCode: qCode }, 403);

  // Originating `u1SessionA` approves cleanly
  await http(u1SessionA, 'POST', '/api/connect/approve', { bindingCode: qCode });
  // Cannot `DELETE` ticket once already approved (`409`)
  await http(u1SessionA, 'DELETE', `/api/decks/${deck.id}/connect/tickets/${reopenedQ.id}`, undefined, 409);

  const winIdx = winners[0].idx;
  // Recover winning secret by re-testing single-time claim on a dedicated direct worker helper, plus verify 2nd claim on `winners[0]` after DB check:
  // First verify raw ticket NEVER entered DB, events, or logs!
  const storedTicketCols = await db.query('SELECT * FROM agent_connect_tickets WHERE id=$1', [reopenedQ.id]);
  assert.ok(!JSON.stringify(storedTicketCols.rows).includes(reopenedQ.ticket), 'Raw ticket must never be stored in DB');

  const directW1 = await connectDirectTicketWorker(deck.id, u1SessionA, {
    agentName: 'Direct Codex 1',
    cli: 'codex',
  });
  // Second `claim` with the exact same `sessionId` + `deviceSecret` MUST NOT return `token` again!
  const secondClaimRes = await fetch(`${base}/api/connect/sessions/${directW1.sessionId}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceSecret: directW1.deviceSecret }),
  });
  assert.equal(secondClaimRes.status, 200);
  const secondClaimData = await secondClaimRes.json();
  assert.equal(secondClaimData.status, 'CONNECTED');
  assert.equal(secondClaimData.token, undefined, 'CLI token must only be delivered once via claim');

  const deckEvents = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/events`)).data;
  assert.ok(!JSON.stringify(deckEvents).includes(directW1.rawTicket), 'Raw ticket must never appear in deck events');
  const apiLogText = fs.readFileSync(path.join(root, 'api.log'), 'utf8');
  assert.ok(!apiLogText.includes(directW1.rawTicket), 'Raw ticket must never appear in server logs');
  assert.ok(winIdx >= 0);

  // Ticket expiration enforcement
  const expTicket = (await http(u1SessionA, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data;
  await db.query("UPDATE agent_connect_tickets SET expires_at = now() - interval '2 seconds' WHERE id=$1", [
    expTicket.id,
  ]);
  const joinExpiredRes = await fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ticket: expTicket.ticket,
      agentName: 'Expired Ticket CLI',
      deviceSecret: 'secret_' + uid(),
      purpose: 'worker',
      cli: 'codex',
    }),
  });
  assert.equal(joinExpiredRes.status, 410);
  assert.equal(
    (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/connect/tickets/${expTicket.id}`)).data.status,
    'expired',
  );

  // D. `HubWorker` contract (`sessionMode?: 'direct'`, `boundThreadId?: string | null`) vs legacy worker, and `PATCH /api/decks/:id/agents/:agentId` rename isolation!
  const legacyW = await connectWorker(deck.id, u1SessionA, { agentName: 'Legacy v0.8 Worker', cli: 'agy' });
  const editorDirectW = await connectDirectTicketWorker(deck.id, u2Editor, { agentName: 'Editor Direct', cli: 'codex' });

  // Only owning user may rename (`u1SessionA` is deck owner, yet still CANNOT rename `u2Editor`'s worker!)
  await http(u1SessionA, 'PATCH', `/api/decks/${deck.id}/agents/${editorDirectW.workerId}`, { name: '越权改名' }, 403);
  await http(u2Editor, 'PATCH', `/api/decks/${deck.id}/agents/${directW1.workerId}`, { name: '越权改名2' }, 403);
  const renameOk = (
    await http(u1SessionA, 'PATCH', `/api/decks/${deck.id}/agents/${directW1.workerId}`, {
      name: '首页专属直连终端',
    })
  ).data;
  assert.deepEqual(renameOk, { ok: true });

  const hubBeforeFirstClaim = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const hubDirect1 = hubBeforeFirstClaim.agents.find(a => a.id === directW1.workerId)!;
  const hubLegacy = hubBeforeFirstClaim.agents.find(a => a.id === legacyW.workerId)!;
  assert.equal(hubDirect1.name, '首页专属直连终端');
  assert.equal(hubDirect1.sessionMode, 'direct');
  assert.equal(hubDirect1.boundThreadId, null);
  assert.equal('sessionMode' in hubLegacy, false, 'Legacy non-ticket worker must omit sessionMode');
  assert.equal('boundThreadId' in hubLegacy, false, 'Legacy non-ticket worker must omit boundThreadId');

  // Revoke `legacyW` temporarily so we first verify new tasks queue cleanly when 0 unbound connections are online, then bind `directW1`!
  await http(u1SessionA, 'POST', `/api/decks/${deck.id}/agents/${legacyW.workerId}/revoke`, {});

  // E. Direct single-thread binding, queuing with no available connection, steal protection, mismatch rejection, and explicit reassignment to idle new Agent!
  const t1Turn1 = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t1_1_' + uid(),
      execution: 'external',
      prompt: '会话1第一轮：绑定直连1',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const thread1Id = t1Turn1.threadId!;
  assert.equal(t1Turn1.status, 'queued');

  // An active personal worker takes priority over a teammate who polls first.
  await agentLink(directW1.token, { action:'standby', delivery:'waiting', deckId:deck.id, instanceId:'inst_dw1' });
  const crossUserPoll = await agentLink(editorDirectW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_ed_direct',
  });
  assert.equal(crossUserPoll.job, null);
  await agentLink(editorDirectW.token, { action:'disconnect', deckId:deck.id, instanceId:'inst_ed_direct' });

  // `directW1` claims `t1Turn1` -> fixes `boundThreadId = thread1Id`, `task.workerId = directW1.workerId`, `thread.workerId = directW1.workerId`!
  const claimT1_1 = await agentLink(directW1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.equal(claimT1_1.job?.taskId, t1Turn1.id);
  await agentLink(directW1.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw1',
    taskId: t1Turn1.id,
    leaseId: claimT1_1.job.leaseId,
    summary: '会话1首轮完成并固定绑定',
  });

  const hubAfterBind = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.equal(hubAfterBind.agents.find(a => a.id === directW1.workerId)?.boundThreadId, thread1Id);
  assert.equal(hubAfterBind.threads.find(t => t.id === thread1Id)?.workerId, directW1.workerId);

  // Submit a brand-new Thread 2 when NO unbound connection exists yet -> queues cleanly, and `directW1` CANNOT claim Thread 2 or be assigned to Thread 2!
  const t2Turn1 = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t2_1_' + uid(),
      execution: 'external',
      prompt: '会话2第一轮：暂无空闲未绑定连接时排队等待新连接',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const thread2Id = t2Turn1.threadId!;
  assert.notEqual(thread2Id, thread1Id);
  assert.equal(t2Turn1.status, 'queued');

  const dw1TryOtherThread = await agentLink(directW1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.equal(dw1TryOtherThread.job, null, 'Bound direct worker must never claim tasks from another thread');

  // Even while `t2Turn1` (`seq` earlier!) sits queued waiting for a new connection, `directW1` prioritizes & claims its own bound `thread1Id` Turn 2 without being blocked!
  // Also connect `directW2` and `legacyW2` to verify NO other agent can steal `thread1Id`'s auto-dispatched (`workerId: null`) Turn 2!
  const t1Turn2 = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t1_2_' + uid(),
      execution: 'external',
      threadId: thread1Id,
      workerId: null,
      prompt: '会话1第二轮：自动派发追问不得被其他Agent偷领',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.equal(t1Turn2.workerId, directW1.workerId, 'Auto-dispatched follow-up on bound thread must stay pinned');

  // Reassigning a busy `directW1` to a new thread or Thread 2 is rejected `409 WORKER_THREAD_BOUND`!
  const badNewThread = await http(
    u1SessionA,
    'POST',
    `/api/decks/${deck.id}/threads`,
    { title: '非法复用已绑直连', workerId: directW1.workerId, idempotencyKey: 'bad_th_' + uid() },
    409,
  );
  assert.equal(badNewThread.data.code, 'WORKER_THREAD_BOUND');
  const badPatchT2 = await http(
    u1SessionA,
    'PATCH',
    `/api/decks/${deck.id}/threads/${thread2Id}`,
    { workerId: directW1.workerId },
    409,
  );
  assert.equal(badPatchT2.data.code, 'WORKER_THREAD_BOUND');
  const badTaskAssign = await http(
    u1SessionA,
    'POST',
    `/api/decks/${deck.id}/tasks`,
    {
      idempotencyKey: 'bad_t_assign_' + uid(),
      execution: 'external',
      workerId: directW1.workerId,
      prompt: '不匹配新线程指定已绑直连应拒绝',
      scope: { kind: 'pages', slideIds: [s1Id] },
    },
    409,
  );
  assert.equal(badTaskAssign.data.code, 'WORKER_THREAD_BOUND');

  // `directW1` polls while `t2Turn1` has no unbound worker yet -> `directW1` immediately claims its bound `t1Turn2`!
  const claimT1_2 = await agentLink(directW1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.equal(claimT1_2.job?.taskId, t1Turn2.id);
  await agentLink(directW1.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw1',
    taskId: t1Turn2.id,
    leaseId: claimT1_2.job.leaseId,
    summary: '会话1第二轮完成',
  });

  // Connect `directW2` (claims queued `t2Turn1` and binds to `thread2Id`) and `directW3` + `legacyW2` (idle)!
  const directW2 = await connectDirectTicketWorker(deck.id, u1SessionA, { agentName: 'Direct 2', cli: 'opencode' });
  const claimT2_1 = await agentLink(directW2.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw2',
  });
  assert.equal(claimT2_1.job?.taskId, t2Turn1.id);
  await agentLink(directW2.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw2',
    taskId: t2Turn1.id,
    leaseId: claimT2_1.job.leaseId,
    summary: '会话2由新直连2接单完成',
  });

  const directW3 = await connectDirectTicketWorker(deck.id, u1SessionA, { agentName: 'Direct 3 Idle', cli: 'codex' });
  const legacyW2 = await connectWorker(deck.id, u1SessionA, { agentName: 'Legacy 2 Idle', cli: 'codex' });

  // Queue Turn 2b on `thread1Id` (auto-dispatch): neither `directW2`, `directW3`, nor `legacyW2` can steal `thread1Id`!
  const t1Turn2b = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t1_2b_' + uid(),
      execution: 'external',
      threadId: thread1Id,
      prompt: '会话1追问防偷领测试',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  assert.equal((await agentLink(directW2.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_dw2' })).job, null);
  assert.equal((await agentLink(directW3.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_dw3' })).job, null);
  assert.equal((await agentLink(legacyW2.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_leg2' })).job, null);

  const claimT1_2b = await agentLink(directW1.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_dw1' });
  assert.equal(claimT1_2b.job?.taskId, t1Turn2b.id);
  await agentLink(directW1.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw1',
    taskId: t1Turn2b.id,
    leaseId: claimT1_2b.job.leaseId,
    summary: '会话1仅原绑定直连1执行',
  });

  // Explicitly reassign `thread1Id` to idle `directW3`:
  // 1) After all pending work is resolved, an explicit assignment can move an idle direct connection.
  // 2) Reassigning to idle `directW3` succeeds; old `directW1` NEVER claims `thread1Id` again AND NEVER switches to a new Thread 3!
  const moved = await http(u1SessionA, 'PATCH', `/api/decks/${deck.id}/threads/${thread1Id}`, { workerId: directW2.workerId });
  assert.equal(moved.data.thread.workerId, directW2.workerId);
  const afterMove = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as { threads: HubThread[] };
  assert.equal(afterMove.threads.find(t => t.id === thread2Id)?.workerId, null);
  await http(u1SessionA, 'PATCH', `/api/decks/${deck.id}/threads/${thread1Id}`, { workerId: directW3.workerId });

  const t1Turn3 = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t1_3_' + uid(),
      execution: 'external',
      threadId: thread1Id,
      prompt: '改派给空闲新直连3后的轮次',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;
  const t3Unassigned = (
    await http(u1SessionA, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'v09_t3_1_' + uid(),
      execution: 'external',
      prompt: '全新会话3',
      scope: { kind: 'pages', slideIds: [s1Id] },
    })
  ).data as AgentTask;

  // Old `directW1` polls -> gets `job: null` (neither `thread1Id` nor `t3Unassigned`!)
  const oldDw1AfterReassign = await agentLink(directW1.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.equal(oldDw1AfterReassign.job, null, 'Reassigned old direct worker must neither reclaim old thread nor switch to another thread');

  // New `directW3` polls -> prioritizes & claims `t1Turn3` (its pre-assigned thread) and fixes `boundThreadId = thread1Id`!
  const claimT1_3 = await agentLink(directW3.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw3',
  });
  assert.equal(claimT1_3.job?.taskId, t1Turn3.id);
  await agentLink(directW3.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw3',
    taskId: t1Turn3.id,
    leaseId: claimT1_3.job.leaseId,
    summary: '新直连3接手会话1完成',
  });
  const hubFinal = (await http(u1SessionA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as { agents: HubWorker[] };
  assert.equal(hubFinal.agents.find(a => a.id === directW3.workerId)?.boundThreadId, thread1Id);

  // And `legacyW2` can still claim unassigned `t3Unassigned` cleanly (v0.8 legacy path 100% intact!)
  const claimT3 = await agentLink(legacyW2.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_leg2',
  });
  assert.equal(claimT3.job?.taskId, t3Unassigned.id);
  await agentLink(legacyW2.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_leg2',
    taskId: t3Unassigned.id,
    leaseId: claimT3.job.leaseId,
    summary: '兼容旧路径完成会话3',
  });
});

test('7. v0.9 并发竞态无死锁：同时 DELETE ticket 与 POST connect/sessions、approve/claim/过期轮询并发压测零 500', async () => {
  const raceUser = await registerUser('并发竞态用户');
  const deck = (
    await http(raceUser, 'POST', '/api/decks', {
      title: 'v0.9 Ticket 并发锁序压测',
      workspaceId: raceUser.workspaceId,
    })
  ).data as Deck;

  // A. 12 rounds of simultaneous `DELETE /connect/tickets/:ticketId` + `POST /connect/sessions { ticket }` + `GET /connect/tickets/:ticketId`
  for (let i = 0; i < 12; i++) {
    const tk = (await http(raceUser, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data as {
      id: string;
      ticket: string;
    };
    const deviceSecret = `race_sec_${i}_` + uid();

    const [delRes, joinRes, pollRes] = await Promise.all([
      fetch(`${base}/api/decks/${deck.id}/connect/tickets/${tk.id}`, {
        method: 'DELETE',
        headers: { Origin: 'http://localhost:5173', Cookie: raceUser.cookie },
      }),
      fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket: tk.ticket,
          agentName: `Race CLI #${i}`,
          deviceSecret,
          purpose: 'worker',
          cli: 'codex',
        }),
      }),
      fetch(`${base}/api/decks/${deck.id}/connect/tickets/${tk.id}`, {
        method: 'GET',
        headers: { Cookie: raceUser.cookie },
      }),
    ]);

    assert.notEqual(delRes.status, 500, `Round ${i}: DELETE must never 500 / deadlock`);
    assert.notEqual(joinRes.status, 500, `Round ${i}: POST connect/sessions must never 500 / deadlock`);
    assert.notEqual(pollRes.status, 500, `Round ${i}: GET ticket must never 500 / deadlock`);
    assert.equal(delRes.status, 200);
    assert.ok([200, 410].includes(joinRes.status), `Unexpected join status ${joinRes.status}`);

    const joinData = await joinRes.json();
    const finalPoll = (await http(raceUser, 'GET', `/api/decks/${deck.id}/connect/tickets/${tk.id}`)).data;
    assert.equal(finalPoll.status, 'cancelled');
    if (joinRes.status === 200) {
      await http(raceUser, 'POST', '/api/connect/approve', { bindingCode: joinData.bindingCode }, 400);
    }
  }

  // B. 8 rounds of simultaneous `DELETE /connect/tickets/:ticketId` + `POST /connect/approve` + `POST /claim` + `GET` poll on `pending` ticket
  for (let i = 0; i < 8; i++) {
    const tk = (await http(raceUser, 'POST', `/api/decks/${deck.id}/connect/tickets`, {})).data as {
      id: string;
      ticket: string;
    };
    const deviceSecret = `race_ap_${i}_` + uid();
    const joinData = await (
      await fetch(`${base}/api/decks/${deck.id}/connect/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket: tk.ticket,
          agentName: `Approve Race CLI #${i}`,
          deviceSecret,
          purpose: 'worker',
          cli: 'opencode',
        }),
      })
    ).json();

    const [delRes, approveRes, claimRes, pollRes] = await Promise.all([
      fetch(`${base}/api/decks/${deck.id}/connect/tickets/${tk.id}`, {
        method: 'DELETE',
        headers: { Origin: 'http://localhost:5173', Cookie: raceUser.cookie },
      }),
      fetch(`${base}/api/connect/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:5173',
          Cookie: raceUser.cookie,
        },
        body: JSON.stringify({ bindingCode: joinData.bindingCode }),
      }),
      fetch(`${base}/api/connect/sessions/${joinData.id}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceSecret }),
      }),
      fetch(`${base}/api/decks/${deck.id}/connect/tickets/${tk.id}`, {
        method: 'GET',
        headers: { Cookie: raceUser.cookie },
      }),
    ]);

    for (const [label, r] of [
      ['DELETE', delRes],
      ['approve', approveRes],
      ['claim', claimRes],
      ['GET', pollRes],
    ] as const) {
      assert.notEqual(r.status, 500, `Approve race round ${i} ${label} must never 500 / deadlock`);
    }

    if (approveRes.status === 200) {
      assert.equal(delRes.status, 409);
    } else {
      assert.equal(approveRes.status, 400);
      assert.equal(delRes.status, 200);
    }
  }
});

test('8. v0.10 standby 投递协议、直连授权初始摘要与原图尺寸、原生 6 步实时进度', async () => {
  const zlib = await import('node:zlib');

  function crc32Bytes(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function makePngBase64(width: number, height: number): string {
    const chunk = (type: string, payload: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(payload.length, 0);
      const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32Bytes(body), 0);
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // 8-bit RGB
    ihdr[9] = 2;
    const rawScanlines = Buffer.alloc(height * (1 + width * 3), 0);
    const idat = zlib.deflateSync(rawScanlines);
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0)),
    ]).toString('base64');
  }

  async function connectDirectWorker(
    targetDeckId: string,
    approver: User,
    agentName: string,
    slideIds: string[] | null = null,
  ) {
    const tk = (await http(approver, 'POST', `/api/decks/${targetDeckId}/connect/tickets`, {})).data;
    const deviceSecret = 'secret_' + uid();
    const initRes = await fetch(`${base}/api/decks/${targetDeckId}/connect/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket: tk.ticket,
        agentName,
        deviceSecret,
        purpose: 'worker',
        cli: 'codex',
        ...(slideIds ? { slideIds } : {}),
      }),
    });
    assert.equal(initRes.status, 200);
    const initData = await initRes.json();
    const polled = (await http(approver, 'GET', `/api/decks/${targetDeckId}/connect/tickets/${tk.id}`)).data;
    assert.equal(polled.status, 'pending');
    await http(approver, 'POST', '/api/connect/approve', {
      bindingCode: polled.session.bindingCode,
      ...(slideIds !== null ? { slideIds } : {}),
    });
    const claimRes = await fetch(`${base}/api/connect/sessions/${initData.id}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceSecret }),
    });
    assert.equal(claimRes.status, 200);
    const claimed = await claimRes.json();
    return { workerId: claimed.agentId as string, token: claimed.token as string };
  }

  const u10 = await registerUser('v0.10 编辑主理人');
  let deck = (
    await http(u10, 'POST', '/api/decks', {
      title: 'v0.10 直连待命与初始摘要验证',
      workspaceId: u10.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 'slide_v10_s2';

  // Upload a 48x32 PNG asset for slide 1 image object
  const uploaded48x32 = (
    await http(u10, 'POST', '/api/assets', {
      name: 'sensor-diagram.png',
      mime: 'image/png',
      data: makePngBase64(48, 32),
      deckId: deck.id,
    })
  ).data;
  assert.equal(uploaded48x32.width, 48);
  assert.equal(uploaded48x32.height, 32);

  deck = await editFormalDeck(
    deck,
    [
      {
        type: 'addElement',
        slideId: s1Id,
        element: makeElement({
          id: 'sel_title',
          type: 'text',
          name: '核心标题框',
          text: '量子传感主标题',
          geometry: { x: 88, y: 68, width: 620, height: 84, rotation: 0 },
          style: { ...defaultStyle, fontSizePt: 34, bold: true },
        }),
      },
      {
        type: 'addElement',
        slideId: s1Id,
        element: makeElement({
          id: 'sel_photo',
          type: 'image',
          name: '实验原图框',
          text: '',
          assetId: uploaded48x32.id,
          geometry: { x: 740, y: 120, width: 420, height: 280, rotation: 0 },
          style: defaultStyle,
        }),
      },
      {
        type: 'addElement',
        slideId: s1Id,
        element: makeElement({
          id: 'unselected_secret',
          type: 'text',
          name: '未选私密框',
          text: 'TOP_SECRET_UNSELECTED_S1_9941',
          geometry: { x: 88, y: 380, width: 520, height: 90, rotation: 0 },
          style: defaultStyle,
        }),
      },
      // Put selected `sel_title` and unselected `unselected_secret` in the same group to verify selection NEVER expands!
      {
        type: 'groupElements',
        slideId: s1Id,
        groupId: 'grp_no_expand', name: '测试组合', objectIds: ['sel_title', 'unselected_secret'],
      },
      {
        type: 'addSlide',
        slideId: s2Id, name: '第二页机密附录', background: '#FFFFFF', elements: [],
      },
      {
        type: 'addElement',
        slideId: s2Id,
        element: makeElement({
          id: 'slide2_secret',
          type: 'text',
          name: '页外私密框',
          text: 'TOP_SECRET_SLIDE2_8823',
          geometry: { x: 90, y: 90, width: 600, height: 80, rotation: 0 },
          style: defaultStyle,
        }),
      },
    ],
    u10,
  );

  // A. Legacy non-direct worker rejected from `standby`; missing `delivery` rejected with 422
  const legacyW = await connectWorker(deck.id, u10, { agentName: 'Legacy08Worker', cli: 'codex' });
  const legacyStandbyErr = await agentLink(
    legacyW.token,
    { action: 'standby', delivery: 'waiting', deckId: deck.id, instanceId: 'inst_leg_v10' },
    403,
  );
  assert.equal(legacyStandbyErr.code, 'DIRECT_WORKER_REQUIRED');

  const dw1 = await connectDirectWorker(deck.id, u10, '直连1号', null);
  const dw2 = await connectDirectWorker(deck.id, u10, '直连2号', null);
  const dwS2Only = await connectDirectWorker(deck.id, u10, '仅限P2直连', [s2Id]);

  await agentLink(dw1.token, { action: 'standby', deckId: deck.id, instanceId: 'inst_dw1' }, 422);

  // B. Lightweight idle standby path on page-restricted worker first: `waitingTaskId: null`, `delivery: 'waiting'`, `online: true`
  const s2IdleRes = await agentLink(dwS2Only.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_dws2',
  });
  assert.deepEqual(s2IdleRes, { ok: true, workerId: dwS2Only.workerId, waitingTaskId: null });

  const hubIdleS2 = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  assert.equal(hubIdleS2.agents.find(a => a.id === dwS2Only.workerId)!.online, true);
  assert.equal(hubIdleS2.agents.find(a => a.id === dwS2Only.workerId)!.delivery, 'waiting');
  assert.equal(hubIdleS2.agents.find(a => a.id === legacyW.workerId)!.delivery, undefined);

  // C. Queue 1 objects-scoped task on slide 1 with a 64x40 turn reference image:
  //    1) `dwS2Only` is currently the ONLY online worker on the deck, yet gets `waitingTaskId: null` (strict page scope!)
  //    2) Bring `dw1` and `dw2` online in `standby`: `dw1` sees `waitingTaskId: taskSel.id` without claiming or leaking secrets,
  //       while `dw2` gets `waitingTaskId: null` (same single waiting task NEVER notifies unrelated connections!)
  const confidentialUserPrompt = '请优化所选主标题文字并校验配图（CONFIDENTIAL_PROMPT_7712）';
  const taskSel = (
    await http(u10, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: confidentialUserPrompt,
      scope: { kind: 'objects', slideId: s1Id, objectIds: ['sel_title', 'sel_photo'] },
      execution: 'external',
      images: [{ name: 'ref-sketch.png', mime: 'image/png', data: makePngBase64(64, 40) }],
      idempotencyKey: 'v10_task_sel_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(taskSel.status, 'queued');

  const s2CheckAlone = await agentLink(dwS2Only.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_dws2',
  });
  assert.equal(s2CheckAlone.waitingTaskId, null, 'Page-restricted standby worker must never see out-of-scope task even when alone');

  const dw1FirstStandby = await agentLink(dw1.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.equal(dw1FirstStandby.waitingTaskId, taskSel.id);

  const dw2UnrelatedCheck = await agentLink(dw2.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_dw2',
  });
  assert.equal(dw2UnrelatedCheck.waitingTaskId, null, 'Single waiting task must NOT notify unrelated second connection');

  const dw1MatchCheck = await agentLink(dw1.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.deepEqual(dw1MatchCheck, { ok: true, workerId: dw1.workerId, waitingTaskId: taskSel.id });
  assert.equal('job' in dw1MatchCheck, false);
  assert.equal('token' in dw1MatchCheck, false);
  assert.equal('prompt' in dw1MatchCheck, false);

  const hubAfterNotified = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const dw1Notified = hubAfterNotified.agents.find(a => a.id === dw1.workerId)!;
  assert.equal(dw1Notified.online, true);
  assert.equal(dw1Notified.delivery, 'notified');
  assert.equal(dw1Notified.boundThreadId, null, 'standby must never claim or bind thread prematurely');
  const queuedTurnView = hubAfterNotified.threads.find(t => t.id === taskSel.threadId)!.turns[0];
  assert.equal(queuedTurnView.status, 'queued');
  assert.equal(queuedTurnView.activity, undefined);

  // D. `delivery: 'resume'` only reports state (`waitingTaskId: null`), marks `online: false`, and actively releases notification!
  const dw1ResumeRes = await agentLink(dw1.token, {
    action: 'standby',
    delivery: 'resume',
    deckId: deck.id,
    instanceId: 'inst_dw1',
  });
  assert.deepEqual(dw1ResumeRes, { ok: true, workerId: dw1.workerId, waitingTaskId: null });
  const hubAfterResume = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const dw1Resume = hubAfterResume.agents.find(a => a.id === dw1.workerId)!;
  assert.equal(dw1Resume.online, false, 'resume delivery state must NOT count as online');
  assert.equal(dw1Resume.delivery, 'resume');

  const dw2NowEligible = await agentLink(dw2.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_dw2',
  });
  assert.equal(dw2NowEligible.waitingTaskId, taskSel.id, 'resume worker must NOT block active standby worker');

  // E. Normal `poll` (`direct-session.mjs next`) claims the job, clears `delivery`, and injects bounded authorized digest + image dimensions!
  const polledJobRes = await agentLink(dw2.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_dw2',
  });
  assert.equal(polledJobRes.job.taskId, taskSel.id);
  const promptText = polledJobRes.job.prompt as string;

  const hubWhileRunning0 = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const dw2Busy = hubWhileRunning0.agents.find(a => a.id === dw2.workerId)!;
  assert.equal(dw2Busy.online, true);
  assert.equal(dw2Busy.busy, true);
  assert.equal(dw2Busy.delivery, undefined, 'Normal poll must clear delivery');

  // Verify strict authorized initial canvas digest & original image dimensions
  assert.match(promptText, /【直连授权初始画布摘要/);
  assert.match(promptText, /#1 reference-1\.png \(64×40\)/, 'Turn reference image original dimensions must be included');
  const digestMarker = '【直连授权初始画布摘要';
  const markerPos = promptText.indexOf(digestMarker);
  assert.notEqual(markerPos, -1);
  const jsonLineStart = promptText.indexOf('\n', markerPos) + 1;
  const jsonLineEnd = promptText.indexOf('\n', jsonLineStart);
  const digestJson = JSON.parse(promptText.slice(jsonLineStart, jsonLineEnd));

  assert.equal(digestJson.selectionOnly, true);
  assert.equal(digestJson.slides.length, 1);
  assert.equal(digestJson.slides[0].id, s1Id);
  assert.equal(typeof digestJson.slides[0].version, 'number');
  assert.equal(typeof digestJson.slides[0].fieldVersions.elements, 'number');
  assert.equal(typeof digestJson.slides[0].fieldVersions.groups, 'number');
  assert.deepEqual(
    digestJson.slides[0].elements.map((e: { id: string }) => e.id).sort(),
    ['sel_photo', 'sel_title'],
    'Selection digest must NEVER expand to unselected objects or group siblings',
  );
  const photoDigest = digestJson.slides[0].elements.find((e: { id: string }) => e.id === 'sel_photo');
  assert.deepEqual(photoDigest.originalSize, { width: 48, height: 32 });
  assert.equal(promptText.includes('unselected_secret'), false);
  assert.equal(promptText.includes('TOP_SECRET_UNSELECTED_S1_9941'), false);
  assert.equal(promptText.includes('grp_no_expand'), false);
  assert.equal(promptText.includes('slide2_secret'), false);
  assert.equal(promptText.includes('TOP_SECRET_SLIDE2_8823'), false);
  assert.equal(promptText.includes(s2Id), false);

  // F. Execute 8 real MCP steps using ONLY the initial digest versions (NO `presentation_inspect` / `object_get` needed!)
  //    and verify real-time `turns[i].activity` caps to latest 6 concise Chinese steps without leaking prompt/draft/slide text
  const titleDigest = digestJson.slides[0].elements.find((e: { id: string }) => e.id === 'sel_title');
  const groupsVer = digestJson.slides[0].fieldVersions.groups as number;
  const mcp = await openMcpClient(polledJobRes.job.token);

  const confidentialDraftTitle = 'CONFIDENTIAL_DRAFT_TITLE_5531';
  const confidentialNewHeading = 'CONFIDENTIAL_NEW_TEXT_6642';
  const begun = await callToolJson(mcp, 'draft_begin', {
    deckId: deck.id,
    title: confidentialDraftTitle,
    idempotencyKey: 'v10_db_' + uid(),
  });
  let draftVer = begun.version as number;

  const upd1 = await callToolJson(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: begun.draftId,
    expectedVersion: draftVer,
    idempotencyKey: 'v10_du1_' + uid(),
    label: 'CONFIDENTIAL_STEP_LABEL_1',
    readSet: [
      { targetId: 'sel_title', field: 'text', version: titleDigest.fieldVersions.text },
      { targetId: s1Id, field: 'groups', version: groupsVer },
    ],
    ops: [{ type: 'setText', slideId: s1Id, objectId: 'sel_title', text: confidentialNewHeading }],
  });
  draftVer = upd1.version as number;

  const upd2 = await callToolJson(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: begun.draftId,
    expectedVersion: draftVer,
    idempotencyKey: 'v10_du2_' + uid(),
    label: 'CONFIDENTIAL_STEP_LABEL_2',
    readSet: [
      { targetId: 'sel_title', field: 'style', version: titleDigest.fieldVersions.style },
      { targetId: s1Id, field: 'groups', version: groupsVer },
    ],
    ops: [{ type: 'setStyle', slideId: s1Id, objectId: 'sel_title', style: { color: '#1D4ED8' } }],
  });
  draftVer = upd2.version as number;

  // Check mid-flight real-time activity while task is `running` (3 steps completed, zero duplicate proposal.* entries!)
  const hubMidRun = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const runningTurn = hubMidRun.threads.find(t => t.id === taskSel.threadId)!.turns[0];
  assert.equal(runningTurn.status, 'running');
  assert.deepEqual(
    runningTurn.activity?.map(a => a.label),
    ['创建增量修改草稿', '提交草稿增量修改', '提交草稿增量修改'],
  );

  // Execute 5 more MCP tools (total 8 steps) -> `activity` must keep only the most recent 6 steps
  const upd3 = await callToolJson(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: begun.draftId,
    expectedVersion: draftVer,
    idempotencyKey: 'v10_du3_' + uid(),
    label: 'CONFIDENTIAL_STEP_LABEL_3',
    phase: 'checking',
    readSet: [],
    ops: [],
  });
  draftVer = upd3.version as number;

  await callToolJson(mcp, 'draft_get', { deckId: deck.id, draftId: begun.draftId });
  await callToolJson(mcp, 'proposal_validate', {
    deckId: deck.id,
    readSet: [
      { targetId: 'sel_title', field: 'style', version: titleDigest.fieldVersions.style },
      { targetId: s1Id, field: 'groups', version: groupsVer },
    ],
    ops: [{ type: 'setStyle', slideId: s1Id, objectId: 'sel_title', style: { bold: true } }],
  });
  await callToolJson(mcp, 'slide_preview', { deckId: deck.id, slideId: s1Id, proposalId: begun.draftId });
  const finishedV10 = await callToolJson(mcp, 'draft_finish', {
    deckId: deck.id,
    draftId: begun.draftId,
    expectedVersion: draftVer,
    idempotencyKey: 'v10_df_' + uid(),
  });

  await agentLink(dw2.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_dw2',
    taskId: taskSel.id,
    leaseId: polledJobRes.job.leaseId,
    summary: '已基于直连初始摘要一步完成标题与配色更新。',
  });

  const hubAfterDone = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const completedTurn = hubAfterDone.threads.find(t => t.id === taskSel.threadId)!.turns[0];
  assert.equal(completedTurn.status, 'completed');
  assert.equal(completedTurn.activity?.length, 6, 'Turn activity must retain at most the latest 6 steps');
  assert.deepEqual(
    completedTurn.activity?.map(a => a.label),
    [
      '提交草稿增量修改',
      '提交草稿增量修改',
      '读取增量草稿状态',
      '校验修改操作依赖',
      '生成页面布局预览',
      '完成草稿提交待审',
    ],
  );
  const serializedActivity = JSON.stringify(completedTurn.activity);
  for (const secret of [
    'CONFIDENTIAL_PROMPT_7712',
    'CONFIDENTIAL_DRAFT_TITLE_5531',
    'CONFIDENTIAL_NEW_TEXT_6642',
    'CONFIDENTIAL_STEP_LABEL_',
    '量子传感',
  ]) {
    assert.equal(serializedActivity.includes(secret), false, `activity must never leak ${secret}`);
  }
  for (let i = 0; i < completedTurn.activity!.length; i++) {
    const ts = Date.parse(completedTurn.activity![i].at);
    assert.equal(Number.isFinite(ts), true);
    if (i > 0) {
      assert.equal(ts >= Date.parse(completedTurn.activity![i - 1].at), true);
    }
  }

  // User approval remains completely unaffected
  const applied = (
    await http(u10, 'POST', `/api/proposals/${begun.draftId}/apply`, {
      expectedVersion: finishedV10.version, reviewedRevision: deck.revision,
      idempotencyKey: 'v10_apply_' + uid(),
    })
  ).data;
  assert.equal(applied.proposal.status, 'applied');

  // G. Connection loss / TTL timeout, explicit disconnect, revoke, and web logout MUST NEVER leave fake online status!
  await agentLink(dw2.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_dw2',
  });
  // Wait past SUSLIDE_WORKER_ONLINE_TTL_MS (1000ms) to simulate lost CLI process without disconnect
  await new Promise(r => setTimeout(r, 1180));
  const hubAfterTimeout = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const dw2TimedOut = hubAfterTimeout.agents.find(a => a.id === dw2.workerId)!;
  assert.equal(dw2TimedOut.online, false, 'Lost standby connection must transition offline after online TTL');
  assert.equal(dw2TimedOut.delivery, undefined, 'Stale waiting/notified delivery must be cleared on connection timeout');
  // Meanwhile `dw1` which explicitly entered `resume` keeps `online: false, delivery: 'resume'` for CLI resume banner
  const dw1StillResume = hubAfterTimeout.agents.find(a => a.id === dw1.workerId)!;
  assert.equal(dw1StillResume.online, false);
  assert.equal(dw1StillResume.delivery, 'resume');

  // Explicit disconnect & revoke
  await agentLink(dwS2Only.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_dws2',
  });
  await agentLink(dwS2Only.token, {
    action: 'disconnect',
    deckId: deck.id,
    instanceId: 'inst_dws2',
  });
  const hubAfterDisc = (await http(u10, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
  };
  const dwS2Disc = hubAfterDisc.agents.find(a => a.id === dwS2Only.workerId)!;
  assert.equal(dwS2Disc.online, false);
  assert.equal(dwS2Disc.delivery, undefined);

  await http(u10, 'POST', `/api/decks/${deck.id}/agents/${dwS2Only.workerId}/revoke`, {});
  await agentLink(
    dwS2Only.token,
    { action: 'standby', delivery: 'waiting', deckId: deck.id, instanceId: 'inst_dws2' },
    401,
  );

  // Web session logout immediately invalidates standby worker & leaves zero fake online state
  const logoutUser = await registerUser('v0.10 退出会话成员');
  const invLogout = (await http(u10, 'POST', `/api/workspaces/${u10.workspaceId}/invites`, { role: 'editor' })).data;
  await http(logoutUser, 'POST', '/api/invites/accept', { token: invLogout.token });
  const dwLogout = await connectDirectWorker(deck.id, logoutUser, '即将退出会话的直连');
  await agentLink(dwLogout.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_logout',
  });
  await http(logoutUser, 'POST', '/api/auth/logout', {});
  await agentLink(
    dwLogout.token,
    { action: 'standby', delivery: 'waiting', deckId: deck.id, instanceId: 'inst_logout' },
    401,
  );
  const dbStateAfterLogout = (
    await db.query<{ online: boolean; delivery: string | null }>(
      'SELECT online, delivery FROM agent_worker_states WHERE worker_id=$1',
      [dwLogout.workerId],
    )
  ).rows[0];
  assert.equal(dbStateAfterLogout.online, false);
  assert.equal(dbStateAfterLogout.delivery, null);
});

test('9. v0.10 待通知候选短时归属：双连接并发竞争、后上线早注册/新连接不抢通知、独立任务不阻塞、poll优先自身通知、改派/撤销/取消/resume/冷僵尸上限释放', async () => {
  const uRace = await registerUser('v0.10 并发通知验证用户');
  let deck = (
    await http(uRace, 'POST', '/api/decks', {
      title: 'v0.10 短时通知归属与并发竞争回归',
      workspaceId: uRace.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 'slide_v10_race_s2';

  deck = await editFormalDeck(
    deck,
    [
      {
        type: 'addSlide',
        slideId: s2Id, name: '第二页独立任务区', background: '#FFFFFF', elements: [],
      },
    ],
    uRace,
  );

  // 1. QA Reproduction #1:
  //    Worker A is registered EARLIER than Worker B.
  //    B calls `standby(waiting)` first on unassigned task T1 -> returns T1 & records notification ownership; then `notified`.
  //    A comes online afterwards for its first `standby(waiting)` (and even tries `poll`), plus brand-new Worker C connects -> NEITHER gets T1!
  const workerA = await connectDirectTicketWorker(deck.id, uRace, { agentName: '早注册直连A' });
  const workerB = await connectDirectTicketWorker(deck.id, uRace, { agentName: '晚注册直连B' });

  const taskT1 = (
    await http(uRace, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '处理第一页独立内容',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      idempotencyKey: 'v10_own_t1_' + uid(),
    })
  ).data as AgentTask;

  const bWait1 = await agentLink(workerB.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_race_b',
  });
  assert.equal(bWait1.waitingTaskId, taskT1.id, 'B first standby must receive T1 and record ownership');

  const bNotified1 = await agentLink(workerB.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_race_b',
  });
  assert.equal(bNotified1.waitingTaskId, taskT1.id);

  // Verify standby recorded notification ownership WITHOUT mutating task status, thread binding, or issuing MCP token
  const t1Check = (await http(uRace, 'GET', `/api/decks/${deck.id}/tasks/${taskT1.id}`)).data as AgentTask;
  assert.equal(t1Check.status, 'queued');
  assert.equal(t1Check.workerId, null);
  const bCredRow = (
    await db.query<{ bound_thread_id: string | null }>('SELECT bound_thread_id FROM agent_credentials WHERE id=$1', [
      workerB.workerId,
    ])
  ).rows[0];
  assert.equal(bCredRow.bound_thread_id, null);
  const turnCredRow = (
    await db.query<{ execution_active: boolean }>('SELECT execution_active FROM agent_credentials WHERE id=$1', [
      taskT1.agentId,
    ])
  ).rows[0];
  assert.equal(turnCredRow.execution_active, false);

  // Earlier-registered Worker A comes online later -> must NOT receive T1 via standby OR steal T1 via poll!
  const aFirstStandby = await agentLink(workerA.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_race_a',
  });
  assert.equal(aFirstStandby.waitingTaskId, null, 'Earlier-registered A coming online later must NOT duplicate T1');

  const aPollAttempt = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_race_a',
  });
  assert.equal(aPollAttempt.job, null, 'Other worker must NOT steal T1 during active notification validity window');

  // Brand-new connection Worker C joins AFTER B was notified -> must NOT receive T1 either!
  const workerC = await connectDirectTicketWorker(deck.id, uRace, { agentName: '通知后新接入直连C' });
  const cFirstStandby = await agentLink(workerC.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_race_c',
  });
  assert.equal(cFirstStandby.waitingTaskId, null, 'Newly joined worker C after notification must NOT receive T1');

  // 2. Non-blocking of independent tasks + `resume` active release (`waitingTaskId: null`) + `poll` prioritizing own notified task!
  const taskT2Indep = (
    await http(uRace, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '处理第二页独立内容',
      scope: { kind: 'pages', slideIds: [s2Id] },
      execution: 'external',
      idempotencyKey: 'v10_own_t2_' + uid(),
    })
  ).data as AgentTask;

  // Worker A immediately sees independent Slide 2 task T2 while B still holds T1 on Slide 1!
  const aSeesT2 = await agentLink(workerA.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_race_a',
  });
  assert.equal(aSeesT2.waitingTaskId, taskT2Indep.id, 'Notification on T1 must NOT block independent task T2');

  // Worker C still gets null while T1->B and T2->A are both actively owned
  const cStillNull = await agentLink(workerC.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_race_c',
  });
  assert.equal(cStillNull.waitingTaskId, null);

  // Worker B enters `resume`: MUST return `waitingTaskId: null` and actively release T1!
  const bResumeRes = await agentLink(workerB.token, {
    action: 'standby',
    delivery: 'resume',
    deckId: deck.id,
    instanceId: 'inst_race_b',
  });
  assert.deepEqual(bResumeRes, { ok: true, workerId: workerB.workerId, waitingTaskId: null });

  // Now BOTH T1 (earlier seq, free!) and T2 (later seq, owned by Worker A!) are queued & ready.
  // When Worker A runs `poll` (`next`), Worker A MUST prioritize its OWN notified task T2 (not earlier T1) and immediately release notification!
  const aPolled = await agentLink(workerA.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_race_a',
  });
  assert.equal(aPolled.job?.taskId, taskT2Indep.id, 'Real poll must prioritize this session’s own notified task');
  const aNotifyAfterPoll = (
    await db.query<{ notified_task_id: string | null }>(
      'SELECT notified_task_id FROM agent_worker_states WHERE worker_id=$1',
      [workerA.workerId],
    )
  ).rows[0];
  assert.equal(aNotifyAfterPoll.notified_task_id, null, 'Real poll must immediately release notification record');

  // Worker C immediately picks up released T1!
  const cGetsReleasedT1 = await agentLink(workerC.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_race_c',
  });
  assert.equal(cGetsReleasedT1.waitingTaskId, taskT1.id, 'Released notification after resume must allow C to take over');
  const cPolledT1 = await agentLink(workerC.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_race_c',
  });
  assert.equal(cPolledT1.job?.taskId, taskT1.id);

  await agentLink(workerA.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_race_a',
    taskId: taskT2Indep.id,
    leaseId: aPolled.job.leaseId,
    summary: 'T2 完成',
  });
  await agentLink(workerC.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_race_c',
    taskId: taskT1.id,
    leaseId: cPolledT1.job.leaseId,
    summary: 'T1 完成',
  });

  // 3. QA Reproduction #2: Two brand-new connections concurrently calling first `standby` + task cancellation release
  for (let round = 0; round < 5; round++) {
    const rw1 = await connectDirectTicketWorker(deck.id, uRace, { agentName: `并发竞态1_${round}` });
    const rw2 = await connectDirectTicketWorker(deck.id, uRace, { agentName: `并发竞态2_${round}` });
    const rTask = (
      await http(uRace, 'POST', `/api/decks/${deck.id}/tasks`, {
        prompt: `并发竞争任务 ${round}`,
        scope: { kind: 'pages', slideIds: [s1Id] },
        execution: 'external',
        idempotencyKey: `v10_conc_${round}_` + uid(),
      })
    ).data as AgentTask;

    const [r1, r2] = await Promise.all([
      agentLink(rw1.token, {
        action: 'standby',
        delivery: 'waiting',
        deckId: deck.id,
        instanceId: `inst_rw1_${round}`,
      }),
      agentLink(rw2.token, {
        action: 'standby',
        delivery: 'waiting',
        deckId: deck.id,
        instanceId: `inst_rw2_${round}`,
      }),
    ]);

    const gotIds = [r1.waitingTaskId, r2.waitingTaskId];
    assert.equal(
      gotIds.filter(id => id === rTask.id).length,
      1,
      `Round ${round}: exactly ONE concurrent standby may receive ${rTask.id}, got ${JSON.stringify(gotIds)}`,
    );
    assert.equal(gotIds.filter(id => id === null).length, 1);

    // Stopping/cancelling the queued task immediately releases notification ownership
    await http(uRace, 'POST', `/api/decks/${deck.id}/tasks/${rTask.id}/stop`, {});
    const winnerId = r1.waitingTaskId === rTask.id ? rw1.workerId : rw2.workerId;
    const winnerState = (
      await db.query<{ notified_task_id: string | null }>(
        'SELECT notified_task_id FROM agent_worker_states WHERE worker_id=$1',
        [winnerId],
      )
    ).rows[0];
    assert.equal(winnerState.notified_task_id, null, 'Cancelling queued task must immediately clear notification');

    await agentLink(rw1.token, { action: 'disconnect', deckId: deck.id, instanceId: `inst_rw1_${round}` });
    await agentLink(rw2.token, { action: 'disconnect', deckId: deck.id, instanceId: `inst_rw2_${round}` });
  }

  // 4. Explicit Reassignment (`PATCH /threads/:id`), Worker Revocation, Disconnect, Offline TTL, and Cold-Zombie Max-Hold Timeout Cap
  const wHolder = await connectDirectTicketWorker(deck.id, uRace, { agentName: '原通知持有者' });
  const wTarget = await connectDirectTicketWorker(deck.id, uRace, { agentName: '改派目标直连' });

  const taskLife = (
    await http(uRace, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '测试改派撤销与冷僵尸超时释放',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      idempotencyKey: 'v10_life_' + uid(),
    })
  ).data as AgentTask;

  const holderGot = await agentLink(wHolder.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wholder',
  });
  assert.equal(holderGot.waitingTaskId, taskLife.id);

  // Explicit reassignment to `wTarget` immediately releases `wHolder` and allows `wTarget` to receive notification
  await http(uRace, 'PATCH', `/api/decks/${deck.id}/threads/${taskLife.threadId}`, {
    workerId: wTarget.workerId,
  });
  const holderAfterReassign = await agentLink(wHolder.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_wholder',
  });
  assert.equal(holderAfterReassign.waitingTaskId, null);

  const targetGot = await agentLink(wTarget.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wtarget',
  });
  assert.equal(targetGot.waitingTaskId, taskLife.id);

  // Detach thread back to auto-assign (`workerId: null`), let `wTarget` re-notify, then REVOKE `wTarget` -> `wHolder` immediately takes over!
  await http(uRace, 'PATCH', `/api/decks/${deck.id}/threads/${taskLife.threadId}`, {
    workerId: null,
  });
  const targetRegot = await agentLink(wTarget.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wtarget',
  });
  assert.equal(targetRegot.waitingTaskId, taskLife.id);

  await http(uRace, 'POST', `/api/decks/${deck.id}/agents/${wTarget.workerId}/revoke`, {});
  const holderTakesAfterRevoke = await agentLink(wHolder.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wholder',
  });
  assert.equal(holderTakesAfterRevoke.waitingTaskId, taskLife.id, 'Revoking notified worker must immediately release task');

  // Explicit `disconnect` immediately releases notification to a newly connected `wZombie`
  const wZombie = await connectDirectTicketWorker(deck.id, uRace, { agentName: '冷僵尸观察连接' });
  await agentLink(wHolder.token, {
    action: 'disconnect',
    deckId: deck.id,
    instanceId: 'inst_wholder',
  });
  const zombieGot = await agentLink(wZombie.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wzombie',
  });
  assert.equal(zombieGot.waitingTaskId, taskLife.id);

  // Cold-Zombie Non-Renewal Timeout Cap (`standbyNotifyMaxHoldMs` = 3 * 1000ms = 3000ms):
  // Keep pinging `standby(notified)` every 400ms so `wZombie` stays `online: true` (never hitting 1000ms offline TTL),
  // verify `notify_expires_at` is NEVER extended, and once hard cap expires, `wZombie` loses ownership and `wHolder` takes over!
  const initialExpRow = (
    await db.query<{ notify_expires_at: Date }>(
      'SELECT notify_expires_at FROM agent_worker_states WHERE worker_id=$1',
      [wZombie.workerId],
    )
  ).rows[0];
  assert.ok(initialExpRow.notify_expires_at instanceof Date);
  const initialExpMs = initialExpRow.notify_expires_at.getTime();

  await new Promise(r => setTimeout(r, 400));
  const zombiePing2 = await agentLink(wZombie.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wzombie',
  });
  assert.equal(zombiePing2.waitingTaskId, taskLife.id);
  const afterPingExpMs = (
    await db.query<{ notify_expires_at: Date }>(
      'SELECT notify_expires_at FROM agent_worker_states WHERE worker_id=$1',
      [wZombie.workerId],
    )
  ).rows[0].notify_expires_at.getTime();
  assert.equal(afterPingExpMs, initialExpMs, 'Repeated standby calls must NEVER infinitely extend notify_expires_at');

  // Keep zombie online across the remaining ~2.7s max-hold window without ever calling `poll`
  while (Date.now() <= initialExpMs + 80) {
    await new Promise(r => setTimeout(r, 380));
    await agentLink(wZombie.token, {
      action: 'standby',
      delivery: 'notified',
      deckId: deck.id,
      instanceId: 'inst_wzombie',
    });
  }

  // Zombie's hard cap has now expired even though its watch process never went offline!
  const zombieAfterCap = await agentLink(wZombie.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wzombie',
  });
  assert.equal(zombieAfterCap.waitingTaskId, null, 'Cold-zombie watch must release task after hard timeout cap');

  const holderAfterZombieCap = await agentLink(wHolder.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wholder',
  });
  assert.equal(holderAfterZombieCap.waitingTaskId, taskLife.id, 'Healthy worker must acquire task once zombie cap expires');

  // Killed watch / offline TTL release: stop pinging `wHolder` for >1000ms -> fresh `wFinisher` immediately acquires & finishes!
  const wFinisher = await connectDirectTicketWorker(deck.id, uRace, { agentName: '收尾直连' });
  await new Promise(r => setTimeout(r, 1150));
  const finisherStandby = await agentLink(wFinisher.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_wfinisher',
  });
  assert.equal(finisherStandby.waitingTaskId, taskLife.id, 'Killed watch exceeding offline TTL must release notification');

  const finisherPoll = await agentLink(wFinisher.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_wfinisher',
  });
  assert.equal(finisherPoll.job?.taskId, taskLife.id);
  await agentLink(wFinisher.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_wfinisher',
    taskId: taskLife.id,
    leaseId: finisherPoll.job.leaseId,
    summary: '所有竞争与释放回归完成',
  });
});

test('10. v0.10.1 reuseIdle 唯一空闲直连安全接棒：同页新线程接棒、未审提案采纳后延迟接棒、保留独立历史、旧请求兼容、跨用户/跨范围/忙碌/指定连接/多连接隔离、并发双任务仅一领', async () => {
  const ownerA = await registerUser('v0.10.1 单直连主用户');
  const editorB = await registerUser('v0.10.1 同稿协作者');
  const inv = (await http(ownerA, 'POST', `/api/workspaces/${ownerA.workspaceId}/invites`, { role: 'editor' })).data;
  await http(editorB, 'POST', '/api/invites/accept', { token: inv.token });

  let deck = (
    await http(ownerA, 'POST', '/api/decks', {
      title: 'v0.10.1 单个 AGY 直连同页接棒验证',
      workspaceId: ownerA.workspaceId,
    })
  ).data as Deck;
  const s1Id = deck.slides[0].id;
  const s2Id = 'slide_v101_s2';

  deck = await editFormalDeck(
    deck,
    [
      {
        type: 'addElement',
        slideId: s1Id,
        element: makeElement({
          id: 'obj_a',
          type: 'text',
          name: '文本框A',
          text: '首页摘要A',
          geometry: { x: 80, y: 80, width: 420, height: 80, rotation: 0 },
          style: defaultStyle,
        }),
      },
      {
        type: 'addElement',
        slideId: s1Id,
        element: makeElement({
          id: 'obj_b',
          type: 'text',
          name: '文本框B',
          text: '首页摘要B',
          geometry: { x: 80, y: 200, width: 420, height: 80, rotation: 0 },
          style: defaultStyle,
        }),
      },
      {
        type: 'addSlide',
        slideId: s2Id, name: '第二页不同范围', background: '#FFFFFF', elements: [],
      },
    ],
    ownerA,
  );

  // Connect a single `agy` direct worker for `ownerA`
  const agyW = await connectDirectTicketWorker(deck.id, ownerA, {
    agentName: 'AGY 当前会话',
    cli: 'agy',
  });

  // 1. Run Task A on Slide 1 producing an unreviewed pending proposal
  const taskASecret = 'TASK_A_HISTORY_MARKER_8101';
  const taskA = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: `整理第一页标题 ${taskASecret}`,
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_task_a_' + uid(),
    })
  ).data as AgentTask;

  const claimA = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimA.job?.taskId, taskA.id);

  const mcpA = await openMcpClient(claimA.job.token);
  const draftA = await callToolJson(mcpA, 'draft_begin', {
    deckId: deck.id,
    title: '第一页整理草稿',
    idempotencyKey: 'v101_da_begin_' + uid(),
  });
  const curSlide1 = ((await http(ownerA, 'GET', `/api/decks/${deck.id}`)).data as Deck).slides[0];
  const curObjA = curSlide1.elements.find(e => e.id === 'obj_a')!;
  const updA = await callToolJson(mcpA, 'draft_update', {
    deckId: deck.id,
    draftId: draftA.draftId,
    expectedVersion: draftA.version,
    idempotencyKey: 'v101_da_upd_' + uid(),
    label: '更新首页摘要A',
    readSet: [{ targetId: 'obj_a', field: 'text', version: curObjA.fieldVersions.text }],
    ops: [{ type: 'setText', slideId: s1Id, objectId: 'obj_a', text: '首页摘要A（已润色）' }],
  });
  const finishedA = await callToolJson(mcpA, 'draft_finish', {
    deckId: deck.id,
    draftId: draftA.draftId,
    expectedVersion: updA.version,
    idempotencyKey: 'v101_da_fin_' + uid(),
  });

  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: taskA.id,
    leaseId: claimA.job.leaseId,
    summary: `第一页完成 ${taskASecret}`,
  });

  // While `draftA` is still `'pending'` (unreviewed), `canHandoff` is falsy and a new `reuseIdle: true` task queues without premature unbind
  const hubPendingProp = (await http(ownerA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const agyViewBeforeAdopt = hubPendingProp.agents.find(a => a.id === agyW.workerId)!;
  assert.equal(agyViewBeforeAdopt.cli, 'agy');
  assert.equal(agyViewBeforeAdopt.boundThreadId, taskA.threadId);
  assert.equal(agyViewBeforeAdopt.canHandoff, undefined, 'Unreviewed proposal on old thread must prevent handoff');

  const queuedWaitAdoptKey = 'v101_wait_adopt_' + uid();
  const taskWaitingAdopt = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '第一页后续新任务（等待旧稿采纳后接棒）',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: queuedWaitAdoptKey,
    })
  ).data as AgentTask;
  assert.equal(taskWaitingAdopt.workerId, null, 'Must not unbind old thread while its proposal is unreviewed');

  // Verify `reuseIdle` is included in idempotency request_hash
  await http(
    ownerA,
    'POST',
    `/api/decks/${deck.id}/tasks`,
    {
      prompt: '第一页后续新任务（等待旧稿采纳后接棒）',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: false,
      idempotencyKey: queuedWaitAdoptKey,
    },
    409,
  );

  const standbyBeforeAdopt = await agentLink(agyW.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(standbyBeforeAdopt.waitingTaskId, null);

  // 2. User adopts `draftA` -> `canHandoff` becomes `true`, and queued same-scope `reuseIdle: true` task immediately hands off!
  await http(ownerA, 'POST', `/api/proposals/${draftA.draftId}/apply`, {
    expectedVersion: finishedA.version, reviewedRevision: deck.revision,
    idempotencyKey: 'v101_apply_da_' + uid(),
  });

  const hubAfterAdopt = (await http(ownerA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const agyViewAfterAdopt = hubAfterAdopt.agents.find(a => a.id === agyW.workerId)!;
  assert.equal(agyViewAfterAdopt.canHandoff, true);

  const standbyAfterAdopt = await agentLink(agyW.token, {
    action: 'standby',
    delivery: 'notified',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(standbyAfterAdopt.waitingTaskId, taskWaitingAdopt.id, 'Adopted old task must give queued same-scope reuseIdle task handoff');

  // Verify pre-assigned before actual `poll`: `bound_thread_id` is NULL until `poll` fixes it!
  const credBeforePoll = (
    await db.query<{ bound_thread_id: string | null }>('SELECT bound_thread_id FROM agent_credentials WHERE id=$1', [
      agyW.workerId,
    ])
  ).rows[0];
  assert.equal(credBeforePoll.bound_thread_id, null, 'bound_thread_id must remain NULL until real poll claims the turn');

  const claimAfterAdopt = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimAfterAdopt.job?.taskId, taskWaitingAdopt.id);
  // History isolation: new thread prompt must NEVER copy or leak Thread A's turns/summary, and Thread A record remains intact!
  assert.equal((claimAfterAdopt.job.prompt as string).includes(taskASecret), false);

  const credAfterPoll = (
    await db.query<{ bound_thread_id: string | null }>('SELECT bound_thread_id FROM agent_credentials WHERE id=$1', [
      agyW.workerId,
    ])
  ).rows[0];
  assert.equal(credAfterPoll.bound_thread_id, taskWaitingAdopt.threadId);

  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: taskWaitingAdopt.id,
    leaseId: claimAfterAdopt.job.leaseId,
    summary: '采纳后接棒任务完成（无新提案）',
  });

  // 3. Legacy request WITHOUT `reuseIdle` preserves strict binding (does NOT hand off)
  const legacyStrictTask = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '旧客户端未传 reuseIdle 的新线程请求',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      idempotencyKey: 'v101_legacy_strict_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(legacyStrictTask.workerId, null);
  const legacyPoll = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(legacyPoll.job, null, 'Legacy request without reuseIdle:true must strictly keep single-thread binding');
  await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks/${legacyStrictTask.id}/stop`, {});

  // 4. Direct immediate handoff inside `createExternalTask` on same-page auto-assigned new thread (`reuseIdle: true`)
  const taskImmediateB = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '同文稿第一页新建任务B（立即接棒）',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_imm_b_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(taskImmediateB.workerId, agyW.workerId, 'createExternalTask must pre-assign sole idle direct worker');

  const hubAfterImmediate = (await http(ownerA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
    threads: HubThread[];
  };
  const threadAView = hubAfterImmediate.threads.find(t => t.id === taskA.threadId)!;
  const threadWaitView = hubAfterImmediate.threads.find(t => t.id === taskWaitingAdopt.threadId)!;
  const threadBView = hubAfterImmediate.threads.find(t => t.id === taskImmediateB.threadId)!;
  assert.equal(threadAView.turns.length, 1, 'Thread A history must be preserved intact');
  assert.equal(threadWaitView.workerId, null, 'Previous bound thread workerId must be atomically cleared');
  assert.equal(threadBView.workerId, agyW.workerId, 'New thread workerId must be pre-assigned');
  assert.equal(
    hubAfterImmediate.agents.find(a => a.id === agyW.workerId)!.boundThreadId,
    null,
    'boundThreadId stays null after pre-assignment until real poll',
  );

  const claimImmB = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimImmB.job?.taskId, taskImmediateB.id);
  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: taskImmediateB.id,
    leaseId: claimImmB.job.leaseId,
    summary: '立即接棒任务B完成',
  });

  // 5. Strict non-takeover checks: different user, different page, whole-deck expansion, object mismatch, explicit workerId, busy worker, multiple connections
  // 5b) Different scope: Slide 2, whole deck, or Slide 1 object subset
  for (const [label, mismatchScope] of [
    ['different-slide', { kind: 'pages', slideIds: [s2Id] }],
    ['whole-deck-expansion', { kind: 'deck' }],
    ['objects-vs-page', { kind: 'objects', slideId: s1Id, objectIds: ['obj_a'] }],
  ] as const) {
    const tMismatch = (
      await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
        prompt: `范围不一致测试 ${label}`,
        scope: mismatchScope,
        execution: 'external',
        reuseIdle: true,
        idempotencyKey: `v101_scope_${label}_` + uid(),
      })
    ).data as AgentTask;
    assert.equal(tMismatch.workerId, null, `Scope mismatch (${label}) must NOT take over Slide 1 bound worker`);
    assert.equal(
      (await agentLink(agyW.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_agy_sole' })).job,
      null,
    );
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks/${tMismatch.id}/stop`, {});
  }

  // 5d) Busy worker must NOT be taken over
  const followupBusy = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '原绑定线程继续追问占用中',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      threadId: taskImmediateB.threadId,
      idempotencyKey: 'v101_busy_turn_' + uid(),
    })
  ).data as AgentTask;
  const claimBusy = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimBusy.job?.taskId, followupBusy.id);

  // 5a) Busy worker, different user (`editorB`) on same deck & same Slide 1
  const otherUserTask = (
    await http(editorB, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '协作者在第一页的自动分配任务',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_other_user_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(otherUserTask.workerId, null, 'An active worker cannot be handed off to another author');
  assert.equal(
    (await agentLink(agyW.token, { action: 'poll', deckId: deck.id, instanceId: 'inst_agy_sole' })).job,
    null,
  );
  await http(editorB, 'POST', `/api/decks/${deck.id}/tasks/${otherUserTask.id}/stop`, {});

  // 5c) Explicit `workerId` on a new thread cannot steal an active worker and must reject with 409 WORKER_THREAD_BOUND
  const explicitTry = await http(
    ownerA,
    'POST',
    `/api/decks/${deck.id}/tasks`,
    {
      prompt: '显式指定已绑定直连的新线程请求',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      workerId: agyW.workerId,
      reuseIdle: true,
      idempotencyKey: 'v101_explicit_w_' + uid(),
    },
    409,
  );
  assert.equal(explicitTry.data.code, 'WORKER_THREAD_BOUND');

  const taskDuringBusy = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '连接忙碌期间的新线程',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_while_busy_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(taskDuringBusy.workerId, null, 'Busy direct worker must never be unbound');
  await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks/${taskDuringBusy.id}/stop`, {});
  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: followupBusy.id,
    leaseId: claimBusy.job.leaseId,
    summary: '忙碌追问结束',
  });

  // 5e) When user has a second available online connection, `agyW` is NOT the sole online worker -> no handoff on `agyW`!
  const secondW = await connectDirectTicketWorker(deck.id, ownerA, {
    agentName: '第二条空闲直连',
    cli: 'codex',
  });
  await agentLink(secondW.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_second_w',
  });
  const hubTwoOnline = (await http(ownerA, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as {
    agents: HubWorker[];
  };
  assert.equal(hubTwoOnline.agents.find(a => a.id === agyW.workerId)!.canHandoff, undefined);

  const taskTwoWorkers = (
    await http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '存在第二条空闲连接时的新任务',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_two_workers_' + uid(),
    })
  ).data as AgentTask;
  assert.equal(taskTwoWorkers.workerId, null, 'Must not unbind agyW when another online connection exists');
  assert.equal(
    (
      await db.query<{ bound_thread_id: string | null }>('SELECT bound_thread_id FROM agent_credentials WHERE id=$1', [
        agyW.workerId,
      ])
    ).rows[0].bound_thread_id,
    taskImmediateB.threadId,
  );
  const claimBySecond = await agentLink(secondW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_second_w',
  });
  assert.equal(claimBySecond.job?.taskId, taskTwoWorkers.id);
  await agentLink(secondW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_second_w',
    taskId: taskTwoWorkers.id,
    leaseId: claimBySecond.job.leaseId,
    summary: '第二条连接处理完毕',
  });
  await http(ownerA, 'POST', `/api/decks/${deck.id}/agents/${secondW.workerId}/revoke`, {});

  // 6. Two concurrent `reuseIdle: true` same-page tasks: strictly ONE wins pre-assignment & claims first!
  await agentLink(agyW.token, {
    action: 'standby',
    delivery: 'waiting',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });

  const [concRes1, concRes2] = await Promise.all([
    http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '并发同页新任务 1',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_conc_1_' + uid(),
    }),
    http(ownerA, 'POST', `/api/decks/${deck.id}/tasks`, {
      prompt: '并发同页新任务 2',
      scope: { kind: 'pages', slideIds: [s1Id] },
      execution: 'external',
      reuseIdle: true,
      idempotencyKey: 'v101_conc_2_' + uid(),
    }),
  ]);
  const concTask1 = concRes1.data as AgentTask;
  const concTask2 = concRes2.data as AgentTask;
  const assignedWorkers = [concTask1.workerId, concTask2.workerId];
  assert.equal(
    assignedWorkers.filter(w => w === agyW.workerId).length,
    1,
    `Strictly ONE concurrent reuseIdle task may pre-assign sole worker, got ${JSON.stringify(assignedWorkers)}`,
  );
  assert.equal(assignedWorkers.filter(w => w === null).length, 1);

  const winnerTask = concTask1.workerId === agyW.workerId ? concTask1 : concTask2;
  const queuedRunnerUp = concTask1.workerId === agyW.workerId ? concTask2 : concTask1;

  const claimWinner = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimWinner.job?.taskId, winnerTask.id);
  assert.equal(
    ((await http(ownerA, 'GET', `/api/decks/${deck.id}/tasks/${queuedRunnerUp.id}`)).data as AgentTask).status,
    'queued',
  );
  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: winnerTask.id,
    leaseId: claimWinner.job.leaseId,
    summary: '并发胜出任务先完成',
  });

  // Once the winning task completes cleanly, the queued runner-up `reuseIdle: true` task can now late-handoff and complete too!
  const claimRunnerUp = await agentLink(agyW.token, {
    action: 'poll',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
  });
  assert.equal(claimRunnerUp.job?.taskId, queuedRunnerUp.id);
  await agentLink(agyW.token, {
    action: 'complete',
    deckId: deck.id,
    instanceId: 'inst_agy_sole',
    taskId: queuedRunnerUp.id,
    leaseId: claimRunnerUp.job.leaseId,
    summary: '并发排队任务随后接棒完成',
  });
});

test('直连失联宽限保留原实例的任务，短租约仍限制 MCP，过期、撤权和停止不可恢复', async () => {
  await stopTestServer(server, 6000);
  server = undefined;
  await startApiServer({ SUSLIDE_TASK_LEASE_TTL_MS: '', SUSLIDE_EXTERNAL_TASK_TIMEOUT_MS: '300000' });
  const user = await registerUser('直连恢复');
  const deck = (await http(user, 'POST', '/api/decks', { title: '直连恢复', workspaceId: user.workspaceId })).data as Deck;
  const worker = await connectDirectTicketWorker(deck.id, user, { cli: 'agy' });
  const other = await connectWorker(deck.id, user, { cli: 'agy' });
  const link = { deckId: deck.id, instanceId: 'inst_recover' };
  const claim = async (target: typeof worker | typeof other, threadId?: string) => {
    const task = (await http(user, 'POST', `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: uid(), execution: 'external', workerId: target.workerId, threadId, prompt: '仅分析标题',
      scope: { kind: 'pages', slideIds: [deck.slides[0].id] },
    })).data as AgentTask;
    const { job } = await agentLink(target.token, { ...link, action: 'poll' });
    assert.equal(job.taskId, task.id);
    return job;
  };
  const lease = async (id: string) => (await db.query(
    'SELECT heartbeat_at, lease_expires_at, recovery_until, deadline_at FROM agent_task_leases WHERE lease_id=$1', [id],
  )).rows[0];
  const hub = async () => (await http(user, 'GET', `/api/decks/${deck.id}/agent-hub`)).data as { agents: HubWorker[]; threads: HubThread[] };
  const first = await claim(worker);
  const turn = { ...link, taskId: first.taskId, leaseId: first.leaseId };
  const heartbeat = { ...turn, action: 'heartbeat' };
  const acquired = await lease(first.leaseId);
  assert.equal(acquired.lease_expires_at - acquired.heartbeat_at, 30000);
  assert.equal(acquired.recovery_until - acquired.heartbeat_at, 120000);
  assert.equal(first.deadlineAt, acquired.deadline_at.toISOString());

  // Model a keeper killed between commands. The old MCP credential is unusable until the worker returns.
  await db.query("UPDATE agent_task_leases SET lease_expires_at=now()-interval '1 second' WHERE lease_id=$1", [first.leaseId]);
  await db.query("UPDATE agent_worker_states SET last_seen_at=now()-interval '31 seconds' WHERE worker_id=$1", [worker.workerId]);
  const held = await hub();
  const bound = held.agents.find(a => a.id === worker.workerId)!;
  assert.equal(bound.online, false);
  assert.equal(bound.busy, true);
  assert.equal(bound.activeTaskId, first.taskId);
  assert.equal(held.threads.find(t => t.id === first.threadId)!.turns[0].status, 'running');
  const denied = await fetch(base + '/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${first.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(denied.status, 401);
  await agentLink(worker.token, { ...heartbeat, instanceId: 'new_instance' }, 403);
  await agentLink(other.token, heartbeat, 403);
  await agentLink(worker.token, { ...link, action: 'poll', instanceId: 'new_instance' }, 409);
  assert.equal((await agentLink(other.token, { ...link, action: 'poll' })).job, null);
  assert.equal((await agentLink(worker.token, { ...link, action: 'poll' })).job, null);
  assert.equal((await lease(first.leaseId)).recovery_until.toISOString(), acquired.recovery_until.toISOString());
  await agentLink(worker.token, heartbeat);
  const renewed = await lease(first.leaseId);
  assert.equal(renewed.lease_expires_at - renewed.heartbeat_at, 30000);
  assert.equal(renewed.recovery_until - renewed.heartbeat_at, 120000);
  assert.equal(renewed.deadline_at.toISOString(), first.deadlineAt);
  await openMcpClient(first.token);
  await agentLink(worker.token, { ...turn, action: 'complete', summary: '已恢复' });

  const regular = await claim(other);
  const ordinaryLease = await lease(regular.leaseId);
  assert.equal(ordinaryLease.recovery_until, null);
  assert.equal(ordinaryLease.lease_expires_at - ordinaryLease.heartbeat_at, 30000);
  await agentLink(other.token, { ...link, taskId: regular.taskId, leaseId: regular.leaseId, action: 'complete' });

  const second = await claim(worker, first.threadId);
  const secondTurn = { ...link, taskId: second.taskId, leaseId: second.leaseId };
  await db.query(`UPDATE agent_task_leases SET lease_expires_at=now()-interval '91 seconds',
                   recovery_until=now()-interval '1 second' WHERE lease_id=$1`, [second.leaseId]);
  const expired = await hub();
  assert.equal(expired.threads.find(t => t.id === second.threadId)!.turns.at(-1)!.status, 'queued');
  await agentLink(worker.token, { ...secondTurn, action: 'heartbeat' }, 409);
  const { job: again } = await agentLink(worker.token, { ...link, action: 'poll' });
  assert.equal(again.taskId, second.taskId);
  assert.notEqual(again.leaseId, second.leaseId);
  assert.equal(again.deadlineAt, second.deadlineAt);
  await agentLink(worker.token, { ...secondTurn, action: 'complete' }, 409);
  await db.query("UPDATE agent_task_leases SET lease_expires_at=now()-interval '1 second' WHERE lease_id=$1", [again.leaseId]);
  await http(user, 'POST', `/api/decks/${deck.id}/tasks/${again.taskId}/stop`, {});
  await agentLink(worker.token, { ...secondTurn, leaseId: again.leaseId, action: 'heartbeat' }, 409);

  const short = await claim(worker, first.threadId);
  const shortHeartbeat = { ...link, action: 'heartbeat', taskId: short.taskId, leaseId: short.leaseId };
  await db.query("UPDATE agent_task_leases SET deadline_at=now()+interval '10 seconds' WHERE lease_id=$1", [short.leaseId]);
  await agentLink(worker.token, shortHeartbeat);
  const capped = await lease(short.leaseId);
  assert.equal(capped.recovery_until.getTime(), capped.deadline_at.getTime());
  assert.equal(capped.lease_expires_at.getTime(), capped.deadline_at.getTime());
  await db.query("UPDATE agent_task_leases SET deadline_at=now()-interval '1 second' WHERE lease_id=$1", [short.leaseId]);
  const timedOut = await hub();
  assert.equal(timedOut.threads.find(t => t.id === short.threadId)!.turns.at(-1)!.status, 'timed_out');
  await agentLink(worker.token, shortHeartbeat, 409);

  const last = await claim(worker, first.threadId);
  await db.query("UPDATE agent_task_leases SET lease_expires_at=now()-interval '1 second' WHERE lease_id=$1", [last.leaseId]);
  await http(user, 'POST', `/api/decks/${deck.id}/agents/${worker.workerId}/revoke`, {});
  await agentLink(worker.token, { ...link, taskId: last.taskId, leaseId: last.leaseId, action: 'heartbeat' }, 401);
});

test('同稿写作者共享直连，优先本人并隔离历史、附件、管理权限和授权会话', async () => {
  const author = await registerUser('共享编辑者');
  const inv = (await http(owner, 'POST', `/api/workspaces/${owner.workspaceId}/invites`, { role: 'editor' })).data;
  await http(author, 'POST', '/api/invites/accept', { token: inv.token });
  const deck = (await http(owner, 'POST', '/api/decks', { title: '共享直连', workspaceId: owner.workspaceId })).data as Deck;
  const path = '/api/decks/' + deck.id;
  const shared = await connectDirectTicketWorker(deck.id, author, { cli: 'agy', agentName:'协作 AGY' });
  const link = { deckId:deck.id, instanceId:'team' };
  const idle = () => agentLink(shared.token, { ...link, action:'standby', delivery:'waiting' });
  const poll = () => agentLink(shared.token, { ...link, action:'poll' });
  const hub = async (user: User) => (await http(user, 'GET', path+'/agent-hub')).data as {agents: HubWorker[]; threads: HubThread[]};
  const task = (user: User, prompt: string, extra: Record<string,unknown>={}, status=200) =>
    http(user, 'POST', path+'/tasks', {
      execution:'external', scope:{kind:'pages',slideIds:[deck.slides[0].id]}, prompt, idempotencyKey:uid(), ...extra,
    },status);
  await idle();
  const offered = (await hub(owner)).agents.find(a => a.id===shared.workerId)!;
  assert.equal(offered.shared,true);
  assert.equal(offered.ownerName,'共享编辑者');
  assert.equal(offered.canManage,false);
  assert.equal(offered.availableForTask,true);
  assert.equal((await hub(viewer)).agents.length,0);
  await task(viewer,'只读不可派单',{workerId:shared.workerId},403);
  await http(owner,'PATCH',path+'/agents/'+shared.workerId,{name:'越权改名'},403);
  await http(owner,'POST',path+'/agents/'+shared.workerId+'/revoke',{},403);
  const mine=(await task(author,'前一作者私有提示',{workerId:shared.workerId})).data;
  const a=(await poll()).job;
  await agentLink(shared.token,{...link,action:'complete',taskId:a.taskId,leaseId:a.leaseId,summary:'前一作者私有结果'});
  await idle();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const borrowed=(await task(owner,'共享改稿',{images:[{name:'sample.png',mime:'image/png',data:png}]})).data;
  assert.equal(borrowed.workerId,shared.workerId);
  assert.equal((await idle()).waitingTaskId,borrowed.id);
  const b=(await poll()).job;
  assert.equal(b.taskId,borrowed.id);
  assert.doesNotMatch(b.prompt,/前一作者私有/);
  assert.equal(b.images[0].data,png);
  assert.notEqual(mine.threadId,b.threadId);
  const hidden=await hub(author);
  assert.equal(hidden.threads.length,1);
  assert.ok(!JSON.stringify(hidden).includes(borrowed.id));
  assert.ok(!JSON.stringify(hidden).includes(borrowed.threadId));
  assert.equal(hidden.agents[0].availableForTask,false);
  await http(author,'GET',path+'/tasks/'+b.taskId,undefined,404);
  await http(author,'GET',path+'/tasks/'+b.taskId+'/images/0',undefined,404);
  await task(author,'占用中不可改派',{workerId:shared.workerId},409);
  const mcp=await openMcpClient(b.token);
  const img=await callToolJson(mcp,'task_image_import',{deckId:deck.id,number:1});
  assert.ok(img.assetId);
  assert.equal((await db.query('SELECT created_by FROM agent_credentials WHERE id=$1',[borrowed.agentId])).rows[0].created_by,owner.id);
  await http(author, 'POST', path+'/auto-approve', { enabled:true });
  const draft = await callToolJson(mcp, 'draft_begin', { deckId:deck.id, title:'共享草稿', idempotencyKey:uid() });
  const ops: Operation[] = [{ type:'setNotes', slideId:deck.slides[0].id, notes:'共享草稿内容' }];
  const edit = await callToolJson(mcp, 'draft_update', {
    deckId:deck.id, draftId:draft.draftId, expectedVersion:draft.version, idempotencyKey:uid(),
    label:'更新备注', ops, readSet:dependenciesFor(deck,ops),
  });
  const done = await callToolJson(mcp, 'draft_finish', {
    deckId:deck.id, draftId:draft.draftId, expectedVersion:edit.version, idempotencyKey:uid(),
  });
  await agentLink(shared.token,{...link,action:'complete',taskId:b.taskId,leaseId:b.leaseId,summary:'共享完成'});
  assert.equal((await hub(author)).agents[0].availableForTask,false);
  await task(author,'待审批时不可改派',{workerId:shared.workerId},409);
  const apply = '/api/proposals/'+draft.draftId+'/apply';
  const review = { expectedVersion:done.version, reviewedRevision:deck.revision };
  const blocked=await http(author,'POST',apply,{...review,idempotencyKey:uid(),autoApproved:true},409);
  assert.equal(blocked.data.code,'AUTO_APPROVE_BLOCKED');
  assert.equal((await http(owner,'GET','/api/proposals/'+draft.draftId)).data.status,'pending');
  await http(owner,'POST',apply,{...review,idempotencyKey:uid()});
  assert.equal((await http(owner,'GET',path)).data.slides[0].notes,'共享草稿内容');
  const explicit=(await task(author,'手动借回',{workerId:shared.workerId})).data;
  const back=(await poll()).job;
  assert.equal(back.taskId,explicit.id);
  assert.doesNotMatch(back.prompt,/共享改稿|共享完成/);
  await agentLink(shared.token,{...link,action:'complete',taskId:back.taskId,leaseId:back.leaseId,summary:'已完成'});
  const own=await connectDirectTicketWorker(deck.id, owner);
  await agentLink(own.token,{...link,action:'standby',delivery:'waiting'});
  const automatic=(await task(owner,'本人优先')).data;
  assert.equal((await poll()).job,null);
  const preferred=(await agentLink(own.token,{...link,action:'poll'})).job;
  assert.equal(preferred.taskId,automatic.id);
  await agentLink(own.token,{...link,action:'complete',taskId:automatic.id,leaseId:preferred.leaseId,summary:'完成'});
  const active=(await task(author,'退出保护',{workerId:own.workerId})).data;
  const running=(await agentLink(own.token,{...link,action:'poll'})).job;
  assert.equal(running.taskId,active.id);
  await http(author,'POST','/api/auth/logout',{});
  await agentLink(own.token,{...link,action:'heartbeat',taskId:active.id,leaseId:running.leaseId},409);
  assert.equal((await db.query('SELECT record FROM agent_tasks WHERE id=$1',[active.id])).rows[0].record.status,'cancelled');
  assert.equal((await hub(owner)).agents.some(a=>a.id===own.workerId),true);
});
