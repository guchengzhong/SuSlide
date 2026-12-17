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
import { imageSize } from 'image-size';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement, type BlockState, type Deck, type Operation } from '@suslide/document';
import { taskTools } from '../apps/api/src/codex.ts';
import { sha256Block } from '../apps/api/src/design-blocks-core.ts';
import { shouldRecommendDesignStart } from '../apps/api/src/task-governance.ts';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import type { Proposal } from '../apps/api/src/store.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_speed_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mappt-speed-'));
const fixtureBin = path.join(root, 'codex-speed-fixture.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];
const taskIds: string[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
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

function writeSpeedFixtureBinary() {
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

if (prompt.includes('FIXTURE_MODE=prompt_probe')) {
  emitDone({
    hasFastDesignStart: prompt.includes('首轮第 1 个工具调用直接执行 design_start'),
    hasGraphicExample: prompt.includes('"graphic":{"kind":"orbit"') && prompt.includes('slideMetrics'),
    hasVisualGates:
      prompt.includes('严格服务端逐页门禁') &&
      prompt.includes('边画边提交语义内容块') &&
      prompt.includes('专业工作室五阶段协同指令') &&
      prompt.includes('visualStyle:"editorial"') &&
      prompt.includes('hero-spotlight') &&
      prompt.includes('审美批评'),
    hasNoRepeatContextHint: prompt.includes('无需重调 task_context') || prompt.includes('请勿重复调用 task_context'),
    hasBlankFalseCue: prompt.includes('"blank":false'),
  });
  process.exit(0);
}

const deckId = (prompt.match(/deckId=([a-zA-Z0-9_-]+)/) || [])[1] || '';
const slideId = (prompt.match(/slideId=([a-zA-Z0-9_-]+)/) || [])[1] || '';
const contextId = (prompt.match(/contextId=([a-zA-Z0-9_-]+)/) || [])[1] || '';

if (prompt.includes('FIXTURE_MODE=fast_studio_cover')) {
  const client = new Client({ name: 'speed-codex-fixture', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_TASK_TOKEN } },
  }));
  const toolLog = [];
  async function call(name, args) {
    toolLog.push(name);
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: name } }) + '\\n');
    const res = await client.callTool({ name, arguments: args });
    const txt = res.content.find(c => c.type === 'text');
    const parsed = txt ? JSON.parse(txt.text) : {};
    if (res.isError) throw new Error(name + ' failed: ' + JSON.stringify(parsed));
    return parsed;
  }

  // Turn 1: Directly call design_start WITHOUT presentation_inspect, task_context, draft_begin, or design_plan!
  const started = await call('design_start', {
    deckId,
    slideId,
    contextId,
    idempotencyKey: 'fx_ds_1',
    title: '云原生实时流式引擎\\n架构发布会',
    subtitle: '边画边提交 · 双候选视觉协同',
    direction: 'left-hero',
    nextBlocks: ['visual', 'meta'],
  });
  const draftId = started.draftId;
  const zA = started.variants[0].zones;
  const zB = started.variants[1].zones;

  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'visual',
    idempotencyKey: 'fx_va_vis',
    compact: true,
    items: [
      { type: 'card', text: '流式区块总线\\n毫秒级画布同步', x: zA.visual.x, y: zA.visual.y + 40, width: zA.visual.width, height: 260, fill: '#EEF3FF', color: '#17213B', fontSizePt: 22, bold: true },
    ],
  });
  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'meta',
    idempotencyKey: 'fx_va_meta',
    compact: true,
    items: [
      { type: 'text', text: '技术架构专题 · 内部评审专场', x: zA.meta.x, y: zA.meta.y, width: zA.meta.width, height: zA.meta.height, fontSizePt: 15, color: '#3E4C63' },
    ],
  });

  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_b',
    blockId: 'visual',
    idempotencyKey: 'fx_vb_vis',
    compact: true,
    items: [
      { type: 'rect', text: '全景双分支并行渲染舞台', x: zB.visual.x, y: zB.visual.y + 20, width: zB.visual.width, height: 180, fill: '#EEF3FF', color: '#17213B', fontSizePt: 24, bold: true },
    ],
  });
  await call('block_update', {
    deckId,
    draftId,
    slideId,
    variantId: 'var_b',
    blockId: 'meta',
    idempotencyKey: 'fx_vb_meta',
    compact: true,
    items: [
      { type: 'text', text: '技术架构专题 · 宽幅方案', x: zB.meta.x, y: zB.meta.y, width: zB.meta.width, height: zB.meta.height, fontSizePt: 15, color: '#3E4C63' },
    ],
  });

  await call('slide_variant_compare', { deckId, draftId, slideId, variantIds: ['var_a', 'var_b'] });
  const sel = await call('slide_variant_select', { deckId, draftId, slideId, variantId: 'var_a', idempotencyKey: 'fx_sel' });
  const r1 = await call('slide_render', { deckId, draftId, slideId });
  await call('slide_design_review', {
    deckId,
    draftId,
    slideId,
    renderId: r1.renderId,
    idempotencyKey: 'fx_rev1',
    visionAvailable: false,
    scores: ${JSON.stringify(passingScores)},
    evidence: ['左文右景 65:35 非对称主次明确', '留白充足且无溢出遮挡'],
    critique: '封面焦点突出，转交人工确认。',
    decision: 'pass',
  });
  const sheet = await call('slides_contact_sheet', { deckId, draftId });
  const pvr = await call('presentation_visual_review', {
    deckId,
    draftId,
    contactSheetId: sheet.contactSheetId,
    idempotencyKey: 'fx_pvr',
    visionAvailable: false,
    overallScore: 89,
    rhythmCritique: '单页封面构图均衡、色彩统一。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '单页无重复', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '字体与配色一致' },
    decision: 'pass',
  });
  await call('draft_finish', { deckId, draftId, expectedVersion: sel.draftVersion, idempotencyKey: 'fx_fin' });
  await client.close();
  emitDone({
    draftId,
    slideId,
    firstTool: toolLog[0],
    usedInspect: toolLog.includes('presentation_inspect'),
    usedTaskContext: toolLog.includes('task_context'),
    totalCalls: toolLog.length,
    pvrAccepted: pvr.completed === true && pvr.canFinishDraft === true && pvr.visualAccepted === false,
  });
  process.exit(0);
}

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

async function fetchPng(user: User, route: string): Promise<{ buf: Buffer; width: number; height: number }> {
  const response = await fetch(base + route, { headers: { Cookie: user.cookie } });
  assert.equal(response.status, 200, `PNG ${route} failed`);
  const buf = Buffer.from(await response.arrayBuffer());
  const dims = imageSize(buf);
  assert.ok(dims.width && dims.height);
  return { buf, width: dims.width!, height: dims.height! };
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 'spd_' + uid().slice(0, 14),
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
  const cred = (await request(user, `/api/decks/${deckId}/agents`, { name: '极速启动测试 Agent', slideIds })).data;
  const c = new Client({ name: 'speed-start-test', version: '1.0' });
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

async function editFormalDeck(deck: Deck, ops: Operation[], user = owner): Promise<Deck> {
  return (
    await request(user, `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'fop_' + uid(),
      readSet: dependenciesFor(deck, ops),
      ops,
    })
  ).data.deck as Deck;
}

async function waitTaskTerminal(deckId: string, taskId: string, user = owner): Promise<AgentTask> {
  let latest: AgentTask | undefined;
  await until(async () => {
    latest = (await request(user, `/api/decks/${deckId}/tasks/${taskId}`)).data;
    return !['queued', 'running'].includes(latest!.status);
  }, `Task ${taskId} did not finish`);
  return latest!;
}

before(async () => {
  writeSpeedFixtureBinary();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.pathname = '/' + database;
  db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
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
      throw new Error('Speed API server exited early: ' + fs.readFileSync(path.join(root, 'api.log'), 'utf8'));
    }
    try {
      const r = await fetch(base + '/api/agent-runner', {
        headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN },
      });
      return r.ok && (await r.json()).available === true;
    } catch {
      return false;
    }
  }, 'Speed API server did not become ready');

  owner = await registerUser('极速所有者');
  editor = await registerUser('极速编辑者');
  otherEditor = await registerUser('同事审阅者');
  viewer = await registerUser('只读查看者');
  outsider = await registerUser('外部用户');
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

test('1. design_start 注册与 fine/studio 空白单页封面一步启动：首块标题即刻上屏、无编造内容、studio 双候选差异构图、compact 回显压缩且不跳过逐块与审阅门禁', async () => {
  assert.ok(taskTools.includes('design_start'), 'codex.ts taskTools must include design_start');

  const deck = (await request(owner, '/api/decks', { title: 'v0.5 专业封面极速启动验收' })).data as Deck;
  const slideId = deck.slides[0].id;
  const { client: c } = await mcpClient(deck.id, editor);

  const tools = (await c.listTools()).tools;
  const dsMeta = tools.find(t => t.name === 'design_start');
  const buMeta = tools.find(t => t.name === 'block_update');
  assert.ok(dsMeta, 'MCP listTools must expose design_start');
  assert.ok(buMeta?.description?.includes('"graphic":{"kind":"orbit"'), 'block_update description must include graphic example');
  assert.ok((buMeta?.inputSchema as any)?.properties?.compact, 'block_update inputSchema must expose optional compact boolean');

  // Studio single-call startup on blank 1-page cover (multi-line real title, NO subtitle/eyebrow -> zero fabricated elements!)
  const started = await callMcpText(c, 'design_start', {
    deckId: deck.id,
    slideId,
    idempotencyKey: 'ds_studio_1_' + uid(),
    designMode: 'studio',
    title: '算力网络弹性调度\n2026 技术峰会',
    direction: 'left-hero',
  });

  assert.equal(started.designMode, 'studio');
  assert.equal(started.slideId, slideId);
  assert.equal(started.committedBlockId, 'title');
  assert.equal(started.variants.length, 2);
  assert.notEqual(started.variants[0].direction, started.variants[1].direction, 'Studio variants must have distinct directions');
  assert.notDeepEqual(started.variants[0].zones.visual, started.variants[1].zones.visual, 'Studio variants must expose distinct visual zones');
  assert.deepEqual(started.variants[0].remainingBlocks, ['visual', 'meta']);
  assert.ok(JSON.stringify(started).length < 1800, 'design_start response must stay compact to minimize token echo');

  // Title block is immediately visible on main draft AND both candidate live previews render distinct PNGs!
  const propAfterStart = (await request(editor, `/api/proposals/${started.draftId}`)).data as Proposal;
  assert.equal(propAfterStart.status, 'building');
  assert.equal(propAfterStart.stream?.groups, 1);
  assert.equal(propAfterStart.warnings.length, 0, 'Auto-fitted cover title must have zero text overflow warnings');
  assert.equal(propAfterStart.draft.slides[0].elements.length, 1, 'Must NOT fabricate unrequested subtitle, numbers, names, or logos');
  assert.equal(propAfterStart.draft.slides[0].elements[0].text, '算力网络弹性调度\n2026 技术峰会');

  const pngA = await fetchPng(
    editor,
    `/api/decks/${deck.id}/visual-workflows/${started.draftId}/variants/var_a/preview.png?v=${started.blockVersion}`,
  );
  const pngB = await fetchPng(
    editor,
    `/api/decks/${deck.id}/visual-workflows/${started.draftId}/variants/var_b/preview.png?v=${started.blockVersion}`,
  );
  assert.equal(pngA.width, 1280);
  assert.ok(!pngA.buf.equals(pngB.buf), 'var_a (left-hero) and var_b (top-band) previews must already differ in layout');

  // Cannot prematurely select variant or finish review before building remaining blocks!
  const prematureSelect = await callMcpText(
    c,
    'slide_variant_select',
    {
      deckId: deck.id,
      draftId: started.draftId,
      slideId,
      variantId: 'var_a',
      idempotencyKey: 'prem_sel_' + uid(),
    },
    true,
  );
  assert.equal(prematureSelect.code, 'BLOCKS_INCOMPLETE');

  // Test `compact: true` output-layer compression on `block_update` vs full response when `compact` is omitted
  const compactRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId: started.draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'visual',
    idempotencyKey: 'cmp_va_vis_' + uid(),
    compact: true,
    items: [
      {
        type: 'card',
        text: '跨域拓扑感知舞台',
        x: started.variants[0].zones.visual.x,
        y: started.variants[0].zones.visual.y + 30,
        width: started.variants[0].zones.visual.width,
        height: 250,
        fill: '#EEF3FF',
        color: '#17213B',
        fontSizePt: 22,
        bold: true,
      },
    ],
  });
  assert.equal('blocks' in compactRes, false, 'compact:true omits full BlockState objectIds dump');
  assert.equal(compactRes.block.objectCount, 1);
  assert.ok(Array.isArray(compactRes.plans));
  assert.deepEqual(compactRes.plans.find((p: any) => p.variantId === 'var_a').remainingBlocks, ['meta']);
  assert.ok(compactRes.slideMetrics && typeof compactRes.slideMetrics.whitespaceRatio === 'number');

  // Fine mode blank opening page (`pageRole: 'opening'`) also works in 1 call and remains customizable
  const fineDeck = (await request(owner, '/api/decks', { title: '精细扉页极速启动' })).data as Deck;
  const { client: cFine } = await mcpClient(fineDeck.id, editor);
  const fineStarted = await callMcpText(cFine, 'design_start', {
    deckId: fineDeck.id,
    idempotencyKey: 'ds_fine_1_' + uid(),
    designMode: 'fine',
    pageRole: 'opening',
    title: '第一部分：分布式状态收敛',
    eyebrow: 'PART 01',
    palette: { background: '#0F172A', accent: '#38BDF8' },
    nextBlocks: ['visual'],
  });
  assert.equal(fineStarted.designMode, 'fine');
  assert.deepEqual(fineStarted.remainingBlocks, ['visual']);
  assert.equal(fineStarted.layout.palette.background, '#0F172A');
  assert.equal(fineStarted.layout.palette.heading, '#F8FAFC', 'Dark cover background automatically pairs with high-contrast light heading');

  // Joint vertical budget & geometric distinction check: `center-stage` (eyebrow + 2-line title + subtitle) paired with `editorial-split`
  const stackedDeck = (await request(owner, '/api/decks', { title: '多行眉题副标题联合高度与镜像分栏校验' })).data as Deck;
  const { client: cStacked } = await mcpClient(stackedDeck.id, editor);
  const stackedStarted = await callMcpText(cStacked, 'design_start', {
    deckId: stackedDeck.id,
    idempotencyKey: 'ds_stacked_' + uid(),
    designMode: 'studio',
    eyebrow: 'KEYNOTE 2026 · ARCHITECTURE SUMMIT',
    title: '跨地域实时语义流式协作引擎\n从整页黑盒等待到首块即见演进实践',
    subtitle: '面向高并发多角色协同编辑工作流的分块协议、视觉门禁与一致性保障体系',
    variants: [
      { variantId: 'v_center', label: '方案A · 居中宣言舞台', direction: 'center-stage' },
      { variantId: 'v_split', label: '方案B · 左景右文杂志分栏', direction: 'editorial-split' },
    ],
  });
  const vCenter = stackedStarted.variants[0];
  const vSplit = stackedStarted.variants[1];
  assert.equal(vCenter.direction, 'center-stage');
  assert.equal(vSplit.direction, 'editorial-split');
  assert.ok(
    vCenter.titleBounds.y + vCenter.titleBounds.height + 20 <= vCenter.zones.visual.y,
    `center-stage header bottom (${vCenter.titleBounds.y + vCenter.titleBounds.height}) must leave >=20px gap before visual.y (${vCenter.zones.visual.y})`,
  );
  assert.ok(
    vCenter.zones.visual.y + vCenter.zones.visual.height + 16 <= vCenter.zones.meta.y,
    `center-stage visual bottom must leave gap before meta.y`,
  );
  assert.ok(
    vSplit.zones.visual.x + vSplit.zones.visual.width < vSplit.titleBounds.x,
    'editorial-split places visual stage on the left and title column on the right (geometrically distinct from left-hero)',
  );
  const propStacked = (await request(editor, `/api/proposals/${stackedStarted.draftId}`)).data as Proposal;
  assert.equal(propStacked.warnings.length, 0, 'Jointly fitted eyebrow + 2-line title + subtitle must have zero overflow warnings');
});

test('2. design_start 首笔前严格校验（权限/局部/非封面/有内容/多页旧稿 0 部分写入）、幂等与异参拒绝及组合调用中断可恢复', async () => {
  // 1) Non-blank 1-page deck with existing content -> 422 DESIGN_START_NOT_BLANK with 0 proposals created
  let contentDeck = (await request(owner, '/api/decks', { title: '已有内容单页稿' })).data as Deck;
  contentDeck = await editFormalDeck(contentDeck, [
    {
      type: 'addElement',
      slideId: contentDeck.slides[0].id,
      element: makeElement({ id: 'existing_txt_' + uid().slice(0, 6), type: 'text', text: '原有正式稿标题不可覆盖' }),
    },
  ]);
  const { client: cContent } = await mcpClient(contentDeck.id, editor);
  const notBlankErr = await callMcpText(
    cContent,
    'design_start',
    {
      deckId: contentDeck.id,
      idempotencyKey: 'bad_not_blank_' + uid(),
      title: '企图覆盖已有内容',
    },
    true,
  );
  assert.equal(notBlankErr.code, 'DESIGN_START_NOT_BLANK');
  assert.equal(((await request(owner, `/api/decks/${contentDeck.id}/proposals`)).data.proposals as unknown[]).length, 0);

  // 2) Multi-slide existing deck -> 422 DESIGN_START_SINGLE_BLANK_COVER_ONLY with 0 proposals created
  let multiDeck = (await request(owner, '/api/decks', { title: '多页旧稿' })).data as Deck;
  multiDeck = await editFormalDeck(multiDeck, [{ type: 'addSlide', slideId: 's2_' + uid().slice(0, 6), name: '第 2 页' }]);
  const { client: cMulti } = await mcpClient(multiDeck.id, editor);
  const multiErr = await callMcpText(
    cMulti,
    'design_start',
    {
      deckId: multiDeck.id,
      idempotencyKey: 'bad_multi_' + uid(),
      title: '多页旧稿误用',
    },
    true,
  );
  assert.equal(multiErr.code, 'DESIGN_START_SINGLE_BLANK_COVER_ONLY');
  assert.equal(((await request(owner, `/api/decks/${multiDeck.id}/proposals`)).data.proposals as unknown[]).length, 0);

  // 3) Non-cover pageRole & non-cover slide layout -> 422 DESIGN_START_COVER_ONLY with 0 proposals created
  const blankDeck = (await request(owner, '/api/decks', { title: '角色与幂等校验稿' })).data as Deck;
  const blankSlideId = blankDeck.slides[0].id;
  const { client: cBlank, credential: blankCred } = await mcpClient(blankDeck.id, editor);

  const roleErr = await callMcpText(
    cBlank,
    'design_start',
    {
      deckId: blankDeck.id,
      idempotencyKey: 'bad_role_' + uid(),
      pageRole: 'data',
      title: '数据正文页误用封面启动',
    },
    true,
  );
  assert.equal(roleErr.code, 'DESIGN_START_COVER_ONLY');
  assert.equal(((await request(owner, `/api/decks/${blankDeck.id}/proposals`)).data.proposals as unknown[]).length, 0);

  // Object-scoped credential cannot misuse design_start -> 403 AGENT_OBJECT_SCOPE
  await db.query('UPDATE agent_credentials SET object_ids=$2::jsonb WHERE id=$1', [blankCred.id, JSON.stringify(['obj_1'])]);
  const objScopeErr = await callMcpText(
    cBlank,
    'design_start',
    {
      deckId: blankDeck.id,
      idempotencyKey: 'bad_obj_scope_' + uid(),
      title: '局部对象凭证误用',
    },
    true,
  );
  assert.equal(objScopeErr.code, 'AGENT_OBJECT_SCOPE');
  await db.query('UPDATE agent_credentials SET object_ids=NULL WHERE id=$1', [blankCred.id]);

  // Pre-begin validation of duplicate block IDs (including title), duplicate variant direction, invalid bounds, and ultra-long title overflow:
  // ALL must fail BEFORE beginDraft with 0 ghost proposals left behind so subsequent valid retry on `blankDeck` succeeds!
  for (const [badKey, badArgs, expectedCode] of [
    [
      'dup_blk_title',
      {
        designMode: 'fine',
        title: '重复块ID预检',
        blocks: [
          { id: 'title', title: '标题1', intent: '重复' },
          { id: 'title', title: '标题2', intent: '重复title' },
        ],
      },
      'DUPLICATE_BLOCK_ID',
    ],
    [
      'dup_var_dir',
      {
        designMode: 'studio',
        title: '同构候选方向预检',
        direction: 'top-band',
        variants: [
          { label: '顶栏一', direction: 'top-band' },
          { label: '顶栏二', direction: 'top-band' },
        ],
      },
      'DUPLICATE_VARIANT_DIRECTION',
    ],
    [
      'bad_bounds',
      {
        designMode: 'fine',
        title: '越界区块预检',
        blocks: [
          { id: 'title', title: '主标题', intent: '正常' },
          { id: 'visual', title: '越界视觉', intent: '超出画布', bounds: { x: 1000, y: 100, width: 400, height: 300 } },
        ],
      },
      'INVALID_BLOCK_BOUNDS',
    ],
    [
      'overflow_huge_title',
      {
        designMode: 'studio',
        direction: 'top-band',
        eyebrow: 'ULTRA LONG HEADER CHECK',
        title: Array.from({ length: 12 }, (_, i) => `第${i + 1}行封面主标题测试内容`).join('\n'),
        subtitle: '同时附带多行超长副标题测试联合高度预检在建稿前安全拒绝并提示回退标准分块工作流',
      },
      'DESIGN_START_TITLE_OVERFLOW',
    ],
  ] as const) {
    const errRes = await callMcpText(
      cBlank,
      'design_start',
      {
        deckId: blankDeck.id,
        slideId: blankSlideId,
        idempotencyKey: `pre_${badKey}_` + uid(),
        ...badArgs,
      },
      true,
    );
    assert.equal(errRes.code, expectedCode, `${badKey} expected ${expectedCode}, got ${JSON.stringify(errRes)}`);
  }
  assert.equal(
    ((await request(owner, `/api/decks/${blankDeck.id}/proposals`)).data.proposals as unknown[]).length,
    0,
    'Pre-begin validation failures must leave zero ghost proposals',
  );

  // 4) Idempotency replay & changed-parameter rejection (`409 IDEMPOTENCY_MISMATCH`)
  const idemKey = 'ds_idem_' + uid();
  const firstOk = await callMcpText(cBlank, 'design_start', {
    deckId: blankDeck.id,
    slideId: blankSlideId,
    idempotencyKey: idemKey,
    designMode: 'fine',
    title: '幂等首次封面标题',
  });
  assert.equal(firstOk.duplicate, false);

  const replayOk = await callMcpText(cBlank, 'design_start', {
    deckId: blankDeck.id,
    slideId: blankSlideId,
    idempotencyKey: idemKey,
    designMode: 'fine',
    title: '幂等首次封面标题',
  });
  assert.equal(replayOk.duplicate, true);
  assert.equal(replayOk.draftId, firstOk.draftId);

  const mismatchErr = await callMcpText(
    cBlank,
    'design_start',
    {
      deckId: blankDeck.id,
      slideId: blankSlideId,
      idempotencyKey: idemKey,
      designMode: 'fine',
      title: '篡改标题参数的同key重试',
    },
    true,
  );
  assert.equal(mismatchErr.code, 'IDEMPOTENCY_MISMATCH');

  // 5) Partial-failure recovery: simulate mid-flight failure after `beginDraft` + `ds_meta` + `title` block (before `design_plan` & `variants`), then retry same key -> recovers cleanly!
  const recoverDeck = (await request(owner, '/api/decks', { title: '部分失败可恢复测试稿' })).data as Deck;
  const recSlideId = recoverDeck.slides[0].id;
  const { client: cRec, credential: recCred } = await mcpClient(recoverDeck.id, editor);
  const recKey = 'ds_partial_rec_' + uid();
  const recInput = {
    deckId: recoverDeck.id,
    slideId: recSlideId,
    idempotencyKey: recKey,
    designMode: 'studio' as const,
    title: '组合调用中断恢复验证封面',
  };
  const seed = sha256Block(`${recCred.id}:${recoverDeck.id}:${recKey}`).slice(0, 24);
  const beginKey = `ds_beg_${seed}`;
  const metaGuardKey = `ds_meta_${seed}`;
  const requestHash = sha256Block({
    tool: 'design_start',
    effectiveMode: 'studio',
    input: { ...recInput, pageRole: 'cover' },
  });

  // Pre-seed step 1 only (simulating crash right after draft creation before title/plan/variants)
  const partialBegun = await callMcpText(cRec, 'draft_begin', {
    deckId: recoverDeck.id,
    title: `${recInput.title} · 专业封面`,
    idempotencyKey: beginKey,
    designMode: 'studio',
    blockMode: true,
  });
  await db.query(
    'INSERT INTO proposal_stream_requests(proposal_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)',
    [partialBegun.draftId, metaGuardKey, requestHash, JSON.stringify({ stage: 'started' })],
  );

  // Retrying with DIFFERENT params on partially-created draft still rejects with 409 IDEMPOTENCY_MISMATCH!
  const partialMismatch = await callMcpText(
    cRec,
    'design_start',
    { ...recInput, title: '错误参数企图篡改半途草稿' },
    true,
  );
  assert.equal(partialMismatch.code, 'IDEMPOTENCY_MISMATCH');

  // Retrying with SAME params resumes and completes title + design_plan + 2 studio variants!
  const recoveredStart = await callMcpText(cRec, 'design_start', recInput);
  assert.equal(recoveredStart.draftId, partialBegun.draftId);
  assert.equal(recoveredStart.variants.length, 2);
  const wfRecovered = (await request(editor, `/api/decks/${recoverDeck.id}/visual-workflows/${partialBegun.draftId}`)).data;
  assert.equal(wfRecovered.slides.length, 1);
  assert.equal(wfRecovered.slides[0].boundSlideId, recSlideId);

  // If a colleague concurrently writes content to the formal slide after partial draft creation, retry refuses to overwrite and returns draftId + recoveryNextStep!
  let colRaceDeck = (await request(owner, '/api/decks', { title: '并发改稿防覆盖恢复测试' })).data as Deck;
  const colRaceSlideId = colRaceDeck.slides[0].id;
  const { client: cRace, credential: raceCred } = await mcpClient(colRaceDeck.id, editor);
  const raceKey = 'ds_race_' + uid();
  const raceInput = {
    deckId: colRaceDeck.id,
    slideId: colRaceSlideId,
    idempotencyKey: raceKey,
    designMode: 'fine' as const,
    title: '并发防覆盖标题',
  };
  const raceSeed = sha256Block(`${raceCred.id}:${colRaceDeck.id}:${raceKey}`).slice(0, 24);
  const racePartial = await callMcpText(cRace, 'draft_begin', {
    deckId: colRaceDeck.id,
    title: `${raceInput.title} · 精细封面`,
    idempotencyKey: `ds_beg_${raceSeed}`,
    designMode: 'fine',
    blockMode: true,
  });
  await db.query(
    'INSERT INTO proposal_stream_requests(proposal_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)',
    [
      racePartial.draftId,
      `ds_meta_${raceSeed}`,
      sha256Block({ tool: 'design_start', effectiveMode: 'fine', input: { ...raceInput, pageRole: 'cover' } }),
      JSON.stringify({ stage: 'started' }),
    ],
  );
  colRaceDeck = await editFormalDeck(
    colRaceDeck,
    [
      {
        type: 'addElement',
        slideId: colRaceSlideId,
        element: makeElement({ id: 'col_el_' + uid().slice(0, 6), type: 'text', text: '同事已写入的正式封面内容' }),
      },
    ],
    otherEditor,
  );
  const raceConflict = await callMcpText(cRace, 'design_start', raceInput, true);
  assert.equal(raceConflict.code, 'VERSION_CONFLICT');
  assert.equal(raceConflict.details.draftId, racePartial.draftId);
  assert.equal(typeof raceConflict.details.recoveryNextStep, 'string');
});

test('3. 网页 Codex 任务注入空白单页封面提示与零探测首轮 design_start 闭环；分析建议与已有内容/多页请求不误触发', async () => {
  // Unit check on prompt router
  const blankCanvas = { authorizedSlides: [{ id: 's1', blank: true }], singleBlankCoverSlideId: 's1', contextId: 'ctx_1' };
  assert.equal(
    shouldRecommendDesignStart({ prompt: '设计一页AI云原生发布会封面', designMode: 'studio', blockMode: true }, blankCanvas),
    true,
  );
  assert.equal(
    shouldRecommendDesignStart({ prompt: '请只分析当前空白页面结构并给点建议，不要修改文稿', designMode: 'studio', blockMode: true }, blankCanvas),
    false,
  );
  assert.equal(
    shouldRecommendDesignStart({ prompt: '从零创建一套 8 页年度总结 PPT，含封面和目录', designMode: 'studio', blockMode: true }, blankCanvas),
    false,
  );
  assert.equal(
    shouldRecommendDesignStart(
      { prompt: '设计专业发布会封面', designMode: 'studio', blockMode: true },
      { authorizedSlides: [{ id: 's1', blank: false }] },
    ),
    false,
  );

  // 1) Real Codex task on blank 1-page Studio cover executes Turn 1 `design_start` without `presentation_inspect` or `task_context`!
  const coverDeck = (await request(owner, '/api/decks', { title: '真实任务零探测极速封面' })).data as Deck;
  const coverTask = (
    await request(owner, `/api/decks/${coverDeck.id}/tasks`, {
      idempotencyKey: 'spd_task_cover_' + uid(),
      prompt: 'FIXTURE_MODE=fast_studio_cover 设计云原生实时流式引擎架构发布会封面',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 30,
    })
  ).data as AgentTask;
  taskIds.push(coverTask.id);
  const finished = await waitTaskTerminal(coverDeck.id, coverTask.id);
  assert.equal(finished.status, 'completed', JSON.stringify(finished));
  const report = JSON.parse(finished.summary!);
  assert.equal(report.firstTool, 'design_start', 'First MCP tool call must be design_start');
  assert.equal(report.usedInspect, false, 'Must skip redundant presentation_inspect');
  assert.equal(report.usedTaskContext, false, 'Must skip redundant task_context when contextId is injected');
  assert.equal(report.pvrAccepted, true);
  const finishedCoverProp = (await request(owner, `/api/proposals/${report.draftId}`)).data as Proposal;
  assert.equal(finishedCoverProp.status, 'pending');
  assert.equal(finishedCoverProp.reviewRequired, true, 'visionAvailable:false must preserve human review gate');

  // 2) Prompt probe on blank cover vs analysis-only vs non-blank deck
  const probeBlankDeck = (await request(owner, '/api/decks', { title: '提示词探测空白封面' })).data as Deck;
  const probeCoverTask = (
    await request(owner, `/api/decks/${probeBlankDeck.id}/tasks`, {
      idempotencyKey: 'probe_cover_' + uid(),
      prompt: 'FIXTURE_MODE=prompt_probe 设计年度科技峰会封面',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 30,
    })
  ).data as AgentTask;
  taskIds.push(probeCoverTask.id);
  const probeCoverDone = await waitTaskTerminal(probeBlankDeck.id, probeCoverTask.id);
  const probeCoverSummary = JSON.parse(probeCoverDone.summary!);
  assert.equal(probeCoverSummary.hasFastDesignStart, true);
  assert.equal(probeCoverSummary.hasGraphicExample, true);
  assert.equal(probeCoverSummary.hasVisualGates, true);
  assert.equal(probeCoverSummary.hasNoRepeatContextHint, true);

  const probeAdviceTask = (
    await request(owner, `/api/decks/${probeBlankDeck.id}/tasks`, {
      idempotencyKey: 'probe_advice_' + uid(),
      prompt: 'FIXTURE_MODE=prompt_probe 请只分析当前页面并给出排版建议，不要修改文稿',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 30,
    })
  ).data as AgentTask;
  taskIds.push(probeAdviceTask.id);
  const probeAdviceDone = await waitTaskTerminal(probeBlankDeck.id, probeAdviceTask.id);
  const probeAdviceSummary = JSON.parse(probeAdviceDone.summary!);
  assert.equal(probeAdviceSummary.hasFastDesignStart, false, 'Analysis-only prompt must NOT instruct design_start auto-editing');
  assert.equal(((await request(owner, `/api/decks/${probeBlankDeck.id}/proposals`)).data.proposals as unknown[]).length, 0);

  let nonBlankDeck = (await request(owner, '/api/decks', { title: '非空白单页探测' })).data as Deck;
  nonBlankDeck = await editFormalDeck(nonBlankDeck, [
    {
      type: 'addElement',
      slideId: nonBlankDeck.slides[0].id,
      element: makeElement({ id: 'nb_el_' + uid().slice(0, 6), type: 'text', text: '已有正式标题内容' }),
    },
  ]);
  const probeNonBlankTask = (
    await request(owner, `/api/decks/${nonBlankDeck.id}/tasks`, {
      idempotencyKey: 'probe_nb_' + uid(),
      prompt: 'FIXTURE_MODE=prompt_probe 优化当前封面视觉排版',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 30,
    })
  ).data as AgentTask;
  taskIds.push(probeNonBlankTask.id);
  const probeNbDone = await waitTaskTerminal(nonBlankDeck.id, probeNonBlankTask.id);
  const probeNbSummary = JSON.parse(probeNbDone.summary!);
  assert.equal(probeNbSummary.hasFastDesignStart, false, 'Non-blank deck must NOT recommend design_start');
  assert.equal(probeNbSummary.hasBlankFalseCue, true, 'Non-blank authorized slide must be flagged blank:false');
});

test('4. 版本冲突与用户早选分支返回限定权限的最新版本/采用状态/主稿可写块提示：一步恢复、不重放旧操作、严守锁且零泄露他人信息与挑战码', async () => {
  const deck = (await request(owner, '/api/decks', { title: '冲突与早选一步恢复安全测试' })).data as Deck;
  const slideId = deck.slides[0].id;
  const { client: c } = await mcpClient(deck.id, editor);

  const started = await callMcpText(c, 'design_start', {
    deckId: deck.id,
    slideId,
    idempotencyKey: 'rec_ds_' + uid(),
    designMode: 'studio',
    title: '高可靠流式恢复协议',
    nextBlocks: ['visual', 'meta'],
  });
  const draftId = started.draftId as string;

  // Populate `visual` on `var_a` so `var_a` has visible content while `meta` remains unfinished (`planned`)
  const vaVis = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'visual',
    idempotencyKey: 'rec_va_vis_' + uid(),
    items: [{ type: 'card', text: '主舞台焦点图形', x: 744, y: 120, width: 448, height: 260, fill: '#EEF3FF', bold: true }],
  });

  // Trigger a real slide_render so DB `visual_workflows.secrets` stores a secret visual challenge code (`SECRET_BADGE`)
  await c.callTool({ name: 'slide_render', arguments: { deckId: deck.id, draftId, slideId } });
  const secretRow = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const secretCodes = Object.values(secretRow.secrets.slideRenders as Record<string, { code: string }>).map(s => s.code);
  assert.ok(secretCodes.length > 0 && secretCodes[0].length === 4);

  const blocksUrl = `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`;
  // Colleague `otherEditor` posts feedback; draft owner `editor` locks `title` on `var_a` and early-adopts `var_a`!
  const fbState = (
    await request(otherEditor, blocksUrl, {
      slideId,
      variantId: 'var_a',
      blockId: 'visual',
      expectedVersion: vaVis.blockVersion,
      idempotencyKey: 'col_fb_' + uid(),
      action: 'feedback',
      comment: '同事建议：落款区请保持简洁',
    })
  ).data.blocks as BlockState;

  const lockedState = (
    await request(editor, blocksUrl, {
      slideId,
      variantId: 'var_a',
      blockId: 'title',
      expectedVersion: fbState.version,
      idempotencyKey: 'ed_lk_title_' + uid(),
      action: 'lock',
    })
  ).data.blocks as BlockState;

  const adoptedState = (
    await request(editor, blocksUrl, {
      slideId,
      variantId: 'var_a',
      blockId: 'visual',
      expectedVersion: lockedState.version,
      idempotencyKey: 'ed_adopt_va_' + uid(),
      action: 'adoptVariant',
    })
  ).data.blocks as BlockState;

  // Agent (unaware of human early adoption) attempts to write to `var_b` -> 409 VARIANT_RETIRED with full one-step recovery details!
  const retiredErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId,
      variantId: 'var_b',
      blockId: 'visual',
      idempotencyKey: 'stale_vb_write_' + uid(),
      items: [{ type: 'rect', text: '旧分支变更绝不能被自动重放', x: 88, y: 260, width: 800, height: 180, fill: '#DBEAFE' }],
    },
    true,
  );
  assert.equal(retiredErr.code, 'VARIANT_RETIRED');
  assert.equal(retiredErr.details.latestBlockVersion, adoptedState.version);
  assert.equal(retiredErr.details.adoption.adopted, true);
  assert.equal(retiredErr.details.adoption.adoptedVariantId, 'var_a');
  assert.equal(retiredErr.details.adoption.targetMainDraft, true);
  assert.ok(retiredErr.details.adoption.retiredVariantIds.includes('var_b'));
  assert.deepEqual(retiredErr.details.mainPlan.remainingWritableBlockIds, ['meta']);
  assert.deepEqual(retiredErr.details.mainPlan.lockedBlockIds, ['title']);
  assert.ok(String(retiredErr.message ?? '').includes('block_get'), 'Keep block_get mentioned as optional fallback');

  // Writing to the already-adopted branch `var_a` also returns VARIANT_ALREADY_ADOPTED with recovery details + optional block_get fallback
  const alreadyAdoptedErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId,
      variantId: 'var_a',
      blockId: 'meta',
      idempotencyKey: 'adopted_va_write_' + uid(),
      items: [{ type: 'text', text: '应重定向到主草稿', x: 88, y: 592, width: 500, height: 48 }],
    },
    true,
  );
  assert.equal(alreadyAdoptedErr.code, 'VARIANT_ALREADY_ADOPTED');
  assert.ok(String(alreadyAdoptedErr.message ?? '').includes('block_get'));
  assert.equal(alreadyAdoptedErr.details.latestBlockVersion, adoptedState.version);

  // Verify ZERO leakage of visual challenge codes or user/colleague IDs!
  const serializedErr = JSON.stringify(retiredErr);
  for (const code of secretCodes) {
    assert.equal(serializedErr.includes(code), false, 'Conflict recovery details must NEVER leak visual challenge codes');
  }
  assert.equal(serializedErr.includes(otherEditor.id), false, 'Conflict recovery details must NEVER leak other user IDs');
  assert.equal(serializedErr.includes(owner.id), false, 'Conflict recovery details must NEVER leak owner user ID');

  // Verify stale mutation was NOT auto-replayed onto main draft
  const propCheck = (await request(editor, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(propCheck.draft.slides[0].elements.some(e => e.text.includes('旧分支变更绝不能被自动重放')), false);

  // Also verify stale `expectedBlockVersion` on `slide_block_plan` returns actionable recovery details
  const stalePlanErr = await callMcpText(
    c,
    'slide_block_plan',
    {
      deckId: deck.id,
      draftId,
      slideId,
      expectedBlockVersion: 1,
      idempotencyKey: 'stale_sbp_' + uid(),
      blocks: [
        { id: 'title', title: '封面主标题区', intent: '锁定保留' },
        { id: 'visual', title: '主视觉焦点图形块', intent: '已完成' },
        { id: 'meta', title: '落款与导引信息块', intent: '待完成' },
      ],
    },
    true,
  );
  assert.equal(stalePlanErr.code, 'BLOCK_VERSION_CONFLICT');
  assert.equal(stalePlanErr.details.latestBlockVersion, adoptedState.version);
  assert.deepEqual(stalePlanErr.details.mainPlan.lockedBlockIds, ['title']);

  // Lock protection STILL holds even when using the fresh `latestBlockVersion`!
  const lockedStillProtected = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId,
      blockId: 'title',
      expectedVersion: retiredErr.details.latestDraftVersion,
      expectedBlockVersion: retiredErr.details.latestBlockVersion,
      idempotencyKey: 'try_locked_with_fresh_ver_' + uid(),
      items: [{ type: 'text', text: '企图带新版本号改锁定标题', x: 88, y: 132, width: 600, height: 90 }],
    },
    true,
  );
  assert.equal(lockedStillProtected.code, 'BLOCK_LOCKED');

  // ONE-STEP RECOVERY (WITHOUT calling `block_get` or `draft_get`!): Agent writes `meta` directly on main draft using `retiredErr.details`!
  const oneStepRecovered = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    blockId: retiredErr.details.mainPlan.remainingWritableBlockIds[0],
    expectedVersion: retiredErr.details.latestDraftVersion,
    expectedBlockVersion: retiredErr.details.latestBlockVersion,
    idempotencyKey: 'one_step_rec_meta_' + uid(),
    compact: true,
    items: [{ type: 'text', text: '架构委员会专题评审', x: 88, y: 584, width: 612, height: 48, fontSizePt: 15, color: '#3E4C63' }],
  });
  assert.equal(oneStepRecovered.block.status, 'done');
  assert.deepEqual(oneStepRecovered.plans.find((p: any) => p.variantId === null).remainingBlocks, []);

  // Scoped permission check on conflict details: page-scoped Agent on Slide 2 must NEVER see Slide 1's plan or adoption details!
  let scopedDeck2 = (await request(owner, '/api/decks', { title: '跨页授权隔离冲突测试' })).data as Deck;
  scopedDeck2 = await editFormalDeck(scopedDeck2, [{ type: 'addSlide', slideId: 's2_iso_' + uid().slice(0, 6), name: '第 2 页' }]);
  const s1Iso = scopedDeck2.slides[0].id;
  const s2Iso = scopedDeck2.slides[1].id;
  const { client: cS2 } = await mcpClient(scopedDeck2.id, editor, [s2Iso]);
  const s2Beg = await callMcpText(cS2, 'draft_begin', {
    deckId: scopedDeck2.id,
    title: '仅第2页授权草稿',
    idempotencyKey: 's2_iso_beg_' + uid(),
    designMode: 'fine',
    blockMode: true,
  });
  await callMcpText(cS2, 'block_update', {
    deckId: scopedDeck2.id,
    draftId: s2Beg.draftId,
    slideId: s2Iso,
    idempotencyKey: 's2_iso_b1_' + uid(),
    plan: [{ id: 's2_only_blk', title: '第2页专属块', intent: '隔离校验' }],
    blockId: 's2_only_blk',
    items: [{ type: 'text', text: '第2页受限内容', x: 96, y: 200, width: 800, height: 90, fontSizePt: 32, bold: true }],
  });
  // Inject a dummy plan for unauthorized s1Iso in proposals JSON to verify scoped filtering strips s1Iso even on conflict!
  const rawProp = (await db.query<{ record: Proposal }>('SELECT record FROM proposals WHERE id=$1', [s2Beg.draftId])).rows[0].record;
  rawProp.stream!.blocks!.plans.push({
    slideId: s1Iso,
    blocks: [{ id: 'secret_s1_block', title: '未授权第1页机密块', intent: '不可泄露', status: 'done', objectIds: [] }],
  });
  rawProp.stream!.blocks!.activeSlideId = s1Iso;
  await db.query('UPDATE proposals SET record=$2::jsonb WHERE id=$1', [s2Beg.draftId, rawProp]);

  const scopedConflict = await callMcpText(
    cS2,
    'block_update',
    {
      deckId: scopedDeck2.id,
      draftId: s2Beg.draftId,
      slideId: s2Iso,
      blockId: 's2_only_blk',
      expectedBlockVersion: 1,
      idempotencyKey: 's2_iso_conflict_' + uid(),
      items: [{ type: 'text', text: '旧版本冲突', x: 96, y: 200, width: 800, height: 90 }],
    },
    true,
  );
  assert.equal(scopedConflict.code, 'BLOCK_VERSION_CONFLICT');
  assert.equal(scopedConflict.details.slideId, s2Iso);
  assert.equal(JSON.stringify(scopedConflict).includes('secret_s1_block'), false, 'Conflict details must never leak unauthorized slide blocks');
});
