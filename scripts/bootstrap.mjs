import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function ensureDependencies(root) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('SuSlide 需要 Node.js 24 或更新版本。');
  const modules = path.join(root, 'node_modules');
  if (fs.lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('node_modules 是符号链接，请手动检查依赖。');
  const pkg = fs.readFileSync(path.join(root, 'package.json'));
  const lock = fs.readFileSync(path.join(root, 'package-lock.json'));
  const fingerprint = createHash('sha256').update(pkg).update(lock).update(process.arch).digest('hex');
  const stamp = path.join(modules, '.suslide-lock');
  const old = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8') : '';
  const manifest = JSON.parse(pkg);
  const packages = JSON.parse(lock).packages;
  const ready = () => Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).every(name => {
    try {
      return JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'))).version === packages['node_modules/' + name].version;
    } catch { return false; }
  });
  if ((old && old !== fingerprint) || !ready()) {
    console.log('正在准备 SuSlide 依赖…');
    const run = spawnSync('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
    if (run.status !== 0 || !ready()) throw new Error('依赖安装失败，请检查网络并再次执行 npm start。');
  }
  if (old !== fingerprint) fs.writeFileSync(stamp, fingerprint);
}

export function openEditor(url, env = process.env) {
  if (url !== 'http://localhost:5173' || env.CI || env.SSH_CONNECTION || env.SSH_TTY || env.SUSLIDE_NO_OPEN === '1' || env.BROWSER === 'none') return;
  const wsl = Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
  if (!wsl && !env.DISPLAY && !env.WAYLAND_DISPLAY) return;
  const commands = wsl ? [['wslview', url], ['rundll32.exe', 'url.dll,FileProtocolHandler', url]] : [['xdg-open', url]];
  function open() {
    if (!commands.length) return console.log('请在浏览器打开 ' + url);
    const [program, ...args] = commands.shift();
    const child = spawn(program, args, { env, detached: true, stdio: 'ignore' });
    child.once('error', open);
    child.unref();
  }
  open();
}
