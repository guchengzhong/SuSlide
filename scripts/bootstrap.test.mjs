import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureDependencies, openEditor } from './bootstrap.mjs';

test('ensureDependencies: 首次自动安装、二次跳过、更新锁重装与符号链接拒绝', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suslide-deps-'));
  const [bin, root, log] = ['bin', 'app', 'npm.log'].map(p => path.join(dir, p));
  const cli = path.join(bin, 'npm.mjs');
  const prevPath = process.env.PATH;
  t.after(() => { process.env.PATH = prevPath; fs.rmSync(dir, { recursive: true, force: true }); });

  fs.mkdirSync(bin);
  fs.mkdirSync(root);
  fs.writeFileSync(cli, [
    'import fs from "node:fs";',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
    'for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages))',
    '  if (k.startsWith("node_modules/")) { fs.mkdirSync(k, { recursive: true }); fs.writeFileSync(k + "/package.json", JSON.stringify({ version: v.version })); }',
  ].join('\n'));
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${prevPath ?? ''}`;

  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { fastify: '5.12.7' }, devDependencies: { vite: '8.3.5' } }));
  const writeLock = vite => fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3, packages: { 'node_modules/fastify': { version: '5.12.7' }, 'node_modules/vite': { version: vite } },
  }));
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  writeLock('8.3.5');
  ensureDependencies(root);
  ensureDependencies(root);
  assert.equal(calls().length, 1);
  assert.equal(calls()[0][0], 'ci');
  writeLock('8.3.6');
  ensureDependencies(root);
  assert.equal(calls().length, 2);
  const modules = path.join(root, 'node_modules');
  fs.renameSync(modules, modules + '-real');
  fs.symlinkSync(modules + '-real', modules);
  assert.throws(() => ensureDependencies(root), /符号链接/);
  assert.equal(calls().length, 2);
});

test('浏览器仅启动本机页面，尊重无桌面、SSH 与显式禁用', async t => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'suslide-browser-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  for (const cmd of ['xdg-open', 'rundll32.exe']) {
    fs.writeFileSync(path.join(bin, cmd), '#!/bin/sh\necho "$*" >> "$PATH/log"\n', { mode: 0o755 });
  }
  const env = { PATH: bin, DISPLAY: ':1' };
  const url = 'http://localhost:5173';
  openEditor(url, { PATH: bin });
  openEditor('https://example.org', env);
  for (const flag of [{ CI: '1' }, { SSH_CONNECTION: 'session' }, { BROWSER: 'none' }, { SUSLIDE_NO_OPEN: '1' }]) {
    openEditor(url, { ...env, ...flag });
  }
  openEditor(url, env);
  openEditor(url, { PATH: bin, WSL_DISTRO_NAME: 'Ubuntu' });
  const log = path.join(bin, 'log');
  for (let i = 0; i < 60 && (!fs.existsSync(log) || fs.readFileSync(log, 'utf8').trim().split('\n').length < 2); i++) await delay(20);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').sort(), [url, 'url.dll,FileProtocolHandler ' + url]);
});
