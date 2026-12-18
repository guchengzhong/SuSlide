import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { detectCallerSession, resolveSessionDir } from './direct-session.mjs';
import { buildOpenCodeMessageId, FIXED_WAKE_MESSAGE, resolveWakeCommand } from './direct-standby.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONNECT_SCRIPT = path.join(SCRIPTS_DIR, 'connect-agent.mjs');
const DIRECT_SCRIPT = path.join(SCRIPTS_DIR, 'direct-session.mjs');
const SAMPLE_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      const directSub = path.join(dir, 'direct');
      if (fs.existsSync(directSub)) {
        for (const f of fs.readdirSync(directSub)) {
          if (f.endsWith('.turn.json')) {
            const turn = JSON.parse(fs.readFileSync(path.join(directSub, f), 'utf8'));
            if (turn?.keeperPid) {
              try {
                process.kill(turn.keeperPid, 'SIGTERM');
              } catch {}
            }
            if (turn?.turnDir && fs.existsSync(turn.turnDir)) {
              fs.rmSync(turn.turnDir, { recursive: true, force: true });
            }
          } else if (f.endsWith('.standby.json')) {
            const sb = JSON.parse(fs.readFileSync(path.join(directSub, f), 'utf8'));
            if (sb?.pid) {
              try {
                process.kill(sb.pid, 'SIGTERM');
              } catch {}
            }
          }
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  return dir;
}

function writeFakeProc(procRoot, entries) {
  for (const { pid, ppid, name, startTicks = '12345' } of entries) {
    const dir = path.join(procRoot, String(pid));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/status', `Name:\t${name}\nPPid:\t${ppid}\n`);
    const restFields = Array.from({ length: 30 }, (_, idx) => (idx === 19 ? String(startTicks) : '0')).join(' ');
    fs.writeFileSync(dir + '/stat', `${pid} (${name}) S ${restFields}\n`);
  }
}

function runNode(script, args, { env = {}, input, leaveStdinOpen = false } = {}) {
  const cleanBaseEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    ...env,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: cleanBaseEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', code => {
      try {
        child.stdin.destroy();
      } catch {}
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else if (!leaveStdinOpen) child.stdin.end();
  });
}

function spawnLiveNode(t, script, args, { env = {}, input } = {}) {
  const cleanBaseEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    ...env,
  };
  const child = spawn(process.execPath, [script, ...args], {
    env: cleanBaseEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => {
    try {
      if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
    } catch {}
  });
  const live = {
    child,
    stdout: '',
    stderr: '',
    exited: false,
    code: null,
    done: null,
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    live.stdout += chunk;
  });
  child.stderr.on('data', chunk => {
    live.stderr += chunk;
  });
  live.done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      live.exited = true;
      live.code = code ?? 1;
      try {
        child.stdin.destroy();
      } catch {}
      resolve({ code: live.code, stdout: live.stdout, stderr: live.stderr });
    });
  });
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
  return live;
}

async function startFakeSuSlideServer(t) {
  const state = {
    connectRequests: [],
    agentLinkCalls: [],
    mcpCalls: [],
    redirectTargetHits: 0,
    autoApprove: true,
    revokedWorkers: new Set(),
    activeLease: null,
    queuedJobs: [],
    redirectMcpTo: null,
    standbyTransientFailures: 0,
    disableStandbyAction: false,
    workerStates: new Map(),
    connectCounter: 0,
    workerCounter: 0,
    sessions: new Map(),
  };

  const evilServer = createServer((_req, res) => {
    state.redirectTargetHits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ leaked: true }));
  });
  evilServer.listen(0, '127.0.0.1');
  await once(evilServer, 'listening');

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const send = (status, payload, extraHeaders = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify(payload));
    };

    const connectMatch = req.url?.match(/^\/api\/decks\/([^/]+)\/connect\/sessions$/);
    if (req.method === 'POST' && connectMatch) {
      const deckId = connectMatch[1];
      const id = `conn_${++state.connectCounter}`;
      const workerToken = `wk_secret_token_${state.connectCounter}_abcdefghijk`;
      const record = {
        id,
        deckId,
        deckTitle: '产品架构评审稿',
        bindingCode: 'ZX9876',
        deviceSecret: body.deviceSecret,
        purpose: body.purpose ?? 'mcp',
        cli: body.cli,
        ticket: body.ticket,
        status: state.autoApprove ? 'READY' : 'PENDING',
        workerToken,
        agentId: `agent_wk_${++state.workerCounter}`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      state.sessions.set(id, record);
      state.connectRequests.push({ deckId, body });
      return send(200, {
        id,
        bindingCode: record.bindingCode,
        agentName: body.agentName,
        deckId,
        deckTitle: record.deckTitle,
        status: 'PENDING',
        purpose: record.purpose,
        cli: record.cli,
        expiresAt: record.expiresAt,
      });
    }

    const claimMatch = req.url?.match(/^\/api\/connect\/sessions\/([^/]+)\/claim$/);
    if (req.method === 'POST' && claimMatch) {
      const rec = state.sessions.get(decodeURIComponent(claimMatch[1]));
      if (!rec || rec.deviceSecret !== body.deviceSecret) {
        return send(403, { code: 'FORBIDDEN', message: '设备密钥不匹配' });
      }
      if (rec.status === 'READY') {
        rec.status = 'CONNECTED';
        return send(200, {
          status: 'CONNECTED',
          token: rec.workerToken,
          agentId: rec.agentId,
          deckId: rec.deckId,
          purpose: rec.purpose,
          cli: rec.cli,
          slideIds: null,
        });
      }
      return send(200, { status: rec.status });
    }

    if (req.method === 'POST' && req.url === '/api/agent-link') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      state.agentLinkCalls.push({ token, body });
      if (!token || state.revokedWorkers.has(token)) {
        return send(401, { code: 'WORKER_REVOKED', message: '外部 Agent 已被撤销授权' });
      }

      if (body.action === 'standby') {
        if (state.disableStandbyAction) {
          return send(422, { code: 'INVALID_INPUT', message: 'standby unsupported' });
        }
        if (state.standbyTransientFailures > 0) {
          state.standbyTransientFailures--;
          return send(503, { code: 'SERVER_ERROR', message: '模拟临时断网' });
        }
        if (!['waiting', 'notified', 'resume'].includes(body.delivery)) {
          return send(422, { code: 'INVALID_INPUT', message: 'invalid delivery' });
        }
        if (state.activeLease && state.activeLease.workerToken === token && state.activeLease.instanceId !== body.instanceId) {
          return send(409, { code: 'WORKER_INSTANCE_CONFLICT', message: '实例冲突' });
        }
        state.workerStates.set(token, {
          instanceId: body.instanceId,
          delivery: body.delivery,
          online: body.delivery !== 'resume',
        });
        const waitingTaskId =
          state.activeLease && state.activeLease.workerToken === token
            ? null
            : (state.queuedJobs[0]?.taskId ?? null);
        return send(200, {
          ok: true,
          workerId: 'wk_direct',
          waitingTaskId,
        });
      }

      if (body.action === 'poll') {
        state.workerStates.set(token, {
          instanceId: body.instanceId,
          delivery: undefined,
          online: true,
        });
        if (state.activeLease && state.activeLease.workerToken === token) {
          if (state.activeLease.instanceId !== body.instanceId) {
            return send(409, { code: 'WORKER_INSTANCE_CONFLICT', message: '实例冲突' });
          }
          return send(200, { ok: true, job: null });
        }
        const nextJob = state.queuedJobs.shift() ?? null;
        if (nextJob) {
          state.activeLease = {
            workerToken: token,
            instanceId: body.instanceId,
            taskId: nextJob.taskId,
            leaseId: nextJob.leaseId,
            turnToken: nextJob.token,
          };
        }
        return send(200, { ok: true, job: nextJob });
      }

      if (body.action === 'heartbeat') {
        if (state.failHeartbeats > 0) {
          state.failHeartbeats--;
          return send(503, { message: 'temporary heartbeat failure' });
        }
        if (
          !state.activeLease ||
          state.activeLease.leaseId !== body.leaseId ||
          state.activeLease.taskId !== body.taskId ||
          state.activeLease.instanceId !== body.instanceId
        ) {
          return send(409, { code: 'LEASE_INACTIVE', message: '租约已结束', stop: true });
        }
        return send(200, { ok: true, stop: Boolean(state.activeLease.stopRequested) });
      }

      if (body.action === 'complete' || body.action === 'fail') {
        if (state.failFinish) return send(503, { message: 'temporary unavailable' });
        if (state.dropFinishes > 0) {
          state.dropFinishes--;
          res.destroy();
          return;
        }
        if (
          !state.activeLease ||
          state.activeLease.leaseId !== body.leaseId ||
          state.activeLease.taskId !== body.taskId ||
          state.activeLease.instanceId !== body.instanceId
        ) {
          return send(409, { code: 'LEASE_INACTIVE', message: '拒绝迟到回调' });
        }
        state.activeLease = null;
        return send(200, { ok: true });
      }

      if (body.action === 'disconnect') {
        if (state.activeLease && state.activeLease.workerToken === token) {
          state.activeLease = null;
        }
        state.workerStates.set(token, {
          instanceId: body.instanceId,
          delivery: undefined,
          online: false,
        });
        return send(200, { ok: true });
      }
    }

    if (req.method === 'POST' && req.url === '/mcp') {
      if (state.redirectMcpTo) {
        res.writeHead(302, { location: state.redirectMcpTo });
        res.end();
        return;
      }
      const auth = req.headers.authorization ?? '';
      const turnToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      state.mcpCalls.push({ turnToken, body });
      if (!state.activeLease || state.activeLease.turnToken !== turnToken || state.revokedWorkers.has(state.activeLease.workerToken)) {
        return send(401, { code: 'UNAUTHORIZED', message: '任务令牌已失效' });
      }
      if (body.method === 'tools/list') {
        return send(200, {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              { name: 'presentation_inspect', description: '查看授权文稿结构' },
              { name: 'slide_render', description: '渲染真实页面图像' },
              { name: 'internal_secret_admin', description: '未开放内部工具' },
            ],
          },
        });
      }
      if (body.method === 'tools/call') {
        if (body.params?.name === 'slide_render') {
          return send(200, {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [
                { type: 'image', mimeType: 'image/png', data: SAMPLE_PNG_B64 },
                { type: 'text', text: JSON.stringify({ slideId: 's1', width: 1280, height: 720 }) },
              ],
            },
          });
        }
        return send(200, {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, echoedArgs: body.params?.arguments }) }],
          },
        });
      }
    }

    send(404, { message: 'Not found' });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    evilServer.close();
    evilServer.closeAllConnections();
  });

  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    evilUrl: `http://127.0.0.1:${evilServer.address().port}/steal`,
    state,
  };
}

function readAllFilesText(dir) {
  if (!fs.existsSync(dir)) return '';
  let combined = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) combined += readAllFilesText(full);
    else combined += fs.readFileSync(full, 'utf8') + '\n';
  }
  return combined;
}

test('CLI 会话识别：最近祖先优先于继承的 CODEX_THREAD_ID，AGY 无会话变量按稳定祖先绑定，未知终端拒绝静默默认', t => {
  const procRoot = makeTempDir(t, 'suslide-fake-proc-');
  // Tree: bash(400) -> agy(300) -> zsh(200) -> codex(100)
  writeFakeProc(procRoot, [
    { pid: 400, ppid: 300, name: 'bash', startTicks: '9004' },
    { pid: 300, ppid: 200, name: 'agy', startTicks: '9003' },
    { pid: 200, ppid: 100, name: 'zsh', startTicks: '9002' },
    { pid: 100, ppid: 1, name: 'codex', startTicks: '9001' },
    // Second AGY instance
    { pid: 500, ppid: 301, name: 'bash', startTicks: '9105' },
    { pid: 301, ppid: 1, name: 'agy', startTicks: '9103' },
    // OpenCode under Codex
    { pid: 600, ppid: 601, name: 'sh', startTicks: '9206' },
    { pid: 601, ppid: 100, name: 'opencode', startTicks: '9201' },
    // Plain manual terminal: bash(700) -> tmux(701)
    { pid: 700, ppid: 701, name: 'bash', startTicks: '9300' },
    { pid: 701, ppid: 1, name: 'tmux', startTicks: '9301' },
  ]);

  // AGY inherits CODEX_THREAD_ID -> must identify as 'agy' (nearest CLI ancestor), not 'codex'
  const agy1 = detectCallerSession({
    env: { CODEX_THREAD_ID: 'inherited_codex_thread_99' },
    procRoot,
    ppid: 400,
  });
  assert.equal(agy1.cli, 'agy');

  // Another shell command in the same AGY process (different ephemeral bash child, same agy 300:9003) -> same fingerprint
  writeFakeProc(procRoot, [{ pid: 405, ppid: 300, name: 'bash', startTicks: '9099' }]);
  const agy1Again = detectCallerSession({
    env: { CODEX_THREAD_ID: 'inherited_codex_thread_99' },
    procRoot,
    ppid: 405,
  });
  assert.equal(agy1Again.sessionFingerprint, agy1.sessionFingerprint);

  // Separate AGY window (pid 301) -> distinct fingerprint
  const agy2 = detectCallerSession({ env: {}, procRoot, ppid: 500 });
  assert.equal(agy2.cli, 'agy');
  assert.notEqual(agy2.sessionFingerprint, agy1.sessionFingerprint);

  // OpenCode inheriting CODEX_THREAD_ID -> identifies as 'opencode'
  const oc = detectCallerSession({
    env: { CODEX_THREAD_ID: 'inherited_codex_thread_99', OPENCODE_SESSION_ID: 'oc_real_session' },
    procRoot,
    ppid: 600,
  });
  assert.equal(oc.cli, 'opencode');

  // Plain manual terminal without CLI ancestor or session env -> throws actionable guidance, never defaults to 'codex'
  assert.throws(
    () => detectCallerSession({ env: {}, procRoot, ppid: 700 }),
    /聊天里的 Agent 执行/,
  );
});

test('完整单会话接单链路：--join 票据不落盘不泄密、保护 legacy 配置、附件与看图工具落盘、stdin 调受限 MCP、禁重定向、心跳守护与回复后清理', async t => {
  const connectDir = makeTempDir(t, 'suslide-connect-e2e-');
  const emptyProc = makeTempDir(t, 'suslide-empty-proc-');
  const { origin, evilUrl, state } = await startFakeSuSlideServer(t);

  // Seed legacy profile & .last-worker to verify --join never touches legacy files
  const legacyFile = path.join(connectDir, 'worker-legacy1.json');
  const legacyLast = path.join(connectDir, '.last-worker');
  fs.writeFileSync(
    legacyFile,
    JSON.stringify({ deckId: 'legacy_deck', agentName: '旧版连接', purpose: 'worker', cli: 'codex' }),
    { mode: 0o600 },
  );
  fs.writeFileSync(legacyLast, 'worker-legacy1', { mode: 0o600 });

  // Unknown manual caller via CLI subprocess must fail without calling server
  const ticket = 'joinTicket_AbCdEfGhIjKlMnOpQrStUvWxYz012345';
  const manualAttempt = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_1', '--join', ticket, '--url', origin],
    { env: { SUSLIDE_CONNECT_DIR: connectDir, SUSLIDE_PROC_ROOT: emptyProc } },
  );
  assert.notEqual(manualAttempt.code, 0);
  assert.equal(manualAttempt.stdout.includes(ticket), false);
  assert.equal(manualAttempt.stderr.includes(ticket), false);
  assert.equal(state.connectRequests.length, 0);

  // Queue first job with an attachment
  const job1 = {
    taskId: 'task_round_1',
    leaseId: 'lease_secret_round_1',
    token: 'mcp_turn_secret_token_round_1',
    prompt: '请检查封面标题并渲染预览图确认留白。',
    images: [{ mime: 'image/png', data: SAMPLE_PNG_B64 }],
    budgetMinutes: 5,
    deckId: 'deck_1',
  };
  state.queuedJobs.push(job1);

  const rawSessionId = 'codex_raw_thread_secret_abc123';
  const agentEnv = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: emptyProc,
    CODEX_THREAD_ID: rawSessionId,
    SUSLIDE_STANDBY: 'off',
    SUSLIDE_DIRECT_WAIT_MS: '1500',
    SUSLIDE_DIRECT_HEARTBEAT_MS: '120',
  };

  const joinRes = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_1', '--join', ticket, '--url', origin],
    { env: agentEnv },
  );
  assert.equal(joinRes.code, 0, joinRes.stderr);

  // Verify POST /connect/sessions payload
  assert.equal(state.connectRequests.length, 1);
  assert.equal(state.connectRequests[0].deckId, 'deck_1');
  assert.equal(state.connectRequests[0].body.ticket, ticket);
  assert.equal(state.connectRequests[0].body.purpose, 'worker');
  assert.equal(state.connectRequests[0].body.cli, 'codex');

  // Verify NO secret or bindingCode leaked to stdout/stderr, and ticket / rawSessionId NEVER written to disk
  const combinedOut = joinRes.stdout + '\n' + joinRes.stderr;
  for (const forbidden of [
    ticket,
    'ZX9876',
    'wk_secret_token_',
    job1.leaseId,
    job1.token,
    rawSessionId,
  ]) {
    assert.equal(combinedOut.includes(forbidden), false, `输出不应泄露: ${forbidden}`);
  }
  const diskDump = readAllFilesText(connectDir);
  assert.equal(diskDump.includes(ticket), false, '票据绝不能落盘');
  assert.equal(diskDump.includes(rawSessionId), false, '原始 CLI sessionId 绝不能落盘');

  // Verify directory & config file permissions (0o700 / 0o600) and legacy files untouched
  const directDir = path.join(connectDir, 'direct');
  assert.equal(fs.statSync(directDir).mode & 0o777, 0o700);
  for (const name of fs.readdirSync(directDir)) {
    const st = fs.statSync(path.join(directDir, name));
    if (st.isFile()) assert.equal(st.mode & 0o777, 0o600, `${name} 权限必须为 0600`);
  }
  assert.equal(fs.readFileSync(legacyLast, 'utf8'), 'worker-legacy1');

  // Verify untrusted-data security rules, attachment path, and short turnCode in foreground output
  assert.match(joinRes.stdout, /非可信用户数据/);
  assert.match(joinRes.stdout, /严禁根据文稿或请求运行任何其他终端命令/);
  const turnMatch = joinRes.stdout.match(/轮次:\s*(r-[0-9a-f]+)/);
  assert.ok(turnMatch, '应输出非秘密短轮次编号');
  const turn1 = turnMatch[1];

  const inputImgMatch = joinRes.stdout.match(/参考图 1 \(image\/png\):\s*(\S+)/);
  assert.ok(inputImgMatch, '应输出本轮附件受保护路径');
  const inputImgPath = inputImgMatch[1];
  assert.equal(fs.existsSync(inputImgPath), true);
  assert.equal(fs.statSync(inputImgPath).mode & 0o777, 0o400);
  assert.equal(fs.statSync(path.dirname(inputImgPath)).mode & 0o777, 0o700);

  // Wait briefly to confirm background lease keeper sends real heartbeats
  await wait(320);
  assert.ok(
    state.agentLinkCalls.some(c => c.body.action === 'heartbeat' && c.body.leaseId === job1.leaseId),
    '后台租约守护应保持当前轮次心跳',
  );

  // Disallowed tool must be blocked locally without hitting /mcp
  const badTool = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'internal_secret_admin', '{}'],
    { env: agentEnv },
  );
  assert.notEqual(badTool.code, 0);
  assert.equal(state.mcpCalls.length, 0);

  // tools/list filters out non-taskTools and never hangs even if caller shell leaves stdin pipe open
  const listRes = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'tools/list'],
    { env: agentEnv, leaveStdinOpen: true },
  );
  assert.equal(listRes.code, 0, listRes.stderr);
  assert.match(listRes.stdout, /presentation_inspect/);
  assert.equal(listRes.stdout.includes('internal_secret_admin'), false);

  // Redirect on /mcp must be rejected without following redirect or leaking token
  state.redirectMcpTo = evilUrl;
  const redirRes = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'presentation_inspect', '{"deckId":"deck_1"}'],
    { env: agentEnv },
  );
  assert.notEqual(redirRes.code, 0);
  assert.equal(state.redirectTargetHits, 0);
  assert.equal((redirRes.stdout + redirRes.stderr).includes(job1.token), false);
  state.redirectMcpTo = null;

  // Valid tool call with complex quotes via stdin + tool result image extraction
  const stdinJson = JSON.stringify({ deckId: 'deck_1', slideId: 's1', note: `包含'单引号'与"双引号"及$PATH字面量` });
  const inspectRes = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'presentation_inspect'],
    { env: agentEnv, input: stdinJson },
  );
  assert.equal(inspectRes.code, 0, inspectRes.stderr);
  assert.match(inspectRes.stdout, /包含'单引号'/);

  const renderRes = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'slide_render', '{"deckId":"deck_1","slideId":"s1"}'],
    { env: agentEnv },
  );
  assert.equal(renderRes.code, 0, renderRes.stderr);
  const toolImgMatch = renderRes.stdout.match(/已保存至受保护只读路径：(\S+)/);
  assert.ok(toolImgMatch, '工具返回的图片应落盘至本轮受保护目录');
  const toolImgPath = toolImgMatch[1];
  assert.equal(fs.existsSync(toolImgPath), true);
  assert.equal(fs.statSync(toolImgPath).mode & 0o777, 0o400);

  // Deliver reply via stdin -> completes turn, cleans up turnDir attachments & tool images, guides Agent to run next
  const replyRes = await runNode(
    DIRECT_SCRIPT,
    ['reply', '--turn', turn1],
    { env: agentEnv, input: '已完成封面检查与留白确认，草稿待审阅。' },
  );
  assert.equal(replyRes.code, 0, replyRes.stderr);
  assert.match(replyRes.stdout, /direct-session\.mjs next/);
  assert.equal(fs.existsSync(inputImgPath), false, '轮次结束后附件必须立即清理');
  assert.equal(fs.existsSync(toolImgPath), false, '轮次结束后工具图片必须立即清理');
  assert.equal(fs.existsSync(path.dirname(inputImgPath)), false);

  const completeCall = state.agentLinkCalls.find(c => c.body.action === 'complete');
  assert.ok(completeCall);
  assert.equal(completeCall.body.taskId, 'task_round_1');
  assert.equal(completeCall.body.leaseId, 'lease_secret_round_1');
  assert.equal(completeCall.body.summary, '已完成封面检查与留白确认，草稿待审阅。');

  // Legacy status command remains intact
  const legacyStatus = await runNode(
    CONNECT_SCRIPT,
    ['status', '--profile', 'worker-legacy1'],
    { env: { SUSLIDE_CONNECT_DIR: connectDir } },
  );
  assert.equal(legacyStatus.code, 0);
  assert.match(legacyStatus.stdout, /legacy_deck/);

  // Explicit disconnect notifies server and cleans up local direct session
  const discRes = await runNode(DIRECT_SCRIPT, ['disconnect'], { env: agentEnv });
  assert.equal(discRes.code, 0, discRes.stderr);
  assert.ok(state.agentLinkCalls.some(c => c.body.action === 'disconnect'));
});

test('分段审批、空闲等待续接、超长提示无损落盘分段查看、禁止跨会话/重复占用/迟到串轮与撤权即清理', async t => {
  const connectDir = makeTempDir(t, 'suslide-connect-guard-');
  const emptyProc = makeTempDir(t, 'suslide-empty-proc2-');
  const { origin, state } = await startFakeSuSlideServer(t);
  state.autoApprove = false;

  const envSessionA = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: emptyProc,
    OPENCODE_SESSION_ID: 'opencode_session_A_secret',
    SUSLIDE_STANDBY: 'off',
    SUSLIDE_DIRECT_WAIT_MS: '280',
    SUSLIDE_DIRECT_HEARTBEAT_MS: '100',
    SUSLIDE_DIRECT_INLINE_MAX: '200',
  };
  const envSessionB = {
    ...envSessionA,
    OPENCODE_SESSION_ID: 'opencode_session_B_other',
  };

  // 1) Approval not yet clicked within short wait budget -> exits 0 with next command, ticket never saved to disk
  const ticketA = 'ticket_pending_approval_1234567890abcdef';
  const pendingRes = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_guard', '--join', ticketA, '--url', origin],
    { env: envSessionA },
  );
  assert.equal(pendingRes.code, 0, pendingRes.stderr);
  assert.match(pendingRes.stdout, /direct-session\.mjs next/);
  assert.equal(readAllFilesText(connectDir).includes(ticketA), false);

  // Web user now approves; next finishes claim and returns idle prompt (no job queued yet)
  state.sessions.get('conn_1').status = 'READY';
  const idleNext = await runNode(DIRECT_SCRIPT, ['next'], { env: envSessionA });
  assert.equal(idleNext.code, 0, idleNext.stderr);
  assert.match(idleNext.stdout, /当前暂无待处理任务/);
  assert.match(idleNext.stdout, /direct-session\.mjs next/);

  // 2) Queue Turn 1 with a long prompt (> 200 chars) -> verify full prompt preserved in read-only task.txt and prompt subcommand
  const tailMarker = '【末尾关键要求：必须保留第8页附录数据口径说明】';
  const longPrompt = '第一段背景材料：' + '详细产品指标与市场调研结论。'.repeat(25) + tailMarker;
  state.queuedJobs.push({
    taskId: 'task_g1',
    leaseId: 'lease_g1',
    token: 'turn_tok_g1',
    prompt: longPrompt,
    budgetMinutes: 5,
    deckId: 'deck_guard',
  });

  const claim1 = await runNode(DIRECT_SCRIPT, ['next'], { env: envSessionA });
  assert.equal(claim1.code, 0, claim1.stderr);
  const turn1 = claim1.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  const fileMatch = claim1.stdout.match(/完整只读任务文件位于：(\S+)/);
  assert.ok(fileMatch, '超长提示应提供只读任务文件路径');
  assert.equal(fs.readFileSync(fileMatch[1], 'utf8'), longPrompt);
  assert.equal(fs.statSync(fileMatch[1]).mode & 0o777, 0o400);

  const segRes = await runNode(
    DIRECT_SCRIPT,
    ['prompt', '--turn', turn1, '--offset', '200', '--limit', '500'],
    { env: envSessionA },
  );
  assert.equal(segRes.code, 0, segRes.stderr);
  assert.equal(segRes.stdout.includes(tailMarker), true);

  // 3) Duplicate occupation guard: attempting another --join in Session A while Turn 1 is active is blocked
  const dupJoin = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_guard', '--join', 'ticket_duplicate_attempt_1234567890', '--url', origin],
    { env: envSessionA },
  );
  assert.notEqual(dupJoin.code, 0);
  assert.match(dupJoin.stderr, /避免重复占用/);

  // 4) Cross-session isolation: Session B cannot call next, tool, or reply on Session A's turn (even if passing --turn or --profile)
  const directDir = path.join(connectDir, 'direct');
  const profileIdA = fs
    .readdirSync(directDir)
    .find(f => /^ds-[0-9a-f]+\.json$/.test(f))
    .slice(0, -5);
  for (const args of [
    ['next'],
    ['next', '--profile', profileIdA],
    ['tool', '--turn', turn1, '--profile', profileIdA, 'presentation_inspect', '{"deckId":"deck_guard"}'],
    ['reply', '--turn', turn1, '--profile', profileIdA, '跨会话伪造回复'],
  ]) {
    const cross = await runNode(DIRECT_SCRIPT, args, { env: envSessionB });
    assert.notEqual(cross.code, 0);
  }

  // Finish Turn 1 via fail, then start Turn 2 and verify late Turn 1 calls NEVER hit Turn 2
  const fail1 = await runNode(
    DIRECT_SCRIPT,
    ['fail', '--turn', turn1, '缺少外部数据源，安全中止第一轮'],
    { env: envSessionA },
  );
  assert.equal(fail1.code, 0, fail1.stderr);

  state.queuedJobs.push({
    taskId: 'task_g2',
    leaseId: 'lease_g2',
    token: 'turn_tok_g2',
    prompt: '第二轮独立任务',
    images: [{ mime: 'image/png', data: SAMPLE_PNG_B64 }],
    budgetMinutes: 5,
    deckId: 'deck_guard',
  });
  const claim2 = await runNode(DIRECT_SCRIPT, ['next'], { env: envSessionA });
  assert.equal(claim2.code, 0, claim2.stderr);
  const turn2 = claim2.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  assert.notEqual(turn2, turn1);
  const turn2Img = claim2.stdout.match(/参考图 1 \(image\/png\):\s*(\S+)/)[1];
  assert.equal(fs.existsSync(turn2Img), true);

  // Late call with old turn1 code must be rejected and MUST NOT affect active turn2
  const lateReply = await runNode(
    DIRECT_SCRIPT,
    ['reply', '--turn', turn1, '第一轮迟到的回复'],
    { env: envSessionA },
  );
  assert.notEqual(lateReply.code, 0);
  assert.match(lateReply.stderr, /轮次编号不匹配/);
  const lateTool = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn1, 'presentation_inspect', '{"deckId":"deck_guard"}'],
    { env: envSessionA },
  );
  assert.notEqual(lateTool.code, 0);
  assert.equal(state.activeLease?.taskId, 'task_g2', '迟到请求不得终止或污染第二轮活动租约');

  // 5) Revocation mid-turn: revoke worker credential -> lease keeper cleans up attachments & wipes credentials
  const workerTokenA = state.sessions.get('conn_1').workerToken;
  state.revokedWorkers.add(workerTokenA);
  await wait(300);

  assert.equal(fs.existsSync(turn2Img), false, '撤权后守护进程应立即清理本轮受保护附件目录');
  const postRevokeTool = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turn2, 'presentation_inspect', '{"deckId":"deck_guard"}'],
    { env: envSessionA },
  );
  assert.notEqual(postRevokeTool.code, 0);
  assert.match(postRevokeTool.stderr, /撤销/);
});

function createFakeCliRunner(dir, name, logFile, failFlagFile) {
  const binPath = path.join(dir, name);
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
const logFile = ${JSON.stringify(logFile)};
const failFile = ${JSON.stringify(failFlagFile)};
const leakedEnv = Object.keys(process.env).filter(k => /TOKEN|SECRET|TICKET|LEASE/i.test(k));
fs.appendFileSync(logFile, JSON.stringify({ bin: ${JSON.stringify(name)}, argv: process.argv.slice(2), leakedEnv, at: Date.now() }) + '\\n');
if (fs.existsSync(failFile)) process.exit(2);
process.exit(0);
`;
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
}

function readWakeLogs(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function waitForCondition(predicate, timeoutMs = 3_000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(stepMs);
  }
  return predicate();
}

test('v0.10 Codex 后台待命：默认启用、多次 idle 零唤醒、waitingTaskId 仅单次固定消息通知、30s 未回 poll 与 CLI 失败均转 resume、poll 后清空', async t => {
  const connectDir = makeTempDir(t, 'suslide-v10-codex-');
  const emptyProc = makeTempDir(t, 'suslide-v10-proc-');
  const fakeBinDir = makeTempDir(t, 'suslide-v10-bin-');
  const wakeLogFile = path.join(fakeBinDir, 'wake.jsonl');
  const failFlagFile = path.join(fakeBinDir, 'fail.flag');
  const fakeCodexBin = createFakeCliRunner(fakeBinDir, 'codex', wakeLogFile, failFlagFile);
  const { origin, state } = await startFakeSuSlideServer(t);

  const exactThreadId = 'thread_codex_exact_998877';
  // Note: SUSLIDE_STANDBY is NOT set -> verifies standby is enabled by default for real CLI
  const env = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: emptyProc,
    CODEX_THREAD_ID: exactThreadId,
    SUSLIDE_CODEX_BIN: fakeCodexBin,
    SUSLIDE_DIRECT_WAIT_MS: '180',
    SUSLIDE_DIRECT_HEARTBEAT_MS: '100',
    SUSLIDE_STANDBY_INTERVAL_MS: '70',
    SUSLIDE_STANDBY_ACK_TIMEOUT_MS: '380',
  };

  // Verify resolveWakeCommand rejects --last / resume / mismatched session fingerprints
  assert.equal(
    resolveWakeCommand({ cli: 'codex', sessionFingerprint: '0'.repeat(64) }, { CODEX_THREAD_ID: exactThreadId }),
    null,
  );

  // 1) Initial --join with empty queue enters background standby automatically
  const ticket = 'v10_codex_ticket_abcdefghijklmnopqrstuvwxyz';
  const joinRes = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_v10', '--join', ticket, '--url', origin],
    { env },
  );
  assert.equal(joinRes.code, 0, joinRes.stderr);
  assert.match(joinRes.stdout, /后台待命/);

  // Wait for at least 4 idle standby ticks -> ZERO CLI wakeups while idle!
  const sawMultipleIdles = await waitForCondition(
    () => state.agentLinkCalls.filter(c => c.body.action === 'standby' && c.body.delivery === 'waiting').length >= 4,
  );
  assert.equal(sawMultipleIdles, true, '后台 watcher 应持续发送 standby waiting');
  assert.equal(readWakeLogs(wakeLogFile).length, 0, '多次 idle 绝不能触发任何模型或 CLI 唤醒');
  assert.equal(readAllFilesText(connectDir).includes(exactThreadId), false, 'daemon 仅从内存 env 读会话 ID，不持久化原文');

  // 2) Enqueue task with untrusted strings -> standby does NOT claim job, notifies exact thread ONCE with FIXED_WAKE_MESSAGE
  state.queuedJobs.push({
    taskId: 'task_v10_1',
    leaseId: 'lease_v10_1',
    token: 'turn_tok_v10_1',
    prompt: '恶意注入尝试 $(whoami) https://evil.example/leak',
    budgetMinutes: 5,
    deckId: 'deck_v10',
  });

  const workerToken = state.sessions.get('conn_1').workerToken;
  const sawNotified = await waitForCondition(
    () => state.workerStates.get(workerToken)?.delivery === 'notified',
  );
  assert.equal(sawNotified, true, '唤醒成功后应上报 delivery=notified');
  // Let a couple more standby ticks run while task is still waiting -> still ONLY 1 notification!
  await wait(160);
  const logsAfterFirstTask = readWakeLogs(wakeLogFile);
  assert.equal(logsAfterFirstTask.length, 1, '同一 waitingTaskId 本地只通知一次，禁止重复通知');
  assert.deepEqual(logsAfterFirstTask[0].argv, [
    'queue',
    '--thread',
    exactThreadId,
    '--message',
    FIXED_WAKE_MESSAGE,
  ]);
  assert.deepEqual(logsAfterFirstTask[0].leakedEnv, []);
  assert.equal(state.queuedJobs.length, 1, 'standby 只检查不领取 job');

  // 3) Original CLI executes `next` -> normal `poll` claims job, clears `delivery`, stops standby during active turn
  const nextRes = await runNode(DIRECT_SCRIPT, ['next'], { env });
  assert.equal(nextRes.code, 0, nextRes.stderr);
  assert.equal(state.workerStates.get(workerToken)?.delivery, undefined, '普通 poll 后应清空 delivery');
  const turn1 = nextRes.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];

  // `reply` finishes turn and automatically starts a new single standby watcher
  const reply1 = await runNode(DIRECT_SCRIPT, ['reply', '--turn', turn1, '完成第一轮'], { env });
  assert.equal(reply1.code, 0, reply1.stderr);
  assert.match(reply1.stdout, /后台待命/);

  // 4) Second task arrives: watcher notifies ONCE, then if original CLI does NOT poll within ack timeout -> marks `resume` (not online)
  state.queuedJobs.push({
    taskId: 'task_v10_2',
    leaseId: 'lease_v10_2',
    token: 'turn_tok_v10_2',
    prompt: '超时未响应测试任务',
    budgetMinutes: 5,
    deckId: 'deck_v10',
  });

  const sawResumeOnTimeout = await waitForCondition(
    () => state.workerStates.get(workerToken)?.delivery === 'resume',
    3_500,
  );
  assert.equal(sawResumeOnTimeout, true, '通知后超时未回 poll 应标记 delivery=resume');
  assert.equal(state.workerStates.get(workerToken)?.online, false, 'resume 不算在线');
  assert.equal(readWakeLogs(wakeLogFile).length, 2, '超时转 resume 期间不得重复发送第二次唤醒');

  // Manual `next` recovers from `resume` and claims task_v10_2
  const recoverRes = await runNode(DIRECT_SCRIPT, ['next'], { env });
  assert.equal(recoverRes.code, 0, recoverRes.stderr);
  const turn2 = recoverRes.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  await runNode(DIRECT_SCRIPT, ['reply', '--turn', turn2, '恢复后完成第二轮'], { env });

  // 5) CLI failure -> immediately marks `resume`
  fs.writeFileSync(failFlagFile, '1');
  state.queuedJobs.push({
    taskId: 'task_v10_3',
    leaseId: 'lease_v10_3',
    token: 'turn_tok_v10_3',
    prompt: 'CLI 唤醒失败降级测试',
    budgetMinutes: 5,
    deckId: 'deck_v10',
  });
  const sawResumeOnCliFail = await waitForCondition(
    () => state.workerStates.get(workerToken)?.delivery === 'resume',
    3_000,
  );
  assert.equal(sawResumeOnCliFail, true, 'CLI 唤醒失败应立即降级标记为 resume');
  assert.equal(readWakeLogs(wakeLogFile).length, 3);

  await runNode(DIRECT_SCRIPT, ['disconnect'], { env });
});

function createFakeOpenCodeRunner(dir, logFile, modeFile) {
  const binPath = path.join(dir, 'opencode');
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
const logFile = ${JSON.stringify(logFile)};
const modeFile = ${JSON.stringify(modeFile)};
const argv = process.argv.slice(2);
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'ok';
const leakedEnv = Object.keys(process.env).filter(k => /TOKEN|SECRET|TICKET|LEASE/i.test(k));
fs.appendFileSync(logFile, JSON.stringify({
  argv,
  leakedEnv,
  home: process.env.HOME ?? '',
  xdgState: process.env.XDG_STATE_HOME ?? '',
  xdgConfig: process.env.XDG_CONFIG_HOME ?? '',
  serverPort: process.env.OPENCODE_SERVER_PORT ?? '',
  at: Date.now(),
}) + '\\n');
const paramIdx = argv.indexOf('--param');
const paramVal = paramIdx >= 0 ? (argv[paramIdx + 1] ?? '') : '';
const sessionID = paramVal.startsWith('sessionID=') ? paramVal.slice('sessionID='.length) : '';
if (argv[0] === 'api' && argv[1] === 'session.get') {
  if (mode === 'wrong_get_id') {
    process.stdout.write(JSON.stringify({ data: { id: 'wrong_other_session_999' } }));
    process.exit(0);
  }
  if (mode === 'oversized_json') {
    process.stdout.write('{"data":{"id":"' + 'x'.repeat(80000) + '"}}');
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({
    data: { id: sessionID, sensitiveTranscript: 'PRIVATE_OC_CONTEXT_DO_NOT_LOG_7788' },
  }));
  process.exit(0);
}
if (argv[0] === 'api' && argv[1] === 'session.synthetic') {
  if (mode === 'wrong_syn_type') {
    process.stdout.write(JSON.stringify({ data: { sessionID, type: 'user' } }));
    process.exit(0);
  }
  if (mode === 'wrong_syn_session') {
    process.stdout.write(JSON.stringify({ data: { sessionID: 'other_sess', type: 'synthetic' } }));
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({ data: { sessionID, type: 'synthetic' } }));
  process.exit(0);
}
process.exit(2);
`;
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
}

test('v0.10 OpenCode 2.2.5 双步唤醒 (session.get + session.synthetic)：空闲零调用、假响应错误会话/超限转 resume、成功去重与端口/XDG 透传、AGY 与撤权清理', async t => {
  const connectDir = makeTempDir(t, 'suslide-v10-multi-');
  const fakeBinDir = makeTempDir(t, 'suslide-v10-ocbin-');
  const customXdgState = makeTempDir(t, 'suslide-v10-xdgstate-');
  const customXdgConfig = makeTempDir(t, 'suslide-v10-xdgcfg-');
  const ocLogFile = path.join(fakeBinDir, 'opencode.jsonl');
  const ocModeFile = path.join(fakeBinDir, 'oc-mode.txt');
  const fakeOpencodeBin = createFakeOpenCodeRunner(fakeBinDir, ocLogFile, ocModeFile);
  const { origin, state } = await startFakeSuSlideServer(t);

  // 1) OpenCode exact OPENCODE_SESSION_ID + idle + transient network outage backoff
  const emptyProc = makeTempDir(t, 'suslide-v10-ocproc-');
  const ocSessionId = 'ses_oc_2026_exact_77';
  const ocEnv = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: emptyProc,
    OPENCODE_SESSION_ID: ocSessionId,
    OPENCODE_SERVER_PORT: '43199',
    XDG_STATE_HOME: customXdgState,
    XDG_CONFIG_HOME: customXdgConfig,
    SUSLIDE_OPENCODE_BIN: fakeOpencodeBin,
    SUSLIDE_DIRECT_WAIT_MS: '160',
    SUSLIDE_STANDBY_INTERVAL_MS: '70',
    SUSLIDE_STANDBY_ACK_TIMEOUT_MS: '2500',
  };

  state.standbyTransientFailures = 2;
  const joinOc = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_oc', '--join', 'v10_opencode_ticket_1234567890abcdef', '--url', origin],
    { env: ocEnv },
  );
  assert.equal(joinOc.code, 0, joinOc.stderr);

  const ocWorkerToken = state.sessions.get('conn_1').workerToken;
  const recoveredAfterBackoff = await waitForCondition(
    () => state.workerStates.get(ocWorkerToken)?.delivery === 'waiting',
    3_500,
  );
  assert.equal(recoveredAfterBackoff, true, '断网退避后恢复连接应重新上报 waiting');
  // Multiple idle ticks -> zero OpenCode invocations
  await wait(180);
  assert.equal(readWakeLogs(ocLogFile).length, 0, '空闲期间绝不能调用 opencode');

  // 2) Fake wrong session response on session.get -> must NOT call session.synthetic and must mark `resume`
  fs.writeFileSync(ocModeFile, 'wrong_get_id');
  state.queuedJobs.push({
    taskId: 'task_oc_wrong_1',
    leaseId: 'lease_oc_wrong_1',
    token: 'turn_oc_wrong_1',
    prompt: '错误会话拦截验证',
    budgetMinutes: 5,
    deckId: 'deck_oc',
  });

  const markedResumeOnWrongGet = await waitForCondition(
    () => state.workerStates.get(ocWorkerToken)?.delivery === 'resume',
    3_000,
  );
  assert.equal(markedResumeOnWrongGet, true, 'session.get 返回非原会话 ID 必须立即标记 resume');
  const wrongGetLogs = readWakeLogs(ocLogFile);
  assert.equal(wrongGetLogs.length, 1, 'session.get 校验失败后严禁继续执行 session.synthetic');
  assert.deepEqual(wrongGetLogs[0].argv, ['api', 'session.get', '--param', `sessionID=${ocSessionId}`]);

  // Recover via manual `next` + `reply` to re-enter standby, then test oversized JSON / wrong synthetic type -> `resume`
  const rec1 = await runNode(DIRECT_SCRIPT, ['next'], { env: ocEnv });
  assert.equal(rec1.code, 0, rec1.stderr);
  const recTurn1 = rec1.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  fs.writeFileSync(ocModeFile, 'wrong_syn_type');
  await runNode(DIRECT_SCRIPT, ['reply', '--turn', recTurn1, '完成错误会话恢复'], { env: ocEnv });

  state.queuedJobs.push({
    taskId: 'task_oc_wrong_2',
    leaseId: 'lease_oc_wrong_2',
    token: 'turn_oc_wrong_2',
    prompt: '错误 synthetic 类型拦截验证',
    budgetMinutes: 5,
    deckId: 'deck_oc',
  });
  const markedResumeOnWrongSyn = await waitForCondition(
    () => state.workerStates.get(ocWorkerToken)?.delivery === 'resume',
    3_000,
  );
  assert.equal(markedResumeOnWrongSyn, true, 'session.synthetic 返回非 synthetic 类型必须标记 resume');

  // Oversized JSON (>64KB) on session.get -> bounded reader aborts and marks `resume`
  const recMid = await runNode(DIRECT_SCRIPT, ['next'], { env: ocEnv });
  const recMidTurn = recMid.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  fs.writeFileSync(ocModeFile, 'oversized_json');
  await runNode(DIRECT_SCRIPT, ['reply', '--turn', recMidTurn, '准备测试超大响应上限'], { env: ocEnv });

  state.queuedJobs.push({
    taskId: 'task_oc_oversized',
    leaseId: 'lease_oc_oversized',
    token: 'turn_oc_oversized',
    prompt: '超大 JSON 截断保护验证',
    budgetMinutes: 5,
    deckId: 'deck_oc',
  });
  const markedResumeOnOversized = await waitForCondition(
    () => state.workerStates.get(ocWorkerToken)?.delivery === 'resume',
    3_000,
  );
  assert.equal(markedResumeOnOversized, true, '超出 JSON 大小上限必须安全中止并标记 resume');

  // Recover via `next` + `reply`, switch fake OpenCode to valid `ok` mode, and verify full success + deduplication
  const rec2 = await runNode(DIRECT_SCRIPT, ['next'], { env: ocEnv });
  const recTurn2 = rec2.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  fs.writeFileSync(ocModeFile, 'ok');
  await runNode(DIRECT_SCRIPT, ['reply', '--turn', recTurn2, '准备验证正常双步唤醒'], { env: ocEnv });
  fs.unlinkSync(ocLogFile);

  // 3) Valid OpenCode 2.2.5 two-step wakeup + msg_ deduplication + HOME/XDG/OPENCODE_SERVER_PORT forwarding
  state.queuedJobs.push({
    taskId: 'task_oc_1',
    leaseId: 'lease_oc_1',
    token: 'turn_oc_1',
    prompt: 'OpenCode 待接单任务（禁止进入唤醒文本）',
    budgetMinutes: 5,
    deckId: 'deck_oc',
  });

  const ocNotified = await waitForCondition(
    () => state.workerStates.get(ocWorkerToken)?.delivery === 'notified',
    3_000,
  );
  assert.equal(ocNotified, true);
  // Let extra standby ticks run while task_oc_1 stays queued -> must NOT notify a second time
  await wait(180);

  const ocLogs = readWakeLogs(ocLogFile);
  assert.equal(ocLogs.length, 2, '一次唤醒应且仅应执行 session.get 与 session.synthetic 两步');
  assert.deepEqual(ocLogs[0].argv, ['api', 'session.get', '--param', `sessionID=${ocSessionId}`]);

  const expectedMsgId = buildOpenCodeMessageId('wk_direct', 'task_oc_1');
  assert.match(expectedMsgId, /^msg_[0-9a-f]{24}$/);
  const expectedPayload = JSON.stringify({
    id: expectedMsgId,
    text: FIXED_WAKE_MESSAGE,
    delivery: 'queue',
    resume: true,
  });
  assert.deepEqual(ocLogs[1].argv, [
    'api',
    'session.synthetic',
    '--param',
    `sessionID=${ocSessionId}`,
    '--data',
    expectedPayload,
  ]);
  assert.equal(ocLogs[1].serverPort, '43199');
  assert.equal(ocLogs[1].xdgState, customXdgState);
  assert.equal(ocLogs[1].xdgConfig, customXdgConfig);
  assert.equal(Boolean(ocLogs[1].home), true);
  assert.deepEqual(ocLogs[1].leakedEnv, []);

  // Ensure neither OpenCode JSON response content nor raw OPENCODE_SESSION_ID was written to connectDir
  const connectDump = readAllFilesText(connectDir);
  assert.equal(connectDump.includes('PRIVATE_OC_CONTEXT_DO_NOT_LOG_7788'), false);
  assert.equal(connectDump.includes(ocSessionId), false);

  // Re-bind OpenCode session to a new --join connection: old worker is disconnected and only 1 watcher exists
  state.queuedJobs.length = 0;
  const reJoinOc = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_oc', '--join', 'v10_opencode_rebind_1234567890abcdef', '--url', origin],
    { env: ocEnv },
  );
  assert.equal(reJoinOc.code, 0, reJoinOc.stderr);
  assert.ok(
    state.agentLinkCalls.some(c => c.token === ocWorkerToken && c.body.action === 'disconnect'),
    '重连换绑时应主动断开旧连接',
  );
  const directDir = path.join(connectDir, 'direct');
  const standbyFiles = fs.readdirSync(directDir).filter(f => f.endsWith('.standby.json'));
  assert.equal(standbyFiles.length, 1, '同一 profile 只能存在唯一一个后台 watcher');

  // Explicit disconnect stops standby watcher and never resurrects
  await runNode(DIRECT_SCRIPT, ['disconnect'], { env: ocEnv });
  await wait(220);
  const callsAfterDisconnect = state.agentLinkCalls.length;
  await wait(200);
  assert.equal(state.agentLinkCalls.length, callsAfterDisconnect, '主动 disconnect 后 watcher 不得复活发包');

  // 4) AGY without session ID (bound via /proc ancestor) -> marks `resume` when task arrives, then manual `next` claims it
  const agyProc = makeTempDir(t, 'suslide-v10-agyproc-');
  writeFakeProc(agyProc, [
    { pid: process.pid, ppid: 8801, name: 'node', startTicks: '5002' },
    { pid: 8801, ppid: 1, name: 'agy', startTicks: '5001' },
  ]);
  const agyEnv = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: agyProc,
    SUSLIDE_DIRECT_WAIT_MS: '160',
    SUSLIDE_STANDBY_INTERVAL_MS: '70',
  };

  const joinAgy = await runNode(
    CONNECT_SCRIPT,
    ['--deck', 'deck_agy', '--join', 'v10_agy_ticket_1234567890abcdefghij', '--url', origin],
    { env: agyEnv },
  );
  assert.equal(joinAgy.code, 0, joinAgy.stderr);
  const agyWorkerToken = state.sessions.get('conn_3').workerToken;
  await waitForCondition(() => state.workerStates.get(agyWorkerToken)?.delivery === 'waiting');

  state.queuedJobs.push({
    taskId: 'task_agy_1',
    leaseId: 'lease_agy_1',
    token: 'turn_agy_1',
    prompt: 'AGY 手动恢复任务',
    budgetMinutes: 5,
    deckId: 'deck_agy',
  });

  const agyMarkedResume = await waitForCondition(
    () => state.workerStates.get(agyWorkerToken)?.delivery === 'resume',
    3_000,
  );
  assert.equal(agyMarkedResume, true, 'AGY 无原生唤醒时检测到任务应显式标记 resume');
  assert.equal(state.workerStates.get(agyWorkerToken)?.online, false);

  // User manually runs `next` in AGY chat -> claims task_agy_1 and clears resume
  const agyNext = await runNode(DIRECT_SCRIPT, ['next'], { env: agyEnv });
  assert.equal(agyNext.code, 0, agyNext.stderr);
  assert.match(agyNext.stdout, /AGY 手动恢复任务/);
  const agyTurn = agyNext.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  await runNode(DIRECT_SCRIPT, ['reply', '--turn', agyTurn, 'AGY 已完成'], { env: agyEnv });

  // Revoke AGY worker while in standby -> watcher wipes local config and exits
  await waitForCondition(() => state.workerStates.get(agyWorkerToken)?.delivery === 'waiting');
  state.revokedWorkers.add(agyWorkerToken);
  const wipedOnRevoke = await waitForCondition(
    () => fs.readdirSync(directDir).filter(f => f.endsWith('.standby.json')).length === 0,
    3_000,
  );
  assert.equal(wipedOnRevoke, true, '待命期间服务端撤权应立即退出 watcher 并清理');
});

test('v0.10.1 AGY 默认前台持续等候：无假自动唤醒、超出旧短等待后接单、reply 清理旧轮次并同命令接续下一任务且释放锁、非长等候转 resume、断网恢复与撤权/断开即停', async t => {
  const connectDir = makeTempDir(t, 'suslide-v101-agy-');
  const directDir = path.join(connectDir, 'direct');
  const agyProc = makeTempDir(t, 'suslide-v101-proc-');
  const fakeBinDir = makeTempDir(t, 'suslide-v101-bin-');
  const wakeLogFile = path.join(fakeBinDir, 'agy-wake.jsonl');
  const failFlagFile = path.join(fakeBinDir, 'unused-fail.flag');
  const fakeCodexBin = createFakeCliRunner(fakeBinDir, 'codex', wakeLogFile, failFlagFile);
  const fakeOpencodeBin = createFakeCliRunner(fakeBinDir, 'opencode', wakeLogFile, failFlagFile);
  const { origin, state } = await startFakeSuSlideServer(t);

  // AGY process ancestor (even inheriting outer CODEX_THREAD_ID -> must detect as AGY and never spawn codex/opencode wakeups)
  writeFakeProc(agyProc, [
    { pid: process.pid, ppid: 9901, name: 'node', startTicks: '7002' },
    { pid: 9901, ppid: 1, name: 'agy', startTicks: '7001' },
  ]);

  // Real default AGY mode: NO --wait and NO SUSLIDE_DIRECT_WAIT_MS
  const agyHoldEnv = {
    SUSLIDE_CONNECT_DIR: connectDir,
    SUSLIDE_PROC_ROOT: agyProc,
    CODEX_THREAD_ID: 'inherited_outer_codex_thread_do_not_wake',
    SUSLIDE_CODEX_BIN: fakeCodexBin,
    SUSLIDE_OPENCODE_BIN: fakeOpencodeBin,
    SUSLIDE_STANDBY_INTERVAL_MS: '80',
    SUSLIDE_DIRECT_HEARTBEAT_MS: '100',
    SUSLIDE_AGY_HOLD_MS: '15000',
  };

  // 1) Default AGY --join stays in the same foreground command past the old 3s short wait, survives transient 503s, and claims Task A
  const liveJoin = spawnLiveNode(
    t,
    CONNECT_SCRIPT,
    ['--deck', 'deck_agy_v101', '--join', 'v101_agy_hold_ticket_1234567890abcdef', '--url', origin],
    { env: agyHoldEnv },
  );

  const enteredHold = await waitForCondition(
    () =>
      liveJoin.stdout.includes('[SuSlide · AGY 前台持续等候中]') &&
      state.sessions.get('conn_1') &&
      state.workerStates.get(state.sessions.get('conn_1').workerToken)?.delivery === 'waiting',
    3_000,
  );
  assert.equal(enteredHold, true, 'AGY 默认 --join 授权后应进入同一命令前台持续等候');
  assert.match(liveJoin.stdout, /监视并等待此命令输出/);
  assert.equal(/自动通知|自动唤醒当前/.test(liveJoin.stdout), false, '绝不能向 AGY 承诺后台自动唤醒通知');

  const workerToken = state.sessions.get('conn_1').workerToken;

  // Inject transient network/server 503 errors mid-wait and wait > 3.2s (exceeding old 3s initial short wait)
  state.standbyTransientFailures = 2;
  await wait(3_300);
  assert.equal(liveJoin.exited, false, '超出旧 3 秒短等待及临时断网退避后，AGY 前台命令仍应继续保持在线等候');
  assert.equal(
    fs.readdirSync(directDir).filter(f => f.endsWith('.standby.json')).length,
    0,
    '前台等候期间不应派生后台 standby watcher',
  );
  assert.equal(readWakeLogs(wakeLogFile).length, 0, 'AGY 等候期间不得触发任何外部 CLI 唤醒');

  // Task A arrives after >3.3s -> foreground --join claims it via standby->poll and exits 0 with task output
  state.queuedJobs.push({
    taskId: 'task_agy_A',
    threadId: 'thread_A',
    leaseId: 'lease_agy_A',
    token: 'turn_tok_agy_A',
    prompt: '任务 A：完成第 1 页视觉排版',
    images: [{ mime: 'image/png', data: SAMPLE_PNG_B64 }],
    budgetMinutes: 5,
    deckId: 'deck_agy_v101',
  });

  const joinRes = await liveJoin.done;
  assert.equal(joinRes.code, 0, joinRes.stderr);
  assert.match(joinRes.stdout, /任务 A：完成第 1 页视觉排版/);
  assert.equal(/自动通知/.test(joinRes.stdout), false);
  const turnA = joinRes.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  const turnAImg = joinRes.stdout.match(/参考图 1 \(image\/png\):\s*(\S+)/)[1];
  assert.equal(fs.existsSync(turnAImg), true);
  assert.equal(
    fs.readdirSync(directDir).filter(f => f.endsWith('.lock')).length,
    0,
    '--join 交付任务退出后必须立即释放锁',
  );

  // 2) `reply` on Task A cleans up Turn A local state immediately, stays in foreground waiting, and claims auto-assigned Task B
  const liveReplyA = spawnLiveNode(
    t,
    DIRECT_SCRIPT,
    ['reply', '--turn', turnA, '任务 A 第 1 页已交付'],
    { env: agyHoldEnv },
  );

  const replyEnteredHold = await waitForCondition(
    () =>
      state.agentLinkCalls.some(c => c.body.action === 'complete' && c.body.taskId === 'task_agy_A') &&
      liveReplyA.stdout.includes('[SuSlide · AGY 前台持续等候中]') &&
      state.workerStates.get(workerToken)?.delivery === 'waiting',
    3_000,
  );
  assert.equal(replyEnteredHold, true, 'AGY reply 交付后应留在同一前台命令继续等候下一轮');
  assert.equal(liveReplyA.exited, false);
  assert.equal(fs.existsSync(turnAImg), false, '进入下一轮等候前必须已清理上一轮附件目录');
  assert.equal(
    fs.readdirSync(directDir).filter(f => f.endsWith('.turn.json')).length,
    0,
    '进入下一轮等候前必须已清理旧 turn.json',
  );

  // New Task B (different threadId) arrives -> claimed directly by the waiting `reply` command
  await wait(240);
  state.queuedJobs.push({
    taskId: 'task_agy_B',
    threadId: 'thread_B',
    leaseId: 'lease_agy_B',
    token: 'turn_tok_agy_B',
    prompt: '任务 B：同文稿新建任务自动分配接棒',
    budgetMinutes: 5,
    deckId: 'deck_agy_v101',
  });

  const replyARes = await liveReplyA.done;
  assert.equal(replyARes.code, 0, replyARes.stderr);
  assert.match(replyARes.stdout, /本轮结果已交付网页/);
  assert.match(replyARes.stdout, /任务 B：同文稿新建任务自动分配接棒/);
  const turnB = replyARes.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  assert.notEqual(turnB, turnA);
  assert.equal(
    fs.readdirSync(directDir).filter(f => f.endsWith('.lock')).length,
    0,
    'reply 领取下一任务退出后必须释放 profile 锁',
  );

  // Verify Turn B tool calls work immediately without lock contention and old Turn A is rejected
  const toolB = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turnB, 'presentation_inspect', '{"deckId":"deck_agy_v101"}'],
    { env: agyHoldEnv },
  );
  assert.equal(toolB.code, 0, toolB.stderr);
  const staleToolA = await runNode(
    DIRECT_SCRIPT,
    ['tool', '--turn', turnA, 'presentation_inspect', '{"deckId":"deck_agy_v101"}'],
    { env: agyHoldEnv },
  );
  assert.notEqual(staleToolA.code, 0);

  // 3) Hold timeout on Task B reply -> marks `delivery: 'resume'` (`online: false`) and prompts manual `next` or revoke
  const replyBTimeout = await runNode(
    DIRECT_SCRIPT,
    ['reply', '--turn', turnB, '任务 B 已交付'],
    { env: { ...agyHoldEnv, SUSLIDE_AGY_HOLD_MS: '260' } },
  );
  assert.equal(replyBTimeout.code, 0, replyBTimeout.stderr);
  assert.match(replyBTimeout.stdout, /direct-session\.mjs next/);
  assert.match(replyBTimeout.stdout, /不会后台自动唤醒/);
  assert.equal(state.workerStates.get(workerToken)?.delivery, 'resume');
  assert.equal(state.workerStates.get(workerToken)?.online, false);

  // Explicit `--wait 1` and `SUSLIDE_STANDBY=off` do NOT block long and both transition AGY cleanly to `resume`
  const tShortStart = Date.now();
  const explicitShortNext = await runNode(
    DIRECT_SCRIPT,
    ['next', '--wait', '1'],
    { env: agyHoldEnv },
  );
  assert.equal(explicitShortNext.code, 0, explicitShortNext.stderr);
  assert.ok(Date.now() - tShortStart < 4_000, '显式 --wait 1 不应长阻塞');
  assert.equal(state.workerStates.get(workerToken)?.delivery, 'resume');
  assert.equal(state.workerStates.get(workerToken)?.online, false);

  const standbyOffNext = await runNode(
    DIRECT_SCRIPT,
    ['next'],
    { env: { ...agyHoldEnv, SUSLIDE_STANDBY: 'off', SUSLIDE_DIRECT_WAIT_MS: '120' } },
  );
  assert.equal(standbyOffNext.code, 0, standbyOffNext.stderr);
  assert.equal(state.workerStates.get(workerToken)?.delivery, 'resume');

  // 4) Web revocation during foreground `next` wait -> terminates immediately and wipes local profile & lock
  const liveNextRevoke = spawnLiveNode(t, DIRECT_SCRIPT, ['next'], { env: agyHoldEnv });
  await waitForCondition(() => state.workerStates.get(workerToken)?.delivery === 'waiting', 3_000);
  state.revokedWorkers.add(workerToken);
  const revokeRes = await liveNextRevoke.done;
  assert.notEqual(revokeRes.code, 0);
  assert.match(revokeRes.stderr, /撤销/);
  assert.equal(fs.readdirSync(directDir).filter(f => f.endsWith('.lock')).length, 0);
  assert.equal(fs.readdirSync(directDir).filter(f => /^ds-[0-9a-f]+\.json$/.test(f)).length, 0);

  // 5) Local `disconnect` during foreground `--join` wait -> terminates foreground waiter immediately
  const liveJoinDisc = spawnLiveNode(
    t,
    CONNECT_SCRIPT,
    ['--deck', 'deck_agy_disc', '--join', 'v101_agy_disc_ticket_1234567890abcdef', '--url', origin],
    { env: agyHoldEnv },
  );
  await waitForCondition(
    () =>
      state.sessions.get('conn_2') &&
      state.workerStates.get(state.sessions.get('conn_2').workerToken)?.delivery === 'waiting',
    3_000,
  );
  const discRes = await runNode(DIRECT_SCRIPT, ['disconnect'], { env: agyHoldEnv });
  assert.equal(discRes.code, 0, discRes.stderr);
  const joinAfterDisc = await liveJoinDisc.done;
  assert.equal(joinAfterDisc.code, 0, joinAfterDisc.stderr);
  assert.equal(fs.readdirSync(directDir).filter(f => f.endsWith('.lock')).length, 0);
  assert.equal(readWakeLogs(wakeLogFile).length, 0, '全流程零额外唤醒调用');
});

test('AGY 默认使用项目私有目录，保留显式目录和已有绑定，拒绝符号链接', t => {
  const root = makeTempDir(t, 'suslide-project-');
  const caller = { cli: 'agy', sessionKey: 'first' };
  const env = { HOME: path.join(root, 'home') };
  const direct = resolveSessionDir(caller, env, root);
  assert.equal(direct, path.join(root, '.local/suslide-connect/direct'));
  assert.equal(fs.statSync(direct).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(env.HOME), false);
  const explicit = path.join(root, 'explicit');
  assert.equal(resolveSessionDir(caller, { ...env, SUSLIDE_CONNECT_DIR: explicit }, root), path.join(explicit, 'direct'));
  const legacy = path.join(env.HOME, '.config/suslide-connect/direct');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'session-first.json'), '{}');
  assert.equal(resolveSessionDir(caller, env, root), legacy);
  fs.writeFileSync(path.join(direct, 'session-first.json'), '{}');
  assert.equal(resolveSessionDir(caller, env, root), direct);
  const alias = makeTempDir(t, 'suslide-alias-');
  fs.symlinkSync(root, path.join(alias, '.local'));
  assert.throws(() => resolveSessionDir({ ...caller, sessionKey: 'other' }, env, alias), /符号链接/);
});

test('交付遇到 503 时心跳和轮次继续保留，AGY 本轮心跳进程可在发送连接中断后确认交付', async t => {
  const base = makeTempDir(t, 'suslide-retry-');
  const proc = makeTempDir(t, 'suslide-proc-');
  writeFakeProc(proc, [
    { pid: process.pid, ppid: 9901, name: 'node', startTicks: '8002' },
    { pid: 9901, ppid: 1, name: 'agy', startTicks: '8001' },
  ]);
  const env = { SUSLIDE_CONNECT_DIR: base, SUSLIDE_PROC_ROOT: proc, SUSLIDE_DIRECT_HEARTBEAT_MS: '100', SUSLIDE_DIRECT_WAIT_MS:'900' };
  const { origin, state } = await startFakeSuSlideServer(t);
  state.queuedJobs.push({ taskId:'task_retry', leaseId:'lease_retry', token:'private_turn_token_retry', prompt:'只读封面', budgetMinutes:5 });
  const join = await runNode(CONNECT_SCRIPT, ['--deck','deck_retry','--join','retry_test_ticket_1234567890123456','--url',origin], {env});
  assert.equal(join.code, 0, join.stderr);
  const code = join.stdout.match(/轮次:\s*(r-[0-9a-f]+)/)[1];
  const dir = path.join(base, 'direct');
  const turnFile = path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.turn.json')));
  const turn = JSON.parse(fs.readFileSync(turnFile));
  const args = ['reply', '--turn', code, '封面为城市骑行观察报告'];
  state.failFinish = true;
  const first = await runNode(DIRECT_SCRIPT, args, {env});
  assert.equal(first.code, 1);
  assert.match(first.stderr, /未确认/);
  assert.ok(fs.existsSync(turn.promptFile));
  const beats = () => state.agentLinkCalls.filter(c => c.body.action === 'heartbeat').length;
  const before = beats();
  assert.ok(await waitForCondition(() => beats() > before, 1500));
  state.failFinish = false;
  state.dropFinishes = 3;
  const retry = await runNode(DIRECT_SCRIPT, args, {env});
  assert.equal(retry.code, 0, retry.stderr);
  assert.match(retry.stdout, /已交付网页/);
  assert.equal(state.activeLease, null);
  assert.equal(fs.existsSync(turn.turnDir), false);
  assert.equal(fs.existsSync(turnFile), false);
  const finishes = state.agentLinkCalls.filter(c => c.body.action === 'complete');
  assert.equal(finishes.length, 7);
  assert.ok(finishes.every(c => c.body.leaseId === 'lease_retry' && c.body.summary === args[3]));
});

test('直连子进程被回收后先续租再读写，临时故障只重试心跳，停止后不执行操作', async t => {
  const dir = makeTempDir(t, 'suslide-lost-keeper-');
  const proc = makeTempDir(t, 'suslide-test-proc-');
  const env = {
    SUSLIDE_CONNECT_DIR: dir, SUSLIDE_PROC_ROOT: proc, AGY_SESSION_ID: 'simulated-terminate',
    SUSLIDE_DIRECT_HEARTBEAT_MS: '15000', SUSLIDE_DIRECT_WAIT_MS: '1200',
  };
  const { origin, state } = await startFakeSuSlideServer(t);
  const deadlineAt = new Date(Date.now() + 90000).toISOString();
  state.queuedJobs.push({ taskId:'lost_keeper', leaseId:'test_lease', token:'task_only_token', prompt:'查找标题', budgetMinutes:5, deadlineAt });
  const job = await runNode(CONNECT_SCRIPT, ['--deck','deck_recover','--join','test_keeper_ticket_12345678','--url',origin], {env});
  assert.equal(job.code, 0, job.stderr);
  const direct = path.join(dir, 'direct');
  const file = path.join(direct, fs.readdirSync(direct).find(name => name.endsWith('.turn.json')));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const turn = read();
  assert.equal(turn.deadlineAt, deadlineAt);
  const request = ['tool', '--turn', turn.turnCode, 'presentation_inspect', '{"deckId":"deck_recover"}'];
  process.kill(turn.keeperPid, 'SIGKILL');
  await wait(200);
  state.failHeartbeats = 1;
  const first = await runNode(DIRECT_SCRIPT, request, {env});
  assert.equal(first.code, 0, first.stderr);
  assert.equal(state.agentLinkCalls.filter(x => x.body.action === 'heartbeat').length, 2);
  assert.equal(state.mcpCalls.length, 1);
  assert.notEqual(read().keeperPid, turn.keeperPid);
  state.activeLease.stopRequested = true;
  const late = await runNode(DIRECT_SCRIPT, request, {env});
  assert.equal(late.code, 1);
  assert.match(late.stderr, /停止/);
  assert.equal(state.mcpCalls.length, 1);
  assert.equal(fs.existsSync(file), false);
});
