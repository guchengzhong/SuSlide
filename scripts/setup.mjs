import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
const envPath = path.join(root, '.env');
const quick = process.argv.includes('--app-only');
if (!fs.existsSync(envPath)) {
  const password = randomBytes(24).toString('hex');
  const editor = randomBytes(32).toString('hex');
  const agent = randomBytes(32).toString('hex');
  fs.writeFileSync(envPath, [
    ...(quick ? [
      process.env.SUSLIDE_DB_MODE === 'embedded' ? 'SUSLIDE_DB_MODE=embedded' : 'SUSLIDE_DB_MODE=external',
      ...(process.env.SUSLIDE_DB_MODE === 'embedded' ? [`DATABASE_URL=${process.env.DATABASE_URL}`] : []),
    ] : [
      `POSTGRES_PASSWORD=${password}`,
      `DATABASE_URL=postgresql://suslide:${password}@127.0.0.1:5433/suslide`,
    ]),
    `SUSLIDE_EDITOR_TOKEN=${editor}`,
    `SUSLIDE_AGENT_TOKEN=${agent}`,
    'API_PORT=3001',
    '',
  ].join('\n'), { mode: 0o600, flag: 'wx' });
}
if (!fs.lstatSync(envPath).isFile()) throw new Error('为保护登录凭据，.env 必须是常规文件。');
if (fs.statSync(envPath).mode & 0o077) fs.chmodSync(envPath, 0o600);
let localEnv = fs.readFileSync(envPath, 'utf8');
// Keep existing credentials when upgrading a pre-SuSlide installation.
if (/^MAPPT_[A-Z_]+=/.test(localEnv) || localEnv.includes('\nMAPPT_')) {
  const keys = new Set([...localEnv.matchAll(/^SUSLIDE_([A-Z_]+)=/gm)].map(m => m[1]));
  localEnv = localEnv.replace(/^MAPPT_([A-Z_]+)=/gm, (line, key) => keys.has(key) ? line : 'SUSLIDE_' + key + '=');
  fs.writeFileSync(envPath, localEnv, { mode: 0o600 });
}
if (!/^SUSLIDE_AUTH_VERSION=1$/m.test(localEnv)) {
  // The old browser build contained the editor credential. Replace that credential
  // when moving the browser to private session cookies, retaining the Codex key.
  localEnv = localEnv.replace(/^VITE_EDITOR_TOKEN=.*\r?\n?/gm, '').replace(/^SUSLIDE_EDITOR_TOKEN=.*$/m, `SUSLIDE_EDITOR_TOKEN=${randomBytes(32).toString('hex')}`);
  localEnv += `\nSUSLIDE_AUTH_VERSION=1\nSUSLIDE_OWNER_PASSWORD=${randomBytes(18).toString('base64url')}\n`;
  fs.writeFileSync(envPath, localEnv, { mode: 0o600 });
}
// A team may supply a .env containing only DATABASE_URL.
const missing = ['SUSLIDE_EDITOR_TOKEN', 'SUSLIDE_AGENT_TOKEN', 'SUSLIDE_OWNER_PASSWORD']
  .filter(key => !new RegExp('^' + key + '=', 'm').test(localEnv));
if (missing.length) fs.appendFileSync(envPath, '\n' + missing.map(key => `${key}=${randomBytes(32).toString('hex')}`).join('\n') + '\n');
process.loadEnvFile(envPath);
fs.mkdirSync(path.join(root, '.local'), { recursive: true });
const ownerLogin = path.join(root, '.local', 'owner-login.txt');
if (!fs.existsSync(ownerLogin)) fs.writeFileSync(ownerLogin, `本地初始所有者账号\n用户名：local-owner\n密码：${process.env.SUSLIDE_OWNER_PASSWORD}\n登录地址：http://localhost:5173\n`, { mode: 0o600 });
if (quick) {
  console.log('初始登录信息保存在 .local/owner-login.txt，也可直接注册。');
  process.exit(0);
}
const configDir = path.join(root, '.codex');
fs.mkdirSync(configDir, { recursive: true });
const configPath = path.join(configDir, 'config.toml');
const mcpConfig = [
    '[mcp_servers.suslide]',
    'url = "http://127.0.0.1:3001/mcp"',
    `http_headers = { Authorization = "Bearer ${process.env.SUSLIDE_AGENT_TOKEN}" }`,
    'startup_timeout_sec = 20',
    'tool_timeout_sec = 60',
    '',
  ].join('\n');
if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, mcpConfig, { mode: 0o600 });
else {
  const previous = fs.readFileSync(configPath, 'utf8');
  if (previous === mcpConfig.replace('[mcp_servers.suslide]', '[mcp_servers.mappt]')) {
    fs.writeFileSync(configPath, mcpConfig, { mode: 0o600 });
  }
}
// A named CLI profile can be selected explicitly before a new project's trust
// setting exists; it adds only this MCP connection to the user's base config.
const codexDirectories = new Set([
  process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'),
  process.env.SUSLIDE_CODEX_PROFILE_DIR,
].filter(Boolean));
for (const codexDirectory of codexDirectories) {
  const profilePath = path.join(codexDirectory, 'suslide-local.config.toml');
  fs.mkdirSync(codexDirectory, { recursive: true });
  if (!fs.existsSync(profilePath)) fs.writeFileSync(profilePath, '# SuSlide local MCP profile\n' + mcpConfig, { mode: 0o600 });
}
fs.mkdirSync(path.join(root, '.local'), { recursive: true });
console.log('本地环境、项目 MCP 配置和 suslide-local Codex CLI profile 已就绪，密钥未输出。');
console.log('本地初始所有者登录信息保存在私有文件 .local/owner-login.txt。');
