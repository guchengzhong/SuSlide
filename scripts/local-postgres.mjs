import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';

const runtime = path.join(import.meta.dirname, 'postgres');
const local = path.resolve(import.meta.dirname, '..', '.local');
const data = path.join(local, 'postgres');
const marker = 'suslide-port';
const read = file => fs.readFileSync(file, 'utf8').trim();

function binaryDir() {
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch) ||
      !process.report.getReport().header.glibcVersionRuntime || process.getuid() === 0) {
    throw new Error('内置 PostgreSQL 需要普通用户和 Linux / WSL2（glibc，x64 或 arm64）。也可配置已有 PostgreSQL。');
  }
  const pkg = '@embedded-postgres/linux-' + process.arch;
  const dir = path.join(runtime, 'node_modules', pkg);
  const expected = JSON.parse(read(path.join(runtime, 'package.json'))).optionalDependencies[pkg];
  const bin = path.join(dir, 'native/bin');
  if (!fs.existsSync(path.join(dir, 'package.json')) ||
      JSON.parse(read(path.join(dir, 'package.json'))).version !== expected ||
      !['initdb', 'postgres', 'pg_ctl'].every(f => fs.existsSync(path.join(bin, f)))) {
    console.log('正在下载本机 PostgreSQL 17 运行文件（仅首次或版本更新）…');
    const result = spawnSync('npm', ['ci', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: runtime, stdio: 'inherit' });
    if (result.status !== 0 || !fs.existsSync(path.join(bin, 'postgres'))) {
      throw new Error('PostgreSQL 下载失败。请检查 npm 网络与缓存后重新运行 npm start。');
    }
  }
  // npm tarballs omit symlinks. Recreate only links inside this pinned native library directory.
  for (const { source, target } of JSON.parse(read(path.join(dir, 'native/pg-symlinks.json')))) {
    if (![source, target].every(p => /^native\/lib\/lib[\w.-]+$/.test(p))) throw new Error('PostgreSQL 库路径异常');
    const link = path.join(dir, target);
    if (!fs.existsSync(link)) fs.symlinkSync(path.basename(source), link);
  }
  return bin;
}

function run(bin, program, args, cwd) {
  const result = spawnSync(path.join(bin, program), args, {
    cwd, env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (result.status !== 0) {
    const detail = result.error?.code || result.stderr?.toString().trim().split('\n')[0] || '';
    throw new Error(`PostgreSQL ${program} 执行失败。请查看 .local/postgres.log。${detail}`);
  }
}

function control(bin, dir, action) {
  const options = action === 'start' ? ['-l', '../postgres.log'] : ['-m', 'fast'];
  run(bin, 'pg_ctl', ['-D', '.', '-w', '-t', '25', ...options, action], dir);
}

function running(dir) {
  const file = path.join(dir, 'postmaster.pid');
  if (!fs.existsSync(file)) return false;
  const [pid, folder] = read(file).split('\n');
  if (!/^[1-9]\d+$/.test(pid) || folder !== fs.realpathSync(dir)) throw new Error('数据库进程记录与当前目录不匹配。');
  try {
    if (fs.readlinkSync('/proc/' + pid + '/cwd') !== folder ||
        !fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim().startsWith('postgres')) {
      throw new Error('数据库 PID 已由其他进程使用，请核对 .local/postgres/postmaster.pid。');
    }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return false;
    throw error;
  }
  return true;
}

export async function checkDatabase(connectionString) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
  } catch {
    throw new Error('现有数据库无法连接。请检查 DATABASE_URL 和服务状态。原 Podman 用户可执行 npm run start:local。未切换数据库。');
  } finally {
    await client.end();
  }
}

async function initialize(bin) {
  if (fs.existsSync(data)) throw new Error('检测到已有 .local/postgres 数据，请恢复匹配的 .env，避免覆盖原文稿。');
  const { default: pg } = await import('pg');
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  const admin = randomBytes(32).toString('hex');
  const password = randomBytes(32).toString('hex');
  const pwFile = path.join(local, 'init-' + randomBytes(10).toString('hex'));
  const stage = fs.mkdtempSync(path.join(local, 'initdb-'));
  console.log('正在初始化私有数据库，数据保存在 .local/postgres/ …');
  try {
    fs.writeFileSync(pwFile, admin + '\n', { flag: 'wx', mode: 0o600 });
    run(bin, 'initdb', ['-D', '.', '-U', 'postgres', '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C', '--pwfile', pwFile], stage);
    fs.appendFileSync(path.join(stage, 'postgresql.conf'),
      `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nunix_socket_directories = ''\n`);
    control(bin, stage, 'start');
    const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres', password: admin, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      // The application role owns only its database. Never use the bootstrap superuser in the API.
      await client.query(`CREATE ROLE suslide LOGIN PASSWORD '${password}'`);
      await client.query('CREATE DATABASE suslide OWNER suslide');
    } catch {
      throw new Error('初始化本机数据库账号失败，请查看 .local/postgres.log。');
    } finally {
      await client.end();
      control(bin, stage, 'stop');
    }
    fs.writeFileSync(path.join(stage, marker), String(port), { mode: 0o600 });
    fs.renameSync(stage, data);
    return `postgresql://suslide:${password}@127.0.0.1:${port}/suslide`;
  } finally {
    fs.rmSync(pwFile, { force: true });
    if (fs.existsSync(stage) && !fs.existsSync(path.join(stage, 'postmaster.pid'))) {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
}

function verifyCluster() {
  if (!fs.existsSync(path.join(data, marker)) || !fs.lstatSync(data).isDirectory() ||
      read(path.join(data, 'PG_VERSION')) !== '17') {
    throw new Error('未找到匹配的 PostgreSQL 17 数据目录。请先检查 .local/postgres 和备份，未创建新库。');
  }
  return read(path.join(data, marker));
}

export async function startManaged(databaseUrl, saveConfig) {
  if (databaseUrl) verifyCluster();
  const bin = binaryDir();
  if (!databaseUrl) {
    databaseUrl = await initialize(bin);
    saveConfig(databaseUrl);
  }
  const uri = new URL(databaseUrl);
  if (uri.hostname !== '127.0.0.1' || uri.port !== verifyCluster() || uri.pathname !== '/suslide' || uri.search) {
    throw new Error('内置库与 DATABASE_URL 不匹配。如需外部数据库，请移除 .env 中的 SUSLIDE_DB_MODE=embedded。');
  }
  const wasRunning = running(data);
  if (!wasRunning) control(bin, data, 'start');
  try {
    await checkDatabase(databaseUrl);
  } catch (error) {
    if (!wasRunning) stopManaged();
    throw error;
  }
  return !wasRunning;
}

export function stopManaged() {
  if (!fs.existsSync(path.join(data, marker)) || !running(data)) return;
  verifyCluster();
  control(binaryDir(), data, 'stop');
  console.log('本机 PostgreSQL 已停止，数据已保留。');
}
