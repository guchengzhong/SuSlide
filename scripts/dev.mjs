import { spawn } from 'node:child_process';
import path from 'node:path';
process.chdir(path.resolve(import.meta.dirname, '..'));
const background = process.argv.includes('--background');
const apiPreload = background ? ['--import', './scripts/record-api-pid.mjs'] : [];
const commands = [
  ['--env-file-if-exists=.env', ...apiPreload, '--import', 'tsx', '--watch', 'apps/api/src/index.ts'],
  ['node_modules/vite/bin/vite.js', '--config', 'apps/web/vite.config.ts'],
];
const children = commands.map((args, index) => spawn(process.execPath, args, {
  stdio: 'inherit', detached: true,
  env: background && index === 0 ? { ...process.env, SUSLIDE_DEV_SUPERVISOR: String(process.pid) } : process.env,
}));
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') console.error(error.message); }
  }
  process.exitCode = code;
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
children.forEach(child => child.on('exit', code => stop(code ?? 1)));
children.forEach(child => child.on('error', error => { console.error(error.message); stop(1); }));
