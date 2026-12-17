import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, '.local/dev.pid');
if (!fs.existsSync(file)) { console.log('没有由 start:local 记录的后台服务。'); process.exit(0); }
const pid = Number(fs.readFileSync(file, 'utf8'));
try {
  const command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
  if (!command.includes('scripts/dev.mjs') || cwd !== root) throw new Error('PID 不属于当前 SuSlide 工程，未发送停止信号');
  process.kill(-pid, 'SIGTERM');
  fs.rmSync(file);
  console.log('SuSlide 网页和 API 已收到停止请求，数据库与文档保留。');
} catch (error) {
  if (error.code === 'ENOENT' || error.code === 'ESRCH') { fs.rmSync(file); console.log('后台服务已经停止。'); }
  else throw error;
}
