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
import {
  createTable,
  defaultFooter,
  defaultStyle,
  dependenciesFor,
  makeElement,
  type Deck,
  type Operation,
} from '@suslide/document';
import { codexArguments, resolveTaskTimeoutMs, startCodex, type RunnerSettings } from '../apps/api/src/codex.ts';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import type { Proposal } from '../apps/api/src/store.ts';
import {
  budgetOptionsForDesignMode,
  effectiveComposeBudget,
  effectiveDesignModeOf,
  readStoredPanelDraft,
  recommendBudgetMinutes,
} from '../apps/web/src/taskPanelModel.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_visual_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mappt-visual-'));
const fixtureBin = path.join(root, 'codex-visual-fixture.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];
const taskIds: string[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let owner: User;
let editor: User;
let viewer: User;
let outsider: User;

function writeVisualFixtureBinary() {
  const clientUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/index.js');
  const transportUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
import { Client } from ${JSON.stringify(clientUrl)};
import { StreamableHTTPClientTransport } from ${JSON.stringify(transportUrl)};

function writeOut(str) {
  const buf = Buffer.from(str, 'utf8');
  let off = 0;
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  while (off < buf.length) {
    try {
      off += fs.writeSync(1, buf, off, buf.length - off);
    } catch (err) {
      if (err && (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK')) {
        Atomics.wait(waitBuf, 0, 0, 2);
        continue;
      }
      if (err && err.code === 'EPIPE') return false;
      throw err;
    }
  }
  return true;
}

if (process.argv.includes('--help')) {
  writeOut('--ignore-user-config --ignore-rules --ephemeral --strict-config\\n');
  process.exit(0);
}

const prompt = fs.readFileSync(0, 'utf8');
let mcpUrl = '';
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] === '-c' && (process.argv[i + 1] || '').startsWith('mcp_servers.suslide_task.url=')) {
    mcpUrl = JSON.parse(process.argv[i + 1].slice('mcp_servers.suslide_task.url='.length));
  }
}
let parentTimeoutArg = '';
try {
  const pcmdline = fs.readFileSync('/proc/' + process.ppid + '/cmdline', 'utf8').split('\\0').filter(Boolean);
  parentTimeoutArg = pcmdline.find(a => /^\\d+s$/.test(a)) || '';
} catch {}

function emitMessage(obj) {
  writeOut(
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(obj) } }) +
      '\\n' +
      JSON.stringify({ type: 'turn.completed' }) +
      '\\n',
  );
}

if (prompt.includes('FIXTURE_MODE=big_visual_stdout_9mb')) {
  const chunk = 'A'.repeat(512 * 1024);
  const line = JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: 'slide_render', data: chunk } }) + '\\n';
  for (let i = 0; i < 18; i++) {
    if (!writeOut(line)) process.exit(0);
  }
  emitMessage({ bigVisualStdoutOk: true });
  process.exit(0);
}

if (prompt.includes('FIXTURE_MODE=budget_echo')) {
  emitMessage({
    parentTimeoutArg,
    hasVisualGate: prompt.includes('严格服务端逐页门禁'),
    hasStudioStages: prompt.includes('专业工作室五阶段协同指令'),
    hasRefLayout: prompt.includes('已授权参考稿可解释布局特征'),
    hasEditorialCue: prompt.includes('visualStyle:"editorial"') && prompt.includes('hero-spotlight'),
    hasAestheticCritiqueCue: prompt.includes('审美批评'),
  });
  process.exit(0);
}

const deckMatch = prompt.match(/deckId=([a-zA-Z0-9_-]+)/);
const deckId = deckMatch ? deckMatch[1] : '';
const client = new Client({ name: 'visual-fixture-runner', version: '1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
  requestInit: { headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_TASK_TOKEN } },
}));

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error('Tool ' + name + ' failed: ' + JSON.stringify(res));
  const txt = res.content.find(c => c.type === 'text');
  return JSON.parse(txt.text);
}

if (prompt.includes('FIXTURE_MODE=fine_unavailable_run')) {
  const ctx = await call('task_context', { deckId, prompt: '逐页视觉设计闭环测试' });
  const begun = await call('draft_begin', { deckId, title: '精细逐页视觉草稿', idempotencyKey: 'fb_begin', contextId: ctx.id, designMode: 'fine' });
  const draftId = begun.draftId;
  await call('design_plan', {
    deckId,
    draftId,
    idempotencyKey: 'fb_plan',
    designMode: 'fine',
    goal: '打造高对比度技术汇报双页样稿',
    audience: '架构委员会',
    storyline: '核心结论先行，随后拆解推进路径',
    palette: { name: '清透蓝', background: '#FFFFFF', heading: '#17213B', text: '#3E4C63', accent: '#3B63E6', softAccent: '#EDF2FF', rationale: '高可读对比' },
    typography: { headingFont: 'Noto Sans CJK SC', bodyFont: 'Noto Sans CJK SC', coverTitlePt: 42, slideTitlePt: 32, bodyPt: 20, rationale: '清晰主副层级' },
    slides: [
      {
        title: '核心性能突破',
        intent: '建立第一印象与核心量化收益',
        composition: '封面主标题加副标题锚点',
        evidence: '内部实测吞吐提升 2.4x',
        assets: [],
        notesRequirement: '点明实测基线口径',
        keySlide: false,
        candidates: [
          { id: 'c1', label: '左对齐主视觉', composition: '左侧大字号结论', focalType: 'hero' },
          { id: 'c2', label: '居中发布会风', composition: '中心对称主标题', focalType: 'minimal' },
        ],
        selectedCandidateId: 'c1',
      },
      {
        title: '三阶段演进路径',
        intent: '说明落地节奏',
        composition: '横向三节点原生流程图',
        evidence: '演示阶段规划',
        assets: ['原生流程图'],
        notesRequirement: '分阶段说明验收节点',
        keySlide: false,
        candidates: [
          { id: 'c3', label: '横向链路图', composition: '三节点箭头推进', focalType: 'diagram' },
          { id: 'c4', label: '双栏里程碑', composition: '左右阶段对照', focalType: 'split' },
        ],
        selectedCandidateId: 'c3',
      },
    ],
  });

  let s1Id;
  if (prompt.includes('block_update')) {
    const b1 = await call('block_update', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p1_b1',
      planIndex: 0,
      plan: [
        { id: 'title', title: '封面主标题块', intent: '核心性能突破主结论' },
        { id: 'sub', title: '副标题说明块', intent: '实测基线说明' },
      ],
      blockId: 'title',
      notes: '讲稿：说明实测吞吐提升 2.4 倍的测试口径。',
      items: [
        { kind: 'text', text: '核心性能突破：吞吐提升 2.4x', x: 96, y: 200, width: 1080, height: 96, fontSizePt: 40, bold: true, color: '#17213B' },
      ],
    });
    s1Id = b1.slideId;
    await call('block_update', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p1_b2',
      slideId: s1Id,
      blockId: 'sub',
      items: [
        { kind: 'text', text: '基于给定演示基线材料', x: 96, y: 320, width: 960, height: 64, fontSizePt: 22, color: '#3E4C63' },
      ],
    });
  } else {
    const p1 = await call('slide_create', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p1',
      domain: 'tech',
      pages: [{ layout: 'cover', title: '核心性能突破：吞吐提升 2.4x', subtitle: '基于给定演示基线材料', notes: '讲稿：说明实测吞吐提升 2.4 倍的测试口径。' }],
    });
    s1Id = p1.slideIds[0];
  }
  const r1 = await call('slide_render', { deckId, draftId, slideId: s1Id });
  await call('slide_design_review', {
    deckId,
    draftId,
    slideId: s1Id,
    renderId: r1.renderId,
    idempotencyKey: 'fb_rev1',
    visionAvailable: false,
    scores: { expression: 18, hierarchy: 13, composition: 13, graphics: 12, typography: 9, color: 9, creativity: 8, coherence: 4 },
    evidence: ['主标题与副标题字号层级分明', '留白充足无文字溢出'],
    critique: '当前运行器禁用图像查看，已完成硬检查核验并标记需人工视觉确认。',
    decision: 'pass',
  });

  let s2Id;
  if (prompt.includes('block_update')) {
    const b2Title = await call('block_update', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p2_b1',
      planIndex: 1,
      plan: [
        { id: 'title', title: '页面标题块', intent: '三阶段演进结论' },
        { id: 'flow', title: '三阶段流程图块', intent: '网关解耦到全量灰度推进链路' },
        { id: 'source', title: '落款来源块', intent: '真实材料来源说明' },
      ],
      blockId: 'title',
      notes: '讲稿：依次解释三个阶段的验收门槛。',
      items: [
        { kind: 'text', text: '三阶段平稳演进路径', x: 96, y: 56, width: 1080, height: 64, fontSizePt: 32, bold: true, color: '#17213B' },
      ],
    });
    s2Id = b2Title.slideId;
    await call('diagram_create', {
      deckId,
      draftId,
      slideId: s2Id,
      idempotencyKey: 'fb_p2_b2',
      kind: 'flow',
      direction: 'horizontal',
      nodes: [{ label: '网关解耦' }, { label: '状态外置' }, { label: '全量灰度' }],
    });
    await call('block_update', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p2_b3',
      slideId: s2Id,
      blockId: 'source',
      items: [
        { kind: 'text', text: '来源：基于给定演示路线材料', x: 96, y: 650, width: 900, height: 32, fontSizePt: 13, color: '#68748D' },
      ],
    });
  } else {
    const p2 = await call('slide_create', {
      deckId,
      draftId,
      idempotencyKey: 'fb_p2',
      domain: 'tech',
      pages: [{
        layout: 'process',
        title: '三阶段平稳演进路径',
        diagram: {
          kind: 'flow',
          direction: 'horizontal',
          nodes: [{ label: '网关解耦' }, { label: '状态外置' }, { label: '全量灰度' }],
        },
        source: '基于给定演示路线材料',
        notes: '讲稿：依次解释三个阶段的验收门槛。',
      }],
    });
    s2Id = p2.slideIds[0];
  }
  const r2 = await call('slide_render', { deckId, draftId, slideId: s2Id });
  await call('slide_design_review', {
    deckId,
    draftId,
    slideId: s2Id,
    renderId: r2.renderId,
    idempotencyKey: 'fb_rev2',
    visionAvailable: false,
    scores: { expression: 17, hierarchy: 13, composition: 13, graphics: 13, typography: 8, color: 9, creativity: 8, coherence: 4 },
    evidence: ['三节点原生连接线对齐工整', '标题与底部来源无遮挡'],
    critique: '流程图结构清晰，因环境无法读图已标记人工视觉复核。',
    decision: 'pass',
  });

  const sheet = await call('slides_contact_sheet', { deckId, draftId });
  await call('presentation_visual_review', {
    deckId,
    draftId,
    contactSheetId: sheet.contactSheetId,
    idempotencyKey: 'fb_overview',
    visionAvailable: false,
    overallScore: 86,
    rhythmCritique: '封面主视觉与第二页流程图形成一疏一密的节奏对比。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '两页构图类型分别为封面与横向流程图，无重复。', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '全稿配色与标题字号一致。' },
    decision: 'pass',
  });

  const latest = await call('draft_get', { deckId, draftId });
  await call('draft_finish', { deckId, draftId, expectedVersion: latest.version, idempotencyKey: 'fb_finish' });
  await client.close();
  emitMessage({ finishedDraftId: draftId, slides: [s1Id, s2Id] });
  process.exit(0);
}

await client.close();
emitMessage({ ok: true });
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
    await new Promise(r => setTimeout(r, 45));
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

function assertValidPng(buf: Buffer): { width: number; height: number } {
  assert.ok(buf.length > 120, 'PNG buffer unexpectedly small');
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'Invalid PNG magic header');
  const dims = imageSize(buf);
  assert.ok(dims.width && dims.width > 0 && dims.height && dims.height > 0);
  return { width: dims.width!, height: dims.height! };
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 'vis_' + uid().slice(0, 14),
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
  const cred = (await request(user, `/api/decks/${deckId}/agents`, { name: '视觉测试 Agent', slideIds })).data;
  const c = new Client({ name: 'visual-workflow-test', version: '1.0' });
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
  assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && imgBlock.data, `${name} did not return image/png block`);
  assert.ok(txtBlock?.text, `${name} did not return text metadata block`);
  const png = Buffer.from(imgBlock!.data!, 'base64');
  const dims = assertValidPng(png);
  return { png, dims, meta: JSON.parse(txtBlock!.text!) };
}

async function waitTaskTerminal(deckId: string, taskId: string, user = owner): Promise<AgentTask> {
  let latest: AgentTask | undefined;
  await until(async () => {
    latest = (await request(user, `/api/decks/${deckId}/tasks/${taskId}`)).data;
    return !['queued', 'running'].includes(latest!.status);
  }, `Task ${taskId} did not reach terminal state`);
  return latest!;
}

function makePlanPayload(deckId: string, draftId: string, slideCount = 2, keyFirstSlide = false) {
  const slides = Array.from({ length: slideCount }, (_, idx) => ({
    title: idx === 0 ? '封面主论点：端到端架构升级' : `第 ${idx + 1} 页：关键量化证据与落地链路`,
    intent: idx === 0 ? '建立高辨识度主视觉与核心结论' : '通过结构化图形或数据验证主张',
    composition: idx === 0 ? '左对齐主副标题与几何色块焦点' : '顶栏结论标题加原生流程图/图表分区',
    evidence: '基于给定演示材料与内部基线口径',
    assets: idx === 0 ? [] : ['原生流程图'],
    notesRequirement: '补充口头讲解背景与口径边界',
    keySlide: keyFirstSlide && idx === 0,
    candidates: [
      { id: `cand_${idx}_a`, label: '方案A·高对比分栏', composition: '左右主次分栏构图', focalType: 'split' as const },
      { id: `cand_${idx}_b`, label: '方案B·中心图形焦点', composition: '核心图形舞台构图', focalType: 'diagram' as const },
    ],
    selectedCandidateId: `cand_${idx}_a`,
  }));
  return {
    deckId,
    draftId,
    idempotencyKey: 'plan_' + uid(),
    goal: '构建叙事严密、节奏鲜明的技术产品汇报文稿',
    audience: '技术负责人与业务决策者',
    storyline: '提出核心突破 → 展示架构链路与量化依据',
    palette: {
      name: '深邃海蓝·专业',
      background: '#FFFFFF',
      heading: '#17213B',
      text: '#3E4C63',
      accent: '#3B63E6',
      softAccent: '#EDF2FF',
      rationale: '浅底深字确保 12:1 以上阅读对比度',
    },
    typography: {
      headingFont: 'Noto Sans CJK SC',
      bodyFont: 'Noto Sans CJK SC',
      coverTitlePt: 44,
      slideTitlePt: 34,
      bodyPt: 20,
      rationale: '主标题与正文保持 1.7:1 以上字号层级',
    },
    slides,
  };
}

const passingScores = {
  expression: 18,
  hierarchy: 14,
  composition: 13,
  graphics: 13,
  typography: 9,
  color: 9,
  creativity: 8,
  coherence: 4,
};

before(async () => {
  writeVisualFixtureBinary();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.pathname = '/' + database;
  db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(root, 'auth.json'), '{}', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'config.toml'), 'model="fixture-visual-model"\n', { mode: 0o600 });

  const log = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      API_PORT: String(port),
      SUSLIDE_CODEX_BIN: fixtureBin,
      SUSLIDE_CODEX_PROFILE_DIR: root,
    },
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);

  await until(async () => {
    if (server?.exitCode !== null) {
      throw new Error('Visual test API exited early: ' + fs.readFileSync(path.join(root, 'server.log'), 'utf8').slice(-2000));
    }
    try {
      const r = await fetch(base + '/api/agent-runner', {
        headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN },
      });
      return r.ok && (await r.json()).available === true;
    } catch {
      return false;
    }
  }, 'Visual test API did not start');

  owner = await registerUser('视觉主创');
  editor = await registerUser('协作设计师');
  viewer = await registerUser('只读审阅者');
  outsider = await registerUser('跨账号外部用户');
  for (const [u, role] of [[editor, 'editor'], [viewer, 'viewer']] as const) {
    const inv = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role })).data;
    await request(u, '/api/invites/accept', { token: inv.token });
  }
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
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

test('1. 模式与预算契约：旧请求默认 quick 不回退，网页新建默认 fine、局部对象保持 quick，支持 30/60/120 分钟长任务与阶段指令', async () => {
  const runner = (await request(owner, '/api/agent-runner')).data;
  assert.deepEqual(runner.budgetMinutes, [5, 12, 20], 'Legacy budgetMinutes field must stay [5, 12, 20]');
  assert.deepEqual(runner.designModes, ['quick', 'fine', 'studio']);
  assert.deepEqual(runner.designBudgets, {
    quick: [5, 12, 20],
    fine: [12, 20, 30, 60],
    studio: [30, 60, 120],
  });

  const settings: RunnerSettings = { binary: fixtureBin, authDirectory: root, model: 'fixture', options: [] };
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(30)).includes('1800s'));
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(60)).includes('3600s'));
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(120)).includes('7200s'));

  // Output volume budget: legacy quick 8MB cap stays enforced, while visual mode accommodates >8MB multi-page PNG streams with upper cap retained
  const quickOverflowId = 'out_quick_' + uid();
  const visualLargeId = 'out_vis_ok_' + uid();
  const visualCapId = 'out_vis_cap_' + uid();
  taskIds.push(quickOverflowId, visualLargeId, visualCapId);

  const quickOverflowRes = await startCodex(
    quickOverflowId,
    'FIXTURE_MODE=big_visual_stdout_9mb',
    'tok_q',
    settings,
    resolveTaskTimeoutMs(5),
  ).done;
  assert.equal(quickOverflowRes.completed, false);
  assert.equal(quickOverflowRes.reason, 'OUTPUT_LIMIT', 'Legacy 8MB stdout cap must remain enforced for quick mode');

  const visualLargeRes = await startCodex(
    visualLargeId,
    'FIXTURE_MODE=big_visual_stdout_9mb',
    'tok_v',
    settings,
    resolveTaskTimeoutMs(20),
    { visualOutputBudget: true },
  ).done;
  assert.equal(visualLargeRes.completed, true, 'Visual mode must accommodate >8MB multi-page PNG tool output');
  assert.equal(visualLargeRes.reason, undefined);

  const visualCapRes = await startCodex(
    visualCapId,
    'FIXTURE_MODE=big_visual_stdout_9mb',
    'tok_vc',
    settings,
    resolveTaskTimeoutMs(30),
    { visualOutputBudget: true, maxOutputBytes: 4 * 1024 * 1024 },
  ).done;
  assert.equal(visualCapRes.completed, false);
  assert.equal(visualCapRes.reason, 'OUTPUT_LIMIT', 'Visual mode upper output cap must still terminate runaway output');

  const deck = (await request(owner, '/api/decks', { title: '模式与预算验证文稿' })).data as Deck;
  const slide0 = deck.slides[0].id;

  // Web UI model defaults new draft to `fine`, while switching to `objects` automatically resolves `quick`
  const emptyStorage = { getItem: () => null };
  const freshDraft = readStoredPanelDraft(emptyStorage, 'k', slide0, deck);
  assert.equal(freshDraft.designMode, 'fine');
  assert.deepEqual(budgetOptionsForDesignMode('fine'), [12, 20, 30, 60]);
  assert.deepEqual(budgetOptionsForDesignMode('studio'), [30, 60, 120]);
  assert.equal(effectiveDesignModeOf({ mode: 'objects', designMode: 'studio' }), 'quick');
  assert.equal(
    effectiveComposeBudget({ ...freshDraft, text: '创建一套 10 页完整年度汇报 PPT', mode: 'deck' }, slide0, [], 1).budgetMinutes,
    60,
  );
  assert.equal(
    recommendBudgetMinutes('创建整套 12 页商业计划书路演模板，含图表与对比表', { kind: 'deck' }, 1, 'studio'),
    120,
  );

  // Quick mode rejects >20m budget; fine/studio rejects object-only local scope
  await request(
    owner,
    `/api/decks/${deck.id}/tasks`,
    {
      idempotencyKey: 'q_30_' + uid(),
      prompt: '快速模式非法30分钟',
      scope: { kind: 'deck' },
      budgetMinutes: 30,
    },
    422,
  );

  const withObj = (
    await request(owner, `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'add_obj_' + uid(),
      readSet: dependenciesFor(deck, [{ type: 'addElement', slideId: slide0, element: makeElement({ id: 'obj_1', type: 'text', text: '局部文本' }) }]),
      ops: [{ type: 'addElement', slideId: slide0, element: makeElement({ id: 'obj_1', type: 'text', text: '局部文本' }) }],
    })
  ).data.deck as Deck;

  await request(
    owner,
    `/api/decks/${deck.id}/tasks`,
    {
      idempotencyKey: 'fine_obj_' + uid(),
      prompt: '局部对象请求精细模式应拦截',
      scope: { kind: 'objects', slideId: slide0, objectIds: ['obj_1'] },
      designMode: 'fine',
    },
    422,
  );

  // Legacy request omitting designMode defaults to quick, keeps 5m local budget, and quick MCP flow has zero visual gate regression
  const legacyKey = 'legacy_q_' + uid();
  const legacyTask = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: legacyKey,
      prompt: 'FIXTURE_MODE=budget_echo 润色本页标题',
      scope: { kind: 'objects', slideId: slide0, objectIds: ['obj_1'] },
    })
  ).data as AgentTask;
  taskIds.push(legacyTask.id);
  assert.equal(legacyTask.designMode, 'quick');
  assert.equal(legacyTask.budgetMinutes, 5);
  const legacyDup = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: legacyKey,
      prompt: 'FIXTURE_MODE=budget_echo 润色本页标题',
      scope: { kind: 'objects', slideId: slide0, objectIds: ['obj_1'] },
    })
  ).data as AgentTask;
  assert.equal(legacyDup.id, legacyTask.id);
  const legacyDone = await waitTaskTerminal(deck.id, legacyTask.id);
  const legacySummary = JSON.parse(legacyDone.summary!);
  assert.equal(legacySummary.hasVisualGate, false);
  assert.equal(legacySummary.hasEditorialCue, false);

  // Studio task with 120m budget receives 7200s CLI timeout and 5-stage studio directives
  const studioTask = (
    await request(owner, `/api/decks/${deck.id}/tasks`, {
      idempotencyKey: 'studio_120_' + uid(),
      prompt: 'FIXTURE_MODE=budget_echo 专业设计整套发布会文稿',
      scope: { kind: 'deck' },
      designMode: 'studio',
      budgetMinutes: 120,
    })
  ).data as AgentTask;
  taskIds.push(studioTask.id);
  assert.equal(studioTask.designMode, 'studio');
  assert.equal(studioTask.budgetMinutes, 120);
  const studioDone = await waitTaskTerminal(deck.id, studioTask.id);
  const studioSummary = JSON.parse(studioDone.summary!);
  assert.equal(studioSummary.parentTimeoutArg, '7200s');
  assert.equal(studioSummary.hasVisualGate, true);
  assert.equal(studioSummary.hasStudioStages, true);
  assert.equal(studioSummary.hasEditorialCue, true);
  assert.equal(studioSummary.hasAestheticCritiqueCue, true);

  // Quick external MCP agent can still batch-create multiple slides andproposal_create without restriction
  const quickDeck = (await request(owner, '/api/decks', { title: '快速模式兼容验证' })).data as Deck;
  const { client: qc } = await mcpClient(quickDeck.id);
  const qProp = await callMcpText(qc, 'proposal_create', {
    deckId: quickDeck.id,
    title: '快速单批提案',
    idempotencyKey: 'qp_' + uid(),
    readSet: [{ targetId: quickDeck.id, field: 'title', version: quickDeck.fieldVersions.title }],
    ops: [{ type: 'renameDeck', title: '快速提案新标题' }],
  });
  assert.equal(qProp.status, 'pending');

  const qDraft = await callMcpText(qc, 'draft_begin', { deckId: quickDeck.id, title: '快速多页批量', idempotencyKey: 'qd_' + uid() });
  const qBatch = await callMcpText(qc, 'slide_create', {
    deckId: quickDeck.id,
    draftId: qDraft.draftId,
    idempotencyKey: 'qsc_' + uid(),
    pages: [
      { layout: 'cover', title: '快模式第1页' },
      { layout: 'content', title: '快模式第2页', body: ['要点A', '要点B'] },
      { layout: 'closing', title: '快模式第3页' },
    ],
  });
  assert.equal(qBatch.slideCount, 3);
  const qFinished = await callMcpText(qc, 'draft_finish', {
    deckId: quickDeck.id,
    draftId: qDraft.draftId,
    expectedVersion: qBatch.version,
    idempotencyKey: 'qfin_' + uid(),
  });
  assert.equal(qFinished.status, 'pending');
  assert.equal(((await request(owner, `/api/decks/${quickDeck.id}`)).data as Deck).revision, withObj ? quickDeck.revision : 1);
});

test('2. 服务端硬门禁与防绕过：拦截单批 proposal_create、未规划写入、跨页批量写、跳页未审写及未总览 draft_finish', async () => {
  const deck = (await request(owner, '/api/decks', { title: '硬门禁防绕过文稿' })).data as Deck;
  const initialRevision = deck.revision;

  // Bind an agent credential to a `fine` mode task record -> proposal_create must be blocked!
  const { client: c, credential } = await mcpClient(deck.id);
  const fakeTaskId = 'task_fine_' + uid();
  await db.query(
    `INSERT INTO agent_tasks(id, deck_id, agent_id, created_by, idempotency_key, request_hash, record)
     VALUES($1, $2, $3, $4, $5, 'h', $6)`,
    [
      fakeTaskId,
      deck.id,
      credential.id,
      owner.id,
      'k_' + uid(),
      { id: fakeTaskId, deckId: deck.id, agentId: credential.id, designMode: 'fine', status: 'running', version: 1 },
    ],
  );
  await db.query('UPDATE agent_credentials SET task_id=$2 WHERE id=$1', [credential.id, fakeTaskId]);

  const bypassProp = await callMcpText(
    c,
    'proposal_create',
    {
      deckId: deck.id,
      title: '企图单批绕过',
      idempotencyKey: 'byp_prop_' + uid(),
      readSet: [{ targetId: deck.id, field: 'title', version: deck.fieldVersions.title }],
      ops: [{ type: 'renameDeck', title: '绕过标题' }],
    },
    true,
  );
  assert.equal(bypassProp.code, 'VISUAL_PROTOCOL_REQUIRED');

  // Start draft -> writing before design_plan must fail with DESIGN_PLAN_REQUIRED
  const draft = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '受门禁保护的精细草稿',
    idempotencyKey: 'gate_begin_' + uid(),
  });
  const draftId = draft.draftId as string;

  const beforePlanWrite = await callMcpText(
    c,
    'slide_create',
    {
      deckId: deck.id,
      draftId,
      idempotencyKey: 'no_plan_' + uid(),
      pages: [{ layout: 'cover', title: '未规划偷写第1页' }],
    },
    true,
  );
  assert.equal(beforePlanWrite.code, 'DESIGN_PLAN_REQUIRED');

  const beforePlanFinish = await callMcpText(
    c,
    'draft_finish',
    { deckId: deck.id, draftId, expectedVersion: draft.version, idempotencyKey: 'no_plan_fin_' + uid() },
    true,
  );
  assert.equal(beforePlanFinish.code, 'DESIGN_PLAN_REQUIRED');

  // Save 2-slide design_plan (idempotent!)
  const planArgs = makePlanPayload(deck.id, draftId, 2, false);
  const planRes1 = await callMcpText(c, 'design_plan', planArgs);
  const planRes2 = await callMcpText(c, 'design_plan', planArgs);
  assert.equal(planRes1.slideCount, 2);
  assert.equal(planRes2.duplicate, true);
  await assert.equal(
    (await callMcpText(c, 'design_plan', { ...planArgs, goal: '篡改同一幂等号的目标' }, true)).code,
    'IDEMPOTENCY_MISMATCH',
  );

  // Batch multi-page slide_create (2 pages at once) is blocked!
  const multiPageBypass = await callMcpText(
    c,
    'slide_create',
    {
      deckId: deck.id,
      draftId,
      idempotencyKey: 'multi_byp_' + uid(),
      pages: [
        { layout: 'cover', title: '企图批量第1页' },
        { layout: 'content', title: '企图批量第2页', body: ['绕过'] },
      ],
    },
    true,
  );
  assert.equal(multiPageBypass.code, 'SINGLE_PAGE_PROTOCOL_VIOLATION');

  // Write Page 1 (allowed!)
  const p1Write = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'p1_ok_' + uid(),
    pages: [{ layout: 'cover', title: '合规第1页封面', subtitle: '副标题说明', notes: '第1页演讲备注内容' }],
  });
  const slide1Id = p1Write.slideIds[0] as string;

  // Attempting to write Page 2 BEFORE Page 1 has completed slide_render + slide_design_review is blocked!
  const jumpPage2 = await callMcpText(
    c,
    'slide_create',
    {
      deckId: deck.id,
      draftId,
      idempotencyKey: 'jump_p2_' + uid(),
      pages: [{ layout: 'content', title: '未审第1页就偷写第2页', body: ['违规跳页'] }],
    },
    true,
  );
  assert.equal(jumpPage2.code, 'PREVIOUS_SLIDE_REVIEW_REQUIRED');

  // Cross-page draft_update touching slide1 AND adding slide2 in one batch is blocked!
  const latestDraft = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  const crossPageUpdate = await callMcpText(
    c,
    'draft_update',
    {
      deckId: deck.id,
      draftId,
      expectedVersion: latestDraft.version,
      idempotencyKey: 'cross_upd_' + uid(),
      label: '跨页偷写',
      readSet: [
        { targetId: slide1Id, field: 'notes', version: 2 },
        { targetId: deck.id, field: 'slides', version: 1 },
      ],
      ops: [
        { type: 'setNotes', slideId: slide1Id, notes: '改第1页' },
        { type: 'addSlide', slideId: 'illegal_s2', name: '同时加第2页' },
      ],
    },
    true,
  );
  assert.equal(crossPageUpdate.code, 'SINGLE_PAGE_PROTOCOL_VIOLATION');

  // Formal deck remained untouched throughout all attempts
  assert.equal(((await request(owner, `/api/decks/${deck.id}`)).data as Deck).revision, initialRevision);
});

test('3. 真实图像输出与视觉校验码：PNG 真实像素、角标零泄露与不污染正式稿、错误校验码拦截、图像不可用标记与复审保护', async () => {
  const deck = (await request(owner, '/api/decks', { title: '真实看图校验文稿' })).data as Deck;
  const { client: c } = await mcpClient(deck.id);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '视觉校验草稿',
    idempotencyKey: 'vc_begin_' + uid(),
    designMode: 'fine',
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 1, false));

  const created = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'vc_p1_' + uid(),
    pages: [
      {
        layout: 'metrics',
        title: '核心服务可用性达到 99.98%',
        metrics: [
          { value: '99.98%', label: '全年可用性', detail: '生产集群实测' },
          { value: '18ms', label: 'P95 响应延迟', detail: '网关解耦后' },
        ],
        source: '基于给定运维演示数据',
        notes: '讲稿：重点解读可用性与延迟两项核心指标。',
      },
    ],
  });
  const slideId = created.slideIds[0] as string;

  // 1. slide_render returns real PNG image + metadata WITHOUT leaking secret code or shape!
  const rendered = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId, width: 1280 });
  assert.equal(rendered.dims.width, 1280);
  assert.equal(rendered.dims.height, 720);
  const renderId = rendered.meta.renderId as string;
  assert.ok(renderId);

  // Read secret from DB ONLY inside test harness to verify zero leakage anywhere else
  const secretRow = (await db.query('SELECT record, secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const challenge = secretRow.secrets.slideRenders[renderId];
  assert.ok(challenge && challenge.code.length === 4 && challenge.shape);

  assert.ok(!JSON.stringify(rendered.meta).includes(challenge.code), 'MCP metadata leaked visualCode!');
  assert.ok(!JSON.stringify(secretRow.record).includes(challenge.code), 'Public workflow record leaked visualCode!');
  const wfHttp = (await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}`)).data;
  assert.ok(!JSON.stringify(wfHttp).includes(challenge.code), 'HTTP workflow API leaked visualCode!');
  const eventsHttp = (await request(owner, `/api/decks/${deck.id}/events`)).data;
  assert.ok(!JSON.stringify(eventsHttp).includes(challenge.code), 'Events stream leaked visualCode!');

  // Clean preview endpoint renders the draft slide WITHOUT verification badge (different bytes, formal draft unpolluted!)
  const cleanPreviewPng = await fetchPng(owner, `/api/decks/${deck.id}/slides/${slideId}/preview?proposalId=${draftId}`);
  const cleanDims = assertValidPng(cleanPreviewPng);
  assert.equal(cleanDims.width, 960);
  const renderAt960 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId, width: 960 });
  assert.notEqual(
    Buffer.compare(cleanPreviewPng, renderAt960.png),
    0,
    'Verification badge must appear on slide_render PNG but never pollute formal/draft preview',
  );

  const activeRenderId = renderAt960.meta.renderId as string;
  const activeChallenge = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[activeRenderId];

  // 2. slide_render_region (including clip-path header crop (50,40,940,150)@720 & extreme narrow strip) & slide_compare output real valid PNGs
  const clipHeaderRegion = await callMcpImage(c, 'slide_render_region', {
    deckId: deck.id,
    draftId,
    slideId,
    x: 50,
    y: 40,
    width: 940,
    height: 150,
    outputWidth: 720,
  });
  assert.equal(clipHeaderRegion.dims.width, 720);
  assert.ok(clipHeaderRegion.dims.height >= 110 && clipHeaderRegion.dims.height <= 120);

  const narrowTallRegion = await callMcpImage(c, 'slide_render_region', {
    deckId: deck.id,
    draftId,
    slideId,
    x: 100,
    y: 0,
    width: 8,
    height: 720,
    outputWidth: 1920,
  });
  assert.ok(narrowTallRegion.dims.height <= 1920, `Expected capped height <= 1920, got ${narrowTallRegion.dims.height}`);
  assert.ok(narrowTallRegion.dims.width <= 1920);
  assert.ok(narrowTallRegion.dims.width * narrowTallRegion.dims.height <= 1920 * 1080);

  const regionRes = await callMcpImage(c, 'slide_render_region', {
    deckId: deck.id,
    draftId,
    slideId,
    x: 60,
    y: 40,
    width: 600,
    height: 300,
    outputWidth: 800,
  });
  assert.equal(regionRes.dims.width, 800);
  assert.equal(regionRes.dims.height, 400);

  const compareRes = await callMcpImage(c, 'slide_compare', {
    deckId: deck.id,
    draftId,
    slideId,
    thumbWidth: 480,
  });
  assert.ok(compareRes.dims.width > 960);

  // Rolling challenge rule: the older `renderId` was superseded when `renderAt960` issued `activeRenderId`
  const supersededTry = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId,
      renderId,
      idempotencyKey: 'superseded_' + uid(),
      visionAvailable: true,
      visualCode: challenge.code,
      visualShape: challenge.shape,
      scores: passingScores,
      evidence: ['企图用旧渲染校验码提交审查', '应被最新渲染挑战替代拦截'],
      critique: '仅最新未消费校验码可用',
      decision: 'pass',
    },
    true,
  );
  assert.equal(supersededTry.code, 'RENDER_CHALLENGE_SUPERSEDED');

  // 3. Forged / wrong visualCode is durably persisted (no transaction rollback reset!), idempotent retry stays idempotent, and 3rd attempt expires!
  const forgedKey1 = 'forged_1_' + uid();
  const forgedPayload1 = {
    deckId: deck.id,
    draftId,
    slideId,
    renderId: activeRenderId,
    idempotencyKey: forgedKey1,
    visionAvailable: true,
    visualCode: 'ZZZZ',
    visualShape: activeChallenge.shape,
    scores: passingScores,
    evidence: ['伪造证据1', '伪造证据2'],
    critique: '企图不看图盲猜校验码蒙混过关',
    decision: 'pass',
  };
  const wrong1 = await callMcpText(c, 'slide_design_review', forgedPayload1, true);
  assert.equal(wrong1.code, 'VISUAL_VERIFICATION_FAILED');

  // Retrying exact same failed idempotencyKey + payload must NOT consume the 2nd attempt; tampering payload throws IDEMPOTENCY_MISMATCH
  const wrong1Retry = await callMcpText(c, 'slide_design_review', forgedPayload1, true);
  assert.equal(wrong1Retry.code, 'VISUAL_VERIFICATION_FAILED');
  const wrong1Mismatch = await callMcpText(
    c,
    'slide_design_review',
    { ...forgedPayload1, visualCode: 'XXXX' },
    true,
  );
  assert.equal(wrong1Mismatch.code, 'IDEMPOTENCY_MISMATCH');

  const wrong2 = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId,
      renderId: activeRenderId,
      idempotencyKey: 'forged_2_' + uid(),
      visionAvailable: true,
      visualCode: 'YYYY',
      visualShape: activeChallenge.shape,
      scores: passingScores,
      evidence: ['伪造证据1', '伪造证据2'],
      critique: '第二次盲猜校验码',
      decision: 'pass',
    },
    true,
  );
  assert.equal(wrong2.code, 'VISUAL_VERIFICATION_FAILED');

  const expiredTry = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId,
      renderId: activeRenderId,
      idempotencyKey: 'forged_3_' + uid(),
      visionAvailable: true,
      visualCode: activeChallenge.code,
      visualShape: activeChallenge.shape,
      scores: passingScores,
      evidence: ['即使第三次撞对也已过期', '防止暴力枚举'],
      critique: '过期校验码必须重新渲染',
      decision: 'pass',
    },
    true,
  );
  assert.equal(expiredTry.code, 'RENDER_CHALLENGE_EXPIRED');

  // 4. Fresh render + edit slide BEFORE submitting review -> STALE_SLIDE_RENDER!
  const freshRender = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId });
  const freshSecret = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[freshRender.meta.renderId];
  const notesDep = await callMcpText(c, 'slide_notes_get', { deckId: deck.id, draftId, slideId });
  const dInfo = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  await callMcpText(c, 'draft_update', {
    deckId: deck.id,
    draftId,
    expectedVersion: dInfo.version,
    idempotencyKey: 'edit_after_render_' + uid(),
    label: '渲染后修改备注触发重渲检查',
    readSet: [notesDep.notesDependency],
    ops: [{ type: 'setNotes', slideId, notes: '更新后的讲稿：补充生产集群样本范围。' }],
  });

  const staleReview = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId,
      renderId: freshRender.meta.renderId,
      idempotencyKey: 'stale_rev_' + uid(),
      visionAvailable: true,
      visualCode: freshSecret.code,
      visualShape: freshSecret.shape,
      scores: passingScores,
      evidence: ['旧图证据A', '旧图证据B'],
      critique: '使用修改前的旧渲染图提交审查应被拒绝',
      decision: 'pass',
    },
    true,
  );
  assert.equal(staleReview.code, 'STALE_SLIDE_RENDER');

  // 5. Re-render the two-equal-area-metric-cards slide: strict hard check rejects equal-area card blocks -> triggers real rework!
  const validRender = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId });
  const validSecret = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[validRender.meta.renderId];
  const validRevKey = 'valid_rev_' + uid();
  const validRevPayload = {
    deckId: deck.id,
    draftId,
    slideId,
    renderId: validRender.meta.renderId,
    idempotencyKey: validRevKey,
    visionAvailable: true,
    visualCode: validSecret.code,
    visualShape: validSecret.shape,
    scores: passingScores,
    evidence: ['右上角校验角标清晰可读，当前为左右两个同面积指标卡', '底部来源与留白比例无文字溢出'],
    critique: '视觉校验码已回读，但等面积双卡片需按硬检查返工为数据焦点构图。',
    decision: 'pass',
  };
  const firstReview = await callMcpText(c, 'slide_design_review', validRevPayload);
  assert.equal(firstReview.visionStatus, 'verified');
  assert.equal(firstReview.visualAccepted, false, 'Two equal-area metric cards must trigger real rework');
  assert.equal(firstReview.outcome, 'rework_required');
  assert.equal(firstReview.reworkCount, 1);
  assert.ok(Array.isArray(firstReview.reworkSuggestions) && firstReview.reworkSuggestions.length >= 1);

  // Idempotent replay of consumed review succeeds, while reusing consumed renderId under a new key is blocked
  const passedReplay = await callMcpText(c, 'slide_design_review', validRevPayload);
  assert.equal(passedReplay.duplicate, true);
  const reuseConsumed = await callMcpText(
    c,
    'slide_design_review',
    { ...validRevPayload, idempotencyKey: 'reuse_consumed_' + uid() },
    true,
  );
  assert.equal(reuseConsumed.code, 'RENDER_CHALLENGE_CONSUMED');

  // Execute real rework: redesign into a non-card-stacking title + native data chart composition, re-render & pass!
  await callMcpText(c, 'slide_redesign', {
    deckId: deck.id,
    draftId,
    slideId,
    idempotencyKey: 'rework_to_data_chart_' + uid(),
    reason: '按返工建议移除同面积双卡片，改用结论标题配原生季度延迟趋势柱状图',
    domain: 'tech',
    compactPage: {
      layout: 'data',
      title: '核心服务可用性稳定 99.98% 且延迟逐季收敛',
      body: ['网关与状态分离后全年可用性保持 99.98%，P95 延迟从 46ms 降至 18ms'],
      chart: {
        kind: 'bar',
        title: '各季度 P95 响应延迟实测 (ms)',
        categories: ['Q1', 'Q2', 'Q3', 'Q4'],
        series: [{ name: 'P95 延迟(ms)', values: [46, 35, 24, 18] }],
      },
      source: '基于给定运维演示数据',
      notes: '讲稿：结合原生柱状图说明四个季度网关解耦使 P95 延迟收敛至 18ms。',
    },
  });

  const reworkedRender = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId });
  const reworkedSecret = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0]
    .secrets.slideRenders[reworkedRender.meta.renderId];
  const passedReview = await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId,
    renderId: reworkedRender.meta.renderId,
    idempotencyKey: 'valid_reworked_rev_' + uid(),
    visionAvailable: true,
    visualCode: reworkedSecret.code,
    visualShape: reworkedSecret.shape,
    scores: passingScores,
    evidence: ['右上角校验角标清晰可读，顶栏结论标题与原生柱状图焦点突出', '坐标轴刻度与底部来源留白均衡无堆叠卡片'],
    critique: '返工改为结论标题配原生数据柱状图后，主次视觉层次与对比度均达标，予以通过。',
    decision: 'pass',
  });
  assert.equal(passedReview.visionStatus, 'verified');
  assert.equal(passedReview.visualAccepted, true);
  assert.equal(passedReview.outcome, 'passed');

  // Contact sheet + presentation_visual_review with valid readback -> unlocks draft_finish!
  const sheet = await callMcpImage(c, 'slides_contact_sheet', { deckId: deck.id, draftId });
  const sheetSecret = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .contactSheets[sheet.meta.contactSheetId];
  assert.ok(!JSON.stringify(sheet.meta).includes(sheetSecret.code));

  const deckRev = await callMcpText(c, 'presentation_visual_review', {
    deckId: deck.id,
    draftId,
    contactSheetId: sheet.meta.contactSheetId,
    idempotencyKey: 'valid_deck_rev_' + uid(),
    visionAvailable: true,
    visualCode: sheetSecret.code,
    visualShape: sheetSecret.shape,
    overallScore: 88,
    rhythmCritique: '单页核心指标突出，留白充裕。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '无重复构图', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '配色与排版一致' },
    decision: 'pass',
  });
  assert.equal(deckRev.visionStatus, 'verified');
  assert.equal(deckRev.visualAccepted, true);
  assert.equal(deckRev.canFinishDraft, true);

  const latestBeforeFinish = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  const finished = await callMcpText(c, 'draft_finish', {
    deckId: deck.id,
    draftId,
    expectedVersion: latestBeforeFinish.version,
    idempotencyKey: 'fin_ok_' + uid(),
  });
  assert.equal(finished.status, 'pending');
  const propFull = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(Boolean(propFull.reviewRequired), false);

  // 6. Task runner executing with visionAvailable=false marks unavailable, never claims visualAccepted, and forces reviewRequired=true (blocking autoApprove!)
  const unavailDeck = (await request(owner, '/api/decks', { title: '视觉不可用诚实降级文稿' })).data as Deck;
  await request(owner, `/api/decks/${unavailDeck.id}/auto-approve`, { enabled: true });

  const fineTask = (
    await request(owner, `/api/decks/${unavailDeck.id}/tasks`, {
      idempotencyKey: 'fine_unavail_' + uid(),
      prompt: 'FIXTURE_MODE=fine_unavailable_run 精细生成两页技术汇报',
      scope: { kind: 'deck' },
      designMode: 'fine',
    })
  ).data as AgentTask;
  taskIds.push(fineTask.id);
  assert.equal(fineTask.budgetMinutes, 20);

  const finishedTask = await waitTaskTerminal(unavailDeck.id, fineTask.id);
  assert.equal(finishedTask.status, 'completed', JSON.stringify(finishedTask));
  assert.equal(finishedTask.visualWorkflow?.visionUnavailable, true);
  assert.equal(finishedTask.visualWorkflow?.humanReviewRequired, true);
  assert.equal(finishedTask.visualWorkflow?.stage, 'human_review');

  const unavailPropId = finishedTask.proposalIds[0];
  const unavailWf = (await request(owner, `/api/decks/${unavailDeck.id}/visual-workflows/${unavailPropId}`)).data;
  assert.equal(unavailWf.stage, 'human_review', 'Unverified visual workflow must enter human_review, never pretend ready');
  assert.equal(unavailWf.visionUnavailableDetected, true);
  assert.ok(unavailWf.slides.every((s: any) => s.visionStatus === 'unavailable' && s.visualAccepted === false));
  assert.equal(unavailWf.overviewReview.visionStatus, 'unavailable');
  assert.equal(unavailWf.overviewReview.visualAccepted, false);

  const unavailProp = (await request(owner, `/api/proposals/${unavailPropId}`)).data as Proposal;
  assert.equal(unavailProp.reviewRequired, true, 'Vision-unavailable proposal must require human review');

  // Auto-approve attempt MUST be blocked because visual verification was unavailable!
  const blockedAuto = await request(
    owner,
    `/api/proposals/${unavailPropId}/apply`,
    {
      idempotencyKey: 'auto_try_' + uid(),
      expectedVersion: unavailProp.version,
      autoApproved: true,
    },
    409,
  );
  assert.equal(blockedAuto.data.code, 'REVIEW_REQUIRED');
  assert.equal(((await request(owner, `/api/decks/${unavailDeck.id}`)).data as Deck).slides.length, 1);
});

test('4. 专业模式候选方案、重设计、2次返工转人工复核、网页择优不直接落正式稿、批准与一次撤销', async () => {
  const deck = (await request(owner, '/api/decks', { title: '专业工作室多方案与返工验收' })).data as Deck;
  const origDeckSnapshot = structuredClone(deck);
  const { client: c } = await mcpClient(deck.id);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: 'Studio 多方案草稿',
    idempotencyKey: 'st_begin_' + uid(),
    designMode: 'studio',
  });
  const draftId = begun.draftId as string;

  // Downgrading an upstream `studio` draft to `fine` in design_plan to bypass studio keySlide gates is strictly forbidden!
  const downgradeAttempt = await callMcpText(
    c,
    'design_plan',
    { ...makePlanPayload(deck.id, draftId, 2, false), designMode: 'fine' },
    true,
  );
  assert.equal(downgradeAttempt.code, 'CANNOT_DOWNGRADE_DESIGN_MODE');

  // Studio mode requires at least 1 keySlide=true in design_plan (both when omitted and when explicitly studio)
  const noKeyPlan = await callMcpText(
    c,
    'design_plan',
    { ...makePlanPayload(deck.id, draftId, 2, false), designMode: 'studio' },
    true,
  );
  assert.equal(noKeyPlan.code, 'STUDIO_KEY_SLIDE_REQUIRED');

  // Plan 2 slides explicitly in studio mode, with Slide 1 marked keySlide=true
  const studioPlanRes = await callMcpText(c, 'design_plan', {
    ...makePlanPayload(deck.id, draftId, 2, true),
    designMode: 'studio',
  });
  assert.equal(studioPlanRes.designMode, 'studio');

  // Draft Slide 1 initially without variants -> studio keySlide gate blocks slide_design_review!
  const s1Init = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'st_s1_init_' + uid(),
    pages: [{ layout: 'cover', title: '初版未建候选封面', notes: '封面初稿讲稿说明' }],
  });
  const slide1Id = s1Init.slideIds[0] as string;
  const r1Init = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: slide1Id });
  const r1InitSec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[r1Init.meta.renderId];

  const missingVarRev = await callMcpText(
    c,
    'slide_design_review',
    {
      deckId: deck.id,
      draftId,
      slideId: slide1Id,
      renderId: r1Init.meta.renderId,
      idempotencyKey: 'st_novar_' + uid(),
      visionAvailable: true,
      visualCode: r1InitSec.code,
      visualShape: r1InitSec.shape,
      scores: passingScores,
      evidence: ['标题可读', '留白正常'],
      critique: '尚未创建多方案对比应被拦截',
      decision: 'pass',
    },
    true,
  );
  assert.equal(missingVarRev.code, 'KEY_SLIDE_VARIANTS_REQUIRED');

  // Identical candidate variants do NOT count and must be rejected
  const dupContentVars = await callMcpText(
    c,
    'slide_variant_create',
    {
      deckId: deck.id,
      draftId,
      slideId: slide1Id,
      idempotencyKey: 'st_dup_content_' + uid(),
      variants: [
        {
          label: '名义方案一',
          rationale: '相同版式',
          compactPage: { layout: 'cover', title: '完全相同标题', subtitle: '完全相同副标题', notes: '备注A' },
        },
        {
          label: '名义方案二',
          rationale: '仅换标签但内容构图完全一致',
          compactPage: { layout: 'cover', title: '完全相同标题', subtitle: '完全相同副标题', notes: '备注B' },
        },
      ],
    },
    true,
  );
  assert.equal(dupContentVars.code, 'DUPLICATE_VARIANT_CONTENT');

  // Create 2 distinct renderable variants (1 compactPage + 1 freeformPage with vector path, attached connector & native objects)
  const varKey = 'st_vars_' + uid();
  const varArgs = {
    deckId: deck.id,
    draftId,
    slideId: slide1Id,
    idempotencyKey: varKey,
    variants: [
      {
        label: '方案A·极简发布会封面',
        rationale: '大字号左对齐高对比标题突出代际升级',
        domain: 'launch',
        compactPage: {
          layout: 'cover',
          title: 'SuSlide 0.3 视觉设计工作流',
          subtitle: '整稿构思 · 逐页绘制 · 看图审查',
          notes: '方案 A 演讲备注：强调全闭环视觉质量控制。',
        },
      },
      {
        label: '方案B·几何矢量舞台封面',
        rationale: '自定义矢量几何焦点搭配主副标题分层',
        freeformPage: {
          background: '#0F172A',
          notes: '方案 B 演讲备注：采用深色舞台与矢量装饰焦点。',
          elements: [
            makeElement({
              id: 'vf_accent',
              type: 'path',
              name: '几何矢量焦点',
              path: [
                {
                  fill: true,
                  stroke: false,
                  commands: [
                    { type: 'M', x: 0, y: 0 },
                    { type: 'L', x: 1, y: 0.25 },
                    { type: 'L', x: 0.8, y: 1 },
                    { type: 'L', x: 0, y: 0.85 },
                    { type: 'Z' },
                  ],
                },
              ],
              geometry: { x: 860, y: 110, width: 320, height: 460, rotation: 0 },
              style: { ...defaultStyle, fill: '#2563EB', strokeWidth: 0 },
            }),
            makeElement({
              id: 'vf_title',
              type: 'text',
              name: '主标题',
              text: 'SuSlide 0.3 专业矢量舞台',
              geometry: { x: 88, y: 210, width: 720, height: 90, rotation: 0 },
              style: { ...defaultStyle, color: '#F8FAFC', fontSizePt: 44, bold: true },
            }),
            makeElement({
              id: 'vf_sub',
              type: 'text',
              name: '副标题',
              text: '自由矢量图形与结构化叙事同台可编辑',
              geometry: { x: 88, y: 320, width: 680, height: 60, rotation: 0 },
              style: { ...defaultStyle, color: '#CBD5E1', fontSizePt: 22 },
            }),
          ],
        },
      },
    ],
  };

  const createdVars = await callMcpText(c, 'slide_variant_create', varArgs);
  const dupVars = await callMcpText(c, 'slide_variant_create', varArgs);
  assert.equal(createdVars.variants.length, 2);
  assert.equal(dupVars.duplicate, true);
  const [varA, varB] = createdVars.variants;

  // Selecting a variant on a Studio keySlide BEFORE calling slide_variant_compare must be blocked!
  const prematureSelect = await callMcpText(
    c,
    'slide_variant_select',
    {
      deckId: deck.id,
      draftId,
      slideId: slide1Id,
      variantId: varB.variantId,
      idempotencyKey: 'premature_sel_' + uid(),
    },
    true,
  );
  assert.equal(prematureSelect.code, 'VARIANT_COMPARE_REQUIRED');

  // Compare variants via MCP (real side-by-side PNG) & Web HTTP preview routes
  const varCmp = await callMcpImage(c, 'slide_variant_compare', { deckId: deck.id, draftId, slideId: slide1Id });
  assert.ok(varCmp.dims.width >= 960);
  await fetchPng(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/${varA.variantId}/preview.png`);
  await fetchPng(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/${varB.variantId}/preview.png`);
  await fetchPng(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/slides/${slide1Id}/variants-compare.png`);

  // Select Variant B via MCP -> updates draft ONLY (formal deck untouched!)
  const selB = await callMcpText(c, 'slide_variant_select', {
    deckId: deck.id,
    draftId,
    slideId: slide1Id,
    variantId: varB.variantId,
    idempotencyKey: 'sel_b_' + uid(),
  });
  assert.equal(selB.committedToFormalDeck, false);
  assert.deepEqual((await request(owner, `/api/decks/${deck.id}`)).data, origDeckSnapshot);

  // Render & pass Slide 1 review
  const r1B = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: slide1Id });
  const r1BSec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[r1B.meta.renderId];
  const rev1 = await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: slide1Id,
    renderId: r1B.meta.renderId,
    idempotencyKey: 'st_rev1_' + uid(),
    visionAvailable: true,
    visualCode: r1BSec.code,
    visualShape: r1BSec.shape,
    scores: passingScores,
    evidence: ['深色背景与纯白44pt标题对比度极高', '右侧蓝色矢量焦点与左栏文字平衡'],
    critique: '关键页采用方案 B 后视觉张力充足，通过审查。',
    decision: 'pass',
  });
  assert.equal(rev1.outcome, 'passed');

  // Slide 2: test max 2 reworks -> 3rd review escalates to `needs_human_review` and blocks 3rd rework!
  const s2Create = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'st_s2_' + uid(),
    pages: [{ layout: 'content', title: '第2页初稿', body: ['初稿要点一', '初稿要点二'], notes: '第2页讲稿' }],
  });
  const slide2Id = s2Create.slideIds[0] as string;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const ren = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: slide2Id });
    const sec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
      .slideRenders[ren.meta.renderId];
    const lowScores = { expression: 11, hierarchy: 9, composition: 8, graphics: 7, typography: 7, color: 7, creativity: 5, coherence: 3 };
    const rev = await callMcpText(c, 'slide_design_review', {
      deckId: deck.id,
      draftId,
      slideId: slide2Id,
      renderId: ren.meta.renderId,
      idempotencyKey: `st_s2_rev_${attempt}_${uid()}`,
      visionAvailable: true,
      visualCode: sec.code,
      visualShape: sec.shape,
      scores: lowScores,
      evidence: ['图形表达仍偏单薄', '缺乏结构化流程箭头关系'],
      critique: `第 ${attempt} 次看图审查认为图形层次不足`,
      decision: 'rework',
      reworkPlan: '改用原生流程图重构本页',
    });

    if (attempt < 3) {
      assert.equal(rev.outcome, 'rework_required');
      assert.equal(rev.reworkCount, attempt);
      await callMcpText(c, 'slide_redesign', {
        deckId: deck.id,
        draftId,
        slideId: slide2Id,
        idempotencyKey: `st_rds_${attempt}_${uid()}`,
        reason: `第 ${attempt} 次返工重设计构图`,
        compactPage: {
          layout: 'process',
          title: `第2页返工第 ${attempt} 版：原生流程链路`,
          diagram: {
            kind: 'flow',
            direction: 'horizontal',
            nodes: [{ label: '构思规划' }, { label: '逐页渲染' }, { label: '看图审查' }],
          },
          source: '基于内部流程定义',
          notes: '第2页返工后讲稿：三步视觉闭环。',
        },
      });
    } else {
      assert.equal(rev.outcome, 'needs_human_review', 'After 2 reworks, 3rd failing review must escalate to human review');
      assert.equal(rev.reworkCount, 2);
    }
  }

  // Attempting a 3rd automatic rework after reaching reworkCount=2 is blocked!
  const overRework = await callMcpText(
    c,
    'slide_redesign',
    {
      deckId: deck.id,
      draftId,
      slideId: slide2Id,
      idempotencyKey: 'st_over_rds_' + uid(),
      reason: '超限第3次自动返工应被拦截',
      compactPage: { layout: 'content', title: '不应写入', body: ['超限'], notes: '讲稿' },
    },
    true,
  );
  assert.equal(overRework.code, 'REWORK_LIMIT_REACHED');

  // Complete contact sheet & overview review -> draft_finish succeeds and flags reviewRequired=true!
  const sheet = await callMcpImage(c, 'slides_contact_sheet', { deckId: deck.id, draftId });
  const sheetSec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .contactSheets[sheet.meta.contactSheetId];
  await callMcpText(c, 'presentation_visual_review', {
    deckId: deck.id,
    draftId,
    contactSheetId: sheet.meta.contactSheetId,
    idempotencyKey: 'st_ov_' + uid(),
    visionAvailable: true,
    visualCode: sheetSec.code,
    visualShape: sheetSec.shape,
    overallScore: 84,
    rhythmCritique: '深色矢量封面与浅色流程图页形成清晰对比节奏。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '无重复版式', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '主线连贯' },
    decision: 'pass',
  });
  await fetchPng(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/contact-sheet.png`);

  const latestDraft = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  const finished = await callMcpText(c, 'draft_finish', {
    deckId: deck.id,
    draftId,
    expectedVersion: latestDraft.version,
    idempotencyKey: 'st_fin_' + uid(),
  });
  assert.equal(finished.status, 'pending');

  // Human user switches Slide 1 back to Variant A on the `pending` draft via Web API -> formal deck STILL unchanged!
  const webSwitch = (
    await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/variants/select`, {
      slideId: slide1Id,
      variantId: varA.variantId,
      idempotencyKey: 'web_sel_a_' + uid(),
      expectedVersion: finished.version,
    })
  ).data;
  assert.equal(webSwitch.selectedVariantId, varA.variantId);
  assert.equal(webSwitch.committedToFormalDeck, false);
  assert.deepEqual((await request(owner, `/api/decks/${deck.id}`)).data, origDeckSnapshot);

  // Human explicitly approves the pending proposal (confirming reviewedRevision because Slide 2 escalated to human review)
  const propBeforeApply = (await request(owner, `/api/proposals/${draftId}`)).data as Proposal;
  assert.equal(propBeforeApply.reviewRequired, true);
  const applied = (
    await request(owner, `/api/proposals/${draftId}/apply`, {
      idempotencyKey: 'apply_studio_' + uid(),
      expectedVersion: propBeforeApply.version,
      reviewedRevision: origDeckSnapshot.revision,
    })
  ).data;
  assert.equal(applied.deck.slides.length, 2);
  assert.ok(applied.deck.slides[0].elements.some((e: any) => e.text.includes('SuSlide 0.3 视觉设计工作流')));

  // Single-step Undo cleanly restores the exact original 1-slide formal deck!
  assert.ok(applied.proposal.operationId);
  const undone = (
    await request(owner, `/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, {
      idempotencyKey: 'undo_studio_' + uid(),
    })
  ).data;
  assert.equal(undone.deck.slides.length, 1);
  assert.deepEqual(undone.deck.slides[0].elements, origDeckSnapshot.slides[0].elements);
});

test('5. 权限边界、暂停/反馈/人工接管确认、恢复查询与跨账号参考稿隔离', async () => {
  // Reference deck in owner's workspace with confidential copy + outsider's private deck
  let ownerRefDeck = (await request(owner, '/api/decks', { title: '机密项目凤凰参考原稿' })).data as Deck;
  const refSlide = ownerRefDeck.slides[0].id;
  const refOps: Operation[] = [
    {
      type: 'addElement',
      slideId: refSlide,
      element: makeElement({
        id: 'sec_t',
        type: 'text',
        text: '绝密营收数字 543210 万元',
        geometry: { x: 96, y: 64, width: 1000, height: 68, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 36, bold: true },
      }),
    },
    { type: 'setNotes', slideId: refSlide, notes: '绝密谈判底牌备注不可泄露' },
  ];
  ownerRefDeck = (
    await request(owner, `/api/decks/${ownerRefDeck.id}/operations`, {
      idempotencyKey: 'ref_ops_' + uid(),
      readSet: dependenciesFor(ownerRefDeck, refOps),
      ops: refOps,
    })
  ).data.deck as Deck;

  const outsiderPrivateDeck = (await request(outsider, '/api/decks', { title: '外部账号私有文稿' })).data as Deck;
  const targetDeck = (
    await request(editor, '/api/decks', { title: '编辑者当前设计稿', workspaceId: owner.workspaceId })
  ).data as Deck;

  // Cross-account reference analysis MUST be rejected with 403 in both directions!
  await request(
    editor,
    `/api/decks/${targetDeck.id}/visual-reference`,
    { referenceDeckId: outsiderPrivateDeck.id },
    403,
  );
  await request(
    outsider,
    `/api/decks/${outsiderPrivateDeck.id}/visual-reference`,
    { referenceDeckId: ownerRefDeck.id },
    403,
  );
  await request(
    editor,
    `/api/decks/${targetDeck.id}/tasks`,
    {
      idempotencyKey: 'cross_ref_task_' + uid(),
      prompt: '企图跨账号引用外部参考稿',
      scope: { kind: 'deck' },
      designMode: 'fine',
      referenceDeckId: outsiderPrivateDeck.id,
    },
    403,
  );

  // Authorized reference analysis within workspace succeeds for viewer & editor, returning ONLY layout metrics (zero text leakage!)
  const refLayout = (
    await request(viewer, `/api/decks/${targetDeck.id}/visual-reference`, {
      referenceDeckId: ownerRefDeck.id,
    })
  ).data;
  assert.equal(refLayout.contentOnlyExcluded, true);
  assert.ok(refLayout.explanations.length >= 4);
  const refJson = JSON.stringify(refLayout);
  assert.ok(!refJson.includes('凤凰') && !refJson.includes('543210') && !refJson.includes('底牌'));

  // Start a fine workflow created by `editor` on `targetDeck`, citing an active personal style preference of `editor`
  const { client: ec } = await mcpClient(targetDeck.id, editor);
  const seedProp = await callMcpText(ec, 'proposal_create', {
    deckId: targetDeck.id,
    title: '沉淀个人偏好基线提案',
    idempotencyKey: 'pref_prop_' + uid(),
    readSet: [{ targetId: targetDeck.id, field: 'title', version: targetDeck.fieldVersions.title }],
    ops: [{ type: 'renameDeck', title: '编辑者当前设计稿' }],
  });
  const fbRecord = (
    await request(editor, `/api/decks/${targetDeck.id}/learning/feedback`, {
      idempotencyKey: 'pref_fb_' + uid(),
      proposalId: seedProp.proposalId,
      verdict: 'helpful',
      comment: '标题字号保持 34pt 且深蓝高对比留白',
      scope: 'user',
    })
  ).data;
  assert.ok(fbRecord.experienceId);

  const begun = await callMcpText(ec, 'draft_begin', {
    deckId: targetDeck.id,
    title: '人工协同控制草稿',
    idempotencyKey: 'ctrl_begin_' + uid(),
    designMode: 'fine',
  });
  const draftId = begun.draftId as string;

  // Regular external deck-scoped agent (`ec`, authorized only on `targetDeck`) MUST be rejected when trying to read another deck (`ownerRefDeck`)!
  const crossDeckAgentRef = await callMcpText(
    ec,
    'design_plan',
    {
      ...makePlanPayload(targetDeck.id, draftId, 1, false),
      referenceDeckId: ownerRefDeck.id,
      citedExperienceIds: [fbRecord.experienceId],
    },
    true,
  );
  assert.equal(crossDeckAgentRef.code, 'AGENT_SCOPE');

  // Authorized user account (`editor`) CAN analyze `ownerRefDeck` within shared workspace without text leakage,
  // and `ec` CAN reference its own authorized `targetDeck` (or a task-preauthorized referenceProfile) in `design_plan`!
  const editorAuthorizedRef = (
    await request(editor, `/api/decks/${targetDeck.id}/visual-reference`, {
      referenceDeckId: ownerRefDeck.id,
    })
  ).data;
  assert.equal(editorAuthorizedRef.referenceDeckId, ownerRefDeck.id);
  assert.ok(!JSON.stringify(editorAuthorizedRef).includes('543210'));

  const savedPlan = await callMcpText(ec, 'design_plan', {
    ...makePlanPayload(targetDeck.id, draftId, 1, false),
    referenceDeckId: targetDeck.id,
    citedExperienceIds: [fbRecord.experienceId],
  });
  assert.equal(savedPlan.citedPreferences.length, 1);
  assert.match(savedPlan.citedPreferences[0].summary, /34pt/);
  assert.equal(savedPlan.referenceProfile.referenceDeckId, targetDeck.id);

  // Outsider cannot read workflows; viewer/owner can read workflows (reload recovery!) WITHOUT exposing editor's personal preferences!
  await request(outsider, `/api/decks/${targetDeck.id}/visual-workflows`, undefined, 403);
  const recoveredList = (await request(viewer, `/api/decks/${targetDeck.id}/visual-workflows`)).data;
  assert.equal(recoveredList.workflows.length, 1);
  assert.equal(recoveredList.workflows[0].draftId, draftId);
  assert.ok(recoveredList.workflows[0].plan.goal);
  assert.deepEqual(recoveredList.workflows[0].citedPreferences, [], 'Collaborators must not see another user personal citedPreferences');
  assert.equal(recoveredList.workflows[0].citedPreferencesRedacted, true);
  assert.equal(recoveredList.workflows[0].citedPreferenceCount, 1);
  assert.ok(!JSON.stringify(recoveredList).includes('34pt') && !JSON.stringify(recoveredList).includes(fbRecord.experienceId));

  const viewerSingleWf = (await request(viewer, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}`)).data;
  assert.deepEqual(viewerSingleWf.citedPreferences, []);
  assert.ok(!JSON.stringify(viewerSingleWf).includes('34pt'));

  // Workflow creator (`editor`) CAN read their own cited personal preferences
  const editorOwnWf = (await request(editor, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}`)).data;
  assert.equal(editorOwnWf.citedPreferences.length, 1);
  assert.match(editorOwnWf.citedPreferences[0].summary, /34pt/);

  await request(
    viewer,
    `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/control`,
    { idempotencyKey: 'v_pause_' + uid(), action: 'pause' },
    403,
  );
  await request(
    viewer,
    `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/feedback`,
    { idempotencyKey: 'v_fb_' + uid(), comment: '只读成员不能改工作流状态' },
    403,
  );

  // Editor pauses workflow -> Agent writes are blocked with WORKFLOW_PAUSED
  await request(editor, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/control`, {
    idempotencyKey: 'ed_pause_' + uid(),
    action: 'pause',
    reason: '调整品牌配色口径',
  });
  const pausedWrite = await callMcpText(
    ec,
    'slide_create',
    {
      deckId: targetDeck.id,
      draftId,
      idempotencyKey: 'paused_wr_' + uid(),
      pages: [{ layout: 'cover', title: '暂停期间不能写入' }],
    },
    true,
  );
  assert.equal(pausedWrite.code, 'WORKFLOW_PAUSED');

  // Editor submits feedback & resumes -> Agent reads persisted feedback via design_workflow_get and can write again!
  await request(editor, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/feedback`, {
    idempotencyKey: 'ed_fb_' + uid(),
    comment: '封面主标题请强调零停机迁移能力',
    requestRework: false,
  });
  await request(editor, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/control`, {
    idempotencyKey: 'ed_resume_' + uid(),
    action: 'resume',
  });

  const wfState = await callMcpText(ec, 'design_workflow_get', { deckId: targetDeck.id, draftId });
  assert.equal(wfState.control.state, 'active');
  assert.equal(wfState.feedback.length, 1);
  assert.match(wfState.feedback[0].comment, /零停机迁移/);

  const resumedWrite = await callMcpText(ec, 'slide_create', {
    deckId: targetDeck.id,
    draftId,
    idempotencyKey: 'resumed_wr_' + uid(),
    pages: [{ layout: 'cover', title: '零停机平滑迁移方案', notes: '按用户反馈更新标题' }],
  });
  assert.equal(resumedWrite.slideIds.length, 1);

  // Takeover requires explicit `confirm: true`! Once confirmed, Agent writes are locked out with WORKFLOW_HUMAN_TAKEOVER
  await request(
    editor,
    `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/control`,
    { idempotencyKey: 'tk_noconf_' + uid(), action: 'takeover' },
    422,
  );
  await request(editor, `/api/decks/${targetDeck.id}/visual-workflows/${draftId}/control`, {
    idempotencyKey: 'tk_conf_' + uid(),
    action: 'takeover',
    confirm: true,
  });

  const afterTakeoverWrite = await callMcpText(
    ec,
    'draft_update',
    {
      deckId: targetDeck.id,
      draftId,
      expectedVersion: resumedWrite.version,
      idempotencyKey: 'tk_blocked_' + uid(),
      label: '接管后企图继续改写',
      readSet: [],
      ops: [{ type: 'renameDeck', title: '不应改写' }],
    },
    true,
  );
  assert.equal(afterTakeoverWrite.code, 'WORKFLOW_HUMAN_TAKEOVER');

  // After takeover, Agent is ALSO blocked from finishing draft, re-planning, creating/selecting variants, or submitting reviews!
  const afterTakeoverFinish = await callMcpText(
    ec,
    'draft_finish',
    {
      deckId: targetDeck.id,
      draftId,
      expectedVersion: resumedWrite.version,
      idempotencyKey: 'tk_fin_blocked_' + uid(),
    },
    true,
  );
  assert.equal(afterTakeoverFinish.code, 'WORKFLOW_HUMAN_TAKEOVER');

  const afterTakeoverReview = await callMcpText(
    ec,
    'slide_design_review',
    {
      deckId: targetDeck.id,
      draftId,
      slideId: resumedWrite.slideIds[0],
      renderId: 'render_dummy',
      idempotencyKey: 'tk_rev_blocked_' + uid(),
      visionAvailable: false,
      scores: passingScores,
      evidence: ['接管后禁止提交审查', '请求应当被拦截'],
      critique: '人工接管后禁止 Agent 继续评价',
      decision: 'pass',
    },
    true,
  );
  assert.equal(afterTakeoverReview.code, 'WORKFLOW_HUMAN_TAKEOVER');

  const afterTakeoverPlan = await callMcpText(
    ec,
    'design_plan',
    makePlanPayload(targetDeck.id, draftId, 1, false),
    true,
  );
  assert.equal(afterTakeoverPlan.code, 'WORKFLOW_HUMAN_TAKEOVER');

  // Deleting proposals & deck cascades visual_workflows & visual_workflow_requests cleanly without orphan records
  await db.query('DELETE FROM proposals WHERE deck_id=$1', [targetDeck.id]);
  await db.query('DELETE FROM operations WHERE deck_id=$1', [targetDeck.id]);
  await db.query('DELETE FROM decks WHERE id=$1', [targetDeck.id]);
  const remain = await db.query('SELECT count(*)::int AS n FROM visual_workflows WHERE draft_id=$1', [draftId]);
  assert.equal(remain.rows[0].n, 0);
});

test('6. 安全与一致性回归：总览防子集/重复/反序冒充、改计划禁删已写页、可见页脚变更失效人工认可、同文稿页级参考隔离与人工选候选原授权校验', async () => {
  // Part A: Whole-deck overview prevents single-page subset, duplicate, reversed order, plan-shrink bypass, and invalidates humanApproved on modification
  const deck = (await request(owner, '/api/decks', { title: '安全门禁与签名一致性回归' })).data as Deck;
  const { client: c } = await mcpClient(deck.id);

  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '安全回归草稿',
    idempotencyKey: 'sec_begin_' + uid(),
    designMode: 'fine',
  });
  const draftId = begun.draftId as string;
  await callMcpText(c, 'design_plan', makePlanPayload(deck.id, draftId, 2, false));

  // Draft & pass Slide 1
  const s1Res = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'sec_s1_' + uid(),
    pages: [{ layout: 'cover', title: '安全回归第1页', subtitle: '主标题与副标题', notes: '第1页讲稿备注' }],
  });
  const s1Id = s1Res.slideIds[0] as string;
  const r1 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  const r1Sec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0].secrets
    .slideRenders[r1.meta.renderId];
  await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    renderId: r1.meta.renderId,
    idempotencyKey: 'sec_rev1_' + uid(),
    visionAvailable: true,
    visualCode: r1Sec.code,
    visualShape: r1Sec.shape,
    scores: passingScores,
    evidence: ['封面主次分明', '对比度充足'],
    critique: '第1页通过视觉审查。',
    decision: 'pass',
  });

  // Write Slide 2 (not yet reviewed!), then attempt to shrink design_plan to 1 slide to drop Slide 2 and bypass reviewing it!
  const s2Res = await callMcpText(c, 'slide_create', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'sec_s2_' + uid(),
    pages: [{ layout: 'content', title: '安全回归第2页', body: ['核心论据A', '核心论据B'], notes: '第2页讲稿备注' }],
  });
  const s2Id = s2Res.slideIds[0] as string;

  const shrinkPlanBypass = await callMcpText(
    c,
    'design_plan',
    makePlanPayload(deck.id, draftId, 1, false),
    true,
  );
  assert.equal(shrinkPlanBypass.code, 'CANNOT_DROP_WRITTEN_SLIDE');

  // Review Slide 2 with visionAvailable=false -> needs_human_review, then human approves Slide 2 via approve_slide_review
  const r2 = await callMcpImage(c, 'slide_render', { deckId: deck.id, draftId, slideId: s2Id });
  await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s2Id,
    renderId: r2.meta.renderId,
    idempotencyKey: 'sec_rev2_unavail_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['版心结构对齐正常', '正文留白充足无溢出'],
    critique: '转交人工确认签名绑定。',
    decision: 'pass',
  });

  await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/control`, {
    idempotencyKey: 'approve_s2_' + uid(),
    action: 'approve_slide_review',
    slideId: s2Id,
  });
  let wfSnap = (await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}`)).data;
  assert.equal(wfSnap.slides[1].humanApproved, true);

  // Subset, duplicate, and reversed-order slides_contact_sheet attempts MUST all fail!
  for (const badSlideIds of [[s1Id], [s1Id, s1Id], [s2Id, s1Id]]) {
    const badSheet = await c.callTool({
      name: 'slides_contact_sheet',
      arguments: { deckId: deck.id, draftId, slideIds: badSlideIds },
    });
    assert.equal(Boolean(badSheet.isError), true, `Expected bad slideIds ${JSON.stringify(badSlideIds)} to be rejected`);
    const errPayload = JSON.parse((badSheet.content as { type: string; text?: string }[])[0].text!);
    assert.equal(errPayload.code, 'INVALID_CONTACT_SHEET_SLIDES');
  }

  // Changing visible footer on the draft alters Slide 2's visual signature -> automatically clears humanApproved and blocks contact sheet until re-reviewed!
  const dBeforeFooter = await callMcpText(c, 'draft_get', { deckId: deck.id, draftId });
  await callMcpText(c, 'draft_update', {
    deckId: deck.id,
    draftId,
    expectedVersion: dBeforeFooter.version,
    idempotencyKey: 'upd_footer_' + uid(),
    label: '更新整稿页脚触发可见签名失效',
    readSet: [{ targetId: deck.id, field: 'footer', version: 1 }],
    ops: [
      {
        type: 'setFooter',
        footer: { ...defaultFooter, text: '机密审阅页脚', showSlideNumber: true, showOnFirstSlide: false },
      },
    ],
  });

  wfSnap = (await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}`)).data;
  assert.equal(wfSnap.slides[1].humanApproved, false, 'Modifying visible footer must clear humanApproved on affected slide');

  const sheetAfterFooterChange = await c.callTool({
    name: 'slides_contact_sheet',
    arguments: { deckId: deck.id, draftId },
  });
  assert.equal(Boolean(sheetAfterFooterChange.isError), true);
  assert.equal(
    JSON.parse((sheetAfterFooterChange.content as { type: string; text?: string }[])[0].text!).code,
    'SLIDE_REVIEW_INCOMPLETE',
  );

  // Part B: Same-deck page-scoped reference analysis (`scopedDeck`) + Human variant selection enforces original page-scoped agent credential!
  let twoPageDeck = (await request(owner, '/api/decks', { title: '页级授权隔离验证稿' })).data as Deck;
  const page1Id = twoPageDeck.slides[0].id;
  const page2Id = 'scoped_p2_' + uid().slice(0, 8);
  const setupOps: Operation[] = [
    {
      type: 'addElement',
      slideId: page1Id,
      element: makeElement({
        id: 'p1_narrow_margin',
        type: 'text',
        text: '未授权第1页窄边距元素',
        geometry: { x: 42, y: 60, width: 900, height: 60, rotation: 0 },
      }),
    },
    {
      type: 'addSlide',
      slideId: page2Id,
      name: '授权第2页',
      elements: [
        makeElement({
          id: 'p2_wide_margin',
          type: 'text',
          text: '授权第2页宽边距元素',
          geometry: { x: 164, y: 80, width: 820, height: 60, rotation: 0 },
        }),
      ],
    },
  ];
  twoPageDeck = (
    await request(owner, `/api/decks/${twoPageDeck.id}/operations`, {
      idempotencyKey: 'setup_2p_' + uid(),
      readSet: dependenciesFor(twoPageDeck, setupOps),
      ops: setupOps,
    })
  ).data.deck as Deck;

  // Agent credential scoped ONLY to [page2Id]
  const { client: scopedClient } = await mcpClient(twoPageDeck.id, owner, [page2Id]);
  const sameDeckRef = await callMcpText(scopedClient, 'reference_layout_analyze', {
    deckId: twoPageDeck.id,
    referenceDeckId: twoPageDeck.id,
  });
  assert.equal(sameDeckRef.slideCount, 1, 'Same-deck reference analysis must respect page-scoped agent slideIds');
  assert.equal(sameDeckRef.margins.leftPx, 164, 'Unauthorized Slide 1 margin (42px) must not leak into page-scoped profile');

  // Create a fine draft + native-table variant under the [page2Id]-scoped agent
  const scopedBegun = await callMcpText(scopedClient, 'draft_begin', {
    deckId: twoPageDeck.id,
    title: '单页范围候选草稿',
    idempotencyKey: 'sc_begin_' + uid(),
    designMode: 'fine',
  });
  const scopedDraftId = scopedBegun.draftId as string;
  const scopedPlan = makePlanPayload(twoPageDeck.id, scopedDraftId, 1, false);
  (scopedPlan.slides[0] as any).slideId = page2Id;
  await callMcpText(scopedClient, 'design_plan', scopedPlan);

  let tblCellSeq = 0;
  const nativeTbl = createTable('var_native_tbl', 2, 2, () => `vtc_${++tblCellSeq}`);
  nativeTbl.geometry = { x: 88, y: 190, width: 680, height: 180, rotation: 0 };
  nativeTbl.table!.rows[0].cells[0].text = '指标项';
  nativeTbl.table!.rows[0].cells[1].text = '实测值';
  nativeTbl.table!.rows[1].cells[0].text = '可用性';
  nativeTbl.table!.rows[1].cells[1].text = '99.99%';

  const scopedVars = await callMcpText(scopedClient, 'slide_variant_create', {
    deckId: twoPageDeck.id,
    draftId: scopedDraftId,
    slideId: page2Id,
    idempotencyKey: 'sc_vars_' + uid(),
    variants: [
      {
        label: '原生表格与连接线方案',
        rationale: '验证含原生表格、连接线、组合与背景的读依赖完整性',
        freeformPage: {
          background: '#F8FAFC',
          notes: '包含原生表格与连接线的候选方案',
          elements: [
            makeElement({
              id: 'vt_h',
              type: 'text',
              name: '标题',
              text: '原生表格与连接线构图验证',
              geometry: { x: 88, y: 64, width: 920, height: 64, rotation: 0 },
              style: { ...defaultStyle, fontSizePt: 32, bold: true },
            }),
            nativeTbl,
            makeElement({
              id: 'vt_node1',
              type: 'roundRect',
              name: '节点A',
              text: '采集',
              geometry: { x: 820, y: 200, width: 150, height: 72, rotation: 0 },
            }),
            makeElement({
              id: 'vt_node2',
              type: 'roundRect',
              name: '节点B',
              text: '聚合',
              geometry: { x: 1030, y: 200, width: 150, height: 72, rotation: 0 },
            }),
            makeElement({
              id: 'vt_edge',
              type: 'line',
              name: '箭头',
              connector: {
                start: { objectId: 'vt_node1', anchor: 'right' },
                end: { objectId: 'vt_node2', anchor: 'left' },
                endArrow: true,
              },
            }),
          ],
          groups: [{ id: 'vt_grp', name: '双节点组', objectIds: ['vt_node1', 'vt_node2'] }],
        },
      },
    ],
  });
  const validScopedVarId = scopedVars.variants[0].variantId as string;

  // Inject a rogue variant entry targeting unauthorized `page1Id` in DB to prove human `/variants/select` enforces original agent scope!
  const wfRowRes = await db.query('SELECT record FROM visual_workflows WHERE draft_id=$1', [scopedDraftId]);
  const tamperedRecord = wfRowRes.rows[0].record;
  tamperedRecord.variantsBySlide[page1Id] = [
    {
      ...tamperedRecord.variantsBySlide[page2Id][0],
      variantId: 'var_rogue_unauth_p1',
      slideId: page1Id,
    },
  ];
  await db.query('UPDATE visual_workflows SET record=$2 WHERE draft_id=$1', [scopedDraftId, tamperedRecord]);

  const unauthHumanSelect = await request(
    owner,
    `/api/decks/${twoPageDeck.id}/visual-workflows/${scopedDraftId}/variants/select`,
    {
      slideId: page1Id,
      variantId: 'var_rogue_unauth_p1',
      idempotencyKey: 'rogue_sel_' + uid(),
    },
    403,
  );
  assert.equal(unauthHumanSelect.data.code, 'AGENT_SCOPE');

  // Authorized human selection on `page2Id` (with native table + connector + group + background) succeeds cleanly without touching formal deck!
  const authHumanSelect = (
    await request(owner, `/api/decks/${twoPageDeck.id}/visual-workflows/${scopedDraftId}/variants/select`, {
      slideId: page2Id,
      variantId: validScopedVarId,
      idempotencyKey: 'ok_scoped_sel_' + uid(),
    })
  ).data;
  assert.equal(authHumanSelect.selectedVariantId, validScopedVarId);
  assert.equal(authHumanSelect.committedToFormalDeck, false);

  // Stopping the draft blocks Agent from any further review, variant switch, or finish!
  await request(owner, `/api/proposals/${scopedDraftId}/stop`, { idempotencyKey: 'stop_sc_' + uid() });
  const afterStopSelect = await callMcpText(
    scopedClient,
    'slide_variant_select',
    {
      deckId: twoPageDeck.id,
      draftId: scopedDraftId,
      slideId: page2Id,
      variantId: validScopedVarId,
      idempotencyKey: 'after_stop_sel_' + uid(),
    },
    true,
  );
  assert.equal(afterStopSelect.code, 'DRAFT_CLOSED');

  // Part C: "两个同面积色块+文字" or critique admitting "缺乏创意" cannot score high / pass, gives concrete rework suggestions,
  // and if unpassed after max reworks, blocks auto-approval and never pretends visual completion (`stage === 'human_review'`)!
  const cardBlockDeck = (await request(owner, '/api/decks', { title: '防同面积色块高分放行验证' })).data as Deck;
  await request(owner, `/api/decks/${cardBlockDeck.id}/auto-approve`, { enabled: true });
  const { client: cbClient } = await mcpClient(cardBlockDeck.id);
  const cbBegun = await callMcpText(cbClient, 'draft_begin', {
    deckId: cardBlockDeck.id,
    title: '同面积双色块拦截草稿',
    idempotencyKey: 'cb_begin_' + uid(),
    designMode: 'fine',
  });
  const cbDraftId = cbBegun.draftId as string;
  await callMcpText(cbClient, 'design_plan', makePlanPayload(cardBlockDeck.id, cbDraftId, 1, false));

  // Write Slide 1 as "两个同面积色块+文字" (2 equal-area colored rectangles + plain text)
  const cbSlideId = cardBlockDeck.slides[0].id;
  const cbDraft1 = await callMcpText(cbClient, 'draft_get', { deckId: cardBlockDeck.id, draftId: cbDraftId });
  const twoBlockOps: Operation[] = [
    {
      type: 'addElement',
      slideId: cbSlideId,
      element: makeElement({
        id: 'cb_title',
        type: 'text',
        text: '首页平铺两个同面积色块',
        geometry: { x: 88, y: 56, width: 1000, height: 60, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 34, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: cbSlideId,
      element: makeElement({
        id: 'cb_block_left',
        type: 'roundRect',
        text: '左侧等面积色块说明文字',
        geometry: { x: 88, y: 170, width: 530, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#E2E8F0', fontSizePt: 20 },
      }),
    },
    {
      type: 'addElement',
      slideId: cbSlideId,
      element: makeElement({
        id: 'cb_block_right',
        type: 'roundRect',
        text: '右侧等面积色块说明文字',
        geometry: { x: 662, y: 170, width: 530, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#E2E8F0', fontSizePt: 20 },
      }),
    },
    { type: 'setNotes', slideId: cbSlideId, notes: '首页讲稿说明：测试两个同面积色块拦截。' },
  ];
  await callMcpText(cbClient, 'draft_update', {
    deckId: cardBlockDeck.id,
    draftId: cbDraftId,
    expectedVersion: cbDraft1.version,
    idempotencyKey: 'cb_write_' + uid(),
    label: '写入两个同面积色块与文字',
    readSet: dependenciesFor(cardBlockDeck, twoBlockOps),
    ops: twoBlockOps,
  });

  // Model inflates self-scores to 88/100 and sets decision='pass' while admitting lack of creativity -> MUST NOT PASS!
  for (let attempt = 1; attempt <= 3; attempt++) {
    const cbRen = await callMcpImage(cbClient, 'slide_render', {
      deckId: cardBlockDeck.id,
      draftId: cbDraftId,
      slideId: cbSlideId,
    });
    const cbSec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [cbDraftId])).rows[0].secrets
      .slideRenders[cbRen.meta.renderId];
    const cbRev = await callMcpText(cbClient, 'slide_design_review', {
      deckId: cardBlockDeck.id,
      draftId: cbDraftId,
      slideId: cbSlideId,
      renderId: cbRen.meta.renderId,
      idempotencyKey: `cb_rev_${attempt}_${uid()}`,
      visionAvailable: true,
      visualCode: cbSec.code,
      visualShape: cbSec.shape,
      scores: passingScores,
      evidence: ['画面为左右两个同面积色块加文字', '文字本身清晰无遮挡'],
      critique: '版面由两个同面积色块加文字组成，整体缺乏创意，但文字没有溢出。',
      decision: 'pass',
    });
    assert.equal(cbRev.visualAccepted, false, 'Two equal-area blocks admitting lack of creativity must never be visualAccepted');
    assert.ok(cbRev.calibratedScore < 75, `Expected calibratedScore < 75, got ${cbRev.calibratedScore}`);
    assert.ok(Array.isArray(cbRev.reworkSuggestions) && cbRev.reworkSuggestions.length >= 1);
    assert.match(cbRev.reworkSuggestions.join(' '), /slide_redesign|非对称|editorial/);
    if (attempt < 3) {
      assert.equal(cbRev.outcome, 'rework_required');
      assert.match(cbRev.nextAction, /返工建议/);
    } else {
      assert.equal(cbRev.outcome, 'needs_human_review');
    }
  }

  const cbSheet = await callMcpImage(cbClient, 'slides_contact_sheet', { deckId: cardBlockDeck.id, draftId: cbDraftId });
  const cbSheetSec = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [cbDraftId])).rows[0].secrets
    .contactSheets[cbSheet.meta.contactSheetId];
  const cbOv = await callMcpText(cbClient, 'presentation_visual_review', {
    deckId: cardBlockDeck.id,
    draftId: cbDraftId,
    contactSheetId: cbSheet.meta.contactSheetId,
    idempotencyKey: 'cb_ov_' + uid(),
    visionAvailable: true,
    visualCode: cbSheetSec.code,
    visualShape: cbSheetSec.shape,
    overallScore: 82,
    rhythmCritique: '单页字号与配色统一，转交人工裁决。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '共一页无跨页重复', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '配色一致' },
    decision: 'pass',
  });
  assert.equal(cbOv.visualAccepted, false, 'Overview must not claim visualAccepted when slide visual evidence did not pass');

  const cbLatest = await callMcpText(cbClient, 'draft_get', { deckId: cardBlockDeck.id, draftId: cbDraftId });
  const cbFinished = await callMcpText(cbClient, 'draft_finish', {
    deckId: cardBlockDeck.id,
    draftId: cbDraftId,
    expectedVersion: cbLatest.version,
    idempotencyKey: 'cb_fin_' + uid(),
  });
  assert.match(cbFinished.progress.label, /人工复核|禁止自动批准/);

  const cbWfAfterFinish = (await request(owner, `/api/decks/${cardBlockDeck.id}/visual-workflows/${cbDraftId}`)).data;
  assert.equal(cbWfAfterFinish.stage, 'human_review', 'Workflow must remain in human_review, never pretend ready');

  const cbProp = (await request(owner, `/api/proposals/${cbDraftId}`)).data as Proposal;
  assert.equal(cbProp.reviewRequired, true);
  const cbBlockedAuto = await request(
    owner,
    `/api/proposals/${cbDraftId}/apply`,
    {
      idempotencyKey: 'cb_auto_blocked_' + uid(),
      expectedVersion: cbProp.version,
      autoApproved: true,
    },
    409,
  );
  assert.equal(cbBlockedAuto.data.code, 'REVIEW_REQUIRED');
});
