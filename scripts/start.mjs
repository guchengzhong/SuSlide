import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
for (const script of ['setup', 'db:start']) {
  const result = spawnSync('npm', ['run', script], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
async function healthy(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok; }
  catch { return false; }
}
const apiReady = await healthy('http://127.0.0.1:3001/health');
const webReady = await healthy('http://127.0.0.1:5173');
if (apiReady && webReady) {
  console.log('Mappt 已在运行：http://localhost:5173');
  process.exit(0);
}
if (apiReady || webReady) {
  console.error('检测到部分服务已在前台运行，请先停止原有 dev:api/dev:web 进程，再执行 start:local。');
  process.exit(1);
}
const logPath = path.join(root, '.local/dev.log');
const log = fs.openSync(logPath, 'a');
const child = spawn(process.execPath, ['scripts/dev.mjs'], { cwd: root, detached: true, stdio: ['ignore', log, log] });
child.unref();
fs.closeSync(log);
fs.writeFileSync(path.join(root, '.local/dev.pid'), String(child.pid));
for (let attempt = 0; attempt < 60; attempt++) {
  if (await healthy('http://127.0.0.1:3001/health') && await healthy('http://127.0.0.1:5173')) {
    console.log('Mappt ready: http://localhost:5173');
    console.log('MCP endpoint: http://127.0.0.1:3001/mcp');
    process.exit(0);
  }
  await new Promise(resolve => setTimeout(resolve, 500));
}
console.error('启动未完成，请检查 .local/dev.log；可运行 npm run stop:local 停止本次进程。');
process.exitCode = 1;
