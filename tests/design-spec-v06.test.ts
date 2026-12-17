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
import {
  attachedLine,
  dependenciesFor,
  makeElement,
  defaultStyle,
  nativeIconIds,
  nativeResearchDiagramIds,
  type Deck,
  type Operation,
} from '@suslide/document';
import { visualDesignPrompt } from '../apps/api/src/task-governance.ts';
import { summarizeVisualWorkflow, type VisualWorkflowRecord } from '../apps/api/src/visual-workflow.ts';
import { buildVisualDesignSpecPanelView } from '../apps/web/src/designSpecPanelModel.ts';
import {
  buildDesignResourceClipboardPayload,
  compileResourceThumbnailModel,
  filterDesignResources,
} from '../apps/web/src/designResourceModel.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_spec06_' + uid();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mappt-spec06-'));
const fixtureBin = path.join(root, 'codex-spec06-fixture.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let owner: User;
let editor: User;
let viewer: User;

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

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 's06_' + uid().slice(0, 14),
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
  const cred = (await request(user, `/api/decks/${deckId}/agents`, { name: 'v0.6 设计规范测试 Agent', slideIds })).data;
  const c = new Client({ name: 'spec-v06-test', version: '1.0' });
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
      throw new Error('v0.6 API server exited early: ' + fs.readFileSync(path.join(root, 'api.log'), 'utf8'));
    }
    try {
      const r = await fetch(base + '/api/agent-runner', {
        headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN },
      });
      return r.ok && (await r.json()).available === true;
    } catch {
      return false;
    }
  }, 'v0.6 API server did not become ready');

  owner = await registerUser('规范所有者');
  editor = await registerUser('规范编辑者');
  viewer = await registerUser('规范查看者');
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

test('1. 任务指引与 v0.5 design_start 兼容：覆盖中文科研报告、数据汇报与双候选去同骨架指引，单页一步启动携带 slideSpec 且无额外回合', async () => {
  const studioPrompt = visualDesignPrompt(
    {
      deckId: 'd_demo',
      prompt: '制作一份中文科研报告封面',
      designMode: 'studio',
      blockMode: true,
    },
    {
      authorizedSlides: [{ id: 's_cover', blank: true }],
      singleBlankCoverSlideId: 's_cover',
      contextId: 'ctx_1',
      deckStyleNorm: {
        background: '#F8FAFC',
        heading: '#0F172A',
        text: '#334155',
        accent: '#2563EB',
        headingFont: 'Noto Sans SC',
        bodyFont: 'Noto Sans SC',
      },
    },
  );

  assert.ok(studioPrompt.includes('首轮第 1 个工具调用直接执行 design_start'));
  assert.ok(studioPrompt.includes('中文科研报告'));
  assert.ok(studioPrompt.includes('数据汇报'));
  assert.ok(studioPrompt.includes('同骨架'));
  assert.ok(studioPrompt.includes('当前文稿既有主题规范基线'));

  const deck = (await request(owner, '/api/decks', { title: 'v0.6 单页极速兼容测试' })).data as Deck;
  const slideId = deck.slides[0].id;
  const { client: c } = await mcpClient(deck.id, editor);

  const started = await callMcpText(c, 'design_start', {
    deckId: deck.id,
    slideId,
    idempotencyKey: 'ds_v06_' + uid(),
    designMode: 'studio',
    title: '量子纠错表面码实验进展\n2026 年度学术报告',
    direction: 'left-hero',
  });
  assert.equal(started.slideSpec.rhythm, 'whitespace');
  assert.equal(started.slideSpec.compositionType, 'cover-hero');
  assert.ok(started.slideSpec.targetWhitespace.min >= 0.45);
});

test('2. 多页科研/数据规范、studio 双候选骨架相似提示、权限边界隔离与 VisualDesignPanel 视图模型', async () => {
  let deck = (await request(owner, '/api/decks', { title: 'v0.6 多页科研与权限验证稿' })).data as Deck;
  const s1Id = deck.slides[0].id;
  deck = await editFormalDeck(deck, [
    {
      type: 'addSlide',
      slideId: 's2_body',
      name: '第 2 页',
      background: '#F8FAFC',
      elements: [],
    },
    {
      type: 'addSlide',
      slideId: 's3_secret',
      name: '第 3 页未授权机密页',
      background: '#F8FAFC',
      elements: [
        makeElement({
          id: 'sec_el',
          type: 'text',
          name: '机密标题',
          text: '未授权绝密财务预测 9980 万',
          geometry: { x: 88, y: 80, width: 600, height: 60, rotation: 0 },
          style: { ...defaultStyle, fontSizePt: 32, bold: true, color: '#0F172A' },
        }),
      ],
    },
  ]);

  // Scoped agent ONLY authorized for [s1Id, 's2_body'], NOT 's3_secret'!
  const { client: c } = await mcpClient(deck.id, editor, [s1Id, 's2_body']);
  const ctx = await callMcpText(c, 'task_context', {
    deckId: deck.id,
    prompt: '设计两页科研机理与实验对比页面',
  });
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    title: '科研两页草稿',
    idempotencyKey: 'beg_' + uid(),
    contextId: ctx.id,
    designMode: 'studio',
    blockMode: true,
  });
  const draftId = begun.draftId as string;

  const planRes = await callMcpText(c, 'design_plan', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'plan_' + uid(),
    designMode: 'studio',
    blockMode: true,
    goal: '科研实验课题：展示机理假设与实验对照组对比',
    audience: '课题评审专家',
    storyline: '机理焦点页 → 相邻机理对照页',
    palette: {
      name: '科研冷灰蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '清晰展示科研拓扑与图表',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 42,
      slideTitlePt: 30,
      bodyPt: 16,
      rationale: '统一无衬线学术层级',
    },
    slides: [
      {
        slideId: s1Id,
        title: '反应动力学双路径焦点机理',
        intent: '建立核心催化路径主张',
        composition: '左文右图双栏焦点',
        evidence: 'DFT 计算结果',
        keySlide: true,
        rhythm: 'focus',
        compositionType: 'asymmetric-split',
        primaryMessage: '双位点协同催化使反应能垒下降 38%',
        visualRole: '左侧核心论断，右侧催化拓扑焦点',
        candidates: [
          { id: 'ca', label: '方案A', composition: '左文右拓扑', focalType: 'diagram' },
          { id: 'cb', label: '方案B', composition: '异构候选', focalType: 'split' },
        ],
        selectedCandidateId: 'ca',
      },
      {
        slideId: 's2_body',
        title: '副反应路径对照与边界条件',
        intent: '对比温度区间对副产物选择性的影响',
        composition: '结构化对照说明',
        evidence: '原位光谱实验记录',
        candidates: [{ id: 'c2', label: '对照方案', composition: '分栏对照', focalType: 'split' }],
        selectedCandidateId: 'c2',
      },
    ],
  });

  assert.equal(planRes.designSpec.domainProfile, 'research');
  assert.equal(planRes.designSpec.slides.length, 2);
  assert.equal(planRes.activeSlideSpec.rhythm, 'focus');
  assert.equal(planRes.activeSlideSpec.primaryMessage, '双位点协同催化使反应能垒下降 38%');

  // Build 2 studio variants on s1Id that ONLY swap colors at the exact same coordinates!
  await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    idempotencyKey: 'sbp_' + uid(),
    variants: [
      {
        variantId: 'var_a',
        variantLabel: '方案A·蓝系右图',
        rationale: '浅底蓝框',
        blocks: [
          { id: 'title', title: '标题块', intent: '核心结论' },
          { id: 'visual', title: '视觉块', intent: '右侧卡片' },
        ],
      },
      {
        variantId: 'var_b',
        variantLabel: '方案B·仅换绿系同位',
        rationale: '同位置换色',
        blocks: [
          { id: 'title', title: '标题块', intent: '核心结论' },
          { id: 'visual', title: '视觉块', intent: '右侧同位卡片' },
        ],
      },
    ],
  });

  for (const [vid, fillHex, accentHex, textSuffix] of [
    ['var_a', '#DBEAFE', '#2563EB', 'A'],
    ['var_b', '#D1FAE5', '#059669', 'B'],
  ] as const) {
    await callMcpText(c, 'block_update', {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      variantId: vid,
      blockId: 'title',
      idempotencyKey: `t_${vid}_` + uid(),
      compact: true,
      items: [
        { type: 'text', text: `双位点协同催化能垒下降 ${textSuffix}`, x: 88, y: 54, w: 880, h: 56, fontSizePt: 30, bold: true, color: '#0F172A' },
      ],
    });
    await callMcpText(c, 'block_update', {
      deckId: deck.id,
      draftId,
      slideId: s1Id,
      variantId: vid,
      blockId: 'visual',
      idempotencyKey: `v_${vid}_` + uid(),
      compact: true,
      items: [
        { type: 'roundRect', text: '左路径卡片：主反应过渡态稳定', x: 88, y: 170, w: 360, h: 340, fill: fillHex, color: '#0F172A', fontSizePt: 18 },
        { type: 'roundRect', text: '右路径焦点卡片：副反应受空间位阻显著抑制', x: 488, y: 170, w: 530, h: 340, fill: fillHex, color: '#0F172A', fontSizePt: 18 },
        { type: 'ellipse', text: '', x: 1052, y: 260, w: 136, h: 136, fill: accentHex },
      ],
    });
  }

  // slide_variant_compare succeeds (not byte-identical) AND returns similar_skeleton warning + research suggestions!
  const cmpRes = await callMcpText(c, 'slide_variant_compare', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
  });
  assert.equal(cmpRes.skeletonComparison.status, 'similar_skeleton');
  assert.equal(cmpRes.skeletonComparison.colorOnlySwap, true);
  assert.ok(Array.isArray(cmpRes.differentiationSuggestions) && cmpRes.differentiationSuggestions.length >= 2);
  assert.ok(cmpRes.differentiationSuggestions.some((s: string) => s.includes('科研报告')));

  // Select var_a and review s1Id (visionAvailable: false -> needs_human_review, non-blocking)
  await callMcpText(c, 'slide_variant_select', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    variantId: 'var_a',
    idempotencyKey: 'sel_' + uid(),
  });
  const ren1 = await callMcpText(c, 'slide_render', { deckId: deck.id, draftId, slideId: s1Id });
  const rev1 = await callMcpText(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1Id,
    renderId: ren1.renderId,
    idempotencyKey: 'rev1_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['左侧标题清晰', '双栏卡片边界无溢出'],
    critique: '第一页排版整洁，主次结论明确。',
    decision: 'pass',
  });
  assert.ok(rev1.specCheck);
  assert.equal(rev1.specCheck.plannedRhythm, 'focus');

  // Now draw s2_body with the EXACT SAME 2-card + focal ellipse skeleton + rogue bright yellow (#FACC15) -> triggers specHints!
  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: 's2_body',
    idempotencyKey: 's2_t_' + uid(),
    plan: [
      { id: 'title', title: '标题', intent: '副反应结论' },
      { id: 'cards', title: '双卡', intent: '对照卡片' },
    ],
    blockId: 'title',
    items: [
      { type: 'text', text: '副反应路径温度边界对照', x: 88, y: 54, w: 880, h: 56, fontSizePt: 30, bold: true, color: '#0F172A' },
    ],
  });
  const s2Last = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId: 's2_body',
    blockId: 'cards',
    idempotencyKey: 's2_c_' + uid(),
    compact: true,
    items: [
      { type: 'roundRect', text: '低温区对照：副产物占比低于 3%', x: 88, y: 170, w: 360, h: 340, fill: '#FACC15', color: '#0F172A', fontSizePt: 18 },
      { type: 'roundRect', text: '高温区焦点对照：空间位阻效应显著减弱', x: 488, y: 170, w: 530, h: 340, fill: '#DBEAFE', color: '#0F172A', fontSizePt: 18 },
      { type: 'ellipse', text: '', x: 1052, y: 260, w: 136, h: 136, fill: '#2563EB' },
    ],
  });
  const hintCodes = (s2Last.slideMetrics.specHints ?? []).map((h: any) => h.code);
  assert.ok(hintCodes.includes('STYLE_PALETTE_DRIFT'), `Expected STYLE_PALETTE_DRIFT in block_update specHints, got ${hintCodes}`);
  assert.ok(hintCodes.includes('ADJACENT_ISOMORPHIC_LAYOUT'), `Expected ADJACENT_ISOMORPHIC_LAYOUT in block_update specHints, got ${hintCodes}`);
  assert.ok(hintCodes.includes('CONSECUTIVE_CARD_LAYOUTS'), `Expected CONSECUTIVE_CARD_LAYOUTS in block_update specHints, got ${hintCodes}`);

  // Verify narrow-scoped Agent cannot see s3_secret via MCP design_workflow_get, and allowedSlideIds=['s2_body'] hides s1Id too
  const wfForScopedAgent = await callMcpText(c, 'design_workflow_get', { deckId: deck.id, draftId });
  const serializedAgentWf = JSON.stringify(wfForScopedAgent);
  assert.ok(!serializedAgentWf.includes('9980'), 'Unauthorized s3_secret content must NEVER leak into workflow summary');
  assert.ok(!serializedAgentWf.includes('s3_secret'), 'Unauthorized s3_secret slideId must NEVER leak into workflow summary');

  const rawRow = (
    await db.query<{ record: VisualWorkflowRecord }>('SELECT record FROM visual_workflows WHERE draft_id=$1', [draftId])
  ).rows[0].record;
  const s2OnlySummary = summarizeVisualWorkflow(rawRow, viewer.id, { allowedSlideIds: ['s2_body'] });
  assert.equal(s2OnlySummary.slides.length, 1);
  assert.equal(s2OnlySummary.designSpec?.slides.length, 1);
  assert.equal(s2OnlySummary.designSpec?.slides[0].slideId, 's2_body');
  assert.ok(!JSON.stringify(s2OnlySummary).includes('双位点协同催化使反应能垒下降'), 'Scoped summary must not leak s1Id');
  assert.equal(Object.keys(s2OnlySummary.variantComparisons).length, 0);

  // Verify Web HTTP `/api/decks/:id/visual-workflows` feeds real data into `VisualDesignPanel` view model
  const webList = (await request(viewer, `/api/decks/${deck.id}/visual-workflows`)).data;
  assert.equal(webList.workflows.length, 1);
  const webWf = webList.workflows[0];
  assert.ok(webWf.designSpec);
  assert.ok(webWf.specEvaluation);
  assert.equal(webWf.variantComparisons[s1Id].status, 'similar_skeleton');

  // Full deck viewer sees the 2 planned slides with Chinese rhythm, live whitespace, deviations & candidate diff
  const fullPanelView = buildVisualDesignSpecPanelView(webWf, deck);
  assert.ok(fullPanelView);
  assert.equal(fullPanelView!.domainLabel, '科研与学术报告');
  assert.equal(fullPanelView!.slideItems.length, 2);
  assert.equal(fullPanelView!.slideItems[0].rhythmLabel, '焦点');
  assert.equal(fullPanelView!.slideItems[0].variantComparison?.status, 'similar_skeleton');
  assert.ok(fullPanelView!.slideItems[1].measuredWhitespaceText?.includes('实测留白'));
  const panelDevLabels = fullPanelView!.slideItems[1].deviations.map(d => d.shortLabel);
  assert.ok(panelDevLabels.includes('相邻同构'));
  assert.ok(panelDevLabels.includes('连续卡片'));
  assert.ok(panelDevLabels.includes('配色偏离'));

  // Explicit page-restricted viewer (allowedSlideIds: ['s2_body']) never leaks s1Id title/message/variants in panel view
  const scopedPanelView = buildVisualDesignSpecPanelView(webWf, deck, { allowedSlideIds: ['s2_body'] });
  assert.ok(scopedPanelView);
  assert.equal(scopedPanelView!.slideItems.length, 1);
  assert.equal(scopedPanelView!.slideItems[0].boundSlideId, 's2_body');
  assert.ok(!JSON.stringify(scopedPanelView).includes('双位点协同催化使反应能垒下降'));

  // Legacy v0.3-v0.5 workflow summary (missing designSpec / specEvaluation / variantComparisons / authorizedSlideIds) degrades gracefully
  const legacyWf = {
    ...webWf,
    designSpec: undefined,
    specEvaluation: undefined,
    variantComparisons: undefined,
    authorizedSlideIds: undefined,
  };
  const legacyView = buildVisualDesignSpecPanelView(legacyWf, deck);
  assert.ok(legacyView);
  assert.equal(legacyView!.slideItems.length, 2);
  // Slide 1 had a review (`rev1`), so legacy fallback uses real hardCheck whitespaceRatio instead of bogus 100% or undefined
  assert.ok(
    legacyView!.slideItems[0].measuredWhitespaceText &&
      !legacyView!.slideItems[0].measuredWhitespaceText.includes('100%'),
  );
});

test('3. 初始正式稿仅 1 页时，已完成的三页 pending 未采纳提案在工作台 visual-spec-strip 完整展示 P1/P2/P3 且不越权', async () => {
  const onePageFormalDeck = (await request(owner, '/api/decks', { title: 'v0.6 单页正式稿配三页待审提案回归' })).data as Deck;
  assert.equal(onePageFormalDeck.slides.length, 1);
  const p1Id = onePageFormalDeck.slides[0].id;

  const { client: c } = await mcpClient(onePageFormalDeck.id, editor);
  const ctx = await callMcpText(c, 'task_context', {
    deckId: onePageFormalDeck.id,
    prompt: '新建三页季度数据汇报草稿',
  });
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: onePageFormalDeck.id,
    title: '三页季度数据汇报提案',
    idempotencyKey: 'beg3_' + uid(),
    contextId: ctx.id,
    designMode: 'fine',
    blockMode: true,
  });
  const draftId = begun.draftId as string;

  await callMcpText(c, 'design_plan', {
    deckId: onePageFormalDeck.id,
    draftId,
    idempotencyKey: 'plan3_' + uid(),
    designMode: 'fine',
    blockMode: true,
    goal: '2026 Q3 财报与经营数据汇报',
    audience: '管理层',
    storyline: '封面 → 核心营收结论 → 下一步行动留白',
    palette: {
      name: '深海商务蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '清晰商务对比',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 44,
      slideTitlePt: 30,
      bodyPt: 18,
      rationale: '统一无衬线层级',
    },
    slides: [
      {
        slideId: p1Id,
        title: 'Q3 经营数据总览封面',
        intent: '建立季度汇报主基调',
        composition: '留白封面',
        evidence: '财务快报',
        rhythm: 'whitespace',
        compositionType: 'cover-hero',
        candidates: [{ id: 'c1', label: '封面', composition: '左标题封面', focalType: 'hero' }],
        selectedCandidateId: 'c1',
      },
      {
        title: '核心业务营收同比提升 28%',
        intent: '呈现季度关键指标突破',
        composition: '焦点结论页',
        evidence: 'Q3 审计报表',
        rhythm: 'focus',
        compositionType: 'focal-statement',
        candidates: [{ id: 'c2', label: '焦点', composition: '大字号结论聚光', focalType: 'hero' }],
        selectedCandidateId: 'c2',
      },
      {
        title: 'Q4 重点区域资源倾斜建议',
        intent: '收束行动决策',
        composition: '收束留白页',
        evidence: '经营例会纪要',
        rhythm: 'whitespace',
        compositionType: 'closing-anchor',
        candidates: [{ id: 'c3', label: '收束', composition: '留白行动项', focalType: 'minimal' }],
        selectedCandidateId: 'c3',
      },
    ],
  });

  const boundSlideIds: string[] = [];
  for (let idx = 0; idx < 3; idx++) {
    const upd = await callMcpText(c, 'block_update', {
      deckId: onePageFormalDeck.id,
      draftId,
      ...(idx === 0 ? { slideId: p1Id } : { planIndex: idx }),
      idempotencyKey: `p3_blk_${idx}_` + uid(),
      plan: [{ id: 'main', title: `第${idx + 1}页主内容`, intent: '核心表达' }],
      blockId: 'main',
      items: [
        {
          type: 'text',
          text: `第 ${idx + 1} 页核心结论与真实经营要点`,
          x: 88,
          y: 120 + idx * 24,
          w: 980,
          h: 96,
          fontSizePt: idx === 0 ? 42 : 30,
          bold: true,
          color: '#0F172A',
        },
      ],
    });
    boundSlideIds.push(upd.slideId);
    const ren = await callMcpText(c, 'slide_render', {
      deckId: onePageFormalDeck.id,
      draftId,
      slideId: upd.slideId,
    });
    await callMcpText(c, 'slide_design_review', {
      deckId: onePageFormalDeck.id,
      draftId,
      slideId: upd.slideId,
      renderId: ren.renderId,
      idempotencyKey: `p3_rev_${idx}_` + uid(),
      visionAvailable: false,
      scores: passingScores,
      evidence: ['标题层级清晰', '版面留白充足无溢出'],
      critique: '构图简洁克制，符合季度数据汇报规范。',
      decision: 'pass',
    });
  }

  const sheet = await callMcpText(c, 'slides_contact_sheet', { deckId: onePageFormalDeck.id, draftId });
  const pvr = await callMcpText(c, 'presentation_visual_review', {
    deckId: onePageFormalDeck.id,
    draftId,
    contactSheetId: sheet.contactSheetId,
    idempotencyKey: 'p3_pvr_' + uid(),
    visionAvailable: false,
    overallScore: 88,
    rhythmCritique: '三页留白—焦点—留白节奏清晰。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '三页焦点位置错落', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '字体配色统一' },
    decision: 'pass',
  });
  assert.equal(pvr.completed, true);

  const summaryBeforeFinish = await callMcpText(c, 'draft_get', { deckId: onePageFormalDeck.id, draftId });
  const finished = await callMcpText(c, 'draft_finish', {
    deckId: onePageFormalDeck.id,
    draftId,
    expectedVersion: summaryBeforeFinish.version,
    idempotencyKey: 'p3_fin_' + uid(),
  });
  assert.equal(finished.status, 'pending');

  // Formal deck is STILL only 1 slide before proposal is applied!
  const latestFormalDeck = (await request(viewer, `/api/decks/${onePageFormalDeck.id}`)).data as Deck;
  assert.equal(latestFormalDeck.slides.length, 1);

  const wfRes = (await request(viewer, `/api/decks/${onePageFormalDeck.id}/visual-workflows`)).data;
  const pendingWf = wfRes.workflows[0];
  assert.equal(pendingWf.draftId, draftId);
  assert.equal(pendingWf.draftVersion, finished.version);
  assert.deepEqual(pendingWf.authorizedSlideIds, boundSlideIds);

  // Passing the 1-page formal deck (exact App.tsx -> VisualDesignPanel prop pattern) MUST show all 3 pending pages P1/P2/P3!
  const stripView = buildVisualDesignSpecPanelView(pendingWf, latestFormalDeck, {
    expectedProposalVersion: finished.version,
  });
  assert.ok(stripView);
  assert.equal(stripView!.domainLabel, '数据与指标汇报');
  assert.equal(stripView!.isSingleSlide, false);
  assert.equal(stripView!.slideItems.length, 3, 'All 3 pending proposal slides P1/P2/P3 must appear in visual-spec-strip');
  assert.deepEqual(
    stripView!.slideItems.map(i => i.rhythmLabel),
    ['留白', '焦点', '留白'],
  );

  // Explicitly restricted viewer (only allowed to view P1) MUST NOT see P2 or P3
  const p1RestrictedView = buildVisualDesignSpecPanelView(pendingWf, latestFormalDeck, {
    allowedSlideIds: [p1Id],
  });
  assert.ok(p1RestrictedView);
  assert.equal(p1RestrictedView!.slideItems.length, 1);
  assert.equal(p1RestrictedView!.slideItems[0].boundSlideId, p1Id);

  // Legacy 3-page pending workflow without `specEvaluation` or `authorizedSlideIds` ALSO renders all 3 pages cleanly
  const legacyPendingWf = {
    ...pendingWf,
    designSpec: undefined,
    specEvaluation: undefined,
    authorizedSlideIds: undefined,
  };
  const legacyPendingView = buildVisualDesignSpecPanelView(legacyPendingWf, latestFormalDeck);
  assert.ok(legacyPendingView);
  assert.equal(legacyPendingView!.slideItems.length, 3);
  for (const item of legacyPendingView!.slideItems) {
    assert.ok(item.measuredWhitespaceText && !item.measuredWhitespaceText.includes('undefined'));
  }
});

test('v0.6 native illustrations: MCP block_update (main & candidate), lock/conflict guards, and Web design resource model', async () => {
  const deck = (
    await request(owner, '/api/decks', {
      title: 'v0.6 原生设计资源集成测试',
      workspaceId: owner.workspaceId,
    })
  ).data as Deck;
  const slideId = deck.slides[0].id;
  const { client: c } = await mcpClient(deck.id, owner, [slideId]);

  // 1. Model discoverability: listTools() and visualDesignPrompt() expose whitelisted IDs
  const toolsList = await c.listTools();
  const blockUpdateToolDef = toolsList.tools.find(t => t.name === 'block_update');
  assert.ok(blockUpdateToolDef);
  assert.ok(blockUpdateToolDef!.description?.includes('diagram-transformer-attention'));
  assert.ok(blockUpdateToolDef!.description?.includes('icon-chip'));
  const promptText = visualDesignPrompt({ designMode: 'studio', blockMode: true });
  for (const sampleId of ['icon-chip', 'diagram-cache-hierarchy', 'diagram-pipeline-5stage', 'diagram-transformer-attention']) {
    assert.ok(promptText.includes(sampleId), `visualDesignPrompt missing ${sampleId}`);
  }

  // 2. Begin draft and commit title + illustration block on main draft and candidate branch
  const begun = await callMcpText(c, 'draft_begin', {
    deckId: deck.id,
    idempotencyKey: 'ill_begin_' + uid(),
    title: '原生科研图示分块创作',
    designMode: 'studio',
    blockMode: true,
  });
  const draftId = begun.draftId as string;

  await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    blockId: 'title',
    action: 'finish',
    idempotencyKey: 'ill_title_' + uid(),
    plan: [
      { id: 'title', title: '标题区', intent: '科研机制页标题' },
      { id: 'diagram', title: '核心机制图示', intent: 'Transformer 与流水线机制' },
    ],
    items: [{ type: 'text', text: 'Transformer 自注意力编码器层机制拆解', x: 80, y: 54, w: 1080, h: 64, fontSizePt: 30, bold: true }],
  });

  // Mutual exclusion guard: illustration + items or graphic must fail with ILLUSTRATION_INPUT_CONFLICT
  const conflictErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId,
      blockId: 'diagram',
      action: 'finish',
      idempotencyKey: 'ill_conflict_' + uid(),
      illustration: { id: 'icon-chip', x: 100, y: 180, width: 96, height: 96 },
      items: [{ type: 'rect', text: '冲突', x: 100, y: 180, w: 96, h: 96 }],
    },
    true,
  );
  assert.equal(conflictErr.code, 'ILLUSTRATION_INPUT_CONFLICT');

  // Commit Transformer diagram onto main draft
  const firstDiagramRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    blockId: 'diagram',
    action: 'update',
    idempotencyKey: 'ill_tf_' + uid(),
    illustration: {
      id: 'diagram-transformer-attention',
      x: 120,
      y: 180,
      width: 960,
      height: 400,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
  });
  assert.ok(firstDiagramRes.block.objectIds.length >= 10 && firstDiagramRes.block.objectIds.length <= 24);

  let draftDetail = (await request(owner, `/api/proposals/${draftId}`)).data;
  let draftSlide = draftDetail.draft.slides.find((s: any) => s.id === slideId);
  assert.equal(draftSlide.groups?.length, 1, 'Illustration block must create native ElementGroup on main draft');
  assert.ok(draftSlide.elements.some((el: any) => attachedLine(el) && el.connector?.endArrow === true));

  // Replace same block with 5-stage pipeline diagram -> old elements AND old group are cleanly replaced
  const replacedRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    blockId: 'diagram',
    action: 'finish',
    idempotencyKey: 'ill_pipe_' + uid(),
    illustration: {
      id: 'diagram-pipeline-5stage',
      x: 120,
      y: 200,
      width: 960,
      height: 340,
      color: '#4338CA',
      accent: '#D97706',
      labels: { ex: 'EX 算术逻辑执行' },
    },
  });
  draftDetail = (await request(owner, `/api/proposals/${draftId}`)).data;
  draftSlide = draftDetail.draft.slides.find((s: any) => s.id === slideId);
  assert.equal(draftSlide.groups?.length, 1, 'Old group must be replaced cleanly without orphan groups');
  assert.deepEqual(
    draftSlide.groups[0].objectIds.slice().sort(),
    replacedRes.block.objectIds.slice().sort(),
  );
  assert.ok(draftSlide.elements.some((el: any) => typeof el.text === 'string' && el.text.includes('EX 算术逻辑执行')));

  await callMcpText(c, 'design_plan', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'ill_plan_' + uid(),
    designMode: 'studio',
    blockMode: true,
    goal: '科研机制课题：展示处理器流水线与缓存层次科研图示对比',
    audience: '课题评审专家',
    storyline: '核心机制图示焦点页',
    palette: {
      name: '科研冷灰蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '清晰展示科研拓扑与图表',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 42,
      slideTitlePt: 30,
      bodyPt: 16,
      rationale: '统一无衬线学术层级',
    },
    slides: [
      {
        slideId,
        title: '处理器五级流水线与存储层次机制拆解',
        intent: '对比流水线执行通路与多级缓存层次图示',
        composition: '上标题下科研图示焦点',
        evidence: '体系结构教学与实验观测结构',
        keySlide: true,
        rhythm: 'focus',
        compositionType: 'asymmetric-split',
        primaryMessage: '原生科研图示清晰呈现多级流水转发与存储层次权衡',
        visualRole: '顶部核心论断，主体科研图示焦点',
        candidates: [
          { id: 'v_main', label: '方案A · 五级流水线', composition: '五级指令流水线转发图', focalType: 'diagram' },
          { id: 'v_cache', label: '候选 B · 层次金字塔', composition: '左徽标右缓存层次金字塔', focalType: 'split' },
        ],
        selectedCandidateId: 'v_main',
      },
    ],
  });

  // Candidate branch `variantId: 'v_cache'` also supports grouped native illustrations without touching formal deck
  await callMcpText(c, 'slide_block_plan', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'v_cache',
    variantLabel: '候选 B · 层次金字塔',
    idempotencyKey: 'ill_vplan_' + uid(),
    blocks: [
      { id: 'v_icon', title: '算力徽标', intent: '芯片图标点缀' },
      { id: 'v_pyr', title: '存储层次金字塔', intent: '四级缓存层次对比' },
    ],
  });
  const candIconRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'v_cache',
    blockId: 'v_icon',
    action: 'finish',
    idempotencyKey: 'ill_vicon_' + uid(),
    illustration: { id: 'icon-chip', x: 88, y: 180, width: 108, height: 108, color: '#0F766E', accent: '#EA580C' },
  });
  const candPyrRes = await callMcpText(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'v_cache',
    blockId: 'v_pyr',
    action: 'finish',
    idempotencyKey: 'ill_vpyr_' + uid(),
    illustration: { id: 'diagram-cache-hierarchy', x: 240, y: 180, width: 860, height: 380 },
  });
  assert.ok(candIconRes.block.objectIds.length >= 4);
  assert.ok(candPyrRes.block.objectIds.length >= 7);

  // User locks main `diagram` block -> Agent cannot overwrite locked illustration block
  const lockedState = (
    await request(owner, `/api/decks/${deck.id}/visual-workflows/${draftId}/blocks`, {
      slideId,
      blockId: 'diagram',
      expectedVersion: candPyrRes.blocks.version,
      idempotencyKey: 'ill_lock_' + uid(),
      action: 'lock',
    })
  ).data.blocks;
  const lockedErr = await callMcpText(
    c,
    'block_update',
    {
      deckId: deck.id,
      draftId,
      slideId,
      blockId: 'diagram',
      expectedBlockVersion: lockedState.version,
      action: 'redesign',
      idempotencyKey: 'ill_locked_try_' + uid(),
      illustration: { id: 'icon-cloud', x: 200, y: 200, width: 120, height: 120 },
    },
    true,
  );
  assert.equal(lockedErr.code, 'BLOCK_LOCKED');

  // 3. Web DesignResourceDialog pure model: search, category filtering, cascade placement & zero-SVG thumbnail primitives
  assert.equal(filterDesignResources({ kind: 'icon' }).length, nativeIconIds.length);
  assert.equal(filterDesignResources({ kind: 'diagram' }).length, nativeResearchDiagramIds.length);
  const searched = filterDesignResources({ query: '流水线', category: 'system' });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].id, 'diagram-pipeline-5stage');

  const payload1 = buildDesignResourceClipboardPayload(searched[0], deck, deck.slides[0], {
    color: '#1D4ED8',
    accent: '#0D9488',
  });
  assert.equal(payload1.groups.length, 1);
  assert.ok(payload1.placement.x >= 36 && payload1.placement.x + payload1.placement.width <= 1244);
  const slideWithOne = { ...deck.slides[0], elements: payload1.elements as any };
  const payload2 = buildDesignResourceClipboardPayload(searched[0], deck, slideWithOne);
  assert.notDeepEqual(
    { x: payload2.placement.x, y: payload2.placement.y },
    { x: payload1.placement.x, y: payload1.placement.y },
    'Consecutive insertions should cascade slightly instead of stacking identically',
  );

  const thumb = compileResourceThumbnailModel(searched[0], deck, deck.slides[0], {
    color: '#1D4ED8',
    accent: '#0D9488',
  });
  assert.equal(thumb.primitives.length, payload1.elements.length);
  assert.ok(thumb.primitives.some(p => p.kind === 'line' && p.endArrow));
  assert.ok(thumb.primitives.some(p => p.kind === 'box' && p.text.includes('IF')));
});
