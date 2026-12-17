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
import { createChart, createTable, dependenciesFor, makeElement, type Deck, type Operation } from '@suslide/document';
import { codexArguments, resolveTaskTimeoutMs, type RunnerSettings } from '../apps/api/src/codex.ts';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import type { Proposal } from '../apps/api/src/store.ts';
import {
  analyzeDivisionPlan,
  createDefaultMultiPlan,
  effectiveComposeBudget,
  evaluateGroupReviewStatus,
  evaluateProposalReviewNotice,
  findContinuableDraft,
  readStoredPanelDraft,
  recommendBudgetMinutes,
  summarizeTaskGroups,
} from '../apps/web/src/taskPanelModel.ts';

const uid = () => randomUUID().replaceAll('-', '');
const nonce = uid();
const database = 'suslide_task_gov_' + nonce;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suslide-task-gov-'));
const barrierDir = path.join(root, 'barriers');
const fixtureBin = path.join(root, 'codex-governance.mjs');
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const taskIds: string[] = [];

type User = { id: string; cookie: string; workspaceId: string };
let db: pg.Client;
let server: ChildProcess | undefined;
let base: string;
let serverEnv: NodeJS.ProcessEnv;
let owner: User;
let editor: User;
let viewer: User;
let outsider: User;

function writeGovernanceFixtureBinary() {
  const clientUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/index.js');
  const transportUrl = import.meta.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const script = `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from ${JSON.stringify(clientUrl)};
import { StreamableHTTPClientTransport } from ${JSON.stringify(transportUrl)};

if (process.argv.includes('--help')) {
  console.log('--ignore-user-config --ignore-rules --ephemeral --strict-config');
  process.exit(0);
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
emit({ type: 'thread.started', thread_id: 'gov-fixture' });

const isContinuation = prompt.includes('【续写上下文：基于已显式采纳的正式稿继续】');
const controlSection = isContinuation ? (prompt.split('【续写补充要求】')[1] ?? '') : prompt;
const mode = controlSection.match(/FIXTURE_MODE=([a-z_]+)/)?.[1] ?? 'draft_edit';
const barrierTag = controlSection.match(/BARRIER=([a-zA-Z0-9_-]+)/)?.[1];
const probeOtherSlide = controlSection.match(/PROBE_SLIDE=([a-zA-Z0-9_-]+)/)?.[1];
const deckId = prompt.match(/目标 deckId=([a-zA-Z0-9_-]+)/)?.[1];
const contextId = prompt.match(/contextId=(context_[a-zA-Z0-9_-]+)/)?.[1];
const token = process.env.SUSLIDE_TASK_TOKEN ?? '';
const tokenFingerprint = createHash('sha256').update(token).digest('hex').slice(0, 16);

let parentTimeoutArg = null;
try {
  const ppid = process.ppid;
  const cmd = fs.readFileSync('/proc/' + ppid + '/cmdline', 'utf8').split('\\0').filter(Boolean);
  parentTimeoutArg = cmd.find(a => /^\\d+(\\.\\d+)?s$/.test(a)) ?? null;
} catch {}
const toolTimeoutOpt = process.argv.find(a => a.startsWith('mcp_servers.suslide_task.tool_timeout_sec='));
const toolTimeoutSec = toolTimeoutOpt ? Number(toolTimeoutOpt.split('=')[1]) : null;

if (mode === 'timeout') {
  process.exitCode = 124;
  emit({ type: 'turn.failed' });
  process.exit();
}

const barrierDir = ${JSON.stringify(barrierDir)};
async function waitBarrier(tag) {
  if (!tag) return;
  const readyFile = path.join(barrierDir, tag + '.ready');
  const releaseFile = path.join(barrierDir, tag + '.release');
  fs.writeFileSync(readyFile, String(process.pid));
  while (!fs.existsSync(releaseFile)) {
    await new Promise(r => setTimeout(r, 25));
  }
}

const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
emit({ type: 'fixture.child', pid: child.pid, tokenFingerprint, parentTimeoutArg, toolTimeoutSec });

const urlArg = process.argv.find(v => v.startsWith('mcp_servers.suslide_task.url='));
const url = urlArg ? JSON.parse(urlArg.slice(urlArg.indexOf('=') + 1)) : null;

if (mode === 'budget_echo') {
  await waitBarrier(barrierTag);
  emit({
    type: 'item.completed',
    item: {
      type: 'agent_message',
      text: JSON.stringify({ parentTimeoutArg, toolTimeoutSec, tokenFingerprint, hasBudgetPrompt: prompt.includes('【执行预算：') }),
    },
  });
  emit({ type: 'turn.completed' });
  child.kill();
  process.exit(0);
}

const client = new Client({ name: 'gov-fixture-client', version: '1.0' });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  }));
  async function call(name, args, allowError = false) {
    const result = await client.callTool({ name, arguments: args });
    emit({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'suslide_task', tool: name } });
    const data = JSON.parse(result.content.find(c => c.type === 'text').text);
    if (result.isError && !allowError) throw new Error(data.code + ':' + data.message);
    return { isError: Boolean(result.isError), data };
  }

  let scopeDeniedCode = null;
  if (probeOtherSlide) {
    const denied = await call('slide_notes_get', { deckId, slideId: probeOtherSlide }, true);
    scopeDeniedCode = denied.isError ? denied.data.code : 'UNEXPECTED_ALLOW';
  }

  const completedSlidesMatch = prompt.match(/已完成页面ID=(\\[[^\\n]*\\])/);
  const completedSlides = completedSlidesMatch ? JSON.parse(completedSlidesMatch[1]) : [];

  const stateRes = await call('draft_begin', {
    deckId,
    ...(contextId ? { contextId } : {}),
    title: 'Governance fixture draft',
    idempotencyKey: 'begin_' + (contextId ?? process.pid),
  });
  let version = stateRes.data.version;
  const draftId = stateRes.data.draftId;
  const inspect = (await call('presentation_inspect', { deckId, draftId })).data;

  // Target text objects on authorized slides, skipping slides already completed in adopted continuation.
  const targets = inspect.objects.filter(o => o.type === 'text' && !completedSlides.includes(o.slideId));
  let updatedSlides = [];
  const roleTag = prompt.includes('【角色分工：内容撰写】')
    ? 'CONTENT'
    : prompt.includes('【角色分工：视觉设计】')
      ? 'DESIGN'
      : prompt.includes('【角色分工：数据图表】')
        ? 'DATA'
        : 'GENERAL';
  const styleMatch = prompt.match(/【共享风格规范】全组统一遵循以下风格要求：([^\\n]+)/)?.[1] ?? '';

  for (const [idx, obj] of targets.entries()) {
    const detail = (await call('object_get', { deckId, draftId, slideId: obj.slideId, objectId: obj.objectId })).data;
    const nextText = detail.object.text + ' | ' + roleTag + (styleMatch ? '[' + styleMatch.slice(0, 8) + ']' : '');
    const upd = await call('draft_update', {
      deckId,
      draftId,
      expectedVersion: version,
      idempotencyKey: 'step_' + idx,
      label: '更新页面 ' + obj.slideId,
      readSet: [detail.textDependency],
      ops: [{ type: 'setText', slideId: obj.slideId, objectId: obj.objectId, text: nextText }],
    });
    version = upd.data.version;
    updatedSlides.push(obj.slideId);
    if (idx === 0 && mode === 'partial_hang') {
      emit({ type: 'fixture.partial_saved', draftId, version, slideId: obj.slideId });
      await waitBarrier(barrierTag ?? 'never_released_' + process.pid);
    }
  }

  await waitBarrier(barrierTag);
  await call('draft_finish', { deckId, draftId, expectedVersion: version, idempotencyKey: 'finish' });
  emit({
    type: 'item.completed',
    item: {
      type: 'agent_message',
      text: JSON.stringify({
        tokenFingerprint,
        parentTimeoutArg,
        toolTimeoutSec,
        roleTag,
        styleMatch,
        scopeDeniedCode,
        skippedSlides: completedSlides,
        updatedSlides,
      }),
    },
  });
  emit({ type: 'turn.completed' });
} catch (e) {
  emit({ type: 'turn.failed', error: { message: e.message } });
  process.exitCode = 1;
} finally {
  child.kill();
  await client.close().catch(() => {});
}
`;
  fs.mkdirSync(barrierDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(fixtureBin, script, { mode: 0o755 });
  fs.chmodSync(fixtureBin, 0o755);
}

async function until(check: () => boolean | Promise<boolean>, message: string, timeoutMs = 18000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(message);
}

async function freePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = (listener.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  return port;
}

async function request(user: User | null, route: string, body?: unknown, expectedStatus = 200) {
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      ...(user ? { Cookie: user.cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, `${route} expected ${expectedStatus}, got ${response.status}: ${JSON.stringify(data)}`);
  return { data, response };
}

async function registerUser(name: string): Promise<User> {
  const { data, response } = await request(null, '/api/auth/register', {
    username: 'gov_' + uid().slice(0, 14),
    name,
    password: 'Test-' + uid(),
  });
  return {
    id: data.user.id,
    workspaceId: data.user.defaultWorkspaceId,
    cookie: response.headers.get('set-cookie')!.split(';')[0],
  };
}

async function startServer() {
  const log = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    cwd: process.cwd(),
    env: serverEnv,
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  await until(async () => {
    if (server?.exitCode !== null) {
      throw new Error('Governance test API exited early: ' + fs.readFileSync(path.join(root, 'server.log'), 'utf8').slice(-2000));
    }
    try {
      const r = await fetch(base + '/api/agent-runner', {
        headers: { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN },
      });
      return r.ok && (await r.json()).available === true;
    } catch {
      return false;
    }
  }, 'Governance API runner did not become ready');
}

before(async () => {
  writeGovernanceFixtureBinary();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = '/' + database;
  db = new pg.Client({ connectionString: url.toString() });
  await db.connect();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(root, 'auth.json'), '{}', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'config.toml'), 'model="fixture-gov-model"\n', { mode: 0o600 });
  serverEnv = {
    ...process.env,
    DATABASE_URL: url.toString(),
    API_PORT: String(port),
    SUSLIDE_CODEX_BIN: fixtureBin,
    SUSLIDE_CODEX_PROFILE_DIR: root,
  };
  await startServer();

  owner = await registerUser('治理所有者');
  editor = await registerUser('治理编辑者');
  viewer = await registerUser('治理查看者');
  outsider = await registerUser('外部账号');
  for (const [u, role] of [[editor, 'editor'], [viewer, 'viewer']] as const) {
    const invite = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role })).data;
    await request(u, '/api/invites/accept', { token: invite.token });
  }
});

after(async () => {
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

async function editDeck(deck: Deck, ops: Operation[], user = owner): Promise<Deck> {
  return (await request(user, `/api/decks/${deck.id}/operations`, {
    idempotencyKey: 'op_' + uid(),
    readSet: dependenciesFor(deck, ops),
    ops,
  })).data.deck as Deck;
}

async function multiSlideDeck(slideCount = 4): Promise<Deck> {
  let d = (await request(owner, '/api/decks', { title: 'SuSlide v0.2 任务治理验收稿' })).data as Deck;
  const ops: Operation[] = [
    {
      type: 'addElement',
      slideId: d.slides[0].id,
      element: makeElement({ id: 'txt_0_' + uid().slice(0, 8), type: 'text', name: '第1页正文', text: 'P1初稿' }),
    },
  ];
  for (let i = 1; i < slideCount; i++) {
    const slideId = `slide_${i + 1}_${uid().slice(0, 8)}`;
    const extraElements = [
      makeElement({ id: `txt_${i}_${uid().slice(0, 8)}`, type: 'text', name: `第${i + 1}页正文`, text: `P${i + 1}初稿` }),
      ...(i === 2
        ? [
            createChart(`chart_${uid().slice(0, 8)}`, 'bar', () => `ser_${uid().slice(0, 8)}`),
            createTable(`tbl_${uid().slice(0, 8)}`, 2, 2, () => `cell_${uid().slice(0, 8)}`),
          ]
        : []),
    ];
    ops.push({ type: 'addSlide', slideId, name: `第 ${i + 1} 页`, elements: extraElements });
  }
  d = await editDeck(d, ops);
  return d;
}

async function waitTaskTerminal(deckId: string, taskId: string, user = owner): Promise<AgentTask> {
  let latest: AgentTask | undefined;
  await until(async () => {
    latest = (await request(user, `/api/decks/${deckId}/tasks/${taskId}`)).data;
    return !['queued', 'running'].includes(latest!.status);
  }, `Task ${taskId} did not finish`);
  return latest!;
}

function barrierReady(tag: string) {
  return fs.existsSync(path.join(barrierDir, `${tag}.ready`));
}
function releaseBarrier(tag: string) {
  fs.writeFileSync(path.join(barrierDir, `${tag}.release`), 'go');
}
function traceEvent(taskId: string, type: string): any {
  try {
    const content = fs.readFileSync(path.resolve('.local/codex-tasks', taskId, 'stdout.jsonl'), 'utf8');
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line);
      if (parsed.type === type) return parsed;
    }
  } catch {}
  return undefined;
}
function processAlive(pid: number): boolean {
  try {
    return !['Z', 'X'].includes(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ')[2]);
  } catch {
    return false;
  }
}

test('目标 1：支持 5/12/20 分钟执行预算，复杂新建/模板多页任务自动升级 12/20 分钟，旧请求与超时提示兼容', async () => {
  const runner = (await request(owner, '/api/agent-runner')).data;
  assert.deepEqual(runner.budgetMinutes, [5, 12, 20]);
  assert.equal(runner.timeoutSeconds, 300);

  const settings: RunnerSettings = { binary: fixtureBin, authDirectory: root, model: 'fixture', options: [] };
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(5)).includes('300s'));
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(12)).includes('720s'));
  assert.ok(codexArguments(settings, '/tmp/w', resolveTaskTimeoutMs(20)).includes('1200s'));

  const d = await multiSlideDeck(2);
  await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'bad_budget_' + uid(),
    prompt: '非法预算',
    scope: { kind: 'deck' },
    budgetMinutes: 15,
  }, 422);

  // Explicit 5, 12, 20 minute web choices propagate to timeout CLI and MCP tool timeout.
  for (const [minutes, expectedSec, expectedToolSec] of [[5, '300s', 60], [12, '720s', 120], [20, '1200s', 120]] as const) {
    const key = 'explicit_' + minutes + '_' + uid();
    const created = (await request(owner, `/api/decks/${d.id}/tasks`, {
      idempotencyKey: key,
      prompt: `FIXTURE_MODE=budget_echo 验证 ${minutes} 分钟预算`,
      scope: { kind: 'pages', slideIds: [d.slides[0].id] },
      budgetMinutes: minutes,
    })).data as AgentTask;
    taskIds.push(created.id);
    assert.equal(created.budgetMinutes, minutes);
    await request(owner, `/api/decks/${d.id}/tasks`, {
      idempotencyKey: key,
      prompt: `FIXTURE_MODE=budget_echo 验证 ${minutes} 分钟预算`,
      scope: { kind: 'pages', slideIds: [d.slides[0].id] },
      budgetMinutes: minutes === 20 ? 5 : 20,
    }, 409);

    const finished = await waitTaskTerminal(d.id, created.id);
    assert.equal(finished.status, 'completed');
    const summary = JSON.parse(finished.summary!);
    assert.equal(summary.parentTimeoutArg, expectedSec);
    assert.equal(summary.toolTimeoutSec, expectedToolSec);
    assert.equal(summary.hasBudgetPrompt, minutes >= 12);
  }

  // Legacy engine requests (omitting budgetMinutes): simple edit stays 5m; template/multi-page deck creation upgrades to 12/20m.
  const legacyLocal = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'legacy_5_' + uid(),
    prompt: '润色当前页标题字号（附 FIXTURE_MODE=budget_echo）',
    scope: { kind: 'pages', slideIds: [d.slides[0].id] },
  })).data as AgentTask;
  taskIds.push(legacyLocal.id);
  assert.equal(legacyLocal.budgetMinutes, 5);
  await waitTaskTerminal(d.id, legacyLocal.id);

  const blankDeck = (await request(owner, '/api/decks', { title: '新建多页模板文稿' })).data as Deck;
  const mediumDeckTask = (await request(owner, `/api/decks/${blankDeck.id}/tasks`, {
    idempotencyKey: 'auto_12_' + uid(),
    prompt: '从零创建一份 6 页产品季度汇报大纲与页面内容，最后附 FIXTURE_MODE=budget_echo',
    scope: { kind: 'deck' },
  })).data as AgentTask;
  taskIds.push(mediumDeckTask.id);
  assert.equal(mediumDeckTask.budgetMinutes, 12);
  const done12 = await waitTaskTerminal(blankDeck.id, mediumDeckTask.id);
  assert.equal(JSON.parse(done12.summary!).parentTimeoutArg, '720s');

  const complexTemplateTask = (await request(owner, `/api/decks/${blankDeck.id}/tasks`, {
    idempotencyKey: 'auto_20_' + uid(),
    prompt: '基于商业计划书模板新建整套 12 页路演完整文稿，含封面、目录、市场规模图表、财务对比表格与里程碑总结 FIXTURE_MODE=budget_echo',
    scope: { kind: 'deck' },
  })).data as AgentTask;
  taskIds.push(complexTemplateTask.id);
  assert.equal(complexTemplateTask.budgetMinutes, 20);
  const done20 = await waitTaskTerminal(blankDeck.id, complexTemplateTask.id);
  assert.equal(JSON.parse(done20.summary!).parentTimeoutArg, '1200s');

  // Timeout clearly displays the task's configured budget.
  const timedTask = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'timeout_12_' + uid(),
    prompt: 'FIXTURE_MODE=timeout 模拟十二分钟超时',
    scope: { kind: 'deck' },
    budgetMinutes: 12,
  })).data as AgentTask;
  taskIds.push(timedTask.id);
  const timedDone = await waitTaskTerminal(d.id, timedTask.id);
  assert.equal(timedDone.status, 'timed_out');
  assert.equal(timedDone.errorCode, 'CODEX_TIMEOUT');
  assert.equal(timedDone.error, '任务超过 12 分钟，已停止执行。');

  // Frontend model auto-recommends 12 / 20 minutes for complex new deck creation and respects manual selection.
  const auto12 = effectiveComposeBudget({ text: '新建一份 6 页季度方案演示', mode: 'deck', pages: [] }, blankDeck.slides[0].id, [], 1);
  assert.equal(auto12.budgetMinutes, 12);
  assert.equal(auto12.isAutoUpgraded, true);
  const auto20 = effectiveComposeBudget({ text: '按照年度汇报模板生成整套 12 页多页文稿，包含图表和对比表格', mode: 'deck', pages: [] }, blankDeck.slides[0].id, [], 1);
  assert.equal(auto20.budgetMinutes, 20);
  const manual5 = effectiveComposeBudget({ text: '按照年度汇报模板生成整套 12 页多页文稿', mode: 'deck', pages: [], budgetMinutes: 5, budgetCustom: true }, blankDeck.slides[0].id, [], 1);
  assert.equal(manual5.budgetMinutes, 5);
  assert.equal(manual5.recommended, 20);

  // Open-ended full-deck creation gets 12m, while single-page creation and ordinal page local edits stay 5m.
  assert.equal(
    recommendBudgetMinutes('做一份好看的绿色出行主题中文短讲，页数和结构你定，控制在三分钟以内。', { kind: 'deck' }, 1),
    12,
  );
  assert.equal(
    recommendBudgetMinutes('准备一份人工智能科普中文演讲汇报，页数不限，结构自行规划', { kind: 'deck' }, 1),
    12,
  );
  assert.equal(recommendBudgetMinutes('做一页绿色出行主题封面', { kind: 'deck' }, 1), 5);
  assert.equal(recommendBudgetMinutes('新建 1 页活动总结幻灯片', { kind: 'deck' }, 1), 5);
  assert.equal(recommendBudgetMinutes('修改第3页的标题和4张卡片间距', { kind: 'deck' }, 6), 5);
  assert.equal(recommendBudgetMinutes('重新设计第 3 页 PPT 版式', { kind: 'deck' }, 6), 5);
  assert.equal(recommendBudgetMinutes('调整第十六页的数据表格列宽', { kind: 'deck' }, 20), 5);
  assert.equal(recommendBudgetMinutes('修改第3、4页的标题字号', { kind: 'deck' }, 6), 5);
});

test('目标 2：停止/超时草稿显式确认采纳并续写，严格校验原审批/权限/版本/冲突，幂等可溯源且不重复已完成项，刷新可继续', async () => {
  let d = await multiSlideDeck(3);
  const initialRevision = d.revision;

  // Start a 3-slide task created by editor that saves Slide 1 into incremental draft and pauses.
  const hangTag = 'partial_' + uid().slice(0, 8);
  const started = (await request(editor, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'part_src_' + uid(),
    prompt: `FIXTURE_MODE=partial_hang BARRIER=${hangTag} 依次完成三页内容撰写`,
    scope: { kind: 'pages', slideIds: d.slides.map(s => s.id) },
    budgetMinutes: 12,
  })).data as AgentTask;
  taskIds.push(started.id);

  await until(() => Boolean(traceEvent(started.id, 'fixture.partial_saved')), 'Partial first slide group was not saved');
  const savedTrace = traceEvent(started.id, 'fixture.partial_saved');

  // User stops the task; draft transitions to 'stopped' while formal deck remains untouched.
  const stoppedTask = (await request(editor, `/api/decks/${d.id}/tasks/${started.id}/stop`, {})).data as AgentTask;
  assert.equal(stoppedTask.status, 'cancelled');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, initialRevision, 'Stopping must not alter formal deck');

  // Simulate browser refresh: reload tasks from API + restore persisted confirmation state from storage.
  const memoryStorage = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => memoryStorage.set(k, v),
  };
  const refreshedList = (await request(editor, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const reloadedSource = refreshedList.find(t => t.id === started.id)!;
  const continuable = findContinuableDraft(reloadedSource);
  assert.ok(continuable, 'Stopped draft must remain continuable after refresh');
  assert.equal(continuable!.id, savedTrace.draftId);
  assert.equal(continuable!.status, 'stopped');
  assert.equal(continuable!.operationCount, 1);
  assert.deepEqual(continuable!.touchedSlideIds, [d.slides[0].id]);

  const storageKey = `mappt.tasks.v1.${editor.id}.${d.id}`;
  storage.setItem(storageKey, JSON.stringify({
    composeTab: 'single',
    text: '',
    mode: 'current',
    pages: [d.slides[0].id],
    continuation: {
      taskId: started.id,
      proposalId: continuable!.id,
      proposalVersion: continuable!.version,
      expectedDeckRevision: initialRevision,
      note: '继续完成第 2、3 页',
      budgetMinutes: 12,
      confirmed: true,
      idempotencyKey: 'persisted_cont_' + uid().slice(0, 12),
    },
  }));
  const restoredPanel = readStoredPanelDraft(storage, storageKey, d.slides[0].id, d);
  assert.equal(restoredPanel.continuation?.proposalId, continuable!.id);
  assert.equal(restoredPanel.continuation?.confirmed, true);

  const contRoute = `/api/decks/${d.id}/tasks/${started.id}/continue`;

  // 1. Explicit confirmation required.
  await request(editor, contRoute, {
    idempotencyKey: 'no_confirm_' + uid(),
    confirmAdopt: false,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version,
    expectedDeckRevision: initialRevision,
  }, 422);

  // 2. Unauthorized viewer / outsider cannot adopt & continue.
  for (const unauthorized of [viewer, outsider]) {
    await request(unauthorized, contRoute, {
      idempotencyKey: 'denied_' + uid(),
      confirmAdopt: true,
      proposalId: continuable!.id,
      expectedProposalVersion: continuable!.version,
      expectedDeckRevision: initialRevision,
    }, 403);
  }

  // 3. Stale proposal version and stale formal deck revision are rejected without touching formal deck.
  await request(editor, contRoute, {
    idempotencyKey: 'stale_prop_' + uid(),
    confirmAdopt: true,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version + 99,
    expectedDeckRevision: initialRevision,
  }, 409);
  await request(editor, contRoute, {
    idempotencyKey: 'stale_rev_' + uid(),
    confirmAdopt: true,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version,
    expectedDeckRevision: initialRevision + 5,
  }, 409);

  // 4. Cannot bypass original approval permissions: if original task creator (editor) is demoted to viewer, even owner cannot adopt it!
  await request(owner, `/api/decks/${d.id}/members/${editor.id}`, { role: 'viewer' });
  await request(owner, contRoute, {
    idempotencyKey: 'demoted_bypass_' + uid(),
    confirmAdopt: true,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version,
    expectedDeckRevision: initialRevision,
  }, 403);
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, initialRevision);
  // Restore editor access.
  await request(owner, `/api/decks/${d.id}/members/${editor.id}`, { role: null });

  // 5. Unrelated human edit on Slide 3: stale expectedDeckRevision is caught first; once user confirms against latest revision, adoption succeeds cleanly!
  d = await editDeck(d, [{
    type: 'setNotes',
    slideId: d.slides[2].id,
    notes: '人工提前补充的第3页备注',
  }]);
  await request(editor, contRoute, {
    idempotencyKey: 'before_refresh_rev_' + uid(),
    confirmAdopt: true,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version,
    expectedDeckRevision: initialRevision,
  }, 409);

  const slide1VersionBeforeAdopt = d.slides[0].elements[0].fieldVersions.text;
  const contKey = restoredPanel.continuation!.idempotencyKey;
  const contPayload = {
    idempotencyKey: contKey,
    confirmAdopt: true,
    proposalId: continuable!.id,
    expectedProposalVersion: continuable!.version,
    expectedDeckRevision: d.revision,
    prompt: '补充完成剩余两页，保留第1页既有已审内容',
    budgetMinutes: 12,
  };

  // Concurrent & repeated idempotent submissions adopt formal deck ONCE and create ONE continuation task.
  const [firstCont, dupCont] = await Promise.all([
    request(editor, contRoute, contPayload),
    request(editor, contRoute, contPayload),
  ]);
  assert.equal(firstCont.data.task.id, dupCont.data.task.id);
  assert.equal(firstCont.data.operationId, dupCont.data.operationId);
  assert.equal(firstCont.data.adoptedRevision, d.revision + 1);
  taskIds.push(firstCont.data.task.id);

  // Mismatched payload on same idempotencyKey fails with 409.
  await request(editor, contRoute, { ...contPayload, prompt: '篡改描述' }, 409);

  // Verify formal deck adopted Slide 1 immediately without AI rewriting, preserving Slide 3 human notes, while Slides 2 & 3 texts await continuation approval.
  const afterAdoptDeck = (await request(owner, `/api/decks/${d.id}`)).data as Deck;
  assert.equal(afterAdoptDeck.revision, d.revision + 1);
  assert.match(afterAdoptDeck.slides[0].elements[0].text, /P1初稿 \| GENERAL/);
  assert.equal(afterAdoptDeck.slides[1].elements[0].text, 'P2初稿');
  assert.equal(afterAdoptDeck.slides[2].elements[0].text, 'P3初稿');
  assert.equal(afterAdoptDeck.slides[2].notes, '人工提前补充的第3页备注');
  const slide1VersionAfterAdopt = afterAdoptDeck.slides[0].elements[0].fieldVersions.text;
  assert.equal(slide1VersionAfterAdopt, slide1VersionBeforeAdopt + 1);

  // Verify auditable provenance on continuation task.
  const contFinished = await waitTaskTerminal(d.id, firstCont.data.task.id, editor);
  assert.equal(contFinished.status, 'completed');
  assert.equal(contFinished.continuation?.sourceTaskId, started.id);
  assert.equal(contFinished.continuation?.sourceProposalId, continuable!.id);
  assert.equal(contFinished.continuation?.adoptedProposalVersion, continuable!.version);
  assert.equal(contFinished.continuation?.adoptedOperationId, firstCont.data.operationId);
  assert.equal(contFinished.continuation?.adoptedRevision, afterAdoptDeck.revision);
  assert.deepEqual(contFinished.continuation?.completedSlideIds, [d.slides[0].id]);
  assert.equal(contFinished.continuation?.confirmedBy.id, editor.id);

  // Continuation worker skipped Slide 1 and only generated remaining Slides 2 & 3 into its pending proposal (not auto-applied!).
  const workerSummary = JSON.parse(contFinished.summary!);
  assert.deepEqual(workerSummary.skippedSlides, [d.slides[0].id]);
  assert.deepEqual(workerSummary.updatedSlides.sort(), [d.slides[1].id, d.slides[2].id].sort());
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, afterAdoptDeck.revision, 'Continuation proposal still awaits user review');

  const contProposalId = contFinished.proposalIds[0];
  const contProposal = (await request(owner, `/api/proposals/${contProposalId}`)).data as Proposal;
  const finalApplied = (await request(owner, `/api/proposals/${contProposalId}/apply`, {
    idempotencyKey: 'apply_rem_' + uid(),
    expectedVersion: contProposal.version,
  })).data.deck as Deck;
  assert.equal(finalApplied.slides[0].elements[0].fieldVersions.text, slide1VersionAfterAdopt, 'Completed Slide 1 was never rewritten');
  assert.match(finalApplied.slides[1].elements[0].text, /P2初稿 \| GENERAL/);
  assert.match(finalApplied.slides[2].elements[0].text, /P3初稿 \| GENERAL/);

  // 6. Conflicting formal edit and revoked agent credential both block adoption safely without touching formal deck.
  for (const fault of ['conflict', 'revoked'] as const) {
    const tag = `fault_${fault}_${uid().slice(0, 6)}`;
    const t = (await request(owner, `/api/decks/${finalApplied.id}/tasks`, {
      idempotencyKey: 'fault_task_' + uid(),
      prompt: `FIXTURE_MODE=partial_hang BARRIER=${tag}`,
      scope: { kind: 'pages', slideIds: [finalApplied.slides[0].id, finalApplied.slides[1].id] },
    })).data as AgentTask;
    taskIds.push(t.id);
    await until(() => Boolean(traceEvent(t.id, 'fixture.partial_saved')), 'Fault partial draft not saved');
    await request(owner, `/api/decks/${finalApplied.id}/tasks/${t.id}/stop`, {});
    const stoppedView = (await request(owner, `/api/decks/${finalApplied.id}/tasks/${t.id}`)).data as AgentTask;
    const draftBrief = findContinuableDraft(stoppedView)!;
    let currentDeck = (await request(owner, `/api/decks/${finalApplied.id}`)).data as Deck;
    if (fault === 'conflict') {
      currentDeck = await editDeck(currentDeck, [{
        type: 'setText',
        slideId: currentDeck.slides[0].id,
        objectId: currentDeck.slides[0].elements[0].id,
        text: '人工直接改写同字段产生冲突',
      }]);
      await request(owner, `/api/decks/${finalApplied.id}/tasks/${t.id}/continue`, {
        idempotencyKey: 'conflict_try_' + uid(),
        confirmAdopt: true,
        proposalId: draftBrief.id,
        expectedProposalVersion: draftBrief.version,
        expectedDeckRevision: currentDeck.revision,
      }, 409);
      assert.equal(((await request(owner, `/api/decks/${finalApplied.id}`)).data as Deck).slides[0].elements[0].text, '人工直接改写同字段产生冲突');
    } else {
      await request(owner, `/api/decks/${finalApplied.id}/agents/${t.agentId}/revoke`, {});
      await request(owner, `/api/decks/${finalApplied.id}/tasks/${t.id}/continue`, {
        idempotencyKey: 'revoked_try_' + uid(),
        confirmAdopt: true,
        proposalId: draftBrief.id,
        expectedProposalVersion: draftBrief.version,
        expectedDeckRevision: currentDeck.revision,
      }, 403);
      assert.equal(((await request(owner, `/api/decks/${finalApplied.id}`)).data as Deck).revision, currentDeck.revision);
    }
  }
});

test('目标 3a：保留旧非并发合同；显式多 Agent 分工最多 3 页并行、不共享凭证、越权隔离、同页及整稿冲突严格保序', async () => {
  const d = await multiSlideDeck(4);

  // 1. Legacy non-parallel contract: two disjoint page tasks without parallel opt-in run strictly sequentially.
  const leg1Tag = 'leg1_' + uid().slice(0, 6);
  const leg2Tag = 'leg2_' + uid().slice(0, 6);
  const leg1 = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'leg1_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${leg1Tag}`,
    scope: { kind: 'pages', slideIds: [d.slides[0].id] },
  })).data as AgentTask;
  const leg2 = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'leg2_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${leg2Tag}`,
    scope: { kind: 'pages', slideIds: [d.slides[1].id] },
  })).data as AgentTask;
  taskIds.push(leg1.id, leg2.id);

  await until(() => barrierReady(leg1Tag), 'Legacy task 1 did not start');
  await new Promise(r => setTimeout(r, 180));
  assert.equal(((await request(owner, `/api/decks/${d.id}/tasks/${leg2.id}`)).data as AgentTask).status, 'queued', 'Legacy contract must remain non-concurrent');
  assert.equal(barrierReady(leg2Tag), false);
  releaseBarrier(leg1Tag);
  await until(() => barrierReady(leg2Tag), 'Legacy task 2 did not start after task 1 completed');
  releaseBarrier(leg2Tag);
  await waitTaskTerminal(d.id, leg1.id);
  await waitTaskTerminal(d.id, leg2.id);

  // 2. Explicit Multi-Agent Page Division: 4 disjoint page tasks -> 3 run concurrently, 4th queues until a slot frees; isolated non-shared tokens!
  const tags = [0, 1, 2, 3].map(i => `par_${i}_${uid().slice(0, 6)}`);
  const groupKey = 'group_4p_' + uid();
  const groupBody = {
    idempotencyKey: groupKey,
    title: '四页并发上限与隔离验证',
    reviewPolicy: 'unified',
    sharedStyle: '统一深蓝高对比商务风',
    budgetMinutes: 5,
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[0].id] }, prompt: `BARRIER=${tags[0]} PROBE_SLIDE=${d.slides[1].id} 撰写第一页` },
      { role: 'design', scope: { kind: 'pages', slideIds: [d.slides[1].id] }, prompt: `BARRIER=${tags[1]} PROBE_SLIDE=${d.slides[2].id} 设计第二页` },
      { role: 'data', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: `BARRIER=${tags[2]} PROBE_SLIDE=${d.slides[0].id} 图表第三页` },
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[3].id] }, prompt: `BARRIER=${tags[3]} PROBE_SLIDE=${d.slides[0].id} 总结第四页` },
    ],
  };
  const createdGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, groupBody)).data as { groupId: string; tasks: AgentTask[] };
  const duplicateGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, groupBody)).data as { groupId: string; tasks: AgentTask[] };
  assert.equal(duplicateGroup.groupId, createdGroup.groupId);
  assert.deepEqual(duplicateGroup.tasks.map(t => t.id), createdGroup.tasks.map(t => t.id));
  for (const t of createdGroup.tasks) taskIds.push(t.id);

  // Verify 4 distinct agentIds in DB and API.
  assert.equal(new Set(createdGroup.tasks.map(t => t.agentId)).size, 4, 'Agents must never share credentials');

  // Wait for first 3 disjoint page tasks to run simultaneously!
  await until(() => tags.slice(0, 3).every(barrierReady), 'First 3 disjoint page tasks did not run in parallel');
  await new Promise(r => setTimeout(r, 150));
  const snapshot4 = (await request(owner, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const byId = new Map(snapshot4.map(t => [t.id, t]));
  assert.equal(byId.get(createdGroup.tasks[0].id)?.status, 'running');
  assert.equal(byId.get(createdGroup.tasks[1].id)?.status, 'running');
  assert.equal(byId.get(createdGroup.tasks[2].id)?.status, 'running');
  assert.equal(byId.get(createdGroup.tasks[3].id)?.status, 'queued', '4th parallel task must queue behind 3-runner cap');
  assert.equal(barrierReady(tags[3]), false);

  // Release slot 1 -> task 4 immediately enters the freed parallel slot while 2 & 3 are still running.
  releaseBarrier(tags[0]);
  await until(() => barrierReady(tags[3]), '4th task did not claim freed parallel slot');
  releaseBarrier(tags[1]);
  releaseBarrier(tags[2]);
  releaseBarrier(tags[3]);

  const finishedGroup = await Promise.all(createdGroup.tasks.map(t => waitTaskTerminal(d.id, t.id)));
  const tokenFingerprints = new Set<string>();
  const expectedRoles = ['CONTENT', 'DESIGN', 'DATA', 'CONTENT'];
  for (let i = 0; i < 4; i++) {
    assert.equal(finishedGroup[i].status, 'completed');
    const summary = JSON.parse(finishedGroup[i].summary!);
    tokenFingerprints.add(summary.tokenFingerprint);
    assert.equal(summary.roleTag, expectedRoles[i]);
    assert.equal(summary.styleMatch, '统一深蓝高对比商务风');
    assert.equal(summary.scopeDeniedCode, 'AGENT_SCOPE', 'Each parallel agent token must be strictly page-isolated');
  }
  assert.equal(tokenFingerprints.size, 4, 'Every parallel process received a distinct bearer token');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, d.revision, 'Unapproved parallel drafts never touch formal deck');

  // Reject those 4 proposals to keep deck clean for ordering test.
  await request(owner, `/api/decks/${d.id}/task-groups/${createdGroup.groupId}/review`, {
    idempotencyKey: 'cleanup_reject_' + uid(),
    action: 'reject',
    proposals: finishedGroup.map(t => ({
      proposalId: t.proposalSummaries![0].id,
      expectedVersion: t.proposalSummaries![0].version,
    })),
  });

  // 3. Same-page overlap & whole-deck conflict strictly preserve submission order (no out-of-order overtaking on overlapping slides!).
  const ordTags = ['ordA', 'ordB', 'ordC', 'ordDeck', 'ordAfterDeck'].map(p => `${p}_${uid().slice(0, 6)}`);
  const tA = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'ordA_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${ordTags[0]}`,
    scope: { kind: 'pages', slideIds: [d.slides[0].id] },
    parallel: true,
  })).data as AgentTask;
  const tB = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'ordB_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${ordTags[1]}`,
    scope: { kind: 'pages', slideIds: [d.slides[0].id, d.slides[1].id] },
    parallel: true,
  })).data as AgentTask;
  const tC = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'ordC_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${ordTags[2]}`,
    scope: { kind: 'pages', slideIds: [d.slides[1].id] },
    parallel: true,
  })).data as AgentTask;
  taskIds.push(tA.id, tB.id, tC.id);

  await until(() => barrierReady(ordTags[0]), 'tA did not start');
  await new Promise(r => setTimeout(r, 150));
  // tB overlaps Slide 1 with tA, and tC overlaps Slide 2 with queued tB -> tC MUST NOT jump ahead of tB!
  assert.equal(barrierReady(ordTags[1]), false);
  assert.equal(barrierReady(ordTags[2]), false);

  releaseBarrier(ordTags[0]);
  await until(() => barrierReady(ordTags[1]), 'tB did not start after tA');
  await new Promise(r => setTimeout(r, 120));
  assert.equal(barrierReady(ordTags[2]), false, 'tC on Slide 2 must wait until tB ([Slide 1, Slide 2]) finishes');
  releaseBarrier(ordTags[1]);
  await until(() => barrierReady(ordTags[2]), 'tC did not start after tB');

  // Now queue a whole-deck task behind running tC, and a Slide 3 parallel task behind the whole-deck task.
  const tDeck = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'ordDeck_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${ordTags[3]}`,
    scope: { kind: 'deck' },
  })).data as AgentTask;
  const tAfterDeck = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'ordAfter_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${ordTags[4]}`,
    scope: { kind: 'pages', slideIds: [d.slides[2].id] },
    parallel: true,
  })).data as AgentTask;
  taskIds.push(tDeck.id, tAfterDeck.id);

  await new Promise(r => setTimeout(r, 150));
  assert.equal(barrierReady(ordTags[3]), false, 'Whole-deck task must wait for running page task tC');
  assert.equal(barrierReady(ordTags[4]), false, 'Later page task must not overtake queued whole-deck task');

  releaseBarrier(ordTags[2]);
  await until(() => barrierReady(ordTags[3]), 'Whole-deck task did not start after tC');
  assert.equal(barrierReady(ordTags[4]), false);
  releaseBarrier(ordTags[3]);
  await until(() => barrierReady(ordTags[4]), 'Post-deck page task did not start after whole-deck task');
  releaseBarrier(ordTags[4]);
  await Promise.all([tA, tB, tC, tDeck, tAfterDeck].map(t => waitTaskTerminal(d.id, t.id)));
});

test('目标 3b：任务依赖严格基于已审批结果、统一审阅合入唤醒下游、拒绝级联取消、权限降级与硬重启逐项精准回收', async () => {
  const d = await multiSlideDeck(4);
  const startRevision = d.revision;

  // 1. Two-stage dependency pipeline + Unified Review policy:
  // Wave 1: Agent #1 (Slide 1, content) + Agent #2 (Slide 2, data) in parallel.
  // Wave 2: Agent #3 (Slide 1 & 2, design, depends on #1 and #2 approved results).
  const w1a = 'w1a_' + uid().slice(0, 6);
  const w1b = 'w1b_' + uid().slice(0, 6);
  const pipeline = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'pipeline_' + uid(),
    title: '先内容数据、审批后再视觉统合',
    reviewPolicy: 'unified',
    sharedStyle: '科技蓝留白风格',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[0].id] }, prompt: `BARRIER=${w1a} 第一页文案` },
      { role: 'data', scope: { kind: 'pages', slideIds: [d.slides[1].id] }, prompt: `BARRIER=${w1b} 第二页数据` },
      {
        role: 'design',
        scope: { kind: 'pages', slideIds: [d.slides[0].id, d.slides[1].id] },
        prompt: '基于已审批正式稿做跨页视觉统合',
        dependsOnIndices: [0, 1],
      },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of pipeline.tasks) taskIds.push(t.id);

  await until(() => barrierReady(w1a) && barrierReady(w1b), 'Wave 1 tasks did not run concurrently');
  releaseBarrier(w1a);
  const done1 = await waitTaskTerminal(d.id, pipeline.tasks[0].id);
  assert.equal(done1.status, 'completed');

  // Unified review rejects premature batch apply while sibling Wave 1 task #2 is still running.
  await request(owner, `/api/decks/${d.id}/task-groups/${pipeline.groupId}/review`, {
    idempotencyKey: 'early_unified_' + uid(),
    action: 'apply',
    proposals: [{
      proposalId: done1.proposalSummaries![0].id,
      expectedVersion: done1.proposalSummaries![0].version,
    }],
  }, 409);

  releaseBarrier(w1b);
  const done2 = await waitTaskTerminal(d.id, pipeline.tasks[1].id);
  assert.equal(done2.status, 'completed');

  // CRITICAL INVARIANT: Both upstream tasks are 'completed', yet neither is approved -> formal deck untouched AND Wave 2 task MUST wait in 'waiting_approval'!
  await new Promise(r => setTimeout(r, 250));
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, startRevision, 'Formal deck must never be auto-written without human approval');
  const waitingTask3 = (await request(owner, `/api/decks/${d.id}/tasks/${pipeline.tasks[2].id}`)).data as AgentTask;
  assert.equal(waitingTask3.status, 'queued');
  assert.equal(waitingTask3.dependencyStatus, 'waiting_approval');

  // Frontend group summary accurately reflects unified review readiness and page progress.
  const listBeforeApprove = (await request(owner, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const uiGroups = summarizeTaskGroups(listBeforeApprove);
  const gView = uiGroups.groups.get(pipeline.groupId)!;
  assert.equal(gView.activeWaveBusy, false);
  assert.equal(gView.readyProposals.length, 2);
  assert.equal(gView.counts.waitingApproval, 1);

  // User performs Unified Review approval (idempotently) -> applies Wave 1 proposals to formal deck AND wakes up Wave 2 Task #3!
  const reviewKey = 'approve_wave1_' + uid();
  const reviewBody = {
    idempotencyKey: reviewKey,
    action: 'apply',
    proposals: [
      { proposalId: done1.proposalSummaries![0].id, expectedVersion: done1.proposalSummaries![0].version },
      { proposalId: done2.proposalSummaries![0].id, expectedVersion: done2.proposalSummaries![0].version },
    ],
  };
  const reviewed = (await request(owner, `/api/decks/${d.id}/task-groups/${pipeline.groupId}/review`, reviewBody)).data;
  const dupReviewed = (await request(owner, `/api/decks/${d.id}/task-groups/${pipeline.groupId}/review`, reviewBody)).data;
  assert.equal(reviewed.deckRevision, startRevision + 2);
  assert.equal(dupReviewed.deckRevision, startRevision + 2);

  // Wave 2 Task #3 automatically runs against the newly approved formal content and submits its own pending proposal!
  const done3 = await waitTaskTerminal(d.id, pipeline.tasks[2].id);
  assert.equal(done3.status, 'completed');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, startRevision + 2, 'Wave 2 output also requires approval');
  const prop3 = (await request(owner, `/api/proposals/${done3.proposalIds[0]}`)).data as Proposal;
  // Verify Wave 2 built on top of Wave 1's approved CONTENT & DATA changes!
  assert.match(prop3.draft.slides[0].elements[0].text, /CONTENT.*DESIGN/);
  assert.match(prop3.draft.slides[1].elements[0].text, /DATA.*DESIGN/);

  // 2. Rejected upstream proposal cancels dependent task instead of running unapproved.
  const rejPipeline = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'rej_pipe_' + uid(),
    title: '前置拒绝停止下游',
    reviewPolicy: 'per_task',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: '生成第三页候选' },
      { role: 'design', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: '依赖第三页候选获批', dependsOnIndices: [0] },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of rejPipeline.tasks) taskIds.push(t.id);
  const upDone = await waitTaskTerminal(d.id, rejPipeline.tasks[0].id);
  assert.equal(((await request(owner, `/api/decks/${d.id}/tasks/${rejPipeline.tasks[1].id}`)).data as AgentTask).status, 'queued');
  await request(owner, `/api/proposals/${upDone.proposalIds[0]}/reject`, { idempotencyKey: 'rej_' + uid() });
  const downCancelled = await waitTaskTerminal(d.id, rejPipeline.tasks[1].id);
  assert.equal(downCancelled.status, 'cancelled');
  assert.equal(downCancelled.errorCode, 'DEPENDENCY_NOT_APPROVED');

  // 3. Per-task permission loss stops ONLY the demoted editor's parallel task while owner's parallel task continues cleanly!
  const permEdTag = 'perm_ed_' + uid().slice(0, 6);
  const permOwTag = 'perm_ow_' + uid().slice(0, 6);
  const edTask = (await request(editor, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'perm_ed_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${permEdTag}`,
    scope: { kind: 'pages', slideIds: [d.slides[0].id] },
    parallel: true,
  })).data as AgentTask;
  const owTask = (await request(owner, `/api/decks/${d.id}/tasks`, {
    idempotencyKey: 'perm_ow_' + uid(),
    prompt: `FIXTURE_MODE=budget_echo BARRIER=${permOwTag}`,
    scope: { kind: 'pages', slideIds: [d.slides[1].id] },
    parallel: true,
  })).data as AgentTask;
  taskIds.push(edTask.id, owTask.id);
  await until(() => barrierReady(permEdTag) && barrierReady(permOwTag), 'Both editor and owner parallel tasks must be running');
  const edChildPid = traceEvent(edTask.id, 'fixture.child').pid;

  await request(owner, `/api/decks/${d.id}/members/${editor.id}`, { role: 'viewer' });
  const edStopped = await waitTaskTerminal(d.id, edTask.id);
  assert.equal(edStopped.status, 'cancelled');
  assert.equal(edStopped.errorCode, 'PERMISSION_CHANGED');
  await until(() => !processAlive(edChildPid), 'Demoted editor child process was not terminated');
  assert.equal(((await request(owner, `/api/decks/${d.id}/tasks/${owTask.id}`)).data as AgentTask).status, 'running', 'Owner sibling task must continue unaffected');
  releaseBarrier(permOwTag);
  assert.equal((await waitTaskTerminal(d.id, owTask.id)).status, 'completed');
  await request(owner, `/api/decks/${d.id}/members/${editor.id}`, { role: null });

  // 4. Hard restart (SIGKILL) with 3 active parallel runners + 1 queued dependent task reclaims ALL process groups & credentials item-by-item!
  const killTags = [0, 1, 2].map(i => `kill_${i}_${uid().slice(0, 6)}`);
  const crashGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'crash_grp_' + uid(),
    title: '硬重启回收测试',
    reviewPolicy: 'unified',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[0].id, d.slides[3].id] }, prompt: `FIXTURE_MODE=partial_hang BARRIER=${killTags[0]}` },
      { role: 'design', scope: { kind: 'pages', slideIds: [d.slides[1].id] }, prompt: `FIXTURE_MODE=budget_echo BARRIER=${killTags[1]}` },
      { role: 'data', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: `FIXTURE_MODE=budget_echo BARRIER=${killTags[2]}` },
      { role: 'general', scope: { kind: 'pages', slideIds: [d.slides[0].id] }, prompt: '重启前排队依赖项', dependsOnIndices: [0] },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of crashGroup.tasks) taskIds.push(t.id);

  const crashTaskIds = crashGroup.tasks.slice(0, 3).map(t => t.id);
  await until(
    async () =>
      Boolean(traceEvent(crashGroup.tasks[0].id, 'fixture.partial_saved')) &&
      barrierReady(killTags[1]) &&
      barrierReady(killTags[2]) &&
      Number((await db.query('SELECT count(*) AS n FROM agent_tasks WHERE id=ANY($1::text[]) AND runner_pid IS NOT NULL', [crashTaskIds])).rows[0].n) === 3,
    '3 parallel runners did not reach steady running state before SIGKILL',
  );
  const runnerPids: number[] = [];
  const childPids: number[] = [];
  const workDirs: string[] = [];
  for (const runningTask of crashGroup.tasks.slice(0, 3)) {
    const pid = (await db.query('SELECT runner_pid FROM agent_tasks WHERE id=$1', [runningTask.id])).rows[0].runner_pid;
    runnerPids.push(pid);
    childPids.push(traceEvent(runningTask.id, 'fixture.child').pid);
    workDirs.push(JSON.parse(fs.readFileSync(path.resolve('.local/codex-tasks', runningTask.id, 'process.json'), 'utf8')).workDirectory);
    assert.equal(processAlive(pid), true);
  }

  server!.kill('SIGKILL');
  await once(server!, 'close');
  await startServer();

  for (const t of crashGroup.tasks) {
    const reconciled = await waitTaskTerminal(d.id, t.id);
    assert.equal(reconciled.status, 'interrupted');
    assert.equal(reconciled.errorCode, 'SERVICE_RESTART');
    const cred = (await db.query('SELECT execution_active FROM agent_credentials WHERE id=$1', [t.agentId])).rows[0];
    assert.equal(cred.execution_active, false);
  }
  await until(
    () =>
      runnerPids.every(pid => !processAlive(pid)) &&
      childPids.every(pid => !processAlive(pid)) &&
      workDirs.every(dir => !fs.existsSync(dir)),
    'Restart recovery did not reclaim all parallel runner process groups and temp directories',
  );

  // Partial draft saved before SIGKILL is preserved as 'stopped' and can still be adopted & continued after restart!
  const afterRestartTask0 = (await request(owner, `/api/decks/${d.id}/tasks/${crashGroup.tasks[0].id}`)).data as AgentTask;
  const preservedDraft = findContinuableDraft(afterRestartTask0);
  assert.ok(preservedDraft);
  assert.equal(preservedDraft!.status, 'stopped');
  const currentRev = ((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision;
  const postRestartCont = (await request(owner, `/api/decks/${d.id}/tasks/${crashGroup.tasks[0].id}/continue`, {
    idempotencyKey: 'post_restart_cont_' + uid(),
    confirmAdopt: true,
    proposalId: preservedDraft!.id,
    expectedProposalVersion: preservedDraft!.version,
    expectedDeckRevision: currentRev,
  })).data;
  taskIds.push(postRestartCont.task.id);
  assert.equal(postRestartCont.adoptedRevision, currentRev + 1);
  assert.equal((await waitTaskTerminal(d.id, postRestartCont.task.id)).status, 'completed');

  // Frontend division analyzer validates non-overlapping vs overlapping pages cleanly.
  const defaultPlan = createDefaultMultiPlan(d);
  const defaultCheck = analyzeDivisionPlan(defaultPlan, d);
  assert.equal(defaultCheck.valid, true);
  assert.equal(defaultCheck.overlappingPairs.length, 0);
  assert.equal(defaultCheck.estimatedParallelism, 3);
});

test('目标 3c：分组统一审阅严格拦截外部并发变化、reviewRequired 与同页重叠，第二份冲突整批回滚且幂等不分叉', async () => {
  let d = await multiSlideDeck(3);
  const r0 = d.revision;

  // 1. Disjoint 2-page group -> external concurrent edit on Slide 3 requires explicit reviewedRevision; cannot bypass!
  const extGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'ext_rev_grp_' + uid(),
    title: '外部并发变更复审校验',
    reviewPolicy: 'unified',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[0].id] }, prompt: '第一页文案修订' },
      { role: 'design', scope: { kind: 'pages', slideIds: [d.slides[1].id] }, prompt: '第二页版式修订' },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of extGroup.tasks) taskIds.push(t.id);

  const [extDone1, extDone2] = await Promise.all(extGroup.tasks.map(t => waitTaskTerminal(d.id, t.id)));
  const p1 = extDone1.proposalSummaries![0];
  const p2 = extDone2.proposalSummaries![0];

  const tasksAtR0 = (await request(owner, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const groupViewAtR0 = summarizeTaskGroups(tasksAtR0).groups.get(extGroup.groupId)!;
  const statusAtR0 = evaluateGroupReviewStatus(groupViewAtR0, r0);
  assert.equal(statusAtR0.canBatchApply, true);
  assert.equal(statusAtR0.needsExplicitReview, false);

  // External human edit on Slide 3 bumps deck revision from r0 -> r1.
  d = await editDeck(d, [{ type: 'setNotes', slideId: d.slides[2].id, notes: '外部并发编辑备注' }]);
  const r1 = d.revision;
  assert.equal(r1, r0 + 1);

  const tasksAtR1 = (await request(owner, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const groupViewAtR1 = summarizeTaskGroups(tasksAtR1).groups.get(extGroup.groupId)!;
  const statusAtR1 = evaluateGroupReviewStatus(groupViewAtR1, r1);
  assert.equal(statusAtR1.hasStaleBaseline, true);
  assert.equal(statusAtR1.needsExplicitReview, true);
  assert.ok(statusAtR1.reasons.length > 0);
  assert.ok(evaluateProposalReviewNotice(groupViewAtR1.readyProposals[0].proposal, r1));

  // Omitting reviewedRevision or passing stale reviewedRevision=r0 must reject with 409 REVIEW_REQUIRED and roll back.
  const noRevTry = await request(owner, `/api/decks/${d.id}/task-groups/${extGroup.groupId}/review`, {
    idempotencyKey: 'no_rev_' + uid(),
    action: 'apply',
    proposals: [
      { proposalId: p1.id, expectedVersion: p1.version },
      { proposalId: p2.id, expectedVersion: p2.version },
    ],
  }, 409);
  assert.equal(noRevTry.data.code, 'REVIEW_REQUIRED');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, r1);

  await request(owner, `/api/decks/${d.id}/task-groups/${extGroup.groupId}/review`, {
    idempotencyKey: 'stale_rev_' + uid(),
    action: 'apply',
    proposals: [
      { proposalId: p1.id, expectedVersion: p1.version },
      { proposalId: p2.id, expectedVersion: p2.version },
    ],
    reviewedRevision: r0,
  }, 409);
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, r1);

  // Trigger proposal.rebased on p1 (sets p1.baseRevision=r1 AND p1.reviewRequired=true, version+1); still cannot bypass reviewRequired without reviewedRevision!
  const rebasedTry = await request(owner, `/api/proposals/${p1.id}/apply`, {
    idempotencyKey: 'single_rebase_' + uid(),
    expectedVersion: p1.version,
  }, 409);
  assert.equal(rebasedTry.data.code, 'REVIEW_REQUIRED');
  const p1RebasedVersion = rebasedTry.data.proposal.version as number;
  assert.equal(p1RebasedVersion, p1.version + 1);

  const bypassReviewReqTry = await request(owner, `/api/decks/${d.id}/task-groups/${extGroup.groupId}/review`, {
    idempotencyKey: 'bypass_rr_' + uid(),
    action: 'apply',
    proposals: [
      { proposalId: p1.id, expectedVersion: p1RebasedVersion },
      { proposalId: p2.id, expectedVersion: p2.version },
    ],
  }, 409);
  assert.equal(bypassReviewReqTry.data.code, 'REVIEW_REQUIRED');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, r1);

  // Once user explicitly confirms reviewedRevision=r1 with latest proposal versions, concurrent idempotent submissions succeed cleanly without forking!
  const confirmedBody = {
    idempotencyKey: 'confirmed_batch_' + uid(),
    action: 'apply',
    reviewedRevision: r1,
    proposals: [
      { proposalId: p1.id, expectedVersion: p1RebasedVersion },
      { proposalId: p2.id, expectedVersion: p2.version },
    ],
  };
  const [okBatch1, okBatch2] = await Promise.all([
    request(owner, `/api/decks/${d.id}/task-groups/${extGroup.groupId}/review`, confirmedBody),
    request(owner, `/api/decks/${d.id}/task-groups/${extGroup.groupId}/review`, confirmedBody),
  ]);
  assert.equal(okBatch1.data.deckRevision, r1 + 2);
  assert.equal(okBatch2.data.deckRevision, r1 + 2);
  d = (await request(owner, `/api/decks/${d.id}`)).data as Deck;
  assert.equal(d.revision, r1 + 2);
  assert.equal(d.slides[2].notes, '外部并发编辑备注');

  // 2. Second proposal substantive conflict rolls back the ENTIRE batch (first proposal remains pending, deck untouched).
  const rollbackGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'rb_grp_' + uid(),
    title: '第二份冲突整批回滚校验',
    reviewPolicy: 'unified',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[0].id] }, prompt: '第一页正常修改' },
      { role: 'data', scope: { kind: 'pages', slideIds: [d.slides[1].id] }, prompt: '第二页即将冲突修改' },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of rollbackGroup.tasks) taskIds.push(t.id);
  const [rb1, rb2] = await Promise.all(rollbackGroup.tasks.map(t => waitTaskTerminal(d.id, t.id)));
  const rbProp1 = rb1.proposalSummaries![0];
  const rbProp2 = rb2.proposalSummaries![0];

  // Human modifies Slide 2's text field, creating a conflict ONLY with rbProp2 while rbProp1 on Slide 1 is conflict-free.
  d = await editDeck(d, [{
    type: 'setText',
    slideId: d.slides[1].id,
    objectId: d.slides[1].elements[0].id,
    text: '人工改写第2页制造实质冲突',
  }]);
  const revBeforeRollback = d.revision;
  const slide0TextBeforeRollback = d.slides[0].elements[0].text;

  const conflictBatch = await request(owner, `/api/decks/${d.id}/task-groups/${rollbackGroup.groupId}/review`, {
    idempotencyKey: 'rb_try_' + uid(),
    action: 'apply',
    reviewedRevision: revBeforeRollback,
    proposals: [
      { proposalId: rbProp1.id, expectedVersion: rbProp1.version },
      { proposalId: rbProp2.id, expectedVersion: rbProp2.version },
    ],
  }, 409);
  assert.equal(conflictBatch.data.code, 'VERSION_CONFLICT');

  const deckAfterRollback = (await request(owner, `/api/decks/${d.id}`)).data as Deck;
  assert.equal(deckAfterRollback.revision, revBeforeRollback, 'Batch failure must roll back Step 1 commit');
  assert.equal(deckAfterRollback.slides[0].elements[0].text, slide0TextBeforeRollback);
  const rbProp1After = (await request(owner, `/api/proposals/${rbProp1.id}`)).data as Proposal;
  assert.equal(rbProp1After.status, 'pending', 'Rolled-back first proposal must stay pending');
  assert.equal(rbProp1After.version, rbProp1.version);

  // Clean up rollbackGroup proposals via batch reject so Slide 1 has no lingering proposals.
  await request(owner, `/api/decks/${d.id}/task-groups/${rollbackGroup.groupId}/review`, {
    idempotencyKey: 'rb_cleanup_' + uid(),
    action: 'reject',
    proposals: [
      { proposalId: rbProp1.id, expectedVersion: rbProp1.version },
      { proposalId: rbProp2.id, expectedVersion: rbProp2.version },
    ],
  });

  // 3. Two undecided proposals on overlapping slides in the same group cannot batch-apply without per-item review.
  const overlapGroup = (await request(owner, `/api/decks/${d.id}/task-groups`, {
    idempotencyKey: 'ov_grp_' + uid(),
    title: '同页重叠禁止整批盲合入',
    reviewPolicy: 'unified',
    items: [
      { role: 'content', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: '第三页修订 A' },
      { role: 'design', scope: { kind: 'pages', slideIds: [d.slides[2].id] }, prompt: '第三页修订 B' },
    ],
  })).data as { groupId: string; tasks: AgentTask[] };
  for (const t of overlapGroup.tasks) taskIds.push(t.id);
  const [ov1, ov2] = await Promise.all(overlapGroup.tasks.map(t => waitTaskTerminal(d.id, t.id)));

  const ovTasks = (await request(owner, `/api/decks/${d.id}/tasks`)).data.tasks as AgentTask[];
  const ovGroupView = summarizeTaskGroups(ovTasks).groups.get(overlapGroup.groupId)!;
  const ovReviewStatus = evaluateGroupReviewStatus(ovGroupView, d.revision);
  assert.equal(ovReviewStatus.overlappingReadySlides, true);
  assert.equal(ovReviewStatus.canBatchApply, false);

  const ovTry = await request(owner, `/api/decks/${d.id}/task-groups/${overlapGroup.groupId}/review`, {
    idempotencyKey: 'ov_apply_' + uid(),
    action: 'apply',
    proposals: [
      { proposalId: ov1.proposalSummaries![0].id, expectedVersion: ov1.proposalSummaries![0].version },
      { proposalId: ov2.proposalSummaries![0].id, expectedVersion: ov2.proposalSummaries![0].version },
    ],
  }, 409);
  assert.equal(ovTry.data.code, 'REVIEW_REQUIRED');
  assert.equal(((await request(owner, `/api/decks/${d.id}`)).data as Deck).revision, d.revision);
});
