import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
const envPath = path.join(root, '.env');
if (!fs.existsSync(envPath)) {
  const password = randomBytes(24).toString('hex');
  const editor = randomBytes(32).toString('hex');
  const agent = randomBytes(32).toString('hex');
  fs.writeFileSync(envPath, [
    `POSTGRES_PASSWORD=${password}`,
    `DATABASE_URL=postgresql://mappt:${password}@127.0.0.1:5433/mappt`,
    `MAPPT_EDITOR_TOKEN=${editor}`,
    `MAPPT_AGENT_TOKEN=${agent}`,
    `VITE_EDITOR_TOKEN=${editor}`,
    'API_PORT=3001',
    '',
  ].join('\n'), { mode: 0o600 });
}
process.loadEnvFile(envPath);
const configDir = path.join(root, '.codex');
fs.mkdirSync(configDir, { recursive: true });
const configPath = path.join(configDir, 'config.toml');
const mcpConfig = [
    '[mcp_servers.mappt]',
    'url = "http://127.0.0.1:3001/mcp"',
    `http_headers = { Authorization = "Bearer ${process.env.MAPPT_AGENT_TOKEN}" }`,
    'startup_timeout_sec = 20',
    'tool_timeout_sec = 60',
    '',
  ].join('\n');
if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, mcpConfig, { mode: 0o600 });
// A named CLI profile can be selected explicitly before a new project's trust
// setting exists; it adds only this MCP connection to the user's base config.
const codexDirectories = new Set([
  process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'),
  process.env.MAPPT_CODEX_PROFILE_DIR,
].filter(Boolean));
for (const codexDirectory of codexDirectories) {
  const profilePath = path.join(codexDirectory, 'mappt-local.config.toml');
  fs.mkdirSync(codexDirectory, { recursive: true });
  if (!fs.existsSync(profilePath)) fs.writeFileSync(profilePath, '# Mappt local MCP profile\n' + mcpConfig, { mode: 0o600 });
}
fs.mkdirSync(path.join(root, '.local'), { recursive: true });
console.log('本地环境、项目 MCP 配置和 mappt-local Codex CLI profile 已就绪，密钥未输出。');
