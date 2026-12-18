#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { endpoint } from './agent-link.mjs';

const STANDBY_SELF_PATH = fileURLToPath(import.meta.url);
const PROFILE_RE = /^[a-zA-Z0-9_-]{1,90}$/;
const WATCHER_ID_RE = /^sw-[0-9a-f]{8,24}$/;
const CODEX_THREAD_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;
const OPENCODE_SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;

export const FIXED_WAKE_MESSAGE =
  'SuSlide 有待处理任务。请在当前项目运行 node scripts/direct-session.mjs next 收取并按原授权完成。';

const DEFAULT_SHORT_POLL_WAIT_MS = 3_000;
const DEFAULT_LEGACY_WAIT_MS = 40_000;
const MAX_DIRECT_WAIT_SEC = 55;
const DEFAULT_STANDBY_INTERVAL_MS = 1_200;
const MAX_STANDBY_BACKOFF_MS = 15_000;
const DEFAULT_NOTIFY_ACK_TIMEOUT_MS = 30_000;
const DEFAULT_WAKE_CMD_TIMEOUT_MS = 10_000;
const DEFAULT_SLEEP_GAP_MS = 45_000;
const DEFAULT_MAX_IDLE_MS = 2 * 60 * 60_000;
const DEFAULT_MAX_OFFLINE_MS = 10 * 60_000;
const MAX_WAKE_JSON_BYTES = 64 * 1024;

export function buildOpenCodeMessageId(workerId, taskId) {
  return `msg_${sha256(`${String(workerId ?? '')}${String(taskId ?? '')}`).slice(0, 24)}`;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function stripInlineControl(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
}

function atomicWriteJson(file, value, mode = 0o600) {
  const tmp = `${file}.${randomBytes(10).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx', mode });
  try {
    fs.chmodSync(tmp, mode);
  } catch {}
  fs.renameSync(tmp, file);
}

function readJsonOrNull(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function safeUnlink(file) {
  try {
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch {}
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function resolveDirectDirFromEnv(env = process.env) {
  let base;
  if (env.SUSLIDE_CONNECT_DIR) {
    base = env.SUSLIDE_CONNECT_DIR;
  } else {
    const root = path.join(os.homedir(), '.config');
    const current = path.join(root, 'suslide-connect');
    const legacy = path.join(root, 'mappt-connect');
    base = !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
  }
  const direct = path.join(base, 'direct');
  fs.mkdirSync(direct, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(direct, 0o700);
  } catch {}
  return direct;
}

export function isStandbyEnabled(env = process.env) {
  const raw = String(env.SUSLIDE_STANDBY ?? '').trim().toLowerCase();
  if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'no') return false;
  return true;
}

export function resolveInitialPollWaitMs(waitSecRaw, env = process.env, standbyEnabled = isStandbyEnabled(env)) {
  if (waitSecRaw !== undefined) {
    const sec = Number(waitSecRaw);
    if (!Number.isInteger(sec) || sec < 1 || sec > MAX_DIRECT_WAIT_SEC) {
      throw new Error(`聊天会话直连单次等待时间应为 1 至 ${MAX_DIRECT_WAIT_SEC} 秒，避免超过 CLI 工具超时`);
    }
    return sec * 1000;
  }
  if (env.SUSLIDE_DIRECT_WAIT_MS !== undefined) {
    const ms = Number(env.SUSLIDE_DIRECT_WAIT_MS);
    if (Number.isFinite(ms) && ms >= 50 && ms <= MAX_DIRECT_WAIT_SEC * 1000) {
      return Math.round(ms);
    }
  }
  return standbyEnabled ? DEFAULT_SHORT_POLL_WAIT_MS : DEFAULT_LEGACY_WAIT_MS;
}

function resolvePositiveMs(raw, fallback, min, max) {
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= min && n <= max) return Math.round(n);
  }
  return fallback;
}

export function standbyFilePath(directDir, profileId) {
  return path.join(directDir, `${profileId}.standby.json`);
}

export function stopStandbyWatcher(directDir, profileId) {
  if (!directDir || !PROFILE_RE.test(String(profileId ?? ''))) return;
  const file = standbyFilePath(directDir, profileId);
  const existing = readJsonOrNull(file);
  // Unlink before signaling so the watcher sees intentional superseding and exits quietly without disconnecting.
  safeUnlink(file);
  if (existing?.pid && Number.isInteger(existing.pid) && existing.pid > 1 && existing.pid !== process.pid) {
    try {
      process.kill(existing.pid, 'SIGTERM');
    } catch {}
  }
}

/**
 * Resolve exact, non-guessing CLI wakeup command from the current session's environment.
 * Verifies cryptographic match with `cfg.sessionFingerprint` so cross-session / cross-profile
 * notifications are impossible. Never uses `--last` or `resume`, and never embeds user/task strings.
 */
export function resolveWakeCommand(cfg, env = process.env, context = {}) {
  if (!cfg || typeof cfg.sessionFingerprint !== 'string') return null;

  if (cfg.cli === 'codex') {
    const threadId = typeof env.CODEX_THREAD_ID === 'string' ? env.CODEX_THREAD_ID.trim() : '';
    if (!threadId || !CODEX_THREAD_RE.test(threadId)) return null;
    const lowered = threadId.toLowerCase();
    if (lowered === 'last' || lowered === 'resume') return null;
    const expectedFp = sha256(`suslide-direct-session-v1:codex:env:${threadId}`);
    if (!safeEqualHex(expectedFp, cfg.sessionFingerprint)) return null;
    const bin = String(env.SUSLIDE_CODEX_BIN || 'codex').trim();
    if (!bin) return null;
    return {
      cli: 'codex',
      bin,
      args: ['queue', '--thread', threadId, '--message', FIXED_WAKE_MESSAGE],
    };
  }

  if (cfg.cli === 'opencode') {
    const sessionId = typeof env.OPENCODE_SESSION_ID === 'string' ? env.OPENCODE_SESSION_ID.trim() : '';
    if (!sessionId || !OPENCODE_SESSION_RE.test(sessionId)) return null;
    const lowered = sessionId.toLowerCase();
    if (lowered === 'last' || lowered === 'resume') return null;
    if (encodeURIComponent(sessionId) !== sessionId) return null;
    const expectedFp = sha256(`suslide-direct-session-v1:opencode:env:${sessionId}`);
    if (!safeEqualHex(expectedFp, cfg.sessionFingerprint)) return null;
    const bin = String(env.SUSLIDE_OPENCODE_BIN || 'opencode').trim();
    if (!bin) return null;
    const workerId = String(context.workerId || cfg.agentId || cfg.profileId || '');
    const taskId = String(context.taskId || '');
    const messageId = buildOpenCodeMessageId(workerId, taskId);
    const payload = JSON.stringify({
      id: messageId,
      text: FIXED_WAKE_MESSAGE,
      delivery: 'queue',
      resume: true,
    });
    return {
      cli: 'opencode',
      bin,
      sessionId,
      messageId,
      getArgs: ['api', 'session.get', '--param', `sessionID=${sessionId}`],
      syntheticArgs: ['api', 'session.synthetic', '--param', `sessionID=${sessionId}`, '--data', payload],
    };
  }

  // AGY or any environment without a verified native wakeup session ID transitions to explicit 'resume' when a task arrives.
  return null;
}

function buildWatcherChildEnv(cfg, env) {
  const allowedKeys = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TEMP',
    'SystemRoot',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR',
    'XDG_CACHE_HOME',
    'CODEX_HOME',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_SERVER_PORT',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
    'SUSLIDE_CONNECT_DIR',
    'SUSLIDE_CODEX_BIN',
    'SUSLIDE_OPENCODE_BIN',
    'SUSLIDE_STANDBY',
    'SUSLIDE_STANDBY_INTERVAL_MS',
    'SUSLIDE_STANDBY_ACK_TIMEOUT_MS',
    'SUSLIDE_STANDBY_WAKE_TIMEOUT_MS',
    'SUSLIDE_STANDBY_SLEEP_GAP_MS',
    'SUSLIDE_STANDBY_MAX_IDLE_MS',
    'SUSLIDE_STANDBY_MAX_OFFLINE_MS',
  ];
  const childEnv = {};
  for (const key of allowedKeys) {
    if (env[key] !== undefined) childEnv[key] = env[key];
  }
  // Pass session wakeup ID only in memory to the detached child for this exact session; never write it to disk.
  if (cfg.cli === 'codex' && typeof env.CODEX_THREAD_ID === 'string' && env.CODEX_THREAD_ID.trim()) {
    childEnv.CODEX_THREAD_ID = env.CODEX_THREAD_ID.trim();
  } else if (cfg.cli === 'opencode' && typeof env.OPENCODE_SESSION_ID === 'string' && env.OPENCODE_SESSION_ID.trim()) {
    childEnv.OPENCODE_SESSION_ID = env.OPENCODE_SESSION_ID.trim();
  }
  return childEnv;
}

export function startStandbyWatcher({ directDir, cfg, env = process.env, cwd = process.cwd() }) {
  if (!isStandbyEnabled(env)) return null;
  if (!directDir || !cfg?.profileId || !PROFILE_RE.test(cfg.profileId) || !cfg?.token || !cfg?.instanceId) {
    return null;
  }
  const turnFile = path.join(directDir, `${cfg.profileId}.turn.json`);
  const existingTurn = readJsonOrNull(turnFile);
  if (existingTurn && !existingTurn.ended) return null;

  stopStandbyWatcher(directDir, cfg.profileId);

  const watcherId = `sw-${randomBytes(6).toString('hex')}`;
  const file = standbyFilePath(directDir, cfg.profileId);
  const now = Date.now();
  const safeCwd = (() => {
    try {
      return cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory() ? cwd : os.tmpdir();
    } catch {
      return os.tmpdir();
    }
  })();

  const initialRecord = {
    watcherId,
    pid: 0,
    profileId: cfg.profileId,
    instanceId: cfg.instanceId,
    cli: cfg.cli,
    delivery: 'waiting',
    notifiedTaskId: null,
    notifiedAt: 0,
    startedAt: now,
    updatedAt: now,
  };
  atomicWriteJson(file, initialRecord, 0o600);

  const child = spawn(process.execPath, [STANDBY_SELF_PATH, '__watch', cfg.profileId, watcherId], {
    cwd: safeCwd,
    detached: true,
    stdio: 'ignore',
    shell: false,
    env: buildWatcherChildEnv(cfg, env),
  });
  child.unref();

  if (child.pid) {
    const cur = readJsonOrNull(file);
    if (cur?.watcherId === watcherId) {
      atomicWriteJson(file, { ...cur, pid: child.pid, updatedAt: Date.now() }, 0o600);
    }
  }

  return { watcherId, pid: child.pid };
}

async function postAgentLink(cfg, body, timeoutMs = 8_000) {
  const validOrigin = endpoint(cfg.url);
  const res = await fetch(`${validOrigin}/api/agent-link`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.token}`,
    },
    body: JSON.stringify({
      deckId: cfg.deckId,
      instanceId: cfg.instanceId,
      ...body,
    }),
    signal: AbortSignal.timeout(Math.max(300, timeoutMs)),
  });
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const msg = stripInlineControl(json?.message || `HTTP ${res.status}`);
    throw Object.assign(new Error(msg), { status: res.status, code: json?.code });
  }
  return json ?? {};
}

function buildWakeExecEnv(env) {
  const out = {};
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TEMP',
    'SystemRoot',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR',
    'XDG_CACHE_HOME',
    'CODEX_HOME',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_SERVER_PORT',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
  ]) {
    if (env[key] !== undefined) out[key] = env[key];
  }
  return out;
}

function resolveWakeRunCwd() {
  try {
    const c = process.cwd();
    return fs.existsSync(c) ? c : os.tmpdir();
  } catch {
    return os.tmpdir();
  }
}

function runSilentCommand(bin, args, runCwd, execEnv, timeoutMs, setActiveChild) {
  return new Promise(resolve => {
    let settled = false;
    let killer = null;
    const finish = ok => {
      if (settled) return;
      settled = true;
      if (killer) clearTimeout(killer);
      setActiveChild(null);
      resolve(ok);
    };

    let child;
    try {
      child = spawn(bin, args, {
        cwd: runCwd,
        env: execEnv,
        stdio: ['ignore', 'ignore', 'ignore'],
        shell: false,
      });
    } catch {
      finish(false);
      return;
    }

    setActiveChild(child);
    killer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 500).unref?.();
      finish(false);
    }, Math.max(100, timeoutMs));

    child.once('error', () => finish(false));
    child.once('close', (code, sig) => finish(code === 0 && !sig));
  });
}

/**
 * Execute a CLI subcommand and parse bounded JSON from stdout without ever logging or echoing
 * stdout, stderr, session IDs, or response fields. Kills child immediately if output exceeds limit.
 */
function runBoundedJsonCommand(bin, args, runCwd, execEnv, timeoutMs, setActiveChild) {
  return new Promise(resolve => {
    let settled = false;
    let overflow = false;
    let totalBytes = 0;
    let killer = null;
    const chunks = [];

    const finish = parsed => {
      if (settled) return;
      settled = true;
      if (killer) clearTimeout(killer);
      chunks.length = 0;
      setActiveChild(null);
      resolve(parsed);
    };

    let child;
    try {
      child = spawn(bin, args, {
        cwd: runCwd,
        env: execEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: false,
      });
    } catch {
      finish(null);
      return;
    }

    setActiveChild(child);
    killer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 500).unref?.();
      finish(null);
    }, Math.max(100, timeoutMs));

    child.stdout.on('data', chunk => {
      if (overflow || settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > MAX_WAKE_JSON_BYTES) {
        overflow = true;
        chunks.length = 0;
        try {
          child.kill('SIGTERM');
        } catch {}
        finish(null);
        return;
      }
      chunks.push(buf);
    });

    child.once('error', () => finish(null));
    child.once('close', (code, sig) => {
      if (settled || overflow || code !== 0 || sig) {
        finish(null);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          finish(null);
          return;
        }
        const parsed = JSON.parse(raw);
        finish(parsed && typeof parsed === 'object' ? parsed : null);
      } catch {
        finish(null);
      }
    });
  });
}

async function executeWakeCommand(wakeCmd, env, timeoutMs, setActiveChild, isCancelled = () => false) {
  const runCwd = resolveWakeRunCwd();
  const execEnv = buildWakeExecEnv(env);

  if (wakeCmd.cli === 'codex') {
    return runSilentCommand(wakeCmd.bin, wakeCmd.args, runCwd, execEnv, timeoutMs, setActiveChild);
  }

  if (wakeCmd.cli === 'opencode') {
    const started = Date.now();
    const getJson = await runBoundedJsonCommand(
      wakeCmd.bin,
      wakeCmd.getArgs,
      runCwd,
      execEnv,
      timeoutMs,
      setActiveChild,
    );
    if (isCancelled()) return false;
    if (!getJson || typeof getJson.data?.id !== 'string' || getJson.data.id !== wakeCmd.sessionId) {
      return false;
    }

    const remainingMs = timeoutMs - (Date.now() - started);
    if (remainingMs <= 80) return false;

    const synJson = await runBoundedJsonCommand(
      wakeCmd.bin,
      wakeCmd.syntheticArgs,
      runCwd,
      execEnv,
      remainingMs,
      setActiveChild,
    );
    if (isCancelled()) return false;
    return Boolean(
      synJson &&
        typeof synJson.data?.sessionID === 'string' &&
        synJson.data.sessionID === wakeCmd.sessionId &&
        synJson.data?.type === 'synthetic',
    );
  }

  return false;
}

export async function runStandbyWatcher(profileId, watcherId, env = process.env) {
  if (!PROFILE_RE.test(String(profileId ?? '')) || !WATCHER_ID_RE.test(String(watcherId ?? ''))) {
    return;
  }

  const directDir = resolveDirectDirFromEnv(env);
  const configFile = path.join(directDir, `${profileId}.json`);
  const pendingFile = path.join(directDir, `${profileId}.pending.json`);
  const turnFile = path.join(directDir, `${profileId}.turn.json`);
  const lockFile = path.join(directDir, `${profileId}.lock`);
  const stFile = standbyFilePath(directDir, profileId);

  const intervalMs = resolvePositiveMs(env.SUSLIDE_STANDBY_INTERVAL_MS, DEFAULT_STANDBY_INTERVAL_MS, 50, 30_000);
  const notifyAckTimeoutMs = resolvePositiveMs(
    env.SUSLIDE_STANDBY_ACK_TIMEOUT_MS,
    DEFAULT_NOTIFY_ACK_TIMEOUT_MS,
    150,
    300_000,
  );
  const wakeCmdTimeoutMs = resolvePositiveMs(
    env.SUSLIDE_STANDBY_WAKE_TIMEOUT_MS,
    DEFAULT_WAKE_CMD_TIMEOUT_MS,
    150,
    60_000,
  );
  const sleepGapMs = resolvePositiveMs(env.SUSLIDE_STANDBY_SLEEP_GAP_MS, DEFAULT_SLEEP_GAP_MS, 300, 600_000);
  const maxIdleMs = resolvePositiveMs(env.SUSLIDE_STANDBY_MAX_IDLE_MS, DEFAULT_MAX_IDLE_MS, 500, 24 * 60 * 60_000);
  const maxOfflineMs = resolvePositiveMs(
    env.SUSLIDE_STANDBY_MAX_OFFLINE_MS,
    DEFAULT_MAX_OFFLINE_MS,
    300,
    60 * 60_000,
  );

  const initialCfg = readJsonOrNull(configFile);
  if (!initialCfg?.token || !initialCfg?.instanceId) {
    const st = readJsonOrNull(stFile);
    if (st?.watcherId === watcherId) safeUnlink(stFile);
    return;
  }
  const boundInstanceId = initialCfg.instanceId;
  const startedAt = Date.now();

  let activeWakeChild = null;
  let signalReceived = false;

  const killActiveWakeChild = () => {
    if (!activeWakeChild) return;
    try {
      activeWakeChild.kill('SIGTERM');
    } catch {}
    activeWakeChild = null;
  };

  const ownsStandbyRecord = () => {
    const st = readJsonOrNull(stFile);
    return Boolean(st && st.watcherId === watcherId);
  };

  const removeOwnStandbyRecord = () => {
    if (ownsStandbyRecord()) safeUnlink(stFile);
  };

  const updateOwnStandbyRecord = patch => {
    const st = readJsonOrNull(stFile);
    if (!st || st.watcherId !== watcherId) return false;
    atomicWriteJson(stFile, { ...st, ...patch, pid: process.pid, updatedAt: Date.now() }, 0o600);
    return true;
  };

  const isSupersededOrBusy = () => {
    if (signalReceived) return true;
    if (!ownsStandbyRecord()) return true;
    const cfg = readJsonOrNull(configFile);
    if (!cfg || cfg.instanceId !== boundInstanceId || !cfg.token) return true;
    const turn = readJsonOrNull(turnFile);
    if (turn && !turn.ended) return true;
    const lock = readJsonOrNull(lockFile);
    if (lock && isPidAlive(lock.pid) && Date.now() - Number(lock.at || 0) < 120_000) return true;
    return false;
  };

  const wipeRevokedLocalProfile = cfg => {
    removeOwnStandbyRecord();
    safeUnlink(pendingFile);
    safeUnlink(configFile);
    if (typeof cfg?.sessionFingerprint === 'string' && cfg.sessionFingerprint.length >= 32) {
      const ptrFile = path.join(directDir, `session-${cfg.sessionFingerprint.slice(0, 32)}.json`);
      const ptr = readJsonOrNull(ptrFile);
      if (ptr?.profileId === profileId) safeUnlink(ptrFile);
    }
  };

  const transitionToResumeAndExit = async cfg => {
    updateOwnStandbyRecord({ delivery: 'resume' });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await postAgentLink(cfg, { action: 'standby', delivery: 'resume' }, 5_000);
        break;
      } catch (err) {
        if (err?.status && err.status < 500) break;
        if (attempt === 0 && !signalReceived) await wait(300);
      }
    }
    removeOwnStandbyRecord();
  };

  const onSignal = () => {
    signalReceived = true;
    killActiveWakeChild();
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  let delivery = 'waiting';
  let notifiedTaskId = null;
  let notifiedAt = 0;
  const notifiedTaskIds = new Set();
  let backoffMs = intervalMs;
  let offlineSince = 0;

  try {
    updateOwnStandbyRecord({ pid: process.pid, delivery: 'waiting' });

    while (!signalReceived) {
      if (isSupersededOrBusy()) {
        removeOwnStandbyRecord();
        return;
      }

      const cfg = readJsonOrNull(configFile);
      if (!cfg || cfg.instanceId !== boundInstanceId) {
        removeOwnStandbyRecord();
        return;
      }

      const now = Date.now();
      if (now - startedAt >= maxIdleMs) {
        await transitionToResumeAndExit(cfg);
        return;
      }

      if (delivery === 'notified' && notifiedAt > 0 && now - notifiedAt >= notifyAckTimeoutMs) {
        await transitionToResumeAndExit(cfg);
        return;
      }

      let res;
      try {
        res = await postAgentLink(
          cfg,
          { action: 'standby', delivery },
          Math.min(8_000, Math.max(1_000, intervalMs * 3)),
        );
        backoffMs = intervalMs;
        offlineSince = 0;
      } catch (err) {
        if (signalReceived || isSupersededOrBusy()) {
          removeOwnStandbyRecord();
          return;
        }
        const status = err?.status;
        const code = err?.code;
        // Revoked / unauthorized / deleted deck or worker -> immediately wipe local worker state and exit
        if (status === 401 || status === 403 || (status === 404 && (code === 'WORKER_NOT_FOUND' || code === 'DECK_NOT_FOUND'))) {
          wipeRevokedLocalProfile(cfg);
          return;
        }
        // Another instance holds this worker OR server does not implement v0.10 standby (400/404/422) -> exit quietly
        if (status === 409 || status === 400 || status === 404 || status === 422) {
          removeOwnStandbyRecord();
          return;
        }
        // Transient network / 5xx failure -> exponential backoff
        if (!offlineSince) offlineSince = Date.now();
        if (Date.now() - offlineSince >= maxOfflineMs) {
          removeOwnStandbyRecord();
          return;
        }
        const sleepStart = Date.now();
        await wait(backoffMs);
        if (Date.now() - sleepStart > backoffMs + sleepGapMs) {
          await transitionToResumeAndExit(cfg);
          return;
        }
        backoffMs = Math.min(backoffMs * 2, MAX_STANDBY_BACKOFF_MS);
        continue;
      }

      if (isSupersededOrBusy()) {
        removeOwnStandbyRecord();
        return;
      }

      const waitingTaskId =
        typeof res?.waitingTaskId === 'string' && res.waitingTaskId.trim() ? res.waitingTaskId.trim() : null;

      if (!waitingTaskId) {
        if (delivery === 'notified') {
          delivery = 'waiting';
          notifiedTaskId = null;
          notifiedAt = 0;
          updateOwnStandbyRecord({ delivery: 'waiting', notifiedTaskId: null, notifiedAt: 0 });
        }
      } else if (delivery === 'notified' && notifiedTaskId === waitingTaskId) {
        if (Date.now() - notifiedAt >= notifyAckTimeoutMs) {
          await transitionToResumeAndExit(cfg);
          return;
        }
      } else if (notifiedTaskIds.has(waitingTaskId)) {
        // Never send duplicate wakeup notifications for the same waiting task
        await transitionToResumeAndExit(cfg);
        return;
      } else {
        const resolvedWorkerId =
          typeof res?.workerId === 'string' && res.workerId.trim()
            ? res.workerId.trim()
            : String(cfg.agentId || cfg.profileId);
        const wakeCmd = resolveWakeCommand(cfg, env, {
          workerId: resolvedWorkerId,
          taskId: waitingTaskId,
        });
        if (!wakeCmd) {
          await transitionToResumeAndExit(cfg);
          return;
        }

        notifiedTaskIds.add(waitingTaskId);
        const ok = await executeWakeCommand(
          wakeCmd,
          env,
          wakeCmdTimeoutMs,
          child => {
            activeWakeChild = child;
          },
          isSupersededOrBusy,
        );

        if (isSupersededOrBusy()) {
          removeOwnStandbyRecord();
          return;
        }

        if (!ok) {
          await transitionToResumeAndExit(cfg);
          return;
        }

        delivery = 'notified';
        notifiedTaskId = waitingTaskId;
        notifiedAt = Date.now();
        updateOwnStandbyRecord({
          delivery: 'notified',
          notifiedTaskId,
          notifiedAt,
        });

        // Immediately report 'notified' so the web UI updates without waiting another tick
        await postAgentLink(cfg, { action: 'standby', delivery: 'notified' }, 5_000).catch(() => {});
      }

      const tickBeforeWait = Date.now();
      await wait(intervalMs);
      const sleptMs = Date.now() - tickBeforeWait;
      if (sleptMs > intervalMs + sleepGapMs) {
        // Host suspended/hibernated across tick -> expire into explicit 'resume' instead of stale auto-wake
        const latestCfg = readJsonOrNull(configFile);
        if (latestCfg && latestCfg.instanceId === boundInstanceId && ownsStandbyRecord()) {
          await transitionToResumeAndExit(latestCfg);
        } else {
          removeOwnStandbyRecord();
        }
        return;
      }
    }

    // Direct external SIGINT/SIGTERM while watcher still owned standbyFile (not superseded by next/disconnect)
    if (ownsStandbyRecord()) {
      const latestCfg = readJsonOrNull(configFile);
      removeOwnStandbyRecord();
      if (latestCfg && latestCfg.instanceId === boundInstanceId) {
        await postAgentLink(latestCfg, { action: 'disconnect' }, 2_500).catch(() => {});
      }
    }
  } finally {
    killActiveWakeChild();
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === STANDBY_SELF_PATH) {
  if (process.argv[2] === '__watch') {
    runStandbyWatcher(process.argv[3] ?? '', process.argv[4] ?? '').catch(() => {
      process.exitCode = 1;
    });
  }
}
