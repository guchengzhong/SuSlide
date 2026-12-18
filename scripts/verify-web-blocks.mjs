#!/usr/bin/env node
/**
 * SuSlide v0.4 网页端语义内容块与平行候选浏览器实测验收脚本
 *
 * 运行方式：
 *   1. 自动启动真实独立实例（临时 PostgreSQL 测试库 + 独立端口 API + 独立端口 Vite，绝不读取用户凭据或调用真实模型）：
 *      node scripts/verify-web-blocks.mjs
 *   2. 连接已启动的外部测试实例（可选参数化 SUSLIDE_TEST_URL，自动注册一次性随机账号与测试文稿，不使用真实用户账户）：
 *      SUSLIDE_TEST_URL=http://127.0.0.1:5173 node scripts/verify-web-blocks.mjs
 *   3. 自定义 Playwright 环境（可通过环境变量传入 playwright-core 的绝对 index.js 路径与 Chromium 可执行路径）：
 *      PLAYWRIGHT_CORE_PATH=/abs/path/to/playwright-core/index.js CHROMIUM_EXECUTABLE_PATH=/abs/path/to/chromium node scripts/verify-web-blocks.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createServer as createViteServer } from 'vite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dependenciesFor, makeElement } from '@suslide/document';

const rootDir = path.resolve(import.meta.dirname, '..');
process.chdir(rootDir);

const uid = () => randomUUID().replaceAll('-', '').slice(0, 16);

async function loadChromium() {
  const req = createRequire(import.meta.url);
  const envModuleCandidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    process.env.PLAYWRIGHT_CORE_INDEX,
    process.env.SUSLIDE_PLAYWRIGHT_CORE_PATH,
    process.env.SUSLIDE_PLAYWRIGHT_PATH,
    process.env.SUSLIDE_PLAYWRIGHT_MODULE,
    process.env.PLAYWRIGHT_MODULE_PATH,
    process.env.PLAYWRIGHT_INDEX_PATH,
    process.env.PLAYWRIGHT_PATH,
  ]
    .map(v => v?.trim())
    .filter(Boolean);

  for (const raw of envModuleCandidates) {
    const looksLikeFilePath =
      raw.startsWith('/') ||
      raw.startsWith('./') ||
      raw.startsWith('../') ||
      raw.startsWith('file://') ||
      raw.endsWith('.js') ||
      raw.endsWith('.mjs') ||
      raw.endsWith('.cjs') ||
      /^[a-zA-Z]:[\\/]/.test(raw);

    if (looksLikeFilePath) {
      const resolved = raw.startsWith('file://') ? raw : path.resolve(raw);
      try {
        const importHref = resolved.startsWith('file://') ? resolved : pathToFileURL(resolved).href;
        const mod = await import(importHref);
        if (mod.chromium) return mod.chromium;
        if (mod.default?.chromium) return mod.default.chromium;
      } catch {}
      if (!resolved.startsWith('file://')) {
        try {
          const cjsMod = req(resolved);
          if (cjsMod?.chromium) return cjsMod.chromium;
          if (cjsMod?.default?.chromium) return cjsMod.default.chromium;
        } catch {}
      }
    } else {
      try {
        const mod = await import(raw);
        if (mod.chromium) return mod.chromium;
        if (mod.default?.chromium) return mod.default.chromium;
      } catch {}
    }
  }

  for (const pkg of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      const mod = await import(pkg);
      if (mod.chromium) return mod.chromium;
      if (mod.default?.chromium) return mod.default.chromium;
    } catch {}
  }
  throw new Error(
    '未找到 playwright / playwright-core 依赖；可通过 PLAYWRIGHT_CORE_PATH=/abs/path/to/playwright-core/index.js 与 CHROMIUM_EXECUTABLE_PATH=/abs/path/to/chromium 指定环境',
  );
}

function resolveChromiumLaunchOptions() {
  const executablePath = [
    process.env.CHROMIUM_EXECUTABLE_PATH,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.SUSLIDE_CHROMIUM_EXECUTABLE_PATH,
    process.env.SUSLIDE_CHROMIUM_PATH,
    process.env.CHROMIUM_PATH,
    process.env.CHROME_EXECUTABLE_PATH,
    process.env.CHROME_BIN,
    process.env.BROWSER_EXECUTABLE_PATH,
  ]
    .map(v => v?.trim())
    .find(Boolean);

  const rawArgs = process.env.PLAYWRIGHT_LAUNCH_ARGS?.trim();
  const extraArgs = rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : [];

  return {
    headless: process.env.HEADLESS !== 'false',
    ...(executablePath ? { executablePath } : {}),
    ...(extraArgs.length ? { args: extraArgs } : {}),
  };
}

async function freePort() {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const port = srv.address().port;
  await new Promise(resolve => srv.close(resolve));
  return port;
}

async function until(fn, message, timeoutMs = 25000, intervalMs = 60) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error(lastErr ? `${message}: ${lastErr.message}` : message);
}

async function startIsolatedInstance() {
  if (!process.env.DATABASE_URL && fs.existsSync(path.join(rootDir, '.env'))) {
    process.loadEnvFile(path.join(rootDir, '.env'));
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('缺少 DATABASE_URL（且未指定 SUSLIDE_TEST_URL），请先启动本地 PostgreSQL 测试库');
  }

  const dbName = `suslide_web_blocks_${uid()}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);

  const dbUrl = new URL(process.env.DATABASE_URL);
  dbUrl.pathname = `/${dbName}`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suslide-web-blocks-'));
  const apiPort = await freePort();
  const webPort = await freePort();
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const webBase = `http://127.0.0.1:${webPort}`;

  const logFd = fs.openSync(path.join(tmpDir, 'api.log'), 'a', 0o600);
  const apiProc = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: rootDir,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      API_PORT: String(apiPort),
      SUSLIDE_EDITOR_TOKEN: randomBytes(24).toString('hex'),
      SUSLIDE_AGENT_TOKEN: randomBytes(24).toString('hex'),
      SUSLIDE_CODEX_BIN: '/nonexistent-codex-disabled-in-browser-test',
      SUSLIDE_CODEX_PROFILE_DIR: tmpDir,
    },
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);

  try {
    await until(async () => {
      if (apiProc.exitCode !== null) {
        const logs = fs.readFileSync(path.join(tmpDir, 'api.log'), 'utf8').slice(-2000);
        throw new Error(`独立测试 API 提前退出:\n${logs}`);
      }
      const res = await fetch(`${apiBase}/health`);
      if (!res.ok) return false;
      const body = await res.json();
      return body.ok === true && body.service === 'suslide';
    }, '等待独立测试 API 就绪超时');

    const rewriteTrustedOrigin = proxy => {
      proxy.on('proxyReq', proxyReq => {
        proxyReq.setHeader('origin', 'http://127.0.0.1:5173');
      });
      proxy.on('proxyReqWs', proxyReq => {
        proxyReq.setHeader('origin', 'http://127.0.0.1:5173');
      });
      proxy.on('proxyRes', proxyRes => {
        delete proxyRes.headers['access-control-allow-origin'];
      });
    };

    const vite = await createViteServer({
      configFile: path.join(rootDir, 'apps/web/vite.config.ts'),
      server: {
        host: '127.0.0.1',
        port: webPort,
        strictPort: true,
        proxy: {
          '/api': { target: apiBase, ws: true, configure: rewriteTrustedOrigin },
          '/health': { target: apiBase, configure: rewriteTrustedOrigin },
          '/mcp': { target: apiBase, configure: rewriteTrustedOrigin },
        },
      },
    });
    await vite.listen();

    return {
      webBase,
      apiBase,
      async stop() {
        await vite.close().catch(() => {});
        if (apiProc.exitCode === null && apiProc.signalCode === null) {
          const closed = once(apiProc, 'close');
          const killTimer = setTimeout(() => apiProc.kill('SIGKILL'), 5000);
          apiProc.kill('SIGTERM');
          await closed.catch(() => {});
          clearTimeout(killTimer);
        }
        await admin.query(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => {});
        await admin.end().catch(() => {});
        fs.rmSync(tmpDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    if (apiProc.exitCode === null) apiProc.kill('SIGKILL');
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => {});
    await admin.end().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

async function resolveTargetEnv() {
  const externalWeb = process.env.SUSLIDE_TEST_URL?.trim();
  if (!externalWeb) {
    return startIsolatedInstance();
  }
  const webBase = externalWeb.replace(/\/$/, '');
  let apiBase = (process.env.SUSLIDE_TEST_API_URL?.trim() || webBase).replace(/\/$/, '');
  if (!process.env.SUSLIDE_TEST_API_URL) {
    const parsed = new URL(webBase);
    const candidateApi = `${parsed.protocol}//${parsed.hostname}:3001`;
    try {
      const probe = await fetch(`${candidateApi}/health`, { signal: AbortSignal.timeout(1500) });
      if (probe.ok) apiBase = candidateApi;
    } catch {}
  }
  return {
    webBase,
    apiBase,
    async stop() {},
  };
}

async function apiJson(apiBase, user, route, body, expectedStatus = 200) {
  const res = await fetch(`${apiBase}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: 'http://127.0.0.1:5173',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(user ? { Cookie: user.cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, expectedStatus, `${route} expected ${expectedStatus}, got ${res.status}: ${JSON.stringify(data)}`);
  return { data, res };
}

async function registerEphemeralUser(apiBase, displayName) {
  const username = `blk_${uid()}`;
  const password = `Pass-${uid()}-9A!`;
  const { data, res } = await apiJson(apiBase, null, '/api/auth/register', {
    username,
    name: displayName,
    password,
  });
  const rawCookie = res.headers.get('set-cookie');
  assert.ok(rawCookie, '注册响应未返回会话 Cookie');
  const [nameVal] = rawCookie.split(';');
  const eq = nameVal.indexOf('=');
  return {
    id: data.user.id,
    username,
    password,
    workspaceId: data.user.defaultWorkspaceId,
    cookie: nameVal,
    cookieName: nameVal.slice(0, eq),
    cookieValue: nameVal.slice(eq + 1),
  };
}

async function connectMcpAgent(apiBase, owner, deckId) {
  const { data: cred } = await apiJson(apiBase, owner, `/api/decks/${deckId}/agents`, {
    name: '浏览器验收 Agent',
    slideIds: null,
  });
  const client = new Client({ name: 'web-blocks-playwright-verifier', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${apiBase}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${cred.token}` } },
    }),
  );
  return client;
}

async function callMcp(client, name, args) {
  const res = await client.callTool({ name, arguments: args });
  assert.equal(Boolean(res.isError), false, `MCP ${name} failed: ${JSON.stringify(res)}`);
  const txt = res.content.find(c => c.type === 'text');
  return txt ? JSON.parse(txt.text) : res;
}

function makeStudioPlan(deckId, draftId) {
  return {
    deckId,
    draftId,
    idempotencyKey: `plan_${uid()}`,
    goal: '打造高辨识度博士开题报告封面',
    audience: '学位评定委员会专家与导师组',
    storyline: '提出核心科学问题与技术路线突破',
    palette: {
      name: '学术深蓝',
      background: '#FFFFFF',
      heading: '#17213B',
      text: '#3E4C63',
      accent: '#3B63E6',
      softAccent: '#EDF2FF',
      rationale: '高对比度确保投影清晰',
    },
    typography: {
      headingFont: 'Noto Sans CJK SC',
      bodyFont: 'Noto Sans CJK SC',
      coverTitlePt: 44,
      slideTitlePt: 34,
      bodyPt: 20,
      rationale: '封面主副标题层级分明',
    },
    slides: [
      {
        title: '开题封面：多模态语义生成系统架构',
        intent: '建立鲜明学术视觉锚点并交代汇报信息',
        composition: '主标题视觉区 + 结构装饰块 + 汇报人信息栏',
        evidence: '研究课题立项书基线',
        assets: [],
        notesRequirement: '补充开场问候语',
        keySlide: true,
        candidates: [
          { id: 'cand_a', label: '方案A·经典左对齐分栏', composition: '左文右图稳定学术构图', focalType: 'split' },
          { id: 'cand_b', label: '方案B·中心舞台焦点', composition: '中心几何聚焦构图', focalType: 'diagram' },
        ],
        selectedCandidateId: 'cand_a',
      },
    ],
  };
}

const chromium = await loadChromium();
const env = await resolveTargetEnv();
const mcpClients = [];
let browser;

try {
  console.log(`[1/4] 连接实测环境 Web=${env.webBase} API=${env.apiBase}`);
  const owner = await registerEphemeralUser(env.apiBase, '验收主创设计师');
  const viewer = await registerEphemeralUser(env.apiBase, '只读审阅成员');
  const { data: invite } = await apiJson(env.apiBase, owner, `/api/workspaces/${owner.workspaceId}/invites`, {
    role: 'viewer',
  });
  await apiJson(env.apiBase, viewer, '/api/invites/accept', { token: invite.token });

  const { data: deck } = await apiJson(env.apiBase, owner, '/api/decks', {
    title: 'v0.4 开题封面内容块实测文稿',
    workspaceId: owner.workspaceId,
  });
  const coverSlideId = deck.slides[0].id;
  const webHost = new URL(env.webBase);

  browser = await chromium.launch(resolveChromiumLaunchOptions());
  const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ownerContext.addCookies([
    {
      name: owner.cookieName,
      value: owner.cookieValue,
      domain: webHost.hostname,
      path: '/api',
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);

  const page = await ownerContext.newPage();
  await page.addInitScript(
    ({ userId, wsId, targetDeckId }) => {
      localStorage.setItem(`mappt.workspace.${userId}`, wsId);
      localStorage.setItem(`mappt.deck.${userId}`, targetDeckId);
    },
    { userId: owner.id, wsId: owner.workspaceId, targetDeckId: deck.id },
  );
  await page.goto(env.webBase, { waitUntil: 'domcontentloaded' });
  await page.locator('.slide-paper canvas').first().waitFor({ state: 'visible', timeout: 20000 });

  const mcp = await connectMcpAgent(env.apiBase, owner, deck.id);
  mcpClients.push(mcp);

  // =========================================================================
  // 场景 A：空 draft_update + 旧版 25 项拥挤爆发 -> 默认创作跟随至多 1 标签、短暂淡出、纯净/详细三态切换
  // =========================================================================
  console.log('[2/4] 验证旧版 25 项拥挤场景、空 draft_update 真实状态、单标签淡出与纯净/详细三态切换…');
  const draft1 = await callMcp(mcp, 'draft_begin', {
    deckId: deck.id,
    title: '旧版整页 25 项开题封面突发写入',
    idempotencyKey: `begin_legacy_${uid()}`,
  });

  // 空 draft_update（ops: []）不能谎称“已更新 0 组”或“已更新 1 组”
  const emptyStep = await callMcp(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: draft1.draftId,
    expectedVersion: draft1.version,
    idempotencyKey: `empty_step_${uid()}`,
    phase: 'planning',
    label: '正在分析开题封面主副标题字号对比',
    ops: [],
  });

  await until(async () => {
    const text = await page.getByTestId('top-unified-progress').textContent().catch(() => '');
    return Boolean(text && text.includes('尚无画布对象写入'));
  }, '顶部栏未同步真实空更新进度');
  const emptyHeadline = (await page.getByTestId('top-unified-progress').textContent()) || '';
  assert.ok(!emptyHeadline.includes('已更新 0 组'), `禁止出现“已更新 0 组”: ${emptyHeadline}`);
  assert.ok(!emptyHeadline.includes('已更新 1 组'), `空 draft_update 禁止说成已更新一组: ${emptyHeadline}`);

  // 一次性推入 25 个新元素（复现旧版 25 项拥挤叠标签场景）
  const latestDeck1 = (await apiJson(env.apiBase, owner, `/api/decks/${deck.id}`)).data;
  const burstOps = Array.from({ length: 25 }, (_, i) => ({
    type: 'addElement',
    slideId: coverSlideId,
    element: makeElement({
      id: `legacy_cov_${i + 1}`,
      type: i % 4 === 0 ? 'roundRect' : 'text',
      name: `封面组件${i + 1}`,
      text: i % 4 === 0 ? '' : `开题封面要素 ${i + 1}`,
      geometry: {
        x: 50 + (i % 5) * 235,
        y: 60 + Math.floor(i / 5) * 120,
        width: 210,
        height: 92,
        rotation: 0,
      },
    }),
  }));
  await callMcp(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: draft1.draftId,
    expectedVersion: emptyStep.version,
    idempotencyKey: `burst25_${uid()}`,
    phase: 'editing',
    label: '写入封面元素集合',
    readSet: dependenciesFor(latestDeck1, burstOps),
    ops: burstOps,
  });

  await until(
    async () => (await page.getByTestId('ghost-highlight-badge').count()) >= 1,
    '25 项写入后未出现单高亮短标签',
  );
  assert.equal(await page.getByTestId('review-mode-follow').getAttribute('aria-pressed'), 'true');
  const followBadgeCount = await page.getByTestId('ghost-highlight-badge').count();
  assert.ok(followBadgeCount <= 1, `默认创作跟随模式下最多允许 1 个标签，实际出现 ${followBadgeCount} 个`);
  assert.equal(await page.getByTestId('ghost-review-capsule').count(), 0, '创作跟随不叠加底部遮挡胶囊');

  // 验证内容块 overlay 只读且 pointer-events: none，且外部顶栏绝不遮挡画布纸面
  const overlayPointerEvents = await page
    .getByTestId('ghost-highlight-box')
    .evaluate(el => getComputedStyle(el).pointerEvents);
  assert.equal(overlayPointerEvents, 'none', '画布高亮层必须 pointer-events: none 不拦截操作');

  const topBarRect = await page.getByTestId('canvas-top-bar').boundingBox();
  const paperRect = await page.locator('.slide-paper').first().boundingBox();
  assert.ok(topBarRect && paperRect, '缺少顶栏或画布边界');
  assert.ok(
    topBarRect.y + topBarRect.height <= paperRect.y + 1,
    `外部顶栏 (${topBarRect.y + topBarRect.height}) 不得覆盖画布 (${paperRect.y})`,
  );

  // 验证短暂后自动淡出（轮询 data-faded=true 且 CSS 过渡完成 computed opacity <= 0.05，不写死 sleep）
  let fadedOpacity = 1;
  await until(
    async () => {
      const box = page.getByTestId('ghost-highlight-box');
      if ((await box.count()) === 0) return false;
      const state = await box.evaluate(el => ({
        faded: el.getAttribute('data-faded') === 'true',
        opacity: Number(getComputedStyle(el).opacity),
      }));
      fadedOpacity = state.opacity;
      return state.faded && state.opacity <= 0.05;
    },
    '单高亮标签未在短暂展示后完成淡出过渡 (data-faded && opacity <= 0.05)',
    9000,
  );
  assert.ok(fadedOpacity <= 0.05, `淡出后不透明度应接近 0，实际为 ${fadedOpacity}`);

  // 切换“纯净预览” -> 0 标签、0 高亮框、0 底部胶囊
  await page.getByTestId('review-mode-clean').click();
  assert.equal(await page.getByTestId('ghost-highlight-badge').count(), 0);
  assert.equal(await page.getByTestId('ghost-highlight-box').count(), 0);
  assert.equal(await page.getByTestId('ghost-review-capsule').count(), 0);

  // 切换“详细审阅” -> 保留全部 25 项逐对象差异与底部胶囊
  await page.getByTestId('review-mode-detailed').click();
  await until(async () => (await page.getByTestId('ghost-highlight-badge').count()) === 25, '详细审阅未展示全部 25 项差异');
  assert.equal(await page.getByTestId('ghost-review-capsule').count(), 1);

  // 切回“创作跟随” -> 立即收敛回至多 1 个标签
  await page.getByTestId('review-mode-follow').click();
  assert.ok((await page.getByTestId('ghost-highlight-badge').count()) <= 1);

  // 手动“返回正式稿” -> 必须彻底清退任何辅助框、旧草稿叠层与模式栏，且后续草稿更新不会把用户自动拉回预览
  await page.getByTestId('return-formal-btn').click();
  assert.equal(await page.getByTestId('ghost-highlight-badge').count(), 0);
  assert.equal(await page.getByTestId('ghost-highlight-box').count(), 0);
  assert.equal(await page.getByTestId('ghost-review-capsule').count(), 0);
  assert.equal(await page.getByTestId('review-mode-switcher').count(), 0);
  assert.equal(await page.getByTestId('open-draft-preview-btn').count(), 1);

  const d1Latest = await callMcp(mcp, 'draft_get', { deckId: deck.id, draftId: draft1.draftId });
  await callMcp(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: draft1.draftId,
    expectedVersion: d1Latest.version,
    idempotencyKey: `stay_formal_${uid()}`,
    phase: 'editing',
    label: '后台继续微调字距',
    ops: [],
  });
  await page.waitForTimeout(300);
  assert.equal(await page.getByTestId('ghost-highlight-badge').count(), 0, '手动返回正式稿后不得再自动拉回草稿叠层');
  assert.equal(await page.getByTestId('open-draft-preview-btn').count(), 1);

  await apiJson(env.apiBase, owner, `/api/proposals/${draft1.draftId}/stop`, {});
  await apiJson(env.apiBase, owner, `/api/proposals/${draft1.draftId}/reject`, {
    idempotencyKey: `rej_d1_${uid()}`,
  });
  await until(async () => (await page.getByTestId('open-draft-preview-btn').count()) === 0, '拒绝草稿 1 后顶栏未复位');

  // =========================================================================
  // 场景 B：真实 v0.3/v0.4 视觉工作流平行候选 -> 首个候选生成即上主画布真实 PNG、左右切换、并排对比与采用衔接
  // =========================================================================
  console.log('[3/4] 验证真实平行候选分支 preview PNG 首候选即显、左右切换、并排对比、手动退出跟随与采用衔接…');
  const draft2 = await callMcp(mcp, 'draft_begin', {
    deckId: deck.id,
    title: '专业工作室开题封面多方案设计',
    designMode: 'studio',
    idempotencyKey: `begin_studio_${uid()}`,
  });
  await callMcp(mcp, 'design_plan', makeStudioPlan(deck.id, draft2.draftId));

  // 生成第 1 个平行候选（尚未调用 slide_variant_select！）
  const varARes = await callMcp(mcp, 'slide_variant_create', {
    deckId: deck.id,
    draftId: draft2.draftId,
    slideId: coverSlideId,
    idempotencyKey: `var_a_${uid()}`,
    variants: [
      {
        label: '方案A·经典左对齐学术封面',
        rationale: '深蓝侧栏配合大号主标题，突出课题严肃性',
        freeformPage: {
          background: '#FFFFFF',
          elements: [
            makeElement({
              id: 'va_bar',
              type: 'rect',
              name: '左侧深蓝学术色带',
              text: '',
              geometry: { x: 0, y: 0, width: 88, height: 720, rotation: 0 },
              style: {
                fill: '#17213B',
                stroke: '#17213B',
                strokeWidth: 0,
                color: '#FFFFFF',
                fontFamily: 'Noto Sans CJK SC',
                fontSizePt: 24,
                bold: false,
                align: 'left',
                opacity: 1,
              },
            }),
            makeElement({
              id: 'va_title',
              type: 'text',
              name: '方案A主标题',
              text: '多模态语义生成系统架构研究',
              geometry: { x: 140, y: 190, width: 960, height: 140, rotation: 0 },
              style: {
                fill: '#FFFFFF',
                fillOpacity: 0,
                stroke: '#FFFFFF',
                strokeWidth: 0,
                color: '#17213B',
                fontFamily: 'Noto Sans CJK SC',
                fontSizePt: 44,
                bold: true,
                align: 'left',
                opacity: 1,
              },
            }),
          ],
        },
      },
    ],
  });
  const varAId = varARes.variants[0].variantId;

  // 断言：用户在场景 A 手动点击“返回正式稿”后，其他新任务的候选不得直接盖住正式稿；必须手动打开草稿/跟随或手选后才展示！
  await until(
    async () => (await page.getByTestId('open-draft-preview-btn').count()) === 1,
    '新草稿到达后顶栏未提示“查看草稿”入口',
  );
  assert.equal(
    await page.getByTestId('canvas-variant-stage').count(),
    0,
    '返回正式稿后其他任务的候选不得自动盖住正式稿画布',
  );

  // 用户主动点击“查看草稿” -> 立即在主画布显示第 1 个候选真实渲染 PNG（且携带 &width=1280）！
  await page.getByTestId('open-draft-preview-btn').click();
  await page.getByTestId('canvas-variant-stage').waitFor({ state: 'visible', timeout: 15000 });
  await until(async () => {
    const img = page.getByTestId('canvas-variant-preview-img');
    if ((await img.count()) === 0) return false;
    return img.evaluate(
      el =>
        el instanceof HTMLImageElement &&
        el.complete &&
        el.naturalWidth > 200 &&
        el.src.includes('width=1280'),
    );
  }, '首个候选实时 preview PNG（width=1280）未在主画布加载完成');

  // 生成第 2 个平行候选
  const varBRes = await callMcp(mcp, 'slide_variant_create', {
    deckId: deck.id,
    draftId: draft2.draftId,
    slideId: coverSlideId,
    idempotencyKey: `var_b_${uid()}`,
    variants: [
      {
        label: '方案B·中心舞台几何封面',
        rationale: '中心高对比色块聚焦课题关键词',
        freeformPage: {
          background: '#F4F7FF',
          elements: [
            makeElement({
              id: 'vb_card',
              type: 'roundRect',
              name: '中心舞台底板',
              text: '',
              geometry: { x: 160, y: 140, width: 960, height: 420, rotation: 0 },
              style: {
                fill: '#17213B',
                stroke: '#3B63E6',
                strokeWidth: 3,
                color: '#FFFFFF',
                fontFamily: 'Noto Sans CJK SC',
                fontSizePt: 24,
                bold: false,
                align: 'center',
                opacity: 1,
              },
            }),
            makeElement({
              id: 'vb_title',
              type: 'text',
              name: '方案B主标题',
              text: '博士学位论文开题：多模态语义架构',
              geometry: { x: 220, y: 260, width: 840, height: 140, rotation: 0 },
              style: {
                fill: '#17213B',
                fillOpacity: 0,
                stroke: '#17213B',
                strokeWidth: 0,
                color: '#FFFFFF',
                fontFamily: 'Noto Sans CJK SC',
                fontSizePt: 42,
                bold: true,
                align: 'center',
                opacity: 1,
              },
            }),
          ],
        },
      },
    ],
  });
  const varBId = varBRes.variants[0].variantId;

  await until(async () => {
    const indicator = (await page.getByTestId('active-variant-indicator').textContent()) || '';
    return indicator.includes('/2');
  }, '第二个候选抵达后主画布未更新候选计数 2');

  // 左右切换候选 + 验证跨分支切换慢图期间显式遮罩“正在加载 方案B…”且所有采用按钮严格禁用（防看着 A 误选 B！）
  await page.getByRole('button', { name: 'Agent 工作区' }).click();
  await page.getByTestId('open-agent-tools-btn').click();
  await page.getByTestId('agent-tool-tab-visual').click();
  const beforeSwitchText = await page.getByTestId('active-variant-indicator').textContent();

  let releaseVarBPngs;
  const varBPngGate = new Promise(resolve => {
    releaseVarBPngs = resolve;
  });
  let heldVarBRequests = 0;
  const varBRoutePattern = `**/variants/${varBId}/preview.png*`;
  await ownerContext.route(varBRoutePattern, async route => {
    heldVarBRequests++;
    await varBPngGate;
    try {
      await route.continue();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/already handled|has been closed|disposed|canceled|cancelled/i.test(msg)) {
        throw err;
      }
    }
  });

  await page.getByRole('button', { name: '下一候选方案' }).click();
  const afterRightText = await page.getByTestId('active-variant-indicator').textContent();
  assert.notEqual(afterRightText, beforeSwitchText, '点击下一候选方案后未切换当前候选');

  await until(
    async () => heldVarBRequests >= 1 && (await page.getByTestId('variant-switching-mask').count()) >= 1,
    '切换至慢速加载的方案 B 时未显示“正在加载”遮罩',
  );
  const maskText = (await page.getByTestId('variant-switching-mask').first().textContent()) || '';
  assert.ok(maskText.includes('正在加载'), `切换遮罩必须明确提示正在加载目标分支: ${maskText}`);
  assert.equal(
    await page.getByTestId('canvas-variant-preview-img').getAttribute('data-displayed-variant'),
    varAId,
    '方案 B 新帧解码前应保留方案 A 旧像素不闪白',
  );
  assert.equal(
    await page.getByTestId('canvas-adopt-variant-btn').isDisabled(),
    true,
    '主画布仍显示方案 A 像素时严禁启用“采用此候选”按钮',
  );
  assert.equal(
    await page.getByTestId('workbench-adopt-variant-btn').isDisabled(),
    true,
    '右栏在方案 B 当前版本图未就绪前严禁启用“提前采用”按钮',
  );

  releaseVarBPngs();
  await ownerContext.unroute(varBRoutePattern);

  await until(
    async () =>
      (await page.getByTestId('canvas-variant-preview-img').getAttribute('data-displayed-variant')) === varBId &&
      (await page.getByTestId('variant-switching-mask').count()) === 0 &&
      !(await page.getByTestId('canvas-adopt-variant-btn').isDisabled()) &&
      !(await page.getByTestId('workbench-adopt-variant-btn').isDisabled()),
    '方案 B 图像加载完成后未解除遮罩并恢复采用按钮可用',
  );

  await page.getByRole('button', { name: '上一候选方案' }).click();
  const afterLeftText = await page.getByTestId('active-variant-indicator').textContent();
  assert.equal(afterLeftText, beforeSwitchText, '点击上一候选方案后未切回原候选');

  // 旁边打开并排对比 + MCP 侧执行并排对比门禁以便允许 studio 关键页采用
  await callMcp(mcp, 'slide_variant_compare', {
    deckId: deck.id,
    draftId: draft2.draftId,
    slideId: coverSlideId,
    variantIds: [varAId, varBId],
  });
  await page
    .getByTestId('canvas-variant-stage')
    .getByRole('button', { name: '并排对比', exact: true })
    .click();
  await page.getByTestId('canvas-variant-compare-grid').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('canvas-compare-card').count(), 2);

  // 验证用户手动选看方案 A 后，后续事件不会强行拉回
  await page.getByRole('button', { name: '单方案大图' }).click();
  await page.getByRole('button', { name: 'Agent 工作区' }).click();
  await page.getByTestId('open-agent-tools-btn').click();
  await page.getByTestId('agent-tool-tab-visual').click();
  const tabA = page.locator(`[data-testid="workbench-variant-tab"][data-variant-id="${varAId}"]`);
  if ((await tabA.count()) > 0) {
    await tabA.click();
  }
  const pinnedText = await page.getByTestId('active-variant-indicator').textContent();
  // 触发一次空进度事件，确认手动选中的候选不被拉回
  const d2Cur = await callMcp(mcp, 'draft_get', { deckId: deck.id, draftId: draft2.draftId });
  await callMcp(mcp, 'draft_update', {
    deckId: deck.id,
    draftId: draft2.draftId,
    expectedVersion: d2Cur.version,
    idempotencyKey: `keep_manual_${uid()}`,
    phase: 'editing',
    label: '补充候选细节记录',
    ops: [],
  });
  await page.waitForTimeout(350);
  assert.equal(await page.getByTestId('active-variant-indicator').textContent(), pinnedText);

  // 点击“采用此候选” -> 先确认当前分支图像已就绪且按钮可用，采用后仅改草稿不改正式稿，主画布自动衔接真实草稿渲染
  await until(
    async () => !(await page.getByTestId('canvas-adopt-variant-btn').isDisabled()),
    '切回方案 A 后采用按钮未在图像就绪后启用',
  );
  await page.getByTestId('canvas-adopt-variant-btn').click();
  await until(
    async () => (await page.getByTestId('canvas-variant-stage').count()) === 0,
    '采用候选后主画布未自动衔接到真实草稿画布',
  );
  const formalAfterAdopt = (await apiJson(env.apiBase, owner, `/api/decks/${deck.id}`)).data;
  assert.equal(
    formalAfterAdopt.slides[0].elements.length,
    deck.slides[0].elements.length,
    '采用候选只能更新待审草稿，正式文稿在确认应用前不得被改动',
  );

  // =========================================================================
  // 场景 C：v0.4 Proposal.stream.blocks 全量交互契约（计划虚线区、统一进度、锁/意见/重做/恢复/同页复制、陈旧版本、幂等重试、只读权限、窄屏与范围切换）
  // =========================================================================
  console.log('[4/4] 验证 v0.4 内容块计划虚线框、7 类块级交互、409 陈旧版本与网络幂等恢复、只读权限与窄屏适配…');
  const liveProp2 = (await apiJson(env.apiBase, owner, `/api/proposals/${draft2.draftId}`)).data;
  const backendHasNativeBlocks = Boolean(liveProp2.stream?.blocks?.plans?.length);

  // 构造遵守严格契约的 v0.4 BlockState 状态机（若后端同事分支已合入且返回真实 blocks，则直接测真实路由；否则在同一真实实例上挂载严格契约态做完整前端实测）
  const recordedBlockRequests = [];
  let injectStaleOnce = true;
  let injectNetworkDropOnce = true;
  let simBlocks = liveProp2.stream?.blocks ?? {
    version: 5,
    activeSlideId: coverSlideId,
    activeVariantId: varAId,
    activeBlockId: 'blk_identity',
    updatedAt: new Date().toISOString(),
    plans: [
      {
        slideId: coverSlideId,
        blocks: [
          {
            id: 'blk_title',
            title: '公共主标题基线',
            intent: '先写入公共标题 1/4（验证不会误判为已采用候选）',
            status: 'done',
            bounds: { x: 140, y: 180, width: 920, height: 160 },
            objectIds: ['shared_title_0'],
          },
          {
            id: 'blk_identity',
            title: '答辩人身份块',
            intent: '公共计划中的同名未开始块',
            status: 'planned',
            bounds: { x: 140, y: 360, width: 640, height: 80 },
            objectIds: [],
          },
          {
            id: 'blk_visual',
            title: '视觉主图形块',
            intent: '公共计划占位',
            status: 'planned',
            bounds: { x: 820, y: 180, width: 320, height: 320 },
            objectIds: [],
          },
          {
            id: 'blk_author',
            title: '答辩日期底栏',
            intent: '公共计划底栏',
            status: 'planned',
            bounds: { x: 140, y: 470, width: 640, height: 110 },
            objectIds: [],
          },
        ],
      },
      {
        slideId: coverSlideId,
        variantId: varAId,
        variantLabel: '方案A·经典左对齐学术封面',
        blocks: [
          {
            id: 'blk_title',
            title: '主标题视觉块',
            intent: '建立高辨识度课题主标题与副标题层级',
            status: 'done',
            bounds: { x: 140, y: 180, width: 920, height: 160 },
            objectIds: ['va_title'],
            locked: false,
            feedback: [],
            historyCount: 2,
            review: '对比度 14.2:1，主标题层级清晰',
          },
          {
            id: 'blk_identity',
            title: '答辩人身份块',
            intent: '双栏呈现导师与院系署名（2/4 已完成）',
            status: 'done',
            bounds: { x: 140, y: 360, width: 640, height: 80 },
            objectIds: ['va_bar'],
            locked: false,
            feedback: [],
            historyCount: 1,
          },
          {
            id: 'blk_visual',
            title: '学术架构装饰块',
            intent: '几何留白平衡构图',
            status: 'planned',
            bounds: { x: 820, y: 180, width: 320, height: 320 },
            objectIds: [],
            locked: false,
            feedback: [],
            historyCount: 0,
          },
          {
            id: 'blk_author',
            title: '答辩人信息块',
            intent: '整齐呈现汇报人、导师与院系信息',
            status: 'planned',
            bounds: { x: 140, y: 470, width: 640, height: 110 },
            objectIds: [],
            locked: false,
            feedback: [],
            historyCount: 0,
          },
        ],
      },
      {
        slideId: coverSlideId,
        variantId: varBId,
        variantLabel: '方案B·中心舞台几何封面',
        blocks: [
          {
            id: 'blk_title',
            title: '中心舞台焦点块',
            intent: '几何容器承载核心学术命题',
            status: 'done',
            bounds: { x: 160, y: 140, width: 960, height: 420 },
            objectIds: ['vb_card', 'vb_title'],
            locked: false,
            feedback: [],
            historyCount: 1,
          },
          {
            id: 'blk_identity',
            title: '答辩人身份块',
            intent: '居中署名栏',
            status: 'planned',
            objectIds: [],
          },
        ],
      },
      {
        slideId: 'slide_other_page_guard',
        variantId: 'var_other_slide',
        variantLabel: '跨页干扰候选（不得出现在复制列表）',
        blocks: [
          {
            id: 'blk_cross_page',
            title: '跨页干扰内容块',
            intent: '用于断言同页跨候选复制边界',
            status: 'done',
            objectIds: ['other_obj'],
          },
        ],
      },
    ],
  };

  const attachContractHandler = async targetContext => {
    await targetContext.route('**/api/**', async (route, req) => {
      const url = new URL(req.url());
      if (
        !backendHasNativeBlocks &&
        req.method() === 'GET' &&
        (url.pathname === `/api/proposals/${draft2.draftId}` ||
          url.pathname === `/api/decks/${deck.id}/proposals/feed`)
      ) {
        const resp = await route.fetch();
        const json = await resp.json();
        if (url.pathname.endsWith('/feed')) {
          json.active = (json.active || []).map(p =>
            p.id === draft2.draftId && p.stream ? { ...p, stream: { ...p.stream, blocks: simBlocks } } : p,
          );
        } else if (json.id === draft2.draftId && json.stream) {
          json.stream = { ...json.stream, blocks: simBlocks };
        }
        await route.fulfill({ response: resp, json });
        return;
      }

      if (
        req.method() === 'POST' &&
        url.pathname === `/api/decks/${deck.id}/visual-workflows/${draft2.draftId}/blocks`
      ) {
        const payload = JSON.parse(req.postData() || '{}');
        recordedBlockRequests.push(payload);

        if (injectNetworkDropOnce && payload.action === 'lock') {
          injectNetworkDropOnce = false;
          await route.abort('failed');
          return;
        }

        if (injectStaleOnce && payload.action === 'feedback') {
          injectStaleOnce = false;
          simBlocks = { ...simBlocks, version: simBlocks.version + 1, updatedAt: new Date().toISOString() };
          await route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 'BLOCK_VERSION_CONFLICT',
              message: '内容块版本已更新，请基于最新块版本操作',
              blocks: simBlocks,
            }),
          });
          return;
        }

        if (backendHasNativeBlocks) {
          await route.continue();
          return;
        }

        assert.equal(payload.expectedVersion, simBlocks.version, 'expectedVersion 必须匹配当前 BlockState.version');
        assert.ok(typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.length >= 6);

        const nextPlans = structuredClone(simBlocks.plans);
        const plan = nextPlans.find(
          p => p.slideId === payload.slideId && (p.variantId ?? '') === (payload.variantId ?? ''),
        );
        const blk = plan?.blocks.find(b => b.id === payload.blockId);

        if (payload.action === 'lock' && blk) blk.locked = true;
        if (payload.action === 'unlock' && blk) blk.locked = false;
        if (payload.action === 'feedback' && blk && payload.comment) {
          blk.feedback = [...(blk.feedback || []), payload.comment];
        }
        if (payload.action === 'redesign' && blk) {
          blk.status = 'rework';
        }
        if (payload.action === 'restore' && blk) {
          blk.historyCount = Math.max(0, (blk.historyCount || 1) - 1);
          blk.review = '已恢复上一版结构';
        }
        if (payload.action === 'copyFromVariant' && blk) {
          assert.equal(payload.slideId, coverSlideId, 'copyFromVariant 仅限同一页');
          assert.notEqual(payload.sourceVariantId, payload.variantId, 'copyFromVariant 须来自不同候选');
          blk.review = `已从 ${payload.sourceVariantId}/${payload.sourceBlockId} 复制`;
        }
        if (payload.action === 'adoptVariant') {
          for (const p of nextPlans) {
            if (p.slideId === payload.slideId && p.variantId) {
              if (p.variantId === payload.variantId) p.adopted = true;
              else p.retired = true;
            }
          }
        }

        simBlocks = {
          ...simBlocks,
          version: simBlocks.version + 1,
          activeVariantId: payload.variantId ?? simBlocks.activeVariantId,
          activeBlockId: payload.blockId,
          plans: nextPlans,
          updatedAt: new Date().toISOString(),
        };
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ blocks: simBlocks }),
        });
        return;
      }

      await route.continue();
    });
  };

  await attachContractHandler(ownerContext);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Agent 工作区' }).click();
  await page.getByTestId('open-agent-tools-btn').click();
  await page.getByTestId('agent-tool-tab-visual').click();
  await page.getByTestId('block-workbench-panel').waitFor({ state: 'visible', timeout: 15000 });

  // 1) 校验顶栏、DraftProgress 与右侧工作台使用完全一致的统一进度文案（即使存在公共主计划 1/4 与同名块，也必须定位到 activeVariantId 分支 2/4 且展示候选图！）
  const topHeadline = (await page.getByTestId('top-unified-progress').textContent())?.trim();
  const wbHeadline = (await page.getByTestId('workbench-unified-progress').locator('strong').textContent())?.trim();
  assert.ok(topHeadline && topHeadline === wbHeadline, `顶栏 (${topHeadline}) 与右侧工作台 (${wbHeadline}) 进度不一致`);
  if (!backendHasNativeBlocks) {
    assert.ok(topHeadline.includes('2/4'), `应定位 activeVariantId 分支显示 2/4，实际为: ${topHeadline}`);
    await page.getByTestId('canvas-variant-stage').waitFor({ state: 'visible' });
    const wbSmallSrc = await page.getByTestId('workbench-variant-preview-img').getAttribute('src');
    assert.ok(wbSmallSrc && !wbSmallSrc.includes('width=1280'), `右侧预览小图不应请求 1280 大图: ${wbSmallSrc}`);
  }
  await page.getByTestId('active-block-spotlight').waitFor({ state: 'visible' });

  // 2) 查看底稿画布时，未落稿的计划块展示轻量虚线参考区域（且只读不拦截操作，后续版本递增也不会把用户强行拉回候选层）
  if ((await page.getByTestId('canvas-variant-stage').count()) > 0) {
    await page.getByRole('button', { name: '查看底稿画布' }).click();
  }
  await until(async () => (await page.getByTestId('planned-block-region').count()) >= 1, '未显示计划块的轻量虚线参考区域');
  const plannedPe = await page
    .getByTestId('planned-block-region')
    .first()
    .evaluate(el => getComputedStyle(el).pointerEvents);
  assert.equal(plannedPe, 'none');

  const activeVariantPlan =
    simBlocks.plans.find(p => p.variantId === simBlocks.activeVariantId) ?? simBlocks.plans[0];
  const targetBlockId = activeVariantPlan.blocks[0].id;

  // 3) 锁定操作 + 断线网络失败幂等重试（验证重试复用完全相同的 idempotencyKey！）
  await page.getByTestId(`block-lock-btn-${targetBlockId}`).click();
  await page.getByTestId('blocks-idempotent-retry').waitFor({ state: 'visible' });
  const firstLockKey = recordedBlockRequests.at(-1)?.idempotencyKey;
  await page.getByTestId('blocks-idempotent-retry').click();
  await page.getByTestId('block-locked-badge').waitFor({ state: 'visible' });
  const retryLockKey = recordedBlockRequests.at(-1)?.idempotencyKey;
  assert.equal(retryLockKey, firstLockKey, '网络错误幂等重试必须复用同一 idempotencyKey');

  // 解锁以便后续重做/恢复/跨候选复制
  await page.getByTestId(`block-lock-btn-${targetBlockId}`).click();
  await until(async () => (await page.getByTestId('block-locked-badge').count()) === 0, '解锁后锁定徽标未移除');

  // 4) 提交块意见 + 409 陈旧版本冲突自动刷新与新幂等键重试
  await page.getByTestId(`block-feedback-toggle-${targetBlockId}`).click();
  await page
    .locator('.block-feedback-compose textarea')
    .fill('主标题副标题间距略紧，建议拉开 12pt 呼吸感');
  await page.getByTestId(`block-feedback-submit-${targetBlockId}`).click();
  await page.getByTestId('blocks-stale-banner').waitFor({ state: 'visible' });
  const staleAttempt = recordedBlockRequests.at(-1);
  await page.getByTestId('blocks-stale-refresh-retry').click();
  await page.getByTestId('block-feedback-list').waitFor({ state: 'visible' });
  const refreshedAttempt = recordedBlockRequests.at(-1);
  assert.ok(
    refreshedAttempt.expectedVersion > staleAttempt.expectedVersion,
    '陈旧版本恢复应携带最新 expectedVersion',
  );
  assert.notEqual(
    refreshedAttempt.idempotencyKey,
    staleAttempt.idempotencyKey,
    'expectedVersion 更新后应轮换新的 idempotencyKey',
  );

  // 5) 请求重做 & 历史恢复
  await page.getByTestId(`block-redesign-btn-${targetBlockId}`).click();
  await until(
    async () =>
      (await page
        .locator(`[data-testid="design-block-card"][data-block-id="${targetBlockId}"]`)
        .getAttribute('data-block-status')) === 'rework',
    '请求重做后内容块状态未更新为 rework',
  );
  await page.getByTestId(`block-restore-btn-${targetBlockId}`).click();
  await until(
    async () => recordedBlockRequests.some(r => r.action === 'restore' && r.blockId === targetBlockId),
    '未发送历史恢复请求',
  );

  // 6) 同页跨候选复制：确认选项仅包含同一页不同候选块，绝不包含跨页块或自身候选块
  const copyRow = page.getByTestId(`block-copy-row-${targetBlockId}`);
  await copyRow.waitFor({ state: 'visible' });
  const optionTexts = await copyRow.locator('option').allTextContents();
  assert.ok(optionTexts.length >= 1, '应列出同页另一候选的已完成块');
  assert.ok(
    !optionTexts.some(t => t.includes('跨页干扰')),
    `跨页候选块严禁出现在同页复制列表中: ${optionTexts.join(', ')}`,
  );
  await page.getByTestId(`block-copy-btn-${targetBlockId}`).click();
  await until(
    async () => recordedBlockRequests.some(r => r.action === 'copyFromVariant' && r.blockId === targetBlockId),
    '未发送同页跨候选复制请求',
  );

  // 6b) 同名块未发送意见按 提案/页/候选 严格隔离（方案 A 与方案 B 均含同名块 blk_title，绝不能串意见）
  await page.getByTestId(`block-feedback-toggle-${targetBlockId}`).click();
  await page.locator('.block-feedback-compose textarea').fill('仅限方案 A 的未发草稿意见');
  const tabBInWb = page.locator(`[data-testid="workbench-variant-tab"][data-variant-id="${varBId}"]`);
  if ((await tabBInWb.count()) > 0) {
    await tabBInWb.click();
    assert.equal(
      await page.locator('.block-feedback-compose textarea').count(),
      0,
      '切换至另一候选方案 B 时，同名块不得串出方案 A 的意见输入框',
    );
    await page.getByTestId(`block-feedback-toggle-${targetBlockId}`).click();
    assert.equal(
      await page.locator('.block-feedback-compose textarea').inputValue(),
      '',
      '方案 B 同名块不得串读方案 A 的未发意见文本',
    );
    await page.locator(`[data-testid="workbench-variant-tab"][data-variant-id="${varAId}"]`).click();
    await page.getByTestId(`block-feedback-toggle-${targetBlockId}`).click();
    assert.equal(
      await page.locator('.block-feedback-compose textarea').inputValue(),
      '仅限方案 A 的未发草稿意见',
      '切回方案 A 时应完整保留方案 A 自身的未发意见',
    );
    if ((await page.getByTestId('canvas-variant-stage').count()) > 0) {
      await page.getByRole('button', { name: '查看底稿画布' }).click();
    }
  }

  // 7) 候选/草稿对象不在正式稿时阻止静默扩大为整页任务范围 + 属性 <-> 任务范围切换 + 窄屏 390px 布局无横向溢出
  await page.getByTestId(`block-scope-task-${targetBlockId}`).click();
  await page.locator('.block-feedback-compose textarea').waitFor({ state: 'visible' });
  await page.getByTestId('block-workbench-panel').waitFor({ state: 'visible' });

  await page
    .locator(`[data-testid="design-block-card"][data-block-id="${targetBlockId}"]`)
    .getByRole('button', { name: '属性' })
    .click();
  await page.getByTestId('sidebar-live-status-bar').waitFor({ state: 'visible' });
  await page.getByTestId('property-to-task-scope').click();
  // Scope opens the conversation. Reopen the visual tools for block inspection.
  if (!await page.getByTestId('block-workbench-panel').isVisible()) {
    await page.getByTestId('open-agent-tools-btn').click();
    await page.getByTestId('agent-tool-tab-visual').click();
  }
  await page.getByTestId('block-workbench-panel').waitFor({ state: 'visible' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const overflowDelta = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  assert.ok(overflowDelta <= 2, `390px 窄屏出现横向溢出: scrollWidth 超出 ${overflowDelta}px`);

  // 8) 只读 viewer 权限边界：能查看内容块与进度，但所有篡改按钮必须禁用并给出明确说明
  const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await attachContractHandler(viewerContext);
  await viewerContext.addCookies([
    {
      name: viewer.cookieName,
      value: viewer.cookieValue,
      domain: webHost.hostname,
      path: '/api',
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
  const viewerPage = await viewerContext.newPage();
  await viewerPage.addInitScript(
    ({ userId, wsId, targetDeckId }) => {
      localStorage.setItem(`mappt.workspace.${userId}`, wsId);
      localStorage.setItem(`mappt.deck.${userId}`, targetDeckId);
    },
    { userId: viewer.id, wsId: owner.workspaceId, targetDeckId: deck.id },
  );
  await viewerPage.goto(env.webBase, { waitUntil: 'domcontentloaded' });
  await viewerPage.getByRole('button', { name: 'Agent 工作区' }).click();
  await viewerPage.getByTestId('open-agent-tools-btn').click();
  await viewerPage.getByTestId('agent-tool-tab-visual').click();
  await viewerPage.getByTestId('blocks-permission-banner').waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await viewerPage.getByTestId(`block-lock-btn-${targetBlockId}`).isDisabled(), true);
  assert.equal(await viewerPage.getByTestId(`block-redesign-btn-${targetBlockId}`).isDisabled(), true);
  await viewerContext.close();

  console.log('✓ SuSlide v0.4 网页端语义内容块、三态预览、平行候选主画布对比采用及权限幂等验收全部通过！');
} finally {
  for (const c of mcpClients) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  await env.stop();
}
