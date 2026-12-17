import { stopTestServer } from './stop-test-server.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { imageSize } from 'image-size';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Deck } from '@suslide/document';
import { visualDesignPrompt } from '../apps/api/src/task-governance.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_accel_' + uid();
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let owner: User;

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

async function callRaw(c: Client, name: string, args: Record<string, unknown>) {
  const res = await c.callTool({ name, arguments: args });
  const content = res.content as { type: string; text?: string; data?: string; mimeType?: string }[];
  const img = content.find(item => item.type === 'image');
  const txt = content.find(item => item.type === 'text');
  assert.ok(txt?.text, `${name} missing text content`);
  return {
    isError: Boolean(res.isError),
    hasImage: Boolean(img),
    png: img?.data ? Buffer.from(img.data, 'base64') : null,
    json: JSON.parse(txt!.text!),
  };
}

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.pathname = '/' + database;
  db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const accelRoot = fileURLToPath(new URL('..', import.meta.url));
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: accelRoot,
    env: { ...process.env, DATABASE_URL: dbUrl.toString(), API_PORT: String(port) },
    stdio: 'ignore',
  });

  await until(async () => {
    if (server?.exitCode !== null) {
      throw new Error(`Accel API server exited early with code ${server?.exitCode}`);
    }
    try {
      const r = await fetch(base + '/api/health');
      return r.status > 0;
    } catch {
      return false;
    }
  }, 'Accel API server did not start');

  const reg = await request(null, '/api/auth/register', {
    username: 'acc_' + uid().slice(0, 12),
    name: '效率联取测试者',
    password: 'Test-' + uid(),
  });
  owner = {
    id: reg.data.user.id,
    workspaceId: reg.data.user.defaultWorkspaceId,
    cookie: reg.response.headers.get('set-cookie')!.split(';')[0],
  };
});

after(async () => {
  await Promise.all(clients.map(c => c.close().catch(() => {})));
  await stopTestServer(server, 6000);
  await db?.end();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  } finally {
    await admin.end();
  }
});

test('1. 分块提示词包含联取图像与防重复重渲指引，同时完整保留原有门禁依赖关键词', () => {
  const prompt = visualDesignPrompt(
    { deckId: 'd1', prompt: '设计科技峰会封面', designMode: 'studio', blockMode: true },
    { authorizedSlides: [{ id: 's1', blank: true }], singleBlankCoverSlideId: 's1', contextId: 'ctx1' },
  );
  for (const required of [
    'nextImage:"compare"',
    'nextImage:"review"',
    'renderForReview:true',
    'contactSheet:true',
    '首轮第 1 个工具调用直接执行 design_start',
    '"graphic":{"kind":"orbit"',
    'slideMetrics',
    '严格服务端逐页门禁',
    '边画边提交语义内容块',
    '专业工作室五阶段协同指令',
    'visualStyle:"editorial"',
    'hero-spotlight',
    '审美批评',
  ]) {
    assert.ok(prompt.includes(required), `visualDesignPrompt missing: ${required}`);
  }
});

test('2. Studio 双候选联取闭环（nextImage:compare -> renderForReview:true -> contactSheet:true）及失败降级与老契约兼容', async () => {
  const deck = (await request(owner, '/api/decks', { title: 'Studio 零多余取图回合测试' })).data as Deck;
  const slideId = deck.slides[0].id;
  const cred = (await request(owner, `/api/decks/${deck.id}/agents`, { name: 'Accel Agent', slideIds: null })).data;
  const c = new Client({ name: 'accel-mcp-test', version: '1.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + cred.token } },
    }),
  );
  clients.push(c);

  const started = (
    await callRaw(c, 'design_start', {
      deckId: deck.id,
      slideId,
      designMode: 'studio',
      idempotencyKey: 'acc_ds_' + uid(),
      title: '实时流式语义引擎\n专业联取闭环',
      subtitle: '真实看图 · 零额外取图空转',
      direction: 'left-hero',
      nextBlocks: ['visual'],
    })
  ).json;
  const draftId = started.draftId as string;
  assert.equal(started.designMode, 'studio');

  // Ensure both candidates carry independent readable title copy + notes alongside distinct vector graphics
  const vaTitle = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'title',
    compact: true,
    notes: '讲稿：介绍实时流式语义引擎的专业双候选联取架构闭环。',
    idempotencyKey: 'acc_va_t_' + uid(),
    items: [
      { kind: 'text', text: '实时流式语义引擎\n专业联取闭环', x: 88, y: 92, width: 592, height: 148, fontSizePt: 36, bold: true, color: '#17213B' },
      { kind: 'text', text: '真实看图 · 零额外取图空转', x: 88, y: 256, width: 540, height: 52, fontSizePt: 20, color: '#3E4C63' },
    ],
  });
  assert.equal(vaTitle.isError, false);
  assert.equal(vaTitle.hasImage, false);

  // Legacy call omitting `nextImage` returns pure text ONLY (never attaches default image!)
  const vaDone = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_a',
    blockId: 'visual',
    compact: true,
    idempotencyKey: 'acc_va_v_' + uid(),
    graphic: { kind: 'orbit', x: 744, y: 108, width: 448, height: 380, color: '#2F5BEA', seed: 11 },
  });
  assert.equal(vaDone.isError, false);
  assert.equal(vaDone.hasImage, false);

  const vbTitle = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_b',
    blockId: 'title',
    compact: true,
    notes: '讲稿：顶栏宽幅构图方案，展示流线主舞台。',
    idempotencyKey: 'acc_vb_t_' + uid(),
    items: [
      { kind: 'text', text: '实时流式语义引擎 · 宽幅流线舞台', x: 88, y: 68, width: 1040, height: 116, fontSizePt: 36, bold: true, color: '#17213B' },
    ],
  });
  assert.equal(vbTitle.isError, false);

  // Calling `nextImage: 'review'` while still on an unselected variant preserves write success and reports actionable fallback
  const badVarReview = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_b',
    blockId: 'visual',
    action: 'begin',
    compact: true,
    nextImage: 'review',
    idempotencyKey: 'acc_vb_begin_' + uid(),
  });
  assert.equal(badVarReview.isError, false);
  assert.equal(badVarReview.hasImage, false);
  assert.equal(badVarReview.json.writeSucceeded, true);
  assert.equal(badVarReview.json.nextImage.ok, false);
  assert.equal(badVarReview.json.nextImage.fallbackTool, 'slide_variant_compare');

  // Last candidate's final block passes `nextImage: 'compare'` -> returns real comparison PNG + write receipt in ONE turn!
  const vbCompared = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_b',
    blockId: 'visual',
    compact: true,
    nextImage: 'compare',
    idempotencyKey: 'acc_vb_v_' + uid(),
    graphic: { kind: 'flow', x: 88, y: 280, width: 1100, height: 220, color: '#0F766E', seed: 22 },
  });
  assert.equal(vbCompared.isError, false);
  assert.equal(vbCompared.hasImage, true);
  assert.ok((imageSize(vbCompared.png!).width ?? 0) > 500);
  assert.equal(vbCompared.json.block.status, 'done');
  assert.equal(vbCompared.json.nextImage.ok, true);
  assert.equal(vbCompared.json.variants.length, 2);

  // `slide_variant_select` with `renderForReview: true` selects `var_a` AND returns real challenge PNG + `renderId`!
  const selectedAndRendered = await callRaw(c, 'slide_variant_select', {
    deckId: deck.id,
    draftId,
    slideId,
    variantId: 'var_a',
    renderForReview: true,
    idempotencyKey: 'acc_sel_' + uid(),
  });
  assert.equal(selectedAndRendered.isError, false);
  assert.equal(selectedAndRendered.hasImage, true);
  assert.equal(selectedAndRendered.json.selectedVariantId, 'var_a');
  assert.equal(typeof selectedAndRendered.json.renderId, 'string');
  assert.ok((imageSize(selectedAndRendered.png!).width ?? 0) >= 960);

  // Read real challenge code from DB to prove full visual challenge verification is strictly preserved!
  const secRow1 = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const slideSecret = secRow1.secrets.slideRenders[selectedAndRendered.json.renderId];

  // `slide_design_review` on final page with `contactSheet: true` passes review AND attaches real contact sheet PNG + `contactSheetId`!
  const reviewedWithSheet = await callRaw(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId,
    renderId: selectedAndRendered.json.renderId,
    idempotencyKey: 'acc_rev1_' + uid(),
    visionAvailable: true,
    visualCode: slideSecret.code,
    visualShape: slideSecret.shape,
    scores: passingScores,
    evidence: ['左侧大标题与右侧轨道图形 65:35 主次分明', '右上角角标清晰且无任何越界溢出'],
    critique: '封面构图凝练，视觉焦点与留白比例均衡。',
    decision: 'pass',
    contactSheet: true,
  });
  assert.equal(reviewedWithSheet.isError, false);
  assert.equal(reviewedWithSheet.hasImage, true);
  assert.equal(reviewedWithSheet.json.outcome, 'passed');
  assert.equal(typeof reviewedWithSheet.json.contactSheetId, 'string');
  assert.ok((imageSize(reviewedWithSheet.png!).width ?? 0) >= 240);

  const secRow2 = (await db.query('SELECT secrets FROM visual_workflows WHERE draft_id=$1', [draftId])).rows[0];
  const sheetSecret = secRow2.secrets.contactSheets[reviewedWithSheet.json.contactSheetId];

  const pvr = await callRaw(c, 'presentation_visual_review', {
    deckId: deck.id,
    draftId,
    contactSheetId: reviewedWithSheet.json.contactSheetId,
    idempotencyKey: 'acc_pvr_' + uid(),
    visionAvailable: true,
    visualCode: sheetSecret.code,
    visualShape: sheetSecret.shape,
    overallScore: 91,
    rhythmCritique: '封面焦点鲜明，色彩与字体层级协调一致。',
    duplicateCompositionCheck: { hasUnintendedDuplicates: false, notes: '单页无重复', repeatedSlideIds: [] },
    consistencyCheck: { paletteConsistent: true, typographyConsistent: true, storylineCoherent: true, notes: '排版与色彩一致' },
    decision: 'pass',
  });
  assert.equal(pvr.isError, false);
  assert.equal(pvr.json.canFinishDraft, true);
  assert.equal(pvr.json.completed, true);

  const finished = await callRaw(c, 'draft_finish', {
    deckId: deck.id,
    draftId,
    expectedVersion: reviewedWithSheet.json.draftVersion,
    idempotencyKey: 'acc_fin_' + uid(),
  });
  assert.equal(finished.isError, false);
});

test('3. 多页 Fine 模式：主稿末块 nextImage:review 联取单页渲染图，非末页或返工时 contactSheet:true 不误取总览图', async () => {
  const deck = (await request(owner, '/api/decks', { title: '两页 Fine 联取边界验证' })).data as Deck;
  const cred = (await request(owner, `/api/decks/${deck.id}/agents`, { name: 'Fine Accel Agent', slideIds: null })).data;
  const c = new Client({ name: 'accel-fine-test', version: '1.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + cred.token } },
    }),
  );
  clients.push(c);

  const begun = (
    await callRaw(c, 'draft_begin', {
      deckId: deck.id,
      title: '两页联取草稿',
      designMode: 'fine',
      blockMode: true,
      idempotencyKey: 'fn_beg_' + uid(),
    })
  ).json;
  const draftId = begun.draftId as string;

  await callRaw(c, 'design_plan', {
    deckId: deck.id,
    draftId,
    idempotencyKey: 'fn_plan_' + uid(),
    blockMode: true,
    goal: '验证两页联取边界',
    audience: '技术评审',
    storyline: '封面 → 结论',
    palette: { name: '深蓝', background: '#FFFFFF', heading: '#17213B', text: '#3E4C63', accent: '#3B63E6', softAccent: '#EDF2FF', rationale: '高对比' },
    typography: { headingFont: 'Noto Sans CJK SC', bodyFont: 'Noto Sans CJK SC', coverTitlePt: 40, slideTitlePt: 32, bodyPt: 20, rationale: '清晰' },
    slides: [
      {
        title: '第一页封面',
        intent: '建立主题',
        composition: '中心大字宣言',
        evidence: '实测指标',
        assets: [],
        notesRequirement: '第一页备注',
        keySlide: false,
        candidates: [
          { id: 'c1a', label: 'A', composition: '中心', focalType: 'hero' },
          { id: 'c1b', label: 'B', composition: '左对齐', focalType: 'split' },
        ],
        selectedCandidateId: 'c1a',
      },
      {
        title: '第二页收束',
        intent: '核心金句',
        composition: '极简留白金句',
        evidence: '实测口径',
        assets: [],
        notesRequirement: '第二页备注',
        keySlide: false,
        candidates: [
          { id: 'c2a', label: 'A', composition: '金句', focalType: 'hero' },
          { id: 'c2b', label: 'B', composition: '分栏', focalType: 'split' },
        ],
        selectedCandidateId: 'c2a',
      },
    ],
  });

  // Main draft single-block Slide 1 with `nextImage: 'review'` immediately returns real PNG + `renderId`!
  const s1BuiltAndRendered = await callRaw(c, 'block_update', {
    deckId: deck.id,
    draftId,
    planIndex: 0,
    idempotencyKey: 'fn_s1_blk_' + uid(),
    plan: [{ id: 'hero', title: '封面单焦点块', intent: '核心标题' }],
    blockId: 'hero',
    notes: '第一页完整演讲备注说明。',
    nextImage: 'review',
    items: [{ kind: 'text', text: '第一页：主稿末块直接联取审阅图', x: 96, y: 240, width: 1040, height: 110, fontSizePt: 38, bold: true, color: '#17213B' }],
  });
  assert.equal(s1BuiltAndRendered.isError, false);
  assert.equal(s1BuiltAndRendered.hasImage, true);
  assert.equal(typeof s1BuiltAndRendered.json.renderId, 'string');

  // Passing `contactSheet: true` on Slide 1 (when Slide 2 is NOT yet reviewed) saves Slide 1 review and cleanly skips contact sheet!
  const s1Rev = await callRaw(c, 'slide_design_review', {
    deckId: deck.id,
    draftId,
    slideId: s1BuiltAndRendered.json.slideId,
    renderId: s1BuiltAndRendered.json.renderId,
    idempotencyKey: 'fn_s1_rev_' + uid(),
    visionAvailable: false,
    scores: passingScores,
    evidence: ['中心标题大字清晰', '留白充足无溢出'],
    critique: '第一页排版均衡。',
    decision: 'pass',
    contactSheet: true,
  });
  assert.equal(s1Rev.isError, false);
  assert.equal(s1Rev.hasImage, false, 'Non-final slide review must not prematurely attach contact sheet');
  assert.equal(s1Rev.json.allSlidesChecked, false);
  assert.equal(s1Rev.json.writeSucceeded, true);
  assert.equal(s1Rev.json.contactSheet.ok, false);
  assert.equal(s1Rev.json.contactSheet.code, 'MORE_SLIDES_REMAINING');
});
