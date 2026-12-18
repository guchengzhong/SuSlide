import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { stopManaged } from './local-postgres.mjs';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
const file = '.local/dev.pid';
if (!fs.existsSync('.local')) process.exit(0);
if (!process.argv.includes('--locked')) {
  const result = spawnSync('flock', ['--close', '.local/start.lock', process.execPath, import.meta.filename, '--locked'], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}

function supervisor(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('无效的后台服务记录。');
  try {
    const args = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
    if (!args[0]) return false;
    if (!args.includes('scripts/dev.mjs') || fs.readlinkSync('/proc/' + pid + '/cwd') !== root) {
      throw new Error('PID 不属于当前 SuSlide 工程，未发送停止信号。');
    }
    return true;
  } catch (error) {
    if (['ENOENT', 'ESRCH'].includes(error.code)) return false;
    throw error;
  }
}

try {
  if (fs.existsSync(file)) {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    if (supervisor(pid)) {
      process.kill(-pid, 'SIGTERM');
      for (let i = 0; i < 100 && supervisor(pid); i++) await wait(100);
      if (supervisor(pid)) throw new Error('服务仍在退出，请稍后重试。');
    }
    fs.rmSync(file, { force: true });
    console.log('SuSlide 网页和 API 已停止。');
  }
  stopManaged();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
