import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { ensureDependencies, openEditor } from './bootstrap.mjs';
import { startManaged, stopManaged, checkDatabase } from './local-postgres.mjs';

const quick = process.argv.includes('--quick');
const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
if (process.platform !== 'linux') {
  console.error('请在 Linux 或 Windows 的 WSL2 中运行 npm start。');
  process.exit(1);
}
fs.mkdirSync('.local', { recursive: true, mode: 0o700 });
if (!fs.lstatSync('.local').isDirectory()) {
  console.error('请使用项目内的 .local 目录，不支持指向其他位置的符号链接。');
  process.exit(1);
}

function projectProcess(pid, entry) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    return fs.readlinkSync('/proc/' + pid + '/cwd') === root &&
      fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').includes(entry);
  } catch { return false; }
}

function optionalFile(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; return ''; }
}

function recordedSupervisor() {
  const pid = Number(optionalFile('.local/dev.pid'));
  if (projectProcess(pid, 'scripts/dev.mjs')) return pid;
}

function children(pid) {
  return optionalFile('/proc/' + pid + '/task/' + pid + '/children').trim().split(/\s+/).map(Number).filter(Boolean);
}

function exitedApi(supervisor) {
  const [owner, api] = optionalFile('.local/dev-api.pid').trim().split(' ').map(Number);
  if (owner === supervisor && api) return projectProcess(api, 'apps/api/src/index.ts') ? undefined : api;
  // A server started by the previous launcher records only the supervisor PID.
  if (!projectProcess(supervisor, '--background')) {
    const watcher = children(supervisor).find(pid => projectProcess(pid, '--watch'));
    if (watcher && !children(watcher).length) return watcher;
  }
}

async function probe(url, isSuSlide) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' });
    if (response.ok && isSuSlide(await response.text())) return 'ready';
  } catch (error) {
    if (!response) return error.cause?.code === 'ECONNREFUSED' ? 'down' : 'unresponsive';
  }
  return 'occupied';
}

async function services() {
  return Promise.all([
    probe('http://127.0.0.1:3001/health', text => {
      const health = JSON.parse(text);
      return health.ok === true && health.service === 'suslide';
    }),
    probe('http://127.0.0.1:5173', text => /<title>SuSlide\b/i.test(text)),
  ]);
}

function setup(mode, url) {
  const appOnly = quick || mode === 'embedded' || mode === 'external';
  const result = spawnSync(process.execPath, ['scripts/setup.mjs', ...(appOnly ? ['--app-only'] : [])], {
    stdio: 'inherit',
    env: { ...process.env, SUSLIDE_DB_MODE: mode || '', ...(url ? { DATABASE_URL: url } : {}) },
  });
  if (result.status !== 0) throw new Error('本地配置初始化失败。');
}

let startedDatabase = false;
async function launch() {
  if (quick) ensureDependencies(root);
  const existing = fs.existsSync('.env');
  const config = parseEnv(optionalFile('.env'));
  const url = process.env.DATABASE_URL || config.DATABASE_URL;
  const mode = config.SUSLIDE_DB_MODE;
  if (mode && !['embedded', 'external'].includes(mode)) throw new Error('无法识别 SUSLIDE_DB_MODE。');
  if (mode === 'embedded' && (!config.DATABASE_URL || url !== config.DATABASE_URL)) {
    throw new Error('内置数据库与环境中的连接地址不一致，请检查 .env 及 DATABASE_URL。');
  }
  if (mode === 'embedded' || (quick && !url && !existing)) {
    if (existing) setup('embedded', url);
    startedDatabase = await startManaged(url, value => setup('embedded', value));
  } else if (quick || mode === 'external') {
    if (!url) throw new Error('已有配置缺少 DATABASE_URL，请检查 .env，未创建新库。');
    await checkDatabase(url);
    setup('external', url);
  } else {
    setup();
    const result = spawnSync('npm', ['run', 'db:start'], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Podman 数据库启动失败。');
  }
  const log = fs.openSync('.local/dev.log', 'a');
  const child = spawn(process.execPath, ['scripts/dev.mjs', '--background'], { cwd: root, detached: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  child.unref();
  fs.writeFileSync('.local/dev.pid', String(child.pid));
  return child.pid;
}

let supervisor = recordedSupervisor();
// Linux closes the lock when the foreground launcher exits, including on Ctrl+C.
// The detached development server must not inherit this lock.
if (!process.argv.includes('--locked')) {
  const result = spawnSync('flock', ['--close', '.local/start.lock', process.execPath, import.meta.filename, ...process.argv.slice(2), '--locked'], { stdio: 'inherit' });
  if (result.error) console.error('无法执行 flock，请安装 util-linux 并重试。');
  process.exit(result.status ?? 1);
}

let startedSupervisor;
async function waitForServices() {
  let previousExit;
  let deadline = Date.now() + 60_000;
  let announced = false;
  for (;;) {
    const status = await services();
    if (status.includes('occupied') || (!supervisor && status.includes('unresponsive'))) {
      throw new Error('请检查 3001 和 5173 端口是否已被其他程序占用。');
    }
    if (status.every(value => value === 'ready')) {
      if (!supervisor) throw new Error('已有 SuSlide 占用 5173 和 3001，请确认启动目录或先停止前台服务。');
      console.log('SuSlide 已就绪：http://localhost:5173');
      console.log('MCP endpoint: http://127.0.0.1:3001/mcp');
      if (quick && startedSupervisor) openEditor('http://localhost:5173');
      break;
    }
    if (supervisor) {
      if (Date.now() > deadline) throw new Error('服务未能就绪，请检查 .local/dev.log。');
      const exited = exitedApi(supervisor);
      if (!projectProcess(supervisor, 'scripts/dev.mjs') || (exited && exited === previousExit)) {
        throw new Error('后台进程已退出，请检查 .local/dev.log 中的启动错误。');
      }
      previousExit = exited;
    } else {
      if (status.includes('ready')) {
        throw new Error('检测到部分服务已在运行，请先停止原有服务。');
      }
      supervisor = startedSupervisor = await launch();
      deadline = Date.now() + 60_000;
    }
    if (!announced) {
      console.log('正在等待 SuSlide API 和编辑器就绪，可在 .local/dev.log 查看启动进度。');
      announced = true;
    }
    await delay(500);
  }
}
try {
  await waitForServices();
} catch (error) {
  if (startedSupervisor && projectProcess(startedSupervisor, 'scripts/dev.mjs')) {
    try { process.kill(-startedSupervisor, 'SIGTERM'); } catch {}
  }
  if (startedDatabase) {
    try { stopManaged(); } catch (err) { console.error(err.message); }
  }
  console.error(error.message);
  process.exitCode = 1;
}
