import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
fs.mkdirSync('.local', { recursive: true });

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

function launch() {
  for (const script of ['setup', 'db:start']) {
    const result = spawnSync('npm', ['run', script], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status ?? 1);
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
if (!supervisor && !process.argv.includes('--locked')) {
  const result = spawnSync('flock', ['--close', '.local/start.lock', process.execPath, import.meta.filename, '--locked'], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}

let previousExit;
let announced = false;
for (;;) {
  const status = await services();
  if (status.includes('occupied') || (!supervisor && status.includes('unresponsive'))) {
    console.error('本地端口已响应，但未返回 SuSlide 健康信息或编辑器，请检查 3001 和 5173 端口。');
    process.exit(1);
  }
  if (status.every(value => value === 'ready')) {
    console.log('SuSlide 已就绪：http://localhost:5173');
    console.log('MCP endpoint: http://127.0.0.1:3001/mcp');
    break;
  }
  if (supervisor) {
    const exited = exitedApi(supervisor);
    if (!projectProcess(supervisor, 'scripts/dev.mjs') || (exited && exited === previousExit)) {
      console.error('后台进程已退出，请检查 .local/dev.log 中的启动错误。');
      process.exit(1);
    }
    previousExit = exited;
  } else {
    if (status.includes('ready')) {
      console.error('检测到部分服务已在前台运行，请先停止原有 dev:api/dev:web 进程，再执行 start:local。');
      process.exit(1);
    }
    supervisor = launch();
  }
  if (!announced) {
    console.log('正在等待 SuSlide API 和编辑器就绪，可在 .local/dev.log 查看启动进度。');
    announced = true;
  }
  await delay(500);
}
