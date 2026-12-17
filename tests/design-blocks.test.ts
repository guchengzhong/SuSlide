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
import { imageSize } from 'image-size';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  dependenciesFor,
  type BlockState,
  type Deck,
  type Operation,
} from '@suslide/document';
import { taskTools } from '../apps/api/src/codex.ts';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import type { Proposal } from '../apps/api/src/store.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_blocks_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mappt-blocks-'));
const fixtureBin = path.join(root, 'codex-blocks-fixture.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];
const sockets: WebSocket[] = [];
const taskIds: string[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let wsBase: string;
let owner: User;
let editor: User;
let otherEditor: User;
let viewer: User;
let outsider: User;

const passingScores = {
  expression: 18,
  hierarchy: 13,
  composition: 13,
  graphics: 13,
  typography: 9,
  color: 9,
  creativity: 8,
  coherence: 4,
};

function writeBlocksFixtureBinary() {
  const clientUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/index.js');
  const transportUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
import { Client } from ${JSON.stringify(clientUrl)};
import { StreamableHTTPClientTransport } from ${JSON.stringify(transportUrl)};

if (process.argv.includes('--help')) {
  process.stdout.write('--ignore-user-config --ignore-rules --ephemeral --strict-config\\n');
  process.exit(0);
}

const prompt = fs.readFileSync(0, 'utf8');
let mcpUrl = '';
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] === '-c' && (process.argv[i + 1] || '').startsWith('mcp_servers.suslide_task.url=')) {
    mcpUrl = JSON.parse(process.argv[i + 1].slice('mcp_servers.suslide_task.url='.length));
  }
}

function emitDone(payload) {
  process.stdout.write(
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(payload) } }) +
      '\\n' +
      JSON.stringify({ type: 'turn.completed' }) +
      '\\n',
  );
}

const deckId = (prompt.match(/deckId=([a-zA-Z0-9_-]+)/) || [])[1] || '';
const client = new Client({ name: 'blocks-codex-fixture', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
  requestInit: { headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_TASK_TOKEN } },
}));

async function call(name, args, allowError = false) {
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: name } }) + '\\n');
  const res = await client.callTool({ name, arguments: args });
  const txt = res.content.find(c => c.type === 'text');
  const parsed = txt ? JSON.parse(txt.text) : {};
  if (res.isError && !allowError) {
    throw new Error(name + ' failed: ' + JSON.stringify(parsed));
  }
  return { isError: Boolean(res.isError), data: parsed };
}

if (prompt.includes('FIXTURE_MODE=studio_blocks_task')) {
  const ctx = (await call('task_context', { deckId, prompt: '专业封面分块创作' })).data;
  const begun = (await call('draft_begin', {
    deckId,
    title: '专业分块封面草稿',
    idempotencyKey: 'st_begin',
    contextId: ctx.id,
    designMode: 'studio',
  })).data;
  const draftId = begun.draftId;
  await call('design_plan', {
    deckId,
    draftId,
    idempotencyKey: 'st_plan',
    designMode: 'studio',
    goal: '打造高辨识度专业封面',
    audience: '企业技术决策层',
    storyline: '单一核心突破主张配合清晰量化指标',
    palette: { name: '曜石深蓝', background: '#FFFFFF', heading: '#17213B', text: '#3E4C63', accent: '#3B63E6', softAccent: '#EDF2FF', rationale: '高对比阅读' },
    typography: { headingFont: 'Noto Sans CJK SC', bodyFont: 'Noto Sans CJK SC', coverTitlePt: 42, slideTitlePt: 32, bodyPt: 20, rationale: '清晰层级' },
    slides: [
      {
        title: '下一代实时语义流式演示引擎',
        intent: '建立封面视觉主焦点与量化突破感知',
        composition: '左主标题结论 + 右关键指标焦点舞台',
        evidence: '首块响应从 208s 缩短至首块即见',
        assets: [],
        notesRequirement: '说明边画边提交的架构演进背景',
        keySlide: true,
        candidates: [
          { id: 'ca', label: '非对称主舞台版', composition: '65:35 左文右指标焦点', focalType: 'hero' },
          { id: 'cb', label: '极简上下分栏版', composition: '上大字号结论下横向指标带', focalType: 'split' },
        ],
        selectedCandidateId: 'ca',
      },
    ],
  });

  // Verify legacy whole-page bypass tools are strictly blocked on default studio task
  const bypassCreate = await call('slide_create', {
    deckId,
    draftId,
    idempotencyKey: 'st_bypass_sc',
    pages: [{ layout: 'cover', title: '企图整页绕过' }],
  }, true);
  const bypassVarCreate = await call('slide_variant_create', {
    deckId,
    draftId,
    idempotencyKey: 'st_bypass_vc',
    variants: [{ label: '旧整页候选', rationale: '绕过测试', compactPage: { layout: 'cover', title: '绕过' } }],
  }, true);

  // Real Codex fast cover path: submit shared title block first so first screen is immediately visible, then fork & grow A/B variants incrementally
  const firstTitle = (await call('block_update', {
    deckId,
    draftId,
    idempotencyKey: 'st_sh_title',
    plan: [
      { id: 'title', title: '主标题共享块', intent: '核心突破标题立即可见' },
      { id: 'metric', title: '焦点视觉块', intent: '量化对比焦点' },
    ],
    blockId: 'title',
    notes: '讲稿：介绍从 208 秒整页等待到首块即见的架构升级。',
    items: [
      { kind: 'text', text: '下一代实时语义流式演示引擎', x: 88, y: 140, width: 720, height: 156, fontSizePt: 38, bold: true, color: '#17213B' },
      { kind: 'text', text: '边画边提交 · 平行候选生长 · 块级锁定保护', x: 88, y: 316, width: 680, height: 68, fontSizePt: 20, color: '#3E4C63' },
    ],
  })).data;
  const slideId = firstTitle.slideId;

  const planned = (await call('slide_block_plan', {
    deckId,
    draftId,
    slideId,
    idempotencyKey: 'st_vplan',
    inheritShared: true,
    variants: [
      {
        variantId: 'var_left_hero',
        variantLabel: '非对称主舞台版',
        blocks: [
          { id: 'title', title: '主标题共享块', intent: '继承核心突破标题' },
          { id: 'metric', title: '右侧焦点指标块', intent: '首块即见量化对比' },
        ],
      },
      {
        variantId: 'var_top_band',
        variantLabel: '上下极简横幅版',
        blocks: [
          { id: 'title', title: '主标题共享块', intent: '继承核心突破标题' },
          { id: 'band', title: '底部横幅数据带', intent: '底部重点摘要' },
        ],
      },
    ],
  })).data;

  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_left_hero',
    blockId: 'metric',
    idempotencyKey: 'st_va_2',
    items: [
      { kind: 'card', text: '首块可见 < 5s\\n告别 208s 整页黑盒等待', x: 840, y: 150, width: 356, height: 250, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22, bold: true },
    ],
  });

  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_top_band',
    blockId: 'band',
    idempotencyKey: 'st_vb_2',
    items: [
      { kind: 'rect', text: '双分支独立逐块增长 · 局部锁定与历史恢复', x: 88, y: 450, width: 1104, height: 124, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22, bold: true },
    ],
  });

  await call('block_preview', { deckId, draftId, slideId, variantId: 'var_left_hero', blockId: 'metric' });
  await call('slide_variant_compare', { deckId, draftId, slideId, variantIds: ['var_left_hero', 'var_top_band'] });
  await call('slide_variant_select', { deckId, draftId, slideId, variantId: 'var_left_hero', idempotencyKey: 'st_vsel' });

  const r1 = (await call('slide_render', { deckId, draftId, slideId })).data;
  const rev1 = (await call('slide_design_review', {
    deckId,
    draftId,
    slideId,
    renderId: r1.renderId,
    idempotencyKey: 'st_rev1',
    visionAvailable: false,
    scores: ${JSON.stringify(passingScores)},
    evidence: ['左侧主标题与右侧焦点指标形成 65:35 非对称主次对比', '充足留白且无重叠溢出'],
    critique: '构图焦点明确，视觉不可用环境下转交人工确认。',
    decision: 'pass',
  })).data;
  if (rev1.outcome !== 'needs_human_review') {
    throw new Error('Unexpected slide_design_review outcome: ' + JSON.stringify(rev1));
  }

  const sheet = (await call('slides_contact_sheet', { deckId, draftId })).data;
  await call('presentation_visual_review', {
    deckId,
    draftId,
    contactSheetId: sheet.contactSheetId,
    idempotencyKey: 'st_pvr',
    visionAvailable: false,
    overallScore: 88,
    rhythmCritique: '单页专业封面主次分明，色彩与版式协调统一。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '单页封面无重复构图', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '配色与字号一致' },
    decision: 'pass',
  });

  const latest = (await call('draft_get', { deckId, draftId })).data;
  await call('draft_finish', { deckId, draftId, expectedVersion: latest.version, idempotencyKey: 'st_fin' });
  await client.close();
  emitDone({
    draftId,
    slideId,
    bypassCreateCode: bypassCreate.data.code,
    bypassVarCreateCode: bypassVarCreate.data.code,
    hasBlockPrompt: prompt.includes('边画边提交语义内容块'),
  });
  process.exit(0);
}

await client.close();
emitDone({ ok: true });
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

async function until(fn: () => boolean | Promise<boolean>, message: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 40));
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

function assertValidPng(buf: Buffer): { width: number; height: number } {
  assert.ok(buf.length > 120, 'PNG buffer unexpectedly small');
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dims = imageSize(buf);
  assert.ok(dims.width && dims.width > 0 && dims.height && dims.height > 0);
  return { width: dims.width!, height: dims.height! };
}

async function fetchPng(user: User, route: string, expectedStatus = 200): Promise<Buffer> {
  const response = await fetch(base + route, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(response.status, expectedStatus, `PNG ${route} status mismatch`);
  const buf = Buffer.from(await response.arrayBuffer());
  if (expectedStatus === 200) {
    assert.equal(response.headers.get('content-type'), 'image/png');
    assertValidPng(buf);
  }
  return buf;
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 'blk_' + uid().slice(0, 14),
    name,
    password: 'Test-' + uid(),
  });
  return {
    id: data.user.id,
    workspaceId: data.user.defaultWorkspaceId,
    cookie: response.headers.get('set-cookie')!.split(';')[0],
  };
}

async function mcpClient(deckId: string, user = owner, slideIds: string[] | null = null) {
  const cred = (await request(user, `/api/decks/${deckId}/agents`, { name: '分块测试 Agent', slideIds })).data;
  const c = new Client({ name: 'design-blocks-test', version: '1.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + cred.token } },
    }),
  );
  clients.push(c);
  return { client: c, credential: cred as { id: string; token: string } };
}

async function callMcpText(c: Client, name: string, args: Record<string, unknown>, expectError = false): Promise<any> {
  const res = await c.callTool({ name, arguments: args });
  assert.equal(Boolean(res.isError), expectError, `${name}: ${JSON.stringify(res)}`);
  const content = res.content as { type: string; text?: string }[];
  return JSON.parse(content.find(item => item.type === 'text')!.text!);
}

async function callMcpImage(
  c: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ png: Buffer; dims: { width: number; height: number }; meta: any }> {
  const res = await c.callTool({ name, arguments: args });
  assert.equal(Boolean(res.isError), false, `${name} failed: ${JSON.stringify(res)}`);
  const content = res.content as { type: string; data?: string; mimeType?: string; text?: string }[];
  const imgBlock = content.find(item => item.type === 'image');
  const txtBlock = content.find(item => item.type === 'text');
  assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && imgBlock.data);
  assert.ok(txtBlock?.text);
  const png = Buffer.from(imgBlock!.data!, 'base64');
  const dims = assertValidPng(png);
  return { png, dims, meta: JSON.parse(txtBlock!.text!) };
}

async function openSummaryWebSocket(user: User, deckId: string) {
  const events: any[] = [];
  const ws = new WebSocket(`${wsBase}/api/events/ws`, {
    headers: {
      Cookie: user.cookie,
      Origin: 'http://localhost:5173',
    },
  });
  sockets.push(ws);
  ws.on('message', raw => {
    events.push(JSON.parse(raw.toString()));
  });
  await once(ws, 'open');
  ws.send(JSON.stringify({ kind: 'auth', eventScope: 'active-deck', proposalView: 'summary' }));
  await until(() => events.some(e => e.kind === 'connected'), 'WS did not authenticate');
  ws.send(JSON.stringify({ kind: 'presence', deckId }));
  await until(() => events.some(e => e.kind === 'subscription.ready'), 'WS did not subscribe to deck');
  return { ws, events };
}

async function waitTaskTerminal(deckId: string, taskId: string, user = owner): Promise<AgentTask> {
  let latest: AgentTask | undefined;
  await until(async () => {
    latest = (await request(user, `/api/decks/${deckId}/tasks/${taskId}`)).data;
    return !['queued', 'running'].includes(latest!.status);
  }, `Task ${taskId} did not finish`);
  return latest!;
}

function makePlanPayload(deckId: string, draftId: string, slideCount = 1, keyFirstSlide = false, blockMode = true) {
  const slides = Array.from({ length: slideCount }, (_, idx) => ({
    title: idx === 0 ? '封面主论点：语义内容块实时流式创作' : `第 ${idx + 1} 页：架构证据与极简金句`,
    intent: idx === 0 ? '建立高对比度核心主张与视觉焦点' : '用单一焦点表达架构收益',
    composition: idx === 0 ? '65:35 非对称主舞台构图' : '极简留白金句或原生连接图',
    evidence: '基于给定演示材料与实测口径',
    assets: [],
    notesRequirement: '补充讲解背景与口径说明',
    keySlide: keyFirstSlide && idx === 0,
    candidates: [
      { id: `cand_${idx}_a`, label: '方案A·非对称舞台', composition: '左结论右视觉锚点', focalType: 'hero' as const },
      { id: `cand_${idx}_b`, label: '方案B·上下横幅', composition: '上大标题下指标带', focalType: 'split' as const },
    ],
    selectedCandidateId: `cand_${idx}_a`,
  }));
  return {
    deckId,
    draftId,
    idempotencyKey: 'plan_' + uid(),
    blockMode,
    goal: '构建边画边提交、可锁定可恢复的演示文稿',
    audience: '产品与技术评审委员会',
    storyline: '核心主张先行 → 架构佐证收束',
    palette: {
      name: '清透深蓝',
      background: '#FFFFFF',
      heading: '#17213B',
      text: '#3E4C63',
      accent: '#3B63E6',
      softAccent: '#EDF2FF',
      rationale: '高对比浅底深字',
    },
    typography: {
      headingFont: 'Noto Sans CJK SC',
      bodyFont: 'Noto Sans CJK SC',
      coverTitlePt: 42,
      slideTitlePt: 32,
      bodyPt: 20,
      rationale: '主副层级清晰',
    },
    slides,
  };
}

async function editFormalDeck(deck: Deck, ops: Operation[], user = owner): Promise<Deck> {
  return (
    await request(user, `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'fop_' + uid(),
      readSet: dependenciesFor(deck, ops),
      ops,
    })
  ).data.deck as Deck;
}

before(async () => {
  writeBlocksFixtureBinary();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.pathname = '/' + database;
  db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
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
      throw new Error('Blocks API server exited early: ' + fs.readFileSync(path.join(root, 'api.log'), 'utf8'));
    }
    try {
      const r = await fetch(base + '/api/agent-runner', {
        headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN },
      });
      return r.ok && (await r.json()).available === true;
    } catch {
      return false;
    }
  }, 'Blocks API server did not become ready');

  owner = await registerUser('分块所有者');
  editor = await registerUser('分块编辑者');
  otherEditor = await registerUser('同事编辑者');
  viewer = await registerUser('分块查看者');
  outsider = await registerUser('外部无权限用户');
  for (const [u, role] of [
    [editor, 'editor'],
    [otherEditor, 'editor'],
    [viewer, 'viewer'],
  ] as const) {
    const inv = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role })).data;
    await request(u, '/api/invites/accept', { token: inv.token });
  }
});

after(async () => {
  for (const ws of sockets) {
    try {
      ws.close();
    } catch {}
  }
  await Promise.all(clients.map(c => c.close().catch(() => {})));
  await stopTestServer(server, 8000);
  await db?.end();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  } finally {
    await admin.end();
  }
  fs.rmSync(root, { recursive: true, force: true });
  for (const id of taskIds) {
    fs.rmSync(path.resolve('.local/codex-tasks', id), { recursive: true, force: true });
  }
});

test('1. 工具注册与网页专业/精细任务默认开启语义分块闭环：防整页绕过、真实 Codex 逐块平行候选执行、一次落稿与一次撤销', async () => {
  for (const toolName of ['slide_block_plan', 'block_update', 'block_preview', 'block_get']) {
    assert.ok(taskTools.includes(toolName), `codex.ts taskTools missing ${toolName}`);
  }

  const deck = (await request(owner, '/api/decks', { title: '专业封面默认分块任务验收' })).data as Deck;
  const initialRevision = deck.revision;
  const { client: probeClient } = await mcpClient(deck.id);
  const discoveredTools = (await probeClient.listTools()).tools;
  const discovered = discoveredTools.map(t => t.name);
  for (const toolName of ['slide_block_plan', 'block_update', 'block_preview', 'block_get']) {
    assert.ok(discovered.includes(toolName), `MCP server missing ${toolName}`);
  }
  const blockUpdateToolMeta = discoveredTools.find(t => t.name === 'block_update');
  assert.ok(
    blockUpdateToolMeta?.description?.includes('"items":[{"type":"text"'),
    'block_update MCP description must include a short executable JSON example',
  );

  // New web studio task omits blockMode -> automatically defaults to blockMode=true!
  const studioTask = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'studio_blk_task_' + uid(),
      prompt: 'FIXTURE_MODE=studio_blocks_task 设计专业发布会封面',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 30,
    })
  ).data as AgentTask;
  taskIds.push(studioTask.id);
  assert.equal(studioTask.blockMode, true);

  const finished = await waitTaskTerminal(deck.id, studioTask.id);
  assert.equal(finished.status, 'completed', JSON.stringify(finished));
  assert.equal(finished.visualWorkflow?.blockMode, true);

  const runReport = JSON.parse(finished.summary!);
  assert.equal(runReport.hasBlockPrompt, true);
  assert.equal(runReport.bypassCreateCode, 'BLOCK_PROTOCOL_REQUIRED');
  assert.equal(runReport.bypassVarCreateCode, 'BLOCK_PROTOCOL_REQUIRED');

  // Formal deck was NEVER mutated during candidate building or selection!
  assert.equal(((await request(owner, `/api/decks/${deck.id}`)).data as Deck).revision, initialRevision);

  const draftId = runReport.draftId as string;
  const propDetail = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(propDetail.status, 'pending');
  assert.ok(propDetail.stream?.blocks);
  assert.ok(propDetail.stream!.blocks!.version >= 5);
  const mainPlan = propDetail.stream!.blocks!.plans.find(p => p.slideId === runReport.slideId && !p.variantId);
  assert.ok(mainPlan, 'Selected variant blocks must materialize into main slide BlockPlan');
  assert.equal(mainPlan!.blocks.length, 2);
  assert.ok(mainPlan!.blocks.every(b => b.status === 'done' && b.objectIds.length > 0));

  // Single formal commit on human approval, and single-step undo back to initialRevision + 2!
  const applied = (
    await request(owner, `/api/proposals/${draftId}/apply`, {
      idempotencyKey: 'apply_st_' + uid(),
      expectedVersion: propDetail.version,
      reviewedRevision: initialRevision,
    })
  ).data;
  assert.equal((applied.deck as Deck).revision, initialRevision + 1);
  assert.ok((applied.deck as Deck).slides[0].elements.some(e => e.text.includes('下一代实时语义流式演示引擎')));

  const undone = (
    await request(owner, `/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, {
      idempotencyKey: 'undo_st_' + uid(),
    })
  ).data;
  assert.equal((undone.deck as Deck).revision, initialRevision + 2);
  assert.equal((undone.deck as Deck).slides[0].elements.length, deck.slides[0].elements.length);
});

test('2. 边画边提交真实流式事件、摘要无快照膨胀、首笔合并计划与可见块、防整页单块偷懒与极简1块页、重排计划与断线恢复', async () => {
  const deck = (await request(owner, '/api/decks', { title: '流式分块与事件投影测试' })).data as Deck;
  const { ws, events } = await openSummaryWebSocket(owner, deck.id);
  const { client: c } = await mcpClient(deck.id);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '边画边提交草稿',
    idempotencyKey: 'str_begin_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  const draftId = begun.draftId as string;
  assert.ok(begun.progress.blocks);
  assert.equal(begun.progress.blocks.version, 1);

  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 2, false, true));

  // Anti-bypass checks on fine+blockMode draft: slide_create, slide_redesign, and direct slide draft_update all rejected with 0 partial writes!
  const verBeforeBypass = (await callMcpText(c, 'draft_get', { deckId: deck.id, draftId })).version;
  for (const [tool, args] of [
    ['slide_create', { deckId: deck.id, draftId, idempotencyKey: 'byp1_' + uid(), pages: [{ layout: 'cover', title: '绕过' }] }],
    [
      'draft_update',
      {
        deckId: deck.id,
        draftId,
        expectedVersion: verBeforeBypass,
        idempotencyKey: 'byp2_' + uid(),
        label: '直接改页绕过',
        readSet: [],
        ops: [{ type: 'setNotes', slideId: deck.slides[0].id, notes: '绕过' }],
      },
    ],
    [
      'slide_redesign',
      {
        deckId: deck.id,
        draftId,
        slideId: deck.slides[0].id,
        idempotencyKey: 'byp3_' + uid(),
        reason: '企图整页覆盖绕过分块',
        compactPage: { layout: 'cover', title: '绕过' },
      },
    ],
  ] as const) {
    const err = await callMcpText(c, tool, args, true);
    assert.equal(err.code, 'BLOCK_PROTOCOL_REQUIRED');
  }
  assert.equal((await callMcpText(c, 'draft_get', { deckId: deck.id, draftId })).version, verBeforeBypass);

  // Abusive 1-block whole-slide dump titled "整页" with >5 elements is rejected atomically without partial writes!
  const dumpErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      idempotencyKey: 'dump_bad_' + uid(),
      plan: [{ id: 'whole', title: '整页', intent: '偷懒一次性塞入全页' }],
      blockId: 'whole',
      items: Array.from({ length: 7 }, (_, i) => ({
        kind: 'card',
        text: `偷懒元素 ${i + 1}`,
        x: 80 + (i % 3) * 360,
        y: 80 + Math.floor(i / 3) * 190,
        width: 300,
        height: 120,
        fill: '#EDF2FF',
      })),
    },
    true,
  );
  assert.equal(dumpErr.code, 'WHOLE_SLIDE_SINGLE_BLOCK_REJECTED');
  assert.equal((await callMcpText(c, 'draft_get', { deckId: deck.id, draftId })).progress.groups, 0);

  // Abusive 2-block plan dumping top header + mid cards + bottom footer ALL into block 1 while leaving block 2 empty is ALSO rejected!
  const twoBlockDumpErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      idempotencyKey: 'dump_2blk_' + uid(),
      plan: [
        { id: 'main_zone', title: '核心主体区', intent: '假装两块实则把整页全塞进第一块' },
        { id: 'empty_tail', title: '留空尾巴块', intent: '不准备真写内容' },
      ],
      blockId: 'main_zone',
      items: [
        { kind: 'text', text: '顶栏主标题：全页多区域一次性倾倒', x: 80, y: 44, width: 1080, height: 76, fontSizePt: 34, bold: true },
        { kind: 'card', text: '左中分析卡 A', x: 80, y: 180, width: 340, height: 210, fill: '#EDF2FF' },
        { kind: 'card', text: '中区分析卡 B', x: 460, y: 180, width: 340, height: 210, fill: '#EDF2FF' },
        { kind: 'card', text: '右中分析卡 C', x: 840, y: 180, width: 340, height: 210, fill: '#EDF2FF' },
        { kind: 'rect', text: '中下横幅结论条', x: 80, y: 430, width: 1100, height: 110, fill: '#F8FAFC' },
        { kind: 'text', text: '底部来源说明：演示口径基准', x: 80, y: 640, width: 900, height: 36, fontSizePt: 13 },
      ],
    },
    true,
  );
  assert.equal(twoBlockDumpErr.code, 'WHOLE_SLIDE_SINGLE_BLOCK_REJECTED');

  // Plan-only / shell initialization must NOT set firstChangeAt or inflate groups!
  await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    planIndex: 0,
    idempotencyKey: 'pre_plan_only_' + uid(),
    blocks: [
      { id: 'title', title: '预热标题计划', intent: '仅写计划不写可见元素' },
      { id: 'arch', title: '预热架构计划', intent: '仅写计划' },
    ],
  });
  const propBeforeFirstContent = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(propBeforeFirstContent.stream?.groups, 0);
  assert.equal(propBeforeFirstContent.stream?.firstChangeAt, undefined, 'Plan/shell without visible content must NOT set firstChangeAt');

  // First real commit: submits plan (3 blocks) + visible title block in ONE call!
  const firstCommit = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'b1_title_' + uid(),
    plan: [
      { id: 'title', title: '封面主标题区', intent: '第一时间呈现核心主张' },
      { id: 'arch', title: '核心架构视觉区', intent: '三层流式提交关系图' },
      { id: 'footer', title: '底部来源落款', intent: '真实材料口径' },
    ],
    blockId: 'title',
    notes: '第1页讲稿：先交标题块，再分区域推进。',
    items: [
      { kind: 'text', text: '语义内容块：首块即见真实排版', x: 88, y: 56, width: 1080, height: 72, fontSizePt: 36, bold: true, color: '#17213B' },
    ],
  });
  const s1Id = firstCommit.slideId as string;
  assert.equal(firstCommit.groups, 1, 'Non-empty content commit increments groups to 1');
  assert.equal(firstCommit.block.status, 'done');
  assert.equal(firstCommit.block.objectIds.length, 1);
  const propAfterFirstContent = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(typeof propAfterFirstContent.stream?.firstChangeAt, 'string', 'First real content block sets firstChangeAt');

  // Metadata-only begin on block 2 updates BlockState.version & status='building', WITHOUT increasing groups!
  const beginArch = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'arch',
    action: 'begin',
    idempotencyKey: 'b2_begin_' + uid(),
  });
  assert.equal(beginArch.block.status, 'building');
  assert.equal(beginArch.groups, 1, 'Empty metadata update must NOT inflate groups count');

  // Reordering remaining unstarted/building plan via slide_block_plan: dropping written 'title' is rejected, reordering ['title','footer','arch'] succeeds!
  const dropWritten = await callMcpText(
    c,
    'slide_block_plan',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      idempotencyKey: 'drop_wr_' + uid(),
      blocks: [{ id: 'arch', title: '仅保留未写块', intent: '企图丢弃已写标题块' }],
    },
    true,
  );
  assert.equal(dropWritten.code, 'CANNOT_DROP_WRITTEN_BLOCK');

  const reordered = await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'reord_ok_' + uid(),
    blocks: [
      { id: 'title', title: '封面主标题区', intent: '第一时间呈现核心主张' },
      { id: 'footer', title: '底部来源落款', intent: '提前固定底部来源坐标' },
      { id: 'arch', title: '核心架构视觉区', intent: '主视觉原生流程图' },
    ],
  });
  assert.deepEqual(
    reordered.blocks.plans[0].blocks.map((b: any) => b.id),
    ['title', 'footer', 'arch'],
  );

  // Cannot pass slide_design_review while 'footer' and 'arch' are still unfinished!
  const earlyRender = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  const prematureReview = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      renderId: earlyRender.meta.renderId,
      idempotencyKey: 'prem_rev_' + uid(),
      visionAvailable: false,
      scores: passingScores,
      evidence: ['仅完成标题块', '测试未完块拦截'],
      critique: '尚有未完成块应被服务端拦截。',
      decision: 'pass',
    },
    true,
  );
  assert.equal(prematureReview.code, 'BLOCKS_INCOMPLETE');

  // Calling action='finish' with empty ops on a brand-new / empty block MUST be rejected!
  const finishEmptyErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'footer',
      action: 'finish',
      idempotencyKey: 'fin_empty_bad_' + uid(),
    },
    true,
  );
  assert.equal(finishEmptyErr.code, 'EMPTY_BLOCK_CANNOT_FINISH');

  // Complete 'arch' via diagram_create (automatically attaches to active 'building' block 'arch') and 'footer' via review -> empty-op finish!
  await callMcpText(c, 'diagram_create', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'arch_diag_' + uid(),
    kind: 'flow',
    direction: 'horizontal',
    nodes: [{ label: '意图规划' }, { label: '逐块提交' }, { label: '实时预览' }],
  });
  const footerReviewStep = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'footer',
    action: 'review',
    status: 'review',
    idempotencyKey: 'b3_footer_rev_' + uid(),
    review: '底部留白与对比度待收尾确认',
    items: [
      { kind: 'text', text: '来源：基于给定演示材料架构基准', x: 88, y: 650, width: 800, height: 32, fontSizePt: 13, color: '#68748D' },
    ],
  });
  assert.equal(footerReviewStep.block.status, 'review');

  // Calling action='finish' with empty ops on a block that ALREADY has visible content succeeds cleanly!
  const footerFinished = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'footer',
    action: 'finish',
    review: '底部留白与对比度良好',
    idempotencyKey: 'b3_footer_fin_' + uid(),
  });
  assert.equal(footerFinished.block.status, 'done');

  // Block-level cropped PNG visual preview works natively!
  const cropPreview = await callMcpImage(c, 'block_preview', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'title',
    padding: 24,
  });
  assert.equal(cropPreview.meta.blockId, 'title');
  assert.ok(cropPreview.dims.width > 0 && cropPreview.dims.height > 0);

  // Disconnect recovery: block_get returns complete BlockState, block objectIds, and element summaries
  const recovered = await callMcpText(c, 'block_get', { deckId: deck.id, draftId, slideId: s1Id });
  assert.equal(recovered.plan.blocks.length, 3);
  assert.ok(recovered.plan.blocks.every((b: any) => b.status === 'done' && b.objectIds.length > 0));
  assert.ok(recovered.elements.length >= 5);

  // Verify Proposal.stream.blocks is present in detail, summary list, feed, AND WebSocket summary progress events WITHOUT snapshot bloat!
  const summaryList = (await request(owner, `/api/decks/${deck.id}/proposals?view=summary`)).data.proposals as any[];
  const sumItem = summaryList.find(p => p.id === draftId);
  assert.ok(sumItem?.stream?.blocks);
  assert.equal('draft' in sumItem, false);
  assert.equal('blockStorage' in JSON.parse(JSON.stringify(sumItem)), false);

  const feedData = (await request(owner, `/api/decks/${deck.id}/proposals/feed`)).data;
  const feedItem = feedData.active.find((p: any) => p.id === draftId);
  assert.ok(feedItem?.stream?.blocks);
  assert.equal('draft' in feedItem, false);

  await until(
    () =>
      events.some(
        e =>
          e.kind === 'proposal.progress' &&
          e.data?.proposalId === draftId &&
          e.data?.proposal?.stream?.blocks?.plans?.[0]?.blocks?.length === 3,
      ),
    'WebSocket did not stream proposal.progress with Proposal.stream.blocks',
  );
  const wsEvt = events.find(
    e =>
      e.kind === 'proposal.progress' &&
      e.data?.proposalId === draftId &&
      e.data?.proposal?.stream?.blocks?.plans?.[0]?.blocks?.length === 3,
  );
  assert.equal('draft' in wsEvt.data.proposal, false, 'Summary WS event must never include full draft snapshot');
  ws.close();

  // Pass Slide 1 review, then verify Slide 2 allows a genuine 1-block minimalist single-sentence slide!
  const r1 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    renderId: r1.meta.renderId,
    idempotencyKey: 's1_pass_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['标题、流程图与来源三块层级清晰', '无越界与遮挡'],
    critique: '第1页三块完成。',
    decision: 'pass',
  });

  const oneBlockSlide = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    planIndex: 1,
    idempotencyKey: 's2_minimal_' + uid(),
    plan: [{ id: 'quote', title: '核心金句单块', intent: '真正一句话极简收束页' }],
    blockId: 'quote',
    notes: '第2页讲稿：极简一句话金句收束。',
    items: [
      { kind: 'text', text: '让每一次思考都在画布上实时生长。', x: 120, y: 280, width: 1040, height: 110, fontSizePt: 42, bold: true, color: '#17213B' },
    ],
  });
  assert.equal(oneBlockSlide.block.status, 'done');
  assert.equal(oneBlockSlide.blocks.plans.find((p: any) => p.slideId === oneBlockSlide.slideId).blocks.length, 1);
});

test('3. 平行候选逐块独立增长、共用基础内容、首块未选定网页实时 PNG 预览、跨候选同页块复用、显式早选停分支仍需看图与终审', async () => {
  const deck = (await request(owner, '/api/decks', { title: '平行候选逐块生长与早选测试' })).data as Deck;
  const formalRev = deck.revision;
  const { client: c } = await mcpClient(deck.id);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '候选生长草稿',
    idempotencyKey: 'var_begin_' + uid(),
    designMode: 'studio',
    blockMode: true,
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 2, true, true));

  // Build shared foundation eyebrow block on Slide 1 first
  const sharedRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    planIndex: 0,
    idempotencyKey: 'sh_eyebrow_' + uid(),
    plan: [
      { id: 'eyebrow', title: '共用顶栏标识块', intent: '两套候选共用的品牌眉题' },
      { id: 'hero', title: '主视觉舞台块', intent: '核心构图焦点' },
      { id: 'cta', title: '底部行动落款块', intent: '收束信息' },
    ],
    blockId: 'eyebrow',
    notes: '关键页讲稿：先确定眉题，再派生两套平行候选。',
    items: [
      { kind: 'text', text: 'SUSLIDE STUDIO 0.4 · KEYNOTE', x: 88, y: 48, width: 620, height: 36, fontSizePt: 14, bold: true, color: '#3B63E6' },
    ],
  });
  const s1Id = sharedRes.slideId as string;

  // Fork 2 independent candidate plans inheriting the shared 'eyebrow' block!
  const forked = await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'fork_vars_' + uid(),
    inheritShared: true,
    variants: [
      {
        variantId: 'cand_alpha',
        variantLabel: '方案Alpha·左侧英雄舞台',
        blocks: [
          { id: 'eyebrow', title: '共用顶栏标识块', intent: '继承品牌眉题' },
          { id: 'hero', title: 'Alpha左文右卡主舞台', intent: '非对称焦点' },
          { id: 'cta', title: 'Alpha底部结论栏', intent: '定量收益锚点' },
        ],
      },
      {
        variantId: 'cand_beta',
        variantLabel: '方案Beta·中心宣言构图',
        blocks: [
          { id: 'eyebrow', title: '共用顶栏标识块', intent: '继承品牌眉题' },
          { id: 'hero', title: 'Beta全宽中心宣言', intent: '大留白极简冲击' },
          { id: 'cta', title: 'Beta底部数据胶囊', intent: '精炼胶囊指标' },
        ],
      },
    ],
  });
  const alphaPlan0 = forked.blocks.plans.find((p: any) => p.variantId === 'cand_alpha');
  const betaPlan0 = forked.blocks.plans.find((p: any) => p.variantId === 'cand_beta');
  assert.equal(alphaPlan0.blocks[0].status, 'done', 'Shared block inherited into Alpha');
  assert.equal(betaPlan0.blocks[0].status, 'done', 'Shared block inherited into Beta');
  assert.notDeepEqual(alphaPlan0.blocks[0].objectIds, betaPlan0.blocks[0].objectIds, 'Branches own independent element clones');

  // Submit ONLY the first unique block ('hero') on Alpha & Beta -> web PNG preview works IMMEDIATELY while unselected & formal deck untouched!
  const alphaHero = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'cand_alpha',
    blockId: 'hero',
    idempotencyKey: 'alpha_h1_' + uid(),
    items: [
      { kind: 'text', text: 'Alpha：边画边提交的语义画布', x: 88, y: 140, width: 690, height: 150, fontSizePt: 38, bold: true, color: '#17213B' },
      { kind: 'card', text: '实时区块流\\n0 假动作延时', x: 808, y: 130, width: 384, height: 280, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22, bold: true },
    ],
  });
  const betaCtaFirst = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'cand_beta',
    blockId: 'cta',
    idempotencyKey: 'beta_cta_' + uid(),
    items: [
      { kind: 'card', text: 'Beta 独有高对比底部数据胶囊：首块延迟 < 5s', x: 88, y: 560, width: 640, height: 64, fill: '#17213B', color: '#FFFFFF', fontSizePt: 18, bold: true },
    ],
  });
  assert.equal(alphaHero.groups, 1, 'Candidate variant updates must not disguise as formal/main draft groups');
  assert.equal(betaCtaFirst.groups, 1, 'Candidate variant updates must not inflate groups');

  // Web real-time preview endpoint GET .../variants/:variantId/preview.png?v=BlockState.version defaults to 1280px HD and supports up to 1920px cap!
  const alphaPng1 = await fetchPng(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/cand_alpha/preview.png?v=${alphaHero.blockVersion}`,
  );
  assert.equal(assertValidPng(alphaPng1).width, 1280, 'Default candidate preview width must be 1280px HD');
  const alphaPng1600 = await fetchPng(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/cand_alpha/preview.png?v=${alphaHero.blockVersion}&width=1600`,
  );
  assert.equal(assertValidPng(alphaPng1600).width, 1600);
  const alphaPngCapped = await fetchPng(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/cand_alpha/preview.png?v=${alphaHero.blockVersion}&width=2560`,
  );
  assert.equal(assertValidPng(alphaPngCapped).width, 1920, 'Preview width must clamp cleanly at 1920px ceiling');
  const mainSlideHdPng = await fetchPng(
    owner,
    `/api/decks/${deck.id}/slides/${s1Id}/preview?proposalId=${draftId}&width=1280`,
  );
  assert.equal(assertValidPng(mainSlideHdPng).width, 1280);
  const betaPng1 = await fetchPng(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/cand_beta/preview.png?v=${betaCtaFirst.blockVersion}`,
  );
  assert.ok(!alphaPng1.equals(betaPng1), 'Parallel candidate live PNG previews must reflect distinct branch contents');
  assert.equal(((await request(owner, `/api/decks/${deck.id}`)).data as Deck).revision, formalRev);
  // Main draft slide STILL does not contain Alpha or Beta hero/cta elements while unselected!
  const draftBeforeSelect = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(draftBeforeSelect.draft.slides[0].elements.length, 1, 'Unselected candidate growth must not write to main draft slide');

  // Agent attempting to select an incomplete variant ('cta' on Alpha is still 'planned') is blocked!
  await callMcpImage(c, 'slide_variant_compare', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantIds: ['cand_alpha', 'cand_beta'],
  });
  const incompleteSelect = await callMcpText(
    c,
    'slide_variant_select',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      variantId: 'cand_alpha',
      idempotencyKey: 'inc_sel_' + uid(),
    },
    true,
  );
  assert.equal(incompleteSelect.code, 'BLOCKS_INCOMPLETE');

  // User reuses Beta's 'cta' block into Alpha via POST /api/decks/:id/visual-workflows/:draftId/blocks { action: 'copyFromVariant' }!
  const curBlockVer = ((await request(owner, `/api/proposals/${draftId}`)).data as Proposal).stream!.blocks!.version;
  // Same-variant copy rejected
  const sameVarCopy = await request(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`,
    {
      slideId: s1Id,
      variantId: 'cand_alpha',
      blockId: 'cta',
      sourceVariantId: 'cand_alpha',
      sourceBlockId: 'hero',
      expectedVersion: curBlockVer,
      idempotencyKey: 'bad_same_cp_' + uid(),
      action: 'copyFromVariant',
    },
    422,
  );
  assert.equal(sameVarCopy.data.code, 'INVALID_VARIANT_COPY');

  // Cross-slide copy rejected
  const crossSlideCopy = await request(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`,
    {
      slideId: 'other_slide_id',
      variantId: 'cand_alpha',
      blockId: 'cta',
      sourceVariantId: 'cand_beta',
      sourceBlockId: 'cta',
      expectedVersion: curBlockVer,
      idempotencyKey: 'bad_cross_cp_' + uid(),
      action: 'copyFromVariant',
    },
    422,
  );
  assert.equal(crossSlideCopy.data.code, 'CROSS_SLIDE_VARIANT_COPY_DENIED');

  // Valid same-slide cross-variant copy: Beta's 'cta' -> Alpha's 'cta'
  const copiedRes = (
    await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`, {
      slideId: s1Id,
      variantId: 'cand_alpha',
      blockId: 'cta',
      sourceVariantId: 'cand_beta',
      sourceBlockId: 'cta',
      expectedVersion: curBlockVer,
      idempotencyKey: 'ok_cp_' + uid(),
      action: 'copyFromVariant',
    })
  ).data as { blocks: BlockState };
  const alphaAfterCopy = copiedRes.blocks.plans.find(p => p.variantId === 'cand_alpha')!;
  assert.equal(alphaAfterCopy.blocks.find(b => b.id === 'cta')?.status, 'done');

  // User explicitly EARLY-ADOPTS Alpha (`adoptVariant`) BEFORE Beta finishes its 'hero' block and WITHOUT re-comparing!
  const adoptedRes = (
    await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`, {
      slideId: s1Id,
      variantId: 'cand_alpha',
      blockId: 'hero',
      expectedVersion: copiedRes.blocks.version,
      idempotencyKey: 'early_adopt_' + uid(),
      action: 'adoptVariant',
    })
  ).data as { blocks: BlockState };

  // Beta is now retired (`retired: true`), formal deck is STILL untouched, and main draft slide has Alpha's blocks!
  const betaRetiredPlan = adoptedRes.blocks.plans.find(p => p.variantId === 'cand_beta')!;
  assert.equal(betaRetiredPlan.retired, true);
  assert.equal(((await request(owner, `/api/decks/${deck.id}`)).data as Deck).revision, formalRev);
  const draftAfterAdopt = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.ok(draftAfterAdopt.draft.slides[0].elements.some(e => e.text.includes('Beta 独有高对比底部数据胶囊')));

  // Agent trying to continue writing to retired Beta branch is cleanly stopped with VARIANT_RETIRED
  const writeRetired = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      variantId: 'cand_beta',
      blockId: 'hero',
      idempotencyKey: 'ret_wr_' + uid(),
      items: [{ kind: 'text', text: '不应写入已停用分支', x: 88, y: 160, width: 500, height: 60 }],
    },
    true,
  );
  assert.equal(writeRetired.code, 'VARIANT_RETIRED');

  // Early adoption ONLY skipped multi-variant comparison; Agent STILL CANNOT write Slide 2 or finish draft before rendering & reviewing Slide 1!
  const skipRenderWriteS2 = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      planIndex: 1,
      idempotencyKey: 's2_too_early_' + uid(),
      blockId: 'quote',
      title: '第2页块',
      intent: '企图跳过第1页看图审查',
      items: [{ kind: 'text', text: '跳过审查测试', x: 100, y: 200, width: 600, height: 80 }],
    },
    true,
  );
  assert.equal(skipRenderWriteS2.code, 'PREVIOUS_SLIDE_REVIEW_REQUIRED');

  // Render & review Slide 1 -> succeeds without requiring Beta completion or second compare!
  const r1 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  const rev1 = await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    renderId: r1.meta.renderId,
    idempotencyKey: 's1_after_early_adopt_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['早选落稿后主标题与复用胶囊带层次分明', '留白与对比度充足'],
    critique: '用户早选方案完成单页看图审查。',
    decision: 'pass',
  });
  assert.equal(rev1.outcome, 'needs_human_review');

  // After Slide 1 review, build Slide 2 and verify cross-slide copyFromVariant from Slide 1's cand_beta into Slide 2's real block is ALSO rejected!
  const s2Write = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    planIndex: 1,
    idempotencyKey: 's2_for_cross_check_' + uid(),
    plan: [{ id: 'quote', title: '第2页金句块', intent: '收束结论' }],
    blockId: 'quote',
    notes: '第2页讲稿：测试跨页禁止复用其他页候选块。',
    items: [{ kind: 'text', text: '第2页独立结论内容', x: 100, y: 240, width: 960, height: 90, fontSizePt: 34, bold: true }],
  });
  const realCrossSlideErr = await request(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`,
    {
      slideId: s2Write.slideId,
      blockId: 'quote',
      sourceVariantId: 'cand_beta',
      sourceBlockId: 'cta',
      expectedVersion: s2Write.blockVersion,
      idempotencyKey: 'real_s2_cross_cp_' + uid(),
      action: 'copyFromVariant',
    },
    422,
  );
  assert.equal(realCrossSlideErr.data.code, 'CROSS_SLIDE_VARIANT_COPY_DENIED');
});

test('4. 用户控制动作 (lock/unlock/feedback/redesign/restore重做与冲突拒绝)、全链路锁防旁路、权限/版本/幂等原子性与正式稿并发保护', async () => {
  let deck = (await request(owner, '/api/decks', { title: '块级锁定、历史恢复与并发安全测试' })).data as Deck;
  // Add a 2nd slide on formal deck to test non-conflicting formal rebase during block streaming
  deck = await editFormalDeck(deck, [
    {
      type: 'addSlide',
      slideId: 'formal_s2_' + uid().slice(0, 8),
      name: '正式稿第二页',
    },
  ]);
  const s1Id = deck.slides[0].id;
  const s2Id = deck.slides[1].id;

  const { client: c, credential: agentCred } = await mcpClient(deck.id, editor, [s1Id]);
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '控制与锁安全草稿',
    idempotencyKey: 'ctrl_begin_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', {
    ...makePlanPayload(deck.id, draftId, 1, false, true),
    slides: [
      {
        ...makePlanPayload(deck.id, draftId, 1, false, true).slides[0],
        slideId: s1Id,
      },
    ],
  });

  // Agent writes v1 of 'title' and v1 of 'body', then updates 'body' to v2 (creating history snapshot of v1!)
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'lk_title_v1_' + uid(),
    plan: [
      { id: 'title', title: '锁定标题块', intent: '固定核心主张' },
      { id: 'body', title: '可演进正文块', intent: '迭代论据内容' },
    ],
    blockId: 'title',
    notes: '讲稿：锁定与恢复验收。',
    items: [
      { kind: 'text', text: '不可动摇的锁定主标题', x: 88, y: 64, width: 1040, height: 76, fontSizePt: 36, bold: true, color: '#17213B' },
    ],
  });

  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'body',
    idempotencyKey: 'lk_body_v1_' + uid(),
    items: [
      { kind: 'card', text: '正文第一版：初始架构摘要', x: 88, y: 220, width: 960, height: 180, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22 },
    ],
  });

  const bodyV2 = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'body',
    action: 'redesign',
    idempotencyKey: 'lk_body_v2_' + uid(),
    items: [
      { kind: 'card', text: '正文第二版：扩展量化指标详情', x: 88, y: 220, width: 960, height: 210, fill: '#F8FAFC', color: '#17213B', fontSizePt: 20 },
    ],
  });
  assert.equal(bodyV2.block.historyCount, 1, 'Previous block snapshot must be recorded for restore');

  const blocksUrl = `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`;
  let bVer = bodyV2.blockVersion as number;

  // Role & permission separation:
  // - Agent token, read-only Viewer, and Outsider are ALL rejected with 403!
  // - Fellow workspace editor (`otherEditor`) who is NEITHER draft owner (`editor`) NOR deck owner (`canManage`) CAN post `feedback`,
  //   but is strictly rejected with 403 FORBIDDEN on write/control actions (`lock`, `unlock`, `redesign`, `restore`)!
  // - Deck/workspace owner (`owner`, `canManage: true`) CAN manage `editor`'s draft!
  // - Even draft owner (`editor`) cannot operate on `s2Id` when origin Agent credential was scoped only to `[s1Id]` (`403 AGENT_SCOPE`)!
  const agentTryHttp = await fetch(base + blocksUrl, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + agentCred.token,
    },
    body: JSON.stringify({
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'ag_forbid_' + uid(),
      action: 'lock',
    }),
  });
  assert.equal(agentTryHttp.status, 403);
  for (const unauth of [viewer, outsider]) {
    await request(
      unauth,
      blocksUrl,
      {
        slideId: s1Id,
        blockId: 'title',
        expectedVersion: bVer,
        idempotencyKey: 'unauth_' + uid(),
        action: 'lock',
      },
      403,
    );
  }
  for (const forbiddenWriteAction of ['lock', 'unlock', 'redesign', 'restore'] as const) {
    const colErr = await request(
      otherEditor,
      blocksUrl,
      {
        slideId: s1Id,
        blockId: 'body',
        expectedVersion: bVer,
        idempotencyKey: `other_ed_${forbiddenWriteAction}_` + uid(),
        action: forbiddenWriteAction,
        ...(forbiddenWriteAction === 'redesign' ? { comment: '同事企图直接控制他人任务' } : {}),
      },
      403,
    );
    assert.equal(colErr.data.code, 'FORBIDDEN');
  }
  const colleagueFeedback = (
    await request(otherEditor, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'other_ed_fb_ok_' + uid(),
      action: 'feedback',
      comment: '同事审阅建议：标题字重表现很好',
    })
  ).data.blocks as BlockState;
  bVer = colleagueFeedback.version;

  const ownerLockCheck = (
    await request(owner, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'owner_can_manage_lk_' + uid(),
      action: 'lock',
    })
  ).data.blocks as BlockState;
  bVer = ownerLockCheck.version;
  const ownerUnlockCheck = (
    await request(owner, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'owner_can_manage_unlk_' + uid(),
      action: 'unlock',
    })
  ).data.blocks as BlockState;
  bVer = ownerUnlockCheck.version;

  const outOfScopeCtrl = await request(
    editor,
    blocksUrl,
    {
      slideId: s2Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'out_of_agent_scope_' + uid(),
      action: 'lock',
    },
    403,
  );
  assert.equal(outOfScopeCtrl.data.code, 'AGENT_SCOPE');

  // Version conflict (`expectedVersion`) & idempotency mismatch fail atomically without partial writes!
  const staleRes = await request(
    editor,
    blocksUrl,
    {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer + 50,
      idempotencyKey: 'stale_v_' + uid(),
      action: 'lock',
    },
    409,
  );
  assert.equal(staleRes.data.code, 'BLOCK_VERSION_CONFLICT');

  const lockKey = 'lock_title_' + uid();
  const lockedState = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: lockKey,
      action: 'lock',
      comment: '标题措辞已定稿，请锁定保留',
    })
  ).data.blocks as BlockState;
  assert.equal(lockedState.version, bVer + 1);
  bVer = lockedState.version;
  const lockedTitleBlock = lockedState.plans[0].blocks.find(b => b.id === 'title')!;
  assert.equal(lockedTitleBlock.locked, true);
  const lockedTitleObjId = lockedTitleBlock.objectIds[0];

  // Duplicate idempotent request returns identical state; mismatched payload with same key throws 409 IDEMPOTENCY_MISMATCH!
  const dupLock = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer - 1,
      idempotencyKey: lockKey,
      action: 'lock',
      comment: '标题措辞已定稿，请锁定保留',
    })
  ).data.blocks as BlockState;
  assert.equal(dupLock.version, bVer);
  await request(
    editor,
    blocksUrl,
    {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: lockKey,
      action: 'lock',
    },
    409,
  );

  // Server-enforced lock blocks EVERY bypass path:
  // 1) Agent block_update on locked block
  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId,
          slideId: s1Id,
          blockId: 'title',
          idempotencyKey: 'mut_locked_1_' + uid(),
          items: [{ kind: 'text', text: '企图改写锁定标题', x: 88, y: 64, width: 900, height: 70 }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );
  // 2) Agent block_update on unlocked 'body' trying to mutate locked element via raw `ops` or change slide background
  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId,
          slideId: s1Id,
          blockId: 'body',
          idempotencyKey: 'mut_locked_op_' + uid(),
          ops: [{ type: 'deleteElement', slideId: s1Id, objectId: lockedTitleObjId }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );
  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId,
          slideId: s1Id,
          blockId: 'body',
          idempotencyKey: 'mut_locked_bg_' + uid(),
          background: '#0F172A',
          items: [{ kind: 'text', text: '企图换深色背景破坏锁定标题对比度', x: 88, y: 240, width: 600, height: 60 }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );
  // 3) Agent slide_block_plan trying to drop locked block
  assert.equal(
    (
      await callMcpText(
        c,
        'slide_block_plan',
        {
          deckId: deck.id,
          draftId,
          slideId: s1Id,
          idempotencyKey: 'drop_locked_' + uid(),
          blocks: [{ id: 'body', title: '正文', intent: '企图移除锁定块' }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );
  // 4) User /blocks redesign on locked block
  assert.equal(
    (
      await request(
        editor,
        blocksUrl,
        {
          slideId: s1Id,
          blockId: 'title',
          expectedVersion: bVer,
          idempotencyKey: 'usr_rds_locked_' + uid(),
          action: 'redesign',
          comment: '锁定时不能直接重设计',
        },
        409,
      )
    ).data.code,
    'BLOCK_LOCKED',
  );

  // 5) Full lock vectors: move (`setGeometry`), `applyLayout`, `groupElements`, z-order `reorderElements`, cross-block ID claiming, opaque cover-up, and indirect connector geometry shift!
  const bodyObjIdBeforeMore = lockedState.plans[0].blocks.find(b => b.id === 'body')!.objectIds[0];
  for (const [tag, badPayload, expectedCode] of [
    [
      'move_locked',
      {
        ops: [{ type: 'setGeometry', slideId: s1Id, objectId: lockedTitleObjId, geometry: { x: 120, y: 90, width: 900, height: 76, rotation: 0 } }],
      },
      'BLOCK_LOCKED',
    ],
    [
      'apply_layout',
      {
        ops: [{ type: 'applyLayout', slideId: s1Id, layout: { type: 'blank', slots: {} } }],
      },
      'BLOCK_LOCKED',
    ],
    [
      'group_locked',
      {
        ops: [{ type: 'groupElements', slideId: s1Id, groupId: 'grp_bad_' + uid().slice(0, 8), name: '非法锁定编组', objectIds: [lockedTitleObjId, bodyObjIdBeforeMore] }],
      },
      'BLOCK_LOCKED',
    ],
    [
      'reorder_cross_locked',
      {
        ops: [{ type: 'reorderElements', slideId: s1Id, objectIds: [bodyObjIdBeforeMore, lockedTitleObjId] }],
      },
      'BLOCK_LOCKED',
    ],
    [
      'claim_locked_id',
      {
        items: [{ id: lockedTitleObjId, kind: 'text', text: '企图跨块认领锁定对象ID', x: 88, y: 240, width: 500, height: 60 }],
      },
      'BLOCK_LOCKED',
    ],
    [
      'opaque_rect_cover_locked',
      {
        items: [{ kind: 'rect', text: '不透明巨型遮挡块', x: 80, y: 56, width: 760, height: 92, fill: '#1E293B', color: '#FFFFFF' }],
      },
      'BLOCK_LOCKED',
    ],
  ] as const) {
    const resErr = await callMcpText(
      c,
      'block_update',
      {
        deckId: deck.id,
        draftId,
        slideId: s1Id,
        blockId: 'body',
        idempotencyKey: `lock_vec_${tag}_` + uid(),
        ...badPayload,
      },
      true,
    );
    assert.equal(resErr.code, expectedCode, `Lock vector ${tag} expected ${expectedCode}, got ${JSON.stringify(resErr)}`);
  }

  // Cross-block ID claiming against an UNLOCKED sibling block is ALSO rejected with CROSS_BLOCK_CLAIM_DENIED!
  const crossClaimUnlocked = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'extra_probe',
      title: '越界认领测试块',
      intent: '测试跨块ID隔离',
      idempotencyKey: 'cross_claim_unlk_' + uid(),
      items: [{ id: bodyObjIdBeforeMore, kind: 'card', text: '企图抢夺body的对象ID', x: 88, y: 460, width: 400, height: 90 }],
    },
    true,
  );
  assert.equal(crossClaimUnlocked.code, 'CROSS_BLOCK_CLAIM_DENIED');

  // Normal unlocked reorder ABOVE the locked title block is NOT over-rejected; indirect connector geometry shift IS rejected!
  const boxAId = 'conn_box_a_' + uid().slice(0, 8);
  const boxBId = 'conn_box_b_' + uid().slice(0, 8);
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'conn_nodes',
    title: '连接端点节点块',
    intent: '承载两个连接端点矩形',
    idempotencyKey: 'conn_nodes_' + uid(),
    items: [
      { id: boxAId, kind: 'card', text: '节点A', x: 88, y: 560, width: 180, height: 72, fill: '#EDF2FF' },
      { id: boxBId, kind: 'card', text: '节点B', x: 420, y: 560, width: 180, height: 72, fill: '#EDF2FF' },
    ],
  });
  // Reordering unlocked [boxBId, boxAId] while keeping lockedTitleObjId below them succeeds!
  const curSlideEls = ((await request(owner, `/api/proposals/${draftId}`)).data as Proposal).draft.slides[0].elements.map(e => e.id);
  const swappedUnlockedOrder = curSlideEls.map(id => (id === boxAId ? boxBId : id === boxBId ? boxAId : id));
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'conn_nodes',
    idempotencyKey: 'reord_unlk_ok_' + uid(),
    ops: [{ type: 'reorderElements', slideId: s1Id, objectIds: swappedUnlockedOrder }],
  });

  const addedConnLine = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'conn_line_blk',
    title: '受保护连接线块',
    intent: '锚定节点A与节点B的连接箭头',
    idempotencyKey: 'conn_line_add_' + uid(),
    items: [
      {
        kind: 'line',
        from: { objectId: boxAId, anchor: 'right' },
        to: { objectId: boxBId, anchor: 'left' },
        endArrow: true,
        stroke: '#3B63E6',
      },
    ],
  });
  bVer = addedConnLine.blockVersion;
  const lockedConnState = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'conn_line_blk',
      expectedVersion: bVer,
      idempotencyKey: 'lock_conn_line_' + uid(),
      action: 'lock',
    })
  ).data.blocks as BlockState;
  bVer = lockedConnState.version;

  const indirectMoveErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'conn_nodes',
      idempotencyKey: 'move_anchor_box_bad_' + uid(),
      ops: [{ type: 'setGeometry', slideId: s1Id, objectId: boxAId, geometry: { x: 140, y: 590, width: 180, height: 72, rotation: 0 } }],
    },
    true,
  );
  assert.equal(indirectMoveErr.code, 'BLOCK_LOCKED', 'Moving unlocked anchor box that shifts locked connector geometry must fail');

  const unlockedConnState = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'conn_line_blk',
      expectedVersion: bVer,
      idempotencyKey: 'unlock_conn_line_' + uid(),
      action: 'unlock',
    })
  ).data.blocks as BlockState;
  bVer = unlockedConnState.version;

  // User submits feedback + redesign on unlocked 'body' -> Agent immediately receives `pendingFeedback` from block_get / block_update!
  const fbRes = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'fb_body_' + uid(),
      action: 'feedback',
      comment: '请突出 99.95% 可用性承诺',
    })
  ).data.blocks as BlockState;
  bVer = fbRes.version;

  const rdsRes = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'rds_body_' + uid(),
      action: 'redesign',
      comment: '改为高对比重点数据块',
    })
  ).data.blocks as BlockState;
  bVer = rdsRes.version;
  assert.equal(rdsRes.plans[0].blocks.find(b => b.id === 'body')?.status, 'rework');

  const gotFeedback = await callMcpText(c, 'block_get', { deckId: deck.id, draftId, slideId: s1Id, blockId: 'body' });
  assert.equal(gotFeedback.pendingFeedback.blockFeedback.length, 2);
  assert.ok(
    gotFeedback.pendingFeedback.blockFeedback.some(
      (f: any) => f.blockId === 'body' && f.status === 'rework' && f.feedback.some((t: string) => t.includes('99.95%')),
    ),
  );

  // Multi-version backward Restore (v3 -> v2 -> v1) & explicit Redo (`redo: true` -> v2) on 'body':
  const bodyV2half = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'body',
    action: 'redesign',
    idempotencyKey: 'lk_body_v2half_' + uid(),
    items: [
      { kind: 'card', text: '正文第三版草稿：99.95% 高可用SLA承诺', x: 88, y: 220, width: 960, height: 210, fill: '#EFF6FF', color: '#17213B', fontSizePt: 20 },
    ],
  });
  assert.equal(bodyV2half.block.historyCount, 2, 'Two historical snapshots (v1, v2) must be available');
  bVer = bodyV2half.blockVersion;

  const restoredStep1 = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'rst_step_v2_' + uid(),
      action: 'restore',
    })
  ).data.blocks as BlockState;
  bVer = restoredStep1.version;
  assert.equal(restoredStep1.plans[0].blocks.find(b => b.id === 'body')?.historyCount, 1);
  assert.equal(restoredStep1.plans[0].blocks.find(b => b.id === 'body')?.redoCount, 1);
  let propSnap = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.ok(propSnap.draft.slides[0].elements.some(e => e.text.includes('正文第二版：扩展量化指标详情')));

  const restoredV1 = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'rst_v1_' + uid(),
      action: 'restore',
    })
  ).data.blocks as BlockState;
  bVer = restoredV1.version;
  assert.equal(restoredV1.plans[0].blocks.find(b => b.id === 'body')?.historyCount, 0);
  assert.equal(restoredV1.plans[0].blocks.find(b => b.id === 'body')?.redoCount, 2);
  propSnap = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.ok(propSnap.draft.slides[0].elements.some(e => e.text.includes('正文第一版：初始架构摘要')));

  // Further backward restore when historyCount === 0 fails deterministically with BLOCK_HISTORY_EMPTY (never silently flips direction!)
  const emptyPastErr = await request(
    editor,
    blocksUrl,
    {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'rst_empty_past_' + uid(),
      action: 'restore',
    },
    409,
  );
  assert.equal(emptyPastErr.data.code, 'BLOCK_HISTORY_EMPTY');

  // Explicit redo (`redo: true`) steps forward to v2!
  const redoneV2 = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'redo_v2_' + uid(),
      action: 'restore',
      redo: true,
    })
  ).data.blocks as BlockState;
  bVer = redoneV2.version;
  assert.equal(redoneV2.plans[0].blocks.find(b => b.id === 'body')?.historyCount, 1);
  assert.equal(redoneV2.plans[0].blocks.find(b => b.id === 'body')?.redoCount, 1);
  propSnap = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.ok(propSnap.draft.slides[0].elements.some(e => e.text.includes('正文第二版：扩展量化指标详情')));

  // Restore conflict detection: add a new block 'overlay', lock it over body's v1 area (88,220,960,180), move 'body' to y=450..532 (above y=560 connector nodes), then try restoring 'body' -> 409 BLOCK_RESTORE_CONFLICT!
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'body',
    expectedBlockVersion: bVer,
    idempotencyKey: 'move_body_down_' + uid(),
    items: [
      { kind: 'card', text: '正文第三版：下移至底区避免遮挡', x: 88, y: 450, width: 960, height: 82, fill: '#EDF2FF', color: '#17213B', fontSizePt: 20 },
    ],
  });
  const addOverlay = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'overlay',
    title: '中区锁定图表框',
    intent: '占据原中区位置',
    idempotencyKey: 'add_ovl_' + uid(),
    items: [
      { kind: 'card', text: '已锁定的中区核心架构卡', x: 88, y: 215, width: 960, height: 215, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22, bold: true },
    ],
  });
  bVer = addOverlay.blockVersion;

  const lockOvl = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'overlay',
      expectedVersion: bVer,
      idempotencyKey: 'lock_ovl_' + uid(),
      action: 'lock',
    })
  ).data.blocks as BlockState;
  bVer = lockOvl.version;

  const conflictRestore = await request(
    editor,
    blocksUrl,
    {
      slideId: s1Id,
      blockId: 'body',
      expectedVersion: bVer,
      idempotencyKey: 'rst_conflict_' + uid(),
      action: 'restore',
    },
    409,
  );
  assert.equal(conflictRestore.data.code, 'BLOCK_RESTORE_CONFLICT');

  // Unlocking 'title' works cleanly
  const unlockedTitle = (
    await request(editor, blocksUrl, {
      slideId: s1Id,
      blockId: 'title',
      expectedVersion: bVer,
      idempotencyKey: 'unlock_title_' + uid(),
      action: 'unlock',
    })
  ).data.blocks as BlockState;
  assert.equal(unlockedTitle.plans[0].blocks.find(b => b.id === 'title')?.locked, false);

  // Concurrent non-conflicting formal deck edit on Slide 2 rebases the building draft while preserving Proposal.stream.blocks!
  deck = await editFormalDeck(deck, [
    { type: 'setNotes', slideId: s2Id, notes: '用户在正式稿第二页并发编辑备注' },
  ]);
  const afterRebase = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(afterRebase.status, 'building');
  assert.equal(afterRebase.baseRevision, deck.revision);
  assert.ok((afterRebase.stream?.blocks?.plans[0].blocks.length ?? 0) >= 3);
});

test('5. 兼容 v0.3 旧草稿、外部 MCP 与 quick 任务：未开启 blockMode 时原高层工具保持畅通，启用块锁后同样保护锁定对象', async () => {
  const deck = (await request(owner, '/api/decks', { title: 'v0.3 兼容性回归测试稿' })).data as Deck;
  const { client: c } = await mcpClient(deck.id);

  // External MCP agent starting fine draft WITHOUT blockMode (v0.3 contract) can still use slide_create & draft_update!
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: 'v0.3 兼容草稿',
    idempotencyKey: 'v03_begin_' + uid(),
    designMode: 'fine',
  });
  const draftId = begun.draftId as string;
  assert.equal(begun.progress.blocks, undefined, 'Legacy v0.3 draft omits stream.blocks until block tools are used');

  const planRes = await callMcpText(c, 'design_plan', {
    ...makePlanPayload(deck.id, draftId, 1, false, false),
    blockMode: undefined,
  });
  assert.equal(planRes.blockMode, false);

  const created = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'v03_sc_' + uid(),
    pages: [{ layout: 'cover', title: 'v0.3 原生整页工具完全兼容', subtitle: '不强制旧草稿迁移', notes: '兼容备注' }],
  });
  const slideId = created.slideIds[0] as string;

  // Even on a quick / external draft, if an agent later uses block_update and the user locks that block, draft_update cannot delete or setTheme over it!
  const addedBlk = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    blockId: 'badge',
    title: '附加锁定徽章块',
    intent: '验证混合草稿锁保护',
    idempotencyKey: 'v03_blk_' + uid(),
    items: [
      { kind: 'card', text: '受保护徽章', x: 960, y: 60, width: 220, height: 64, fill: '#EDF2FF', color: '#17213B', bold: true },
    ],
  });
  const badgeObjId = addedBlk.block.objectIds[0] as string;

  await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`, {
    slideId,
    blockId: 'badge',
    expectedVersion: addedBlk.blockVersion,
    idempotencyKey: 'v03_lock_' + uid(),
    action: 'lock',
  });

  const latestDraft = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  const bypassDelete = await callMcpText(
    c,
    'draft_update',
    {
      deckId: deck.id,
      draftId,
      expectedVersion: latestDraft.version,
      idempotencyKey: 'v03_del_locked_' + uid(),
      label: '企图通过 draft_update 删除锁定块元素',
      readSet: [],
      ops: [{ type: 'deleteElement', slideId, objectId: badgeObjId }],
    },
    true,
  );
  assert.equal(bypassDelete.code, 'BLOCK_LOCKED');

  const bypassTheme = await callMcpText(
    c,
    'draft_update',
    {
      deckId: deck.id,
      draftId,
      expectedVersion: latestDraft.version,
      idempotencyKey: 'v03_theme_locked_' + uid(),
      label: '企图通过 setTheme 覆盖锁定块配色',
      readSet: [],
      ops: [
        {
          type: 'setTheme',
          theme: {
            name: '覆盖主题',
            colors: { background: '#111827', heading: '#F9FAFB', text: '#D1D5DB', accent: '#60A5FA', softAccent: '#1F2937' },
            fonts: { heading: 'Noto Sans CJK SC', body: 'Noto Sans CJK SC' },
          },
        },
      ],
    },
    true,
  );
  assert.equal(bypassTheme.code, 'BLOCK_LOCKED');
});

test('6. 极速首屏先画首块再补计划、单页空白封面默认分块、候选空方案/跨页同名冲突/正式稿同事并发改页拦截、候选分支锁与历史隔离及读写版本检查', async () => {
  let deck = (await request(owner, '/api/decks', { title: '首屏极速与候选并发完整性验收' })).data as Deck;
  const coverId = deck.slides[0].id;

  // Blank 1-page cover deck: single-page `fine` task defaults to blockMode=true, while `quick` task remains unaffected!
  const fineCoverTask = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'fine_1p_cover_' + uid(),
      prompt: '请只分析当前空白封面页结构并给出简短建议',
      scope: { kind: 'pages', slideIds: [coverId] },
      designMode: 'fine',
      budgetMinutes: 12,
    })
  ).data as AgentTask;
  taskIds.push(fineCoverTask.id);
  assert.equal(fineCoverTask.blockMode, true, 'Blank 1-page cover fine task must default to blockMode=true');
  await request(owner, `/api/decks/${deck.id}/tasks/${fineCoverTask.id}/stop`, {});

  const quickCoverTask = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'quick_1p_cover_' + uid(),
      prompt: '请只分析当前空白封面页',
      scope: { kind: 'pages', slideIds: [coverId] },
      designMode: 'quick',
      budgetMinutes: 5,
    })
  ).data as AgentTask;
  taskIds.push(quickCoverTask.id);
  assert.equal(quickCoverTask.blockMode, undefined, 'Quick mode task must remain unaffected');
  await request(owner, `/api/decks/${deck.id}/tasks/${quickCoverTask.id}/stop`, {});

  // Fast first-screen start: Agent submits Slide 1's first visible title block IMMEDIATELY after draft_begin (before design_plan!), then binds via brief design_plan!
  const { client: c } = await mcpClient(deck.id, editor);
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '极速首屏草稿',
    idempotencyKey: 'fast_begin_' + uid(),
    designMode: 'studio',
    blockMode: true,
  });
  const draftId = begun.draftId as string;

  const earlyFirstTitle = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'fast_s1_title_' + uid(),
    plan: [
      { id: 'title', title: '极速首屏主标题', intent: '首轮立即可见' },
      { id: 'visual', title: '主视觉区', intent: '后续候选分支焦点' },
    ],
    blockId: 'title',
    notes: '封面备注：首轮先画首块标题再补简短整稿方案。',
    items: [
      { type: 'text', text: '极速首屏：首轮即见封面主标题', x: 88, y: 80, w: 1040, h: 96, fontSizePt: 38, bold: true, color: '#17213B' },
    ],
  });
  assert.equal(earlyFirstTitle.slideId, coverId);
  assert.equal(earlyFirstTitle.groups, 1);

  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 2, true, true));
  const wfAfterLatePlan = (await request(editor, `/api/decks/${deck.id}/visual-workflows/${draftId}`)).data;
  assert.equal(wfAfterLatePlan.slides[0].boundSlideId, coverId, 'design_plan must bind the already-started Slide 1');

  // Version checks on slide_block_plan (`expectedVersion` & `expectedBlockVersion`) and `readSet` check on block_update!
  const curDraft = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  assert.equal(
    (
      await callMcpText(
        c,
        'slide_block_plan',
        {
          deckId: deck.id,
          draftId,
          slideId: coverId,
          expectedVersion: curDraft.version + 99,
          idempotencyKey: 'stale_dv_plan_' + uid(),
          blocks: [
            { id: 'title', title: '极速首屏主标题', intent: '保留' },
            { id: 'visual', title: '主视觉区', intent: '保留' },
          ],
        },
        true,
      )
    ).code,
    'DRAFT_VERSION_CONFLICT',
  );
  assert.equal(
    (
      await callMcpText(
        c,
        'slide_block_plan',
        {
          deckId: deck.id,
          draftId,
          slideId: coverId,
          expectedBlockVersion: curDraft.progress.blocks.version + 99,
          idempotencyKey: 'stale_bv_plan_' + uid(),
          blocks: [
            { id: 'title', title: '极速首屏主标题', intent: '保留' },
            { id: 'visual', title: '主视觉区', intent: '保留' },
          ],
        },
        true,
      )
    ).code,
    'BLOCK_VERSION_CONFLICT',
  );
  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId,
          slideId: coverId,
          blockId: 'visual',
          idempotencyKey: 'stale_readset_bu_' + uid(),
          readSet: [{ targetId: coverId, field: 'notes', version: 9999 }],
          items: [{ type: 'card', text: '过期readSet测试', x: 88, y: 240, w: 400, h: 160 }],
        },
        true,
      )
    ).code,
    'VERSION_CONFLICT',
  );

  // Create History on Slide 1 main 'visual' block BEFORE candidate adoption to test branch history isolation!
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    blockId: 'visual',
    idempotencyKey: 'main_vis_v1_' + uid(),
    items: [{ type: 'card', text: '主分支旧版视觉卡v1', x: 88, y: 240, w: 420, h: 180, fill: '#EDF2FF' }],
  });
  const mainVisV2 = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    blockId: 'visual',
    action: 'redesign',
    idempotencyKey: 'main_vis_v2_' + uid(),
    items: [{ type: 'card', text: '主分支旧版视觉卡v2', x: 88, y: 240, w: 460, h: 190, fill: '#F8FAFC' }],
  });
  assert.equal(mainVisV2.block.historyCount, 1);

  // Plan empty/plan-only candidate `v_plan_only`, hidden-only candidate `v_hidden`, and real candidate `v_valid` (WITHOUT inheriting main blocks)
  const plannedVars = await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    inheritShared: false,
    idempotencyKey: 'plan_3_vars_' + uid(),
    variants: [
      {
        variantId: 'v_plan_only',
        variantLabel: '仅有计划空候选',
        blocks: [{ id: 'title', title: '空计划块', intent: '未提交任何元素' }],
      },
      {
        variantId: 'v_hidden',
        variantLabel: '隐藏不可见候选',
        blocks: [{ id: 'title', title: '隐藏元素块', intent: '仅含hidden元素' }],
      },
      {
        variantId: 'v_valid',
        variantLabel: '有效可渲染候选',
        blocks: [
          { id: 'title', title: '候选独立标题块', intent: '清晰标题' },
          { id: 'visual', title: '候选独立主视觉', intent: '非对称舞台卡' },
        ],
      },
    ],
  });
  // Put only a hidden element into `v_hidden`
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    variantId: 'v_hidden',
    blockId: 'title',
    action: 'update',
    idempotencyKey: 'vhid_add_' + uid(),
    items: [{ id: 'hid_el_1', type: 'text', text: '隐藏文字', x: 88, y: 80, w: 400, h: 60 }],
  });
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    variantId: 'v_hidden',
    blockId: 'title',
    action: 'update',
    idempotencyKey: 'vhid_hide_' + uid(),
    ops: [{ type: 'setObjectState', slideId: coverId, objectId: 'hid_el_1', state: { hidden: true } }],
  });

  const blocksUrl = `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`;
  const bVerBeforeEmptyAdopt = ((await request(editor, `/api/proposals/${draftId}`)).data as Proposal).stream!.blocks!.version;

  // Both plan-only empty candidate and hidden-only invisible candidate MUST be rejected on early adoptVariant!
  for (const emptyVid of ['v_plan_only', 'v_hidden']) {
    const emptyAdoptErr = await request(
      editor,
      blocksUrl,
      {
        slideId: coverId,
        variantId: emptyVid,
        expectedVersion: bVerBeforeEmptyAdopt,
        idempotencyKey: `adopt_empty_${emptyVid}_` + uid(),
        action: 'adoptVariant',
      },
      422,
    );
    assert.equal(emptyAdoptErr.data.code, 'EMPTY_VARIANT_REJECTED');
  }

  // Populate `v_valid` and verify candidate lock protection (Agent move/cover-up, restore, and copyFromVariant onto locked candidate block)!
  const vValidTitle = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    variantId: 'v_valid',
    blockId: 'title',
    idempotencyKey: 'vval_title_' + uid(),
    items: [{ type: 'text', text: '候选独立标题：全新分支无串用历史', x: 88, y: 90, w: 720, h: 120, fontSizePt: 36, bold: true, color: '#17213B' }],
  });
  const vValidVis1 = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    variantId: 'v_valid',
    blockId: 'visual',
    idempotencyKey: 'vval_vis1_' + uid(),
    items: [{ type: 'card', text: '候选视觉第一版', x: 840, y: 120, w: 350, h: 260, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22, bold: true }],
  });
  const vValidVis2 = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    variantId: 'v_valid',
    blockId: 'visual',
    action: 'redesign',
    idempotencyKey: 'vval_vis2_' + uid(),
    items: [{ type: 'card', text: '候选视觉第二版', x: 840, y: 120, w: 350, h: 260, fill: '#DBEAFE', color: '#17213B', fontSizePt: 22, bold: true }],
  });

  // Lock `title` and `visual` on candidate `v_valid` -> Agent opaque cover-up, restore, and copyFromVariant all fail with 409 BLOCK_LOCKED!
  let candVer = vValidVis2.blockVersion as number;
  candVer = (
    (
      await request(editor, blocksUrl, {
        slideId: coverId,
        variantId: 'v_valid',
        blockId: 'title',
        expectedVersion: candVer,
        idempotencyKey: 'lk_cand_title_' + uid(),
        action: 'lock',
      })
    ).data.blocks as BlockState
  ).version;

  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId,
          slideId: coverId,
          variantId: 'v_valid',
          blockId: 'visual',
          idempotencyKey: 'cand_cover_locked_title_' + uid(),
          items: [{ type: 'rect', text: '候选上遮盖锁定标题', x: 80, y: 82, w: 680, h: 110, fill: '#0F172A', color: '#FFFFFF' }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );

  candVer = (
    (
      await request(editor, blocksUrl, {
        slideId: coverId,
        variantId: 'v_valid',
        blockId: 'visual',
        expectedVersion: candVer,
        idempotencyKey: 'lk_cand_vis_' + uid(),
        action: 'lock',
      })
    ).data.blocks as BlockState
  ).version;

  assert.equal(
    (
      await request(
        editor,
        blocksUrl,
        {
          slideId: coverId,
          variantId: 'v_valid',
          blockId: 'visual',
          expectedVersion: candVer,
          idempotencyKey: 'rst_locked_cand_' + uid(),
          action: 'restore',
        },
        409,
      )
    ).data.code,
    'BLOCK_LOCKED',
  );

  candVer = (
    (
      await request(editor, blocksUrl, {
        slideId: coverId,
        variantId: 'v_valid',
        blockId: 'visual',
        expectedVersion: candVer,
        idempotencyKey: 'unlk_cand_vis_' + uid(),
        action: 'unlock',
      })
    ).data.blocks as BlockState
  ).version;

  // Adopt `v_valid` -> verifies branch history isolation: adopted block inherits `v_valid`'s own pastCount=1 while purging old main-branch history!
  assert.equal(vValidVis2.block.historyCount, 1);
  const adoptedValid = (
    await request(editor, blocksUrl, {
      slideId: coverId,
      variantId: 'v_valid',
      blockId: 'visual',
      expectedVersion: candVer,
      idempotencyKey: 'adopt_vvalid_ok_' + uid(),
      action: 'adoptVariant',
    })
  ).data.blocks as BlockState;
  const mainAfterAdopt = adoptedValid.plans.find(p => p.slideId === coverId && !p.variantId)!;
  assert.equal(
    mainAfterAdopt.blocks.find(b => b.id === 'visual')?.historyCount,
    vValidVis2.block.historyCount,
    'Adopted main block inherits v_valid own historyCount=1 without accumulating prior main branch history',
  );
  const verifyIsolatedRestore = (
    await request(editor, blocksUrl, {
      slideId: coverId,
      blockId: 'visual',
      expectedVersion: adoptedValid.version,
      idempotencyKey: 'verify_iso_rst_' + uid(),
      action: 'restore',
    })
  ).data.blocks as BlockState;
  const isoSlideAfterRst = ((await request(editor, `/api/proposals/${draftId}`)).data as Proposal).draft.slides[0];
  assert.ok(isoSlideAfterRst.elements.some(e => e.text.includes('候选视觉第一版')));
  assert.equal(isoSlideAfterRst.elements.some(e => e.text.includes('主分支旧版视觉卡')), false);
  await request(editor, blocksUrl, {
    slideId: coverId,
    blockId: 'visual',
    expectedVersion: verifyIsolatedRestore.version,
    idempotencyKey: 'verify_iso_redo_' + uid(),
    action: 'restore',
    redo: true,
  });

  // Pass Slide 1 review, advance to Slide 2, and verify reusing Slide 1's variantId (`v_valid`) on Slide 2 is rejected with 409 VARIANT_ID_CONFLICT!
  const r1 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: coverId });
  await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: coverId,
    renderId: r1.meta.renderId,
    idempotencyKey: 's1_rev_t6_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['主标题与右侧卡片主次分明', '无遮挡与溢出'],
    critique: '通过第1页审查。',
    decision: 'pass',
  });

  const dupVarOnS2 = await callMcpText(
    c,
    'slide_block_plan',
    {
      deckId: deck.id,
      draftId,
      planIndex: 1,
      idempotencyKey: 'dup_vid_s2_' + uid(),
      variants: [
        {
          variantId: 'v_valid',
          variantLabel: '跨页重名候选ID',
          blocks: [{ id: 'quote', title: '第2页金句', intent: '应被拒绝' }],
        },
      ],
    },
    true,
  );
  assert.equal(dupVarOnS2.code, 'VARIANT_ID_CONFLICT');

  // Stale candidate protection when colleague (`otherEditor`) concurrently modifies formal target slide:
  const colDeck = (await request(owner, '/api/decks', { title: '同事并发改正式稿候选保护' })).data as Deck;
  const colSlideId = colDeck.slides[0].id;
  const { client: cCol } = await mcpClient(colDeck.id, editor);
  const colBegun = await callMcpText(cCol, 'draft_begin', {
    deckId: colDeck.id,
    title: '并发候选保护草稿',
    idempotencyKey: 'col_beg_' + uid(),
    designMode: 'studio',
    blockMode: true,
  });
  const colDraftId = colBegun.draftId as string;
  await callMcpText(cCol, 'design_plan', makePlanPayload(colDeck.id, colDraftId, 1, true, true));

  // Candidate-only growth before any main slide block write must leave `groups === 0` and `firstChangeAt === undefined`!
  const candOnly1 = await callMcpText(cCol, 'block_update', {
    deckId: colDeck.id,
    draftId: colDraftId,
    planIndex: 0,
    variantId: 'cand_stale_a',
    variantLabel: '候选A',
    idempotencyKey: 'col_ca1_' + uid(),
    plan: [{ id: 'hero', title: '候选单焦点', intent: '极简大字结论' }],
    blockId: 'hero',
    notes: '候选备注',
    items: [{ type: 'text', text: '旧基线生成的候选A方案', x: 100, y: 240, w: 960, h: 110, fontSizePt: 40, bold: true }],
  });
  const candOnly2 = await callMcpText(cCol, 'block_update', {
    deckId: colDeck.id,
    draftId: colDraftId,
    slideId: colSlideId,
    variantId: 'cand_stale_b',
    variantLabel: '候选B',
    idempotencyKey: 'col_cb1_' + uid(),
    plan: [{ id: 'hero', title: '候选B焦点', intent: '左对齐结论' }],
    blockId: 'hero',
    notes: '候选B备注',
    items: [{ type: 'card', text: '旧基线生成的候选B方案', x: 100, y: 180, w: 560, h: 240, fill: '#EDF2FF', fontSizePt: 26, bold: true }],
  });
  const propCandOnly = (await request(editor, `/api/proposals/${colDraftId}`)).data as Proposal;
  assert.equal(propCandOnly.stream?.groups, 0, 'Candidate-only writes must not increment formal stream.groups');
  assert.equal(propCandOnly.stream?.firstChangeAt, undefined, 'Candidate-only writes must not set firstChangeAt');

  await callMcpImage(cCol, 'slide_variant_compare', {
    deckId: colDeck.id,
    draftId: colDraftId,
    slideId: colSlideId,
    variantIds: ['cand_stale_a', 'cand_stale_b'],
  });

  // Colleague (`otherEditor`) modifies `colSlideId` directly on the formal deck while candidates were pending selection!
  await editFormalDeck(
    colDeck,
    [
      {
        type: 'setNotes',
        slideId: colSlideId,
        notes: '同事在正式稿封面新增了紧急定稿备注，旧候选不可盲目覆盖！',
      },
    ],
    otherEditor,
  );

  const staleAdoptHttp = await request(
    editor,
    `/api/decks/${colDeck.id}/visual-workflows/${colDraftId}/blocks`,
    {
      slideId: colSlideId,
      variantId: 'cand_stale_a',
      blockId: 'hero',
      expectedVersion: candOnly2.blockVersion,
      idempotencyKey: 'stale_col_adopt_' + uid(),
      action: 'adoptVariant',
    },
    409,
  );
  assert.equal(staleAdoptHttp.data.code, 'VERSION_CONFLICT');

  const staleSelectMcp = await callMcpText(
    cCol,
    'slide_variant_select',
    {
      deckId: colDeck.id,
      draftId: colDraftId,
      slideId: colSlideId,
      variantId: 'cand_stale_a',
      idempotencyKey: 'stale_col_sel_' + uid(),
    },
    true,
  );
  assert.equal(staleSelectMcp.code, 'VERSION_CONFLICT');
});

test('7. 无活动Agent禁虚报返工、pending/stopped调整清空旧审查并拒自动合入、已关闭提案禁绕过、停止后禁增量与v0.4多页>100步限额扩展', async () => {
  const deck = (await request(owner, '/api/decks', { title: '生命周期门禁与步数上限验收' })).data as Deck;
  const s1Id = deck.slides[0].id;
  const { client: c, credential: cred } = await mcpClient(deck.id, editor);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '待审调整与关闭防绕过草稿',
    idempotencyKey: 'life_beg_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 1, false, true));

  // Write v1 (clean) -> v2 (clean) so we have a valid restore history on Slide 1
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'life_b1_v1_' + uid(),
    plan: [{ id: 'quote', title: '单焦点宣言块', intent: '极简核心主张' }],
    blockId: 'quote',
    notes: '讲稿：生命周期与复审门禁验收。',
    items: [
      { type: 'text', text: '第一版核心宣言：真实可验证的增量设计', x: 96, y: 250, w: 1080, h: 120, fontSizePt: 38, bold: true, color: '#17213B' },
    ],
  });
  const v2Write = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    blockId: 'quote',
    action: 'redesign',
    idempotencyKey: 'life_b1_v2_' + uid(),
    items: [
      { type: 'text', text: '第二版核心宣言：边画边审阅的安全闭环', x: 96, y: 250, w: 1080, h: 120, fontSizePt: 38, bold: true, color: '#17213B' },
    ],
  });
  let bVer = v2Write.blockVersion as number;
  const blocksUrl = `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`;

  // If Agent credential is no longer execution_active while draft is still building, `redesign` MUST fail with 409 AGENT_INACTIVE and leave status='done'!
  await db.query('UPDATE agent_credentials SET execution_active=false WHERE id=$1', [cred.id]);
  const inactiveRedesignErr = await request(
    editor,
    blocksUrl,
    {
      slideId: s1Id,
      blockId: 'quote',
      expectedVersion: bVer,
      idempotencyKey: 'inactive_rds_' + uid(),
      action: 'redesign',
      comment: '无活动Agent时不应虚报rework',
    },
    409,
  );
  assert.equal(inactiveRedesignErr.data.code, 'AGENT_INACTIVE');
  assert.equal(
    ((await request(editor, `/api/proposals/${draftId}`)).data as Proposal).stream?.blocks?.plans[0].blocks[0].status,
    'done',
  );
  await db.query('UPDATE agent_credentials SET execution_active=true WHERE id=$1', [cred.id]);

  // Complete visual review (using real badge from DB secrets so proposal initially passes WITH visionAvailable=true and reviewRequired=false!)
  const r1 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  const secretRow1 = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const badge1 = secretRow1.secrets.slideRenders[r1.meta.renderId];
  const rev1 = await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    renderId: r1.meta.renderId,
    idempotencyKey: 'life_s1_rev_' + uid(),
    visionAvailable: true,
    visualCode: badge1.code,
    visualShape: badge1.shape,
    scores: passingScores,
    evidence: ['中心宣言大字留白充足，对比度清晰', '右上角角标校验通过且无越界溢出'],
    critique: '极简封面焦点突出，视觉层级与留白均衡。',
    decision: 'pass',
  });
  assert.equal(rev1.outcome, 'passed');

  const sheet = await callMcpImage(c, 'slides_contact_sheet', { deckId: deck.id, draftId });
  const secretRow2 = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const sheetBadge = secretRow2.secrets.contactSheets[sheet.meta.contactSheetId];
  await callMcpText(c, 'presentation_visual_review', {
    deckId: deck.id,
    draftId,
    contactSheetId: sheet.meta.contactSheetId,
    idempotencyKey: 'life_pvr_' + uid(),
    visionAvailable: true,
    visualCode: sheetBadge.code,
    visualShape: sheetBadge.shape,
    overallScore: 90,
    rhythmCritique: '单页极简宣言构图凝练，字号与配色协调。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '无重复构图', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '排版与色彩一致' },
    decision: 'pass',
  });

  const latestBeforeFinish = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  await callMcpText(c, 'draft_finish', {
    deckId: deck.id,
    draftId,
    expectedVersion: latestBeforeFinish.version,
    idempotencyKey: 'life_fin_' + uid(),
  });

  const pendingBeforeEdit = (await request(editor, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(pendingBeforeEdit.status, 'pending');
  assert.equal(Boolean(pendingBeforeEdit.reviewRequired), false, 'Before manual edit on pending draft, visual gate passed cleanly');

  // On `pending` draft: `redesign` fails with 409 AGENT_INACTIVE, while `restore` succeeds AND clears old visual reviews, sets reviewRequired=true, and blocks autoApproved!
  assert.equal(
    (
      await request(
        editor,
        blocksUrl,
        {
          slideId: s1Id,
          blockId: 'quote',
          expectedVersion: pendingBeforeEdit.stream!.blocks!.version,
          idempotencyKey: 'pending_rds_bad_' + uid(),
          action: 'redesign',
          comment: '已pending草稿无运行中Agent',
        },
        409,
      )
    ).data.code,
    'AGENT_INACTIVE',
  );

  const restoredOnPendingKey = 'pending_rst_ok_' + uid();
  await request(editor, blocksUrl, {
    slideId: s1Id,
    blockId: 'quote',
    expectedVersion: pendingBeforeEdit.stream!.blocks!.version,
    idempotencyKey: restoredOnPendingKey,
    action: 'restore',
  });

  const pendingAfterEdit = (await request(editor, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(pendingAfterEdit.reviewRequired, true, 'Manual restore on pending draft must set reviewRequired=true');
  const wfAfterPendingEdit = (await request(editor, `/api/decks/${deck.id}/visual-workflows/${draftId}`)).data;
  assert.equal(wfAfterPendingEdit.overviewReview, null, 'Manual edit on pending draft must clear old overview visual review');
  assert.equal(wfAfterPendingEdit.slides[0].visualAccepted, false, 'Manual edit on pending draft must clear old slide visual acceptance');
  assert.equal(wfAfterPendingEdit.humanReviewRequired, true);

  // Automatic merge (`autoApproved: true`) MUST be rejected with 409 AUTO_APPROVE_BLOCKED!
  await request(editor, `/api/decks/${deck.id}/auto-approve`, { enabled: true });
  const autoApplyBlocked = await request(
    editor,
    `/api/proposals/${draftId}/apply`,
    {
      idempotencyKey: 'auto_apply_blk_' + uid(),
      expectedVersion: pendingAfterEdit.version,
      autoApproved: true,
    },
    409,
  );
  assert.equal(autoApplyBlocked.data.code, 'AUTO_APPROVE_BLOCKED');

  // Human explicit apply (`reviewedRevision`) succeeds; once proposal is closed (`applied`), ALL `/blocks`, `/control`, `/feedback` calls fail with 409 PROPOSAL_CLOSED!
  await request(editor, `/api/proposals/${draftId}/apply`, {
    idempotencyKey: 'human_apply_ok_' + uid(),
    expectedVersion: pendingAfterEdit.version,
    reviewedRevision: deck.revision,
  });

  for (const closedBody of [
    {
      slideId: s1Id,
      blockId: 'quote',
      expectedVersion: pendingAfterEdit.stream!.blocks!.version,
      idempotencyKey: 'closed_lock_' + uid(),
      action: 'lock',
    },
    {
      slideId: s1Id,
      blockId: 'quote',
      expectedVersion: pendingBeforeEdit.stream!.blocks!.version,
      idempotencyKey: restoredOnPendingKey,
      action: 'restore',
    },
  ]) {
    const closedErr = await request(editor, blocksUrl, closedBody, 409);
    assert.equal(closedErr.data.code, 'PROPOSAL_CLOSED');
  }
  assert.equal(
    (
      await request(
        editor,
        `/api/decks/${deck.id}/visual-workflows/${draftId}/feedback`,
        {
          idempotencyKey: 'closed_fb_' + uid(),
          slideId: s1Id,
          comment: '已合入提案禁止追加工作流反馈',
        },
        409,
      )
    ).data.code,
    'PROPOSAL_CLOSED',
  );

  // Stopping a building draft blocks any subsequent incremental `block_update` or `slide_block_plan` (`409 DRAFT_CLOSED`)!
  const stopBegun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '停止后禁止增量草稿',
    idempotencyKey: 'stop_beg_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  await request(editor, `/api/proposals/${stopBegun.draftId}/stop`, {});
  assert.equal(
    (
      await callMcpText(
        c,
        'block_update',
        {
          deckId: deck.id,
          draftId: stopBegun.draftId,
          idempotencyKey: 'after_stop_bu_' + uid(),
          plan: [{ id: 'title', title: '停止后写入', intent: '应拒绝' }],
          blockId: 'title',
          items: [{ type: 'text', text: '停止后不可写入', x: 88, y: 80, w: 500, h: 60 }],
        },
        true,
      )
    ).code,
    'DRAFT_CLOSED',
  );

  // Step limit scaling: v0.4 multi-slide block draft scales cleanly past 100 steps (>100 steps succeed), while quick/legacy draft preserves exact 100-step limit!
  const scaleDeck = (await request(owner, '/api/decks', { title: 'v0.4 多页分块超100步扩展测试' })).data as Deck;
  const { client: cScale } = await mcpClient(scaleDeck.id, owner);
  const scaleBegun = await callMcpText(cScale, 'draft_begin', {
    deckId: scaleDeck.id,
    title: '多页分块105步草稿',
    idempotencyKey: 'scale_beg_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  const scaleDraftId = scaleBegun.draftId as string;
  await callMcpText(cScale, 'design_plan', makePlanPayload(scaleDeck.id, scaleDraftId, 10, false, true));

  const firstScale = await callMcpText(cScale, 'block_update', {
    deckId: scaleDeck.id,
    draftId: scaleDraftId,
    planIndex: 0,
    idempotencyKey: 'sc_step_0_' + uid(),
    plan: [{ id: 'hero', title: '迭代焦点块', intent: '测试超过100步增量提交' }],
    blockId: 'hero',
    items: [{ id: 'sc_txt_1', type: 'text', text: 'Step 0', x: 96, y: 200, w: 800, h: 90, fontSizePt: 32, bold: true }],
  });
  const scaleSlideId = firstScale.slideId as string;
  for (let step = 1; step <= 104; step++) {
    await callMcpText(cScale, 'block_update', {
      deckId: scaleDeck.id,
      draftId: scaleDraftId,
      slideId: scaleSlideId,
      blockId: 'hero',
      action: 'update',
      idempotencyKey: `sc_step_${step}_` + uid(),
      ops: [{ type: 'setText', slideId: scaleSlideId, objectId: 'sc_txt_1', text: `Step ${step}` }],
    });
  }
  const scaleFinal = await callMcpText(cScale, 'draft_get', { deckId: scaleDeck.id, draftId: scaleDraftId });
  assert.equal(scaleFinal.progress.groups, 105, 'v0.4 multi-slide block draft must allow >100 incremental block commits');

  // Legacy quick draft STILL enforces the original 100-step cap!
  const quickBegun = await callMcpText(cScale, 'draft_begin', {
    deckId: scaleDeck.id,
    title: 'Quick 100步原上限草稿',
    idempotencyKey: 'qk_100_beg_' + uid(),
  });
  let qkVer = quickBegun.version as number;
  for (let step = 1; step <= 100; step++) {
    const up = await callMcpText(cScale, 'draft_update', {
      deckId: scaleDeck.id,
      draftId: quickBegun.draftId,
      expectedVersion: qkVer,
      idempotencyKey: `qk_s_${step}_` + uid(),
      phase: 'planning',
      label: `快速进度 ${step}`,
      readSet: [],
      ops: [],
    });
    qkVer = up.version;
  }
  const step101Err = await callMcpText(
    cScale,
    'draft_update',
    {
      deckId: scaleDeck.id,
      draftId: quickBegun.draftId,
      expectedVersion: qkVer,
      idempotencyKey: 'qk_s_101_' + uid(),
      phase: 'planning',
      label: '超限第101步',
      readSet: [],
      ops: [],
    },
    true,
  );
  assert.equal(step101Err.code, 'DRAFT_STEP_LIMIT');
});

test('8. 后端补强回归：早选后禁写已采用原分支与旧分支控制、人工恢复/复制/早选/锁定后防未带版本迟到覆盖、跨块连接箭头防静默断开', async () => {
  // Part A: Post-adoption variant write/plan/control lockout & manual version protection on copyFromVariant / adoptVariant
  const deckA = (await request(owner, '/api/decks', { title: '早选后分支禁写与主稿重定向测试' })).data as Deck;
  const { client: cA } = await mcpClient(deckA.id, editor);
  const begunA = await callMcpText(cA, 'draft_begin', {
    deckId: deckA.id,
    title: '早选分支收敛草稿',
    idempotencyKey: 'aud_a_beg_' + uid(),
    designMode: 'studio',
    blockMode: true,
  });
  const draftA = begunA.draftId as string;
  await callMcpText(cA, 'design_plan', makePlanPayload(deckA.id, draftA, 1, true, true));

  const sharedA = await callMcpText(cA, 'block_update', {
    deckId: deckA.id,
    draftId: draftA,
    planIndex: 0,
    idempotencyKey: 'aud_a_sh_' + uid(),
    plan: [
      { id: 'title', title: '共享标题块', intent: '共用核心标题' },
      { id: 'hero', title: '主舞台块', intent: '主视觉区' },
      { id: 'footer', title: '底栏块', intent: '辅助指标' },
      { id: 'badge', title: '角标收尾块', intent: '早选后待补齐块' },
    ],
    blockId: 'title',
    items: [{ kind: 'text', text: '早选收敛测试主标题', x: 88, y: 52, width: 840, height: 64, fontSizePt: 34, bold: true }],
  });
  const sAId = sharedA.slideId as string;

  await callMcpText(cA, 'slide_block_plan', {
    deckId: deckA.id,
    draftId: draftA,
    slideId: sAId,
    inheritShared: true,
    idempotencyKey: 'aud_a_fork_' + uid(),
    variants: [
      {
        variantId: 'cand_a',
        variantLabel: '候选A',
        blocks: [
          { id: 'title', title: '共享标题块', intent: '继承标题' },
          { id: 'hero', title: 'A主舞台', intent: 'A焦点' },
          { id: 'footer', title: 'A底栏', intent: 'A底栏' },
          { id: 'badge', title: 'A待补角标', intent: '早选后应在主稿继续' },
        ],
      },
      {
        variantId: 'cand_b',
        variantLabel: '候选B',
        blocks: [
          { id: 'title', title: '共享标题块', intent: '继承标题' },
          { id: 'hero', title: 'B主舞台', intent: 'B焦点' },
          { id: 'footer', title: 'B高对比底栏', intent: 'B独有底栏' },
        ],
      },
    ],
  });

  await callMcpText(cA, 'block_update', {
    deckId: deckA.id,
    draftId: draftA,
    slideId: sAId,
    variantId: 'cand_a',
    blockId: 'hero',
    idempotencyKey: 'aud_ca_hero_' + uid(),
    items: [{ kind: 'card', text: 'A 方案主舞台定稿内容', x: 88, y: 160, width: 680, height: 220, fill: '#EDF2FF' }],
  });
  const cbFooter = await callMcpText(cA, 'block_update', {
    deckId: deckA.id,
    draftId: draftA,
    slideId: sAId,
    variantId: 'cand_b',
    blockId: 'footer',
    idempotencyKey: 'aud_cb_ft_' + uid(),
    items: [{ kind: 'card', text: '由用户从 B 复用的精炼底栏', x: 88, y: 540, width: 640, height: 68, fill: '#17213B', color: '#FFFFFF' }],
  });

  const blocksUrlA = `/api/decks/${deckA.id}/visual-workflows/${draftA}/blocks`;
  const afterCopy = (
    await request(editor, blocksUrlA, {
      slideId: sAId,
      variantId: 'cand_a',
      blockId: 'footer',
      sourceVariantId: 'cand_b',
      sourceBlockId: 'footer',
      expectedVersion: cbFooter.blockVersion,
      idempotencyKey: 'aud_cp_ft_' + uid(),
      action: 'copyFromVariant',
    })
  ).data.blocks as BlockState;

  // Late unversioned whole-block replacement on user-copied block MUST be rejected!
  const lateAfterCopyErr = await callMcpText(
    cA,
    'block_update',
    {
      deckId: deckA.id,
      draftId: draftA,
      slideId: sAId,
      variantId: 'cand_a',
      blockId: 'footer',
      idempotencyKey: 'aud_late_cp_ovw_' + uid(),
      items: [{ kind: 'text', text: '迟到未带版本企图覆盖用户复制结果', x: 88, y: 540, width: 600, height: 50 }],
    },
    true,
  );
  assert.equal(lateAfterCopyErr.code, 'BLOCK_VERSION_CONFLICT');

  // User early-adopts `cand_a` while `badge` is still `planned`
  const afterAdopt = (
    await request(editor, blocksUrlA, {
      slideId: sAId,
      variantId: 'cand_a',
      blockId: 'hero',
      expectedVersion: afterCopy.version,
      idempotencyKey: 'aud_adopt_ca_' + uid(),
      action: 'adoptVariant',
    })
  ).data.blocks as BlockState;

  // 1) Agent continuing to carry `variantId: 'cand_a'` on `block_update` or `slide_block_plan` MUST be rejected (not silently written to isolated branch)!
  const writeAdoptedBranchErr = await callMcpText(
    cA,
    'block_update',
    {
      deckId: deckA.id,
      draftId: draftA,
      slideId: sAId,
      variantId: 'cand_a',
      blockId: 'badge',
      idempotencyKey: 'aud_wr_adopted_branch_' + uid(),
      items: [{ kind: 'card', text: '误写已采用旧分支快照', x: 860, y: 56, width: 260, height: 64 }],
    },
    true,
  );
  assert.equal(writeAdoptedBranchErr.code, 'VARIANT_ALREADY_ADOPTED');
  assert.ok(String(writeAdoptedBranchErr.message ?? '').includes('block_get'));

  const planAdoptedBranchErr = await callMcpText(
    cA,
    'slide_block_plan',
    {
      deckId: deckA.id,
      draftId: draftA,
      slideId: sAId,
      variantId: 'cand_a',
      idempotencyKey: 'aud_pl_adopted_branch_' + uid(),
      blocks: [
        { id: 'title', title: '共享标题块', intent: '继承' },
        { id: 'hero', title: 'A主舞台', intent: '继承' },
        { id: 'footer', title: 'A底栏', intent: '继承' },
        { id: 'badge', title: '企图改旧分支计划', intent: '应拒绝' },
      ],
    },
    true,
  );
  assert.equal(planAdoptedBranchErr.code, 'VARIANT_ALREADY_ADOPTED');

  // Unselected branch still returns VARIANT_RETIRED, and creating new variants on adopted slide is also rejected
  const writeUnselectedErr = await callMcpText(
    cA,
    'block_update',
    {
      deckId: deckA.id,
      draftId: draftA,
      slideId: sAId,
      variantId: 'cand_b',
      blockId: 'hero',
      idempotencyKey: 'aud_wr_ret_b_' + uid(),
      items: [{ kind: 'text', text: '未选中分支写入', x: 88, y: 180, width: 500, height: 60 }],
    },
    true,
  );
  assert.equal(writeUnselectedErr.code, 'VARIANT_RETIRED');

  // User controls on old branches (both adopted `cand_a` and retired `cand_b`, plus re-adopting) are rejected!
  assert.equal(
    (
      await request(
        editor,
        blocksUrlA,
        {
          slideId: sAId,
          variantId: 'cand_a',
          blockId: 'hero',
          expectedVersion: afterAdopt.version,
          idempotencyKey: 'aud_usr_lk_old_a_' + uid(),
          action: 'lock',
        },
        409,
      )
    ).data.code,
    'VARIANT_ALREADY_ADOPTED',
  );
  assert.equal(
    (
      await request(
        editor,
        blocksUrlA,
        {
          slideId: sAId,
          variantId: 'cand_b',
          blockId: 'footer',
          expectedVersion: afterAdopt.version,
          idempotencyKey: 'aud_usr_fb_old_b_' + uid(),
          action: 'feedback',
          comment: '不应允许对已淘汰旧分支提反馈',
        },
        409,
      )
    ).data.code,
    'VARIANT_RETIRED',
  );
  assert.equal(
    (
      await request(
        editor,
        blocksUrlA,
        {
          slideId: sAId,
          variantId: 'cand_a',
          blockId: 'hero',
          expectedVersion: afterAdopt.version,
          idempotencyKey: 'aud_readopt_a_' + uid(),
          action: 'adoptVariant',
        },
        409,
      )
    ).data.code,
    'VARIANT_ALREADY_ADOPTED',
  );

  // Late unversioned replacement on main draft after early adoption is rejected; reading `block_get` and passing `expectedBlockVersion` updates main draft cleanly!
  const unversionedMainOverwrite = await callMcpText(
    cA,
    'block_update',
    {
      deckId: deckA.id,
      draftId: draftA,
      slideId: sAId,
      blockId: 'hero',
      idempotencyKey: 'aud_unver_main_ovw_' + uid(),
      items: [{ kind: 'card', text: '未带版本号企图覆盖早选主舞台', x: 88, y: 160, width: 680, height: 220 }],
    },
    true,
  );
  assert.equal(unversionedMainOverwrite.code, 'BLOCK_VERSION_CONFLICT');

  const mainStateNow = await callMcpText(cA, 'block_get', { deckId: deckA.id, draftId: draftA, slideId: sAId });
  const badgeDone = await callMcpText(cA, 'block_update', {
    deckId: deckA.id,
    draftId: draftA,
    slideId: sAId,
    blockId: 'badge',
    expectedBlockVersion: mainStateNow.blocks.version,
    idempotencyKey: 'aud_main_badge_ok_' + uid(),
    items: [{ kind: 'card', text: '主稿补齐角标块', x: 880, y: 52, width: 280, height: 64, fill: '#EDF2FF' }],
  });
  assert.equal(badgeDone.block.status, 'done');
  const propAAfterBadge = (await request(editor, `/api/proposals/${draftA}`)).data as Proposal;
  assert.ok(propAAfterBadge.draft.slides[0].elements.some(e => e.text.includes('主稿补齐角标块')));
  assert.ok(propAAfterBadge.draft.slides[0].elements.some(e => e.text.includes('由用户从 B 复用的精炼底栏')));

  // Part B: Manual restore/lock version guards (preserving BLOCK_LOCKED) & cross-block connector anchor conflict check
  const deckB = (await request(owner, '/api/decks', { title: '人工恢复版本保护与跨块连接线保护测试' })).data as Deck;
  const sBId = deckB.slides[0].id;
  const { client: cB } = await mcpClient(deckB.id, editor);
  const begunB = await callMcpText(cB, 'draft_begin', {
    deckId: deckB.id,
    title: '版本与连接锚点安全草稿',
    idempotencyKey: 'aud_b_beg_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  const draftB = begunB.draftId as string;
  await callMcpText(cB, 'design_plan', makePlanPayload(deckB.id, draftB, 1, false, true));

  await callMcpText(cB, 'block_update', {
    deckId: deckB.id,
    draftId: draftB,
    slideId: sBId,
    idempotencyKey: 'aud_b_n_v1_' + uid(),
    plan: [
      { id: 'nodes', title: '流程节点块', intent: '两个核心节点' },
      { id: 'links', title: '跨块连接箭头块', intent: '连接流程节点的有向边' },
    ],
    blockId: 'nodes',
    items: [
      { kind: 'card', text: '节点第一版左', x: 96, y: 220, width: 220, height: 84, fill: '#EDF2FF' },
      { kind: 'card', text: '节点第一版右', x: 480, y: 220, width: 220, height: 84, fill: '#EDF2FF' },
    ],
  });
  const nodesV2 = await callMcpText(cB, 'block_update', {
    deckId: deckB.id,
    draftId: draftB,
    slideId: sBId,
    blockId: 'nodes',
    action: 'redesign',
    idempotencyKey: 'aud_b_n_v2_' + uid(),
    items: [
      { kind: 'card', text: '节点第二版左', x: 96, y: 220, width: 220, height: 84, fill: '#DBEAFE' },
      { kind: 'card', text: '节点第二版右', x: 480, y: 220, width: 220, height: 84, fill: '#DBEAFE' },
    ],
  });

  const blocksUrlB = `/api/decks/${deckB.id}/visual-workflows/${draftB}/blocks`;
  const restoredNodes = (
    await request(editor, blocksUrlB, {
      slideId: sBId,
      blockId: 'nodes',
      expectedVersion: nodesV2.blockVersion,
      idempotencyKey: 'aud_b_rst_' + uid(),
      action: 'restore',
    })
  ).data.blocks as BlockState;

  // Late unversioned replacement or plan rewrite right after human `restore` MUST fail with 409 BLOCK_VERSION_CONFLICT
  assert.equal(
    (
      await callMcpText(
        cB,
        'block_update',
        {
          deckId: deckB.id,
          draftId: draftB,
          slideId: sBId,
          blockId: 'nodes',
          idempotencyKey: 'aud_b_late_rst_bu_' + uid(),
          items: [{ kind: 'card', text: '迟到未带版本覆盖恢复节点', x: 96, y: 220, width: 220, height: 84 }],
        },
        true,
      )
    ).code,
    'BLOCK_VERSION_CONFLICT',
  );
  assert.equal(
    (
      await callMcpText(
        cB,
        'slide_block_plan',
        {
          deckId: deckB.id,
          draftId: draftB,
          slideId: sBId,
          idempotencyKey: 'aud_b_late_rst_pl_' + uid(),
          blocks: [
            { id: 'links', title: '跨块连接箭头块', intent: '企图无版本重排' },
            { id: 'nodes', title: '流程节点块', intent: '企图无版本重排' },
          ],
        },
        true,
      )
    ).code,
    'BLOCK_VERSION_CONFLICT',
  );

  // Lock `nodes` -> unversioned mutation STILL returns `BLOCK_LOCKED` (never regresses lock error code!)
  const lockedNodes = (
    await request(editor, blocksUrlB, {
      slideId: sBId,
      blockId: 'nodes',
      expectedVersion: restoredNodes.version,
      idempotencyKey: 'aud_b_lk_' + uid(),
      action: 'lock',
    })
  ).data.blocks as BlockState;
  assert.equal(
    (
      await callMcpText(
        cB,
        'block_update',
        {
          deckId: deckB.id,
          draftId: draftB,
          slideId: sBId,
          blockId: 'nodes',
          idempotencyKey: 'aud_b_lk_err_code_' + uid(),
          items: [{ kind: 'card', text: '锁定时应报BLOCK_LOCKED', x: 96, y: 220, width: 220, height: 84 }],
        },
        true,
      )
    ).code,
    'BLOCK_LOCKED',
  );

  const unlockedNodes = (
    await request(editor, blocksUrlB, {
      slideId: sBId,
      blockId: 'nodes',
      expectedVersion: lockedNodes.version,
      idempotencyKey: 'aud_b_unlk_' + uid(),
      action: 'unlock',
    })
  ).data.blocks as BlockState;

  assert.equal(
    (
      await callMcpText(
        cB,
        'block_update',
        {
          deckId: deckB.id,
          draftId: draftB,
          slideId: sBId,
          blockId: 'nodes',
          idempotencyKey: 'aud_b_unlk_still_guarded_' + uid(),
          items: [{ kind: 'card', text: '解锁后未带版本仍防迟到覆盖', x: 96, y: 220, width: 220, height: 84 }],
        },
        true,
      )
    ).code,
    'BLOCK_VERSION_CONFLICT',
  );

  // Reading latest version and passing `expectedBlockVersion` succeeds cleanly and creates v3 anchor nodes
  const anchorLeftId = 'aud_anchor_l_' + uid().slice(0, 8);
  const anchorRightId = 'aud_anchor_r_' + uid().slice(0, 8);
  const nodesV3 = await callMcpText(cB, 'block_update', {
    deckId: deckB.id,
    draftId: draftB,
    slideId: sBId,
    blockId: 'nodes',
    expectedBlockVersion: unlockedNodes.version,
    idempotencyKey: 'aud_b_n_v3_' + uid(),
    items: [
      { id: anchorLeftId, kind: 'card', text: '锚定起点卡', x: 96, y: 240, width: 220, height: 84, fill: '#EDF2FF' },
      { id: anchorRightId, kind: 'card', text: '锚定终点卡', x: 520, y: 240, width: 220, height: 84, fill: '#EDF2FF' },
    ],
  });
  assert.equal(nodesV3.block.status, 'done');

  // Sibling block `links` attaches a connector arrow to `anchorLeftId` and `anchorRightId`
  const lineId = 'aud_ext_arrow_' + uid().slice(0, 8);
  const linksAdded = await callMcpText(cB, 'block_update', {
    deckId: deckB.id,
    draftId: draftB,
    slideId: sBId,
    blockId: 'links',
    idempotencyKey: 'aud_b_links_add_' + uid(),
    items: [
      {
        id: lineId,
        kind: 'line',
        from: { objectId: anchorLeftId, anchor: 'right' },
        to: { objectId: anchorRightId, anchor: 'left' },
        endArrow: true,
        stroke: '#3B63E6',
      },
    ],
  });

  // 1) Restoring `nodes` while `links` has a connector anchored to `nodes` MUST fail with 409 BLOCK_RESTORE_CONFLICT (never detach to fixed coordinates!)
  const extConnRestoreErr = await request(
    editor,
    blocksUrlB,
    {
      slideId: sBId,
      blockId: 'nodes',
      expectedVersion: linksAdded.blockVersion,
      idempotencyKey: 'aud_b_rst_ext_conn_' + uid(),
      action: 'restore',
    },
    409,
  );
  assert.equal(extConnRestoreErr.data.code, 'BLOCK_RESTORE_CONFLICT');

  // 2) Whole-block element replacement on `nodes` (even WITH current expectedBlockVersion) MUST ALSO reject with 409 BLOCK_RESTORE_CONFLICT instead of detaching `links`!
  const extConnReplaceErr = await callMcpText(
    cB,
    'block_update',
    {
      deckId: deckB.id,
      draftId: draftB,
      slideId: sBId,
      blockId: 'nodes',
      expectedBlockVersion: linksAdded.blockVersion,
      idempotencyKey: 'aud_b_rep_ext_conn_' + uid(),
      items: [{ kind: 'card', text: '企图整块替换断开外部箭头', x: 96, y: 240, width: 220, height: 84 }],
    },
    true,
  );
  assert.equal(extConnReplaceErr.code, 'BLOCK_RESTORE_CONFLICT');

  // Verify the external arrow's live `objectId` anchors are 100% intact (NOT converted into fixed `{x, y}` points)!
  const propBAfterReject = (await request(editor, `/api/proposals/${draftB}`)).data as Proposal;
  const arrowEl = propBAfterReject.draft.slides[0].elements.find(e => e.id === lineId)!;
  assert.ok(arrowEl?.connector && 'objectId' in arrowEl.connector.start && arrowEl.connector.start.objectId === anchorLeftId);
  assert.ok(arrowEl?.connector && 'objectId' in arrowEl.connector.end && arrowEl.connector.end.objectId === anchorRightId);

  // 3) In-place update via `ops` preserves `objectId` and succeeds cleanly while keeping live connector anchors!
  await callMcpText(cB, 'block_update', {
    deckId: deckB.id,
    draftId: draftB,
    slideId: sBId,
    blockId: 'nodes',
    action: 'update',
    expectedBlockVersion: linksAdded.blockVersion,
    idempotencyKey: 'aud_b_inplace_ok_' + uid(),
    ops: [{ type: 'setText', slideId: sBId, objectId: anchorLeftId, text: '原地改字不断锚点' }],
  });
  const propBAfterInPlace = (await request(editor, `/api/proposals/${draftB}`)).data as Proposal;
  const arrowElAfter = propBAfterInPlace.draft.slides[0].elements.find(e => e.id === lineId)!;
  assert.ok(arrowElAfter?.connector && 'objectId' in arrowElAfter.connector.start && arrowElAfter.connector.start.objectId === anchorLeftId);
});

test('9. v0.5 单指令高级矢量图形落稿、参数冲突与60操作限制拦截、块级精炼本地质检提示与双候选有界并发对比渲染', async () => {
  const { mapBoundedConcurrency, previewImages, renderParallelComparisonPng } = await import('../apps/api/src/preview.ts');

  const deck = (await request(owner, '/api/decks', { title: 'v0.5 高级图形与并发渲染验收' })).data as Deck;
  const s1Id = deck.slides[0].id;
  const { client: c } = await mcpClient(deck.id, editor);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: 'v0.5 专业图形候选草稿',
    idempotencyKey: 'v05_beg_' + uid(),
    designMode: 'studio',
    blockMode: true,
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 1, true, true));

  // 1) Submit shared title block and verify clean block produces empty `slideMetrics.blockHints`
  const titleCommit = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'v05_sh_title_' + uid(),
    plan: [
      { id: 'title', title: '封面主标题块', intent: '核心标题结论' },
      { id: 'art', title: '主舞台矢量艺术块', intent: '纯矢量无框视觉锚点' },
      { id: 'kicker', title: '底部量化摘要块', intent: '精炼定量证据' },
    ],
    blockId: 'title',
    notes: '讲稿：v0.5 单指令矢量图形与并行候选对比验收。',
    items: [
      { kind: 'text', text: '流式语义块 · 原生矢量图形引擎', x: 88, y: 54, width: 616, height: 124, fontSizePt: 36, bold: true, color: '#17213B' },
    ],
  });
  assert.deepEqual(titleCommit.slideMetrics.blockHints, []);

  // 2) Conflict checks & 60-operation cap enforcement on `block_update`
  const conflictItemsErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'art',
      idempotencyKey: 'v05_conf_items_' + uid(),
      graphic: { kind: 'flow', x: 740, y: 120, width: 450, height: 320, color: '#3B63E6' },
      items: [{ kind: 'text', text: '冲突输入', x: 740, y: 120, width: 200, height: 48 }],
    },
    true,
  );
  assert.equal(conflictItemsErr.code, 'GRAPHIC_INPUT_CONFLICT');

  const conflictOpsErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'art',
      idempotencyKey: 'v05_conf_ops_' + uid(),
      graphic: { kind: 'orbit', x: 740, y: 120, width: 450, height: 320, color: '#3B63E6' },
      ops: [{ type: 'setNotes', slideId: s1Id, notes: '冲突操作' }],
    },
    true,
  );
  assert.equal(conflictOpsErr.code, 'GRAPHIC_INPUT_CONFLICT');

  const over60CapErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      blockId: 'kicker',
      idempotencyKey: 'v05_over60_' + uid(),
      items: Array.from({ length: 35 }, (_, i) => ({
        kind: 'text',
        text: `项${i}`,
        x: 80 + (i % 7) * 140,
        y: 520 + Math.floor(i / 7) * 28,
        width: 120,
        height: 24,
      })),
      elements: Array.from({ length: 30 }, (_, i) => ({
        kind: 'text',
        text: `补${i}`,
        x: 80 + (i % 6) * 150,
        y: 540 + Math.floor(i / 6) * 28,
        width: 120,
        height: 24,
      })),
    },
    true,
  );
  assert.equal(over60CapErr.code, 'BLOCK_OP_LIMIT_EXCEEDED');

  // 3) Fork 2 candidates WITHOUT pre-declaring `block.bounds`, then populate distinct `graphic` blocks (`flow` vs `orbit`) & test `contour`/`network`!
  await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    inheritShared: true,
    idempotencyKey: 'v05_fork_' + uid(),
    variants: [
      {
        variantId: 'v05_cand_flow',
        variantLabel: '波浪流线舞台方案',
        blocks: [
          { id: 'title', title: '封面主标题块', intent: '继承标题' },
          { id: 'art', title: '右侧波浪流线簇', intent: '细腻波浪流线' },
          { id: 'kicker', title: '左侧指标摘要', intent: '首块响应突破' },
        ],
      },
      {
        variantId: 'v05_cand_orbit',
        variantLabel: '星轨粒子拓扑方案',
        blocks: [
          { id: 'title', title: '封面主标题块', intent: '继承标题' },
          { id: 'art', title: '右侧星轨粒子场', intent: '轨道粒子焦点' },
          { id: 'kicker', title: '左侧结构结论', intent: '并行预取与本地质检' },
        ],
      },
    ],
  });

  const flowRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_flow',
    blockId: 'art',
    idempotencyKey: 'v05_gfx_flow_' + uid(),
    graphic: {
      kind: 'flow',
      x: 736,
      y: 110,
      width: 456,
      height: 360,
      color: '#3B63E6',
      accent: '#06B6D4',
      density: 0.75,
      seed: 'studio-flow-seed',
    },
  });
  assert.equal(flowRes.block.status, 'done');
  assert.ok(flowRes.block.objectIds.length >= 8 && flowRes.block.objectIds.length <= 24);
  assert.ok(flowRes.block.bounds && flowRes.block.bounds.x >= 735 && flowRes.block.bounds.width <= 457);
  assert.deepEqual(flowRes.slideMetrics.blockHints, [], 'Layered vector graphic must not emit false-positive overlap hints');

  const orbitRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_orbit',
    blockId: 'art',
    idempotencyKey: 'v05_gfx_orbit_' + uid(),
    graphic: {
      kind: 'orbit',
      x: 740,
      y: 110,
      width: 450,
      height: 360,
      color: '#1E40AF',
      accent: '#F59E0B',
      density: 'high',
      seed: 202605,
    },
  });
  assert.equal(orbitRes.block.status, 'done');
  assert.ok(orbitRes.block.objectIds.length >= 8 && orbitRes.block.objectIds.length <= 24);

  // Redesign `v05_cand_orbit` art block through `contour` -> `network` to verify all 4 kinds work seamlessly on variants!
  const contourRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_orbit',
    blockId: 'art',
    action: 'redesign',
    idempotencyKey: 'v05_gfx_contour_' + uid(),
    graphic: {
      kind: 'contour',
      x: 740,
      y: 110,
      width: 450,
      height: 360,
      color: '#0F766E',
      accent: '#38BDF8',
      density: 'medium',
      seed: 'iso-ridge',
    },
  });
  assert.equal(contourRes.block.status, 'done');

  const networkRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_orbit',
    blockId: 'art',
    action: 'redesign',
    idempotencyKey: 'v05_gfx_network_' + uid(),
    graphic: {
      kind: 'network',
      x: 740,
      y: 110,
      width: 450,
      height: 360,
      color: '#4338CA',
      accent: '#06B6D4',
      density: 0.7,
      seed: 'neural-mesh',
    },
  });
  assert.equal(networkRes.block.status, 'done');

  // 4) Verify `slideMetrics.blockHints` catches actionable defects on `kicker`, then clears to `[]` once fixed!
  const defectiveKicker = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_flow',
    blockId: 'kicker',
    idempotencyKey: 'v05_bad_kicker_' + uid(),
    items: [
      {
        kind: 'text',
        text: '一段故意塞进超矮框体且只有九号字的小字文案，用于检验当前块本地质检提示能否一次性返回溢出与字号修复建议而不产生多余往返。',
        x: 91,
        y: 520,
        width: 240,
        height: 26,
        fontSizePt: 9,
        color: '#17213B',
      },
      {
        kind: 'text',
        text: '与上方元素左边缘仅差3像素触发近似对齐提示的补充指标行',
        x: 88,
        y: 580,
        width: 420,
        height: 44,
        fontSizePt: 18,
        color: '#17213B',
      },
    ],
  });
  const hintCodes = new Set((defectiveKicker.slideMetrics.blockHints as any[]).map(h => h.code));
  assert.ok(hintCodes.has('TEXT_OVERFLOW'));
  assert.ok(hintCodes.has('SMALL_TEXT'));
  assert.ok(hintCodes.has('NEAR_ALIGNMENT'));

  // Repair `kicker` cleanly on both candidates -> `blockHints` drops to `[]`
  const fixedFlowKicker = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_flow',
    blockId: 'kicker',
    action: 'redesign',
    idempotencyKey: 'v05_fix_kicker_a_' + uid(),
    items: [
      { kind: 'text', text: '首块响应 < 5s · 矢量曲线簇零底框构图', x: 88, y: 536, width: 580, height: 64, fontSizePt: 20, bold: true, color: '#3E4C63' },
    ],
  });
  assert.deepEqual(fixedFlowKicker.slideMetrics.blockHints, []);

  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_orbit',
    blockId: 'kicker',
    idempotencyKey: 'v05_fix_kicker_b_' + uid(),
    items: [
      { kind: 'text', text: '拓扑算力网格 · 有界并发预取与渲染', x: 88, y: 536, width: 580, height: 64, fontSizePt: 20, bold: true, color: '#3E4C63' },
    ],
  });

  // 5) Verify genuine bounded concurrency & single-flight deduplicated asset decode + MCP `slide_variant_compare`!
  let activeWorkers = 0;
  let peakWorkers = 0;
  const orderedOut = await mapBoundedConcurrency(
    [10, 20, 30, 40, 50, 60, 70],
    3,
    async (val: number) => {
      activeWorkers++;
      peakWorkers = Math.max(peakWorkers, activeWorkers);
      await new Promise(r => setTimeout(r, 12));
      activeWorkers--;
      return val * 2;
    },
  );
  assert.deepEqual(orderedOut, [20, 40, 60, 80, 100, 120, 140]);
  assert.ok(peakWorkers >= 2 && peakWorkers <= 3, `Expected bounded concurrency 2..3, observed ${peakWorkers}`);

  // Single-flight deduplication test: shared image asset across 2 concurrent candidate renders is fetched & decoded ONCE!
  const samplePngBuf = await fetchPng(
    owner,
    `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/v05_cand_flow/preview.png?v=${fixedFlowKicker.blockVersion}&width=320`,
  );
  let assetFetchCalls = 0;
  const scopedLoader = previewImages(async (_id: string) => {
    assetFetchCalls++;
    await new Promise(r => setTimeout(r, 18));
    return { mime: 'image/png', data: samplePngBuf };
  });

  const propSnap = (await request(editor, `/api/proposals/${draftId}`)).data as Proposal;
  const baseSlide = propSnap.draft.slides[0];
  const makeImgSlide = (id: string, titleText: string) => ({
    ...structuredClone(baseSlide),
    id,
    elements: [
      ...structuredClone(baseSlide.elements),
      {
        id: `${id}_img`,
        type: 'image' as const,
        name: '共享测试图',
        text: '',
        assetId: 'shared_brand_asset',
        geometry: { x: 88, y: 200, width: 280, height: 158, rotation: 0 },
        style: structuredClone(baseSlide.elements[0].style),
        version: 1,
        fieldVersions: { text: 1, geometry: 1, style: 1, state: 1, image: 1 },
      },
      {
        ...structuredClone(baseSlide.elements[0]),
        id: `${id}_lbl`,
        text: titleText,
        geometry: { x: 88, y: 380, width: 420, height: 56, rotation: 0 },
      },
    ],
  });
  const parallelCmp = await renderParallelComparisonPng(
    [
      { deck: propSnap.draft, slide: makeImgSlide('s_cmp_a', '并发候选 A'), label: '并发候选 A' },
      { deck: propSnap.draft, slide: makeImgSlide('s_cmp_b', '并发候选 B'), label: '并发候选 B' },
    ],
    420,
    { loadImage: scopedLoader, assetConcurrency: 4, renderConcurrency: 2 },
  );
  assert.ok(assertValidPng(parallelCmp.png).width >= 400);
  assert.equal(assetFetchCalls, 1, 'Shared image asset across parallel candidate renders must be fetched & decoded exactly once');

  // Real MCP dual-candidate comparison + selection + visual review gate remains intact!
  const compared = await callMcpImage(c, 'slide_variant_compare', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantIds: ['v05_cand_flow', 'v05_cand_orbit'],
  });
  assert.ok(compared.dims.width > 500 && compared.dims.height > 200);

  await callMcpText(c, 'slide_variant_select', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'v05_cand_flow',
    idempotencyKey: 'v05_sel_flow_' + uid(),
  });
  const finalProp = (await request(editor, `/api/proposals/${draftId}`)).data as Proposal;
  assert.ok(
    finalProp.draft.slides[0].elements.some(e => e.type === 'path' && e.text === ''),
    'Selected candidate vector graphic elements must materialize into main draft cleanly',
  );
});
