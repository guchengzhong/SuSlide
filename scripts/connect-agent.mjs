#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
let profile = 'default';
let agentName = '我的 Agent';
let url = 'http://127.0.0.1:3001';
let deckId = '';
let code = '';
let resume = false;
let waitSeconds = 60;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--profile' && args[i + 1]) profile = args[++i];
  else if (arg === '--name' && args[i + 1]) agentName = args[++i];
  else if (arg === '--url' && args[i + 1]) url = args[++i];
  else if (arg === '--deck' && args[i + 1]) deckId = args[++i];
  else if (arg === '--code' && args[i + 1]) code = args[++i].toUpperCase();
  else if (arg === '--resume') resume = true;
  else if (arg === '--wait' && args[i + 1]) waitSeconds = parseInt(args[++i], 10);
  else if (arg === '--help' || arg === '-h') {
    console.log(`SuSlide Agent Connect CLI
用法:
  suslide-connect --deck <deckId> [--name <name>] [--profile <profile>] [--url <apiUrl>]
  suslide-connect --resume [--profile <profile>]
  suslide-connect status [--profile <profile>]

参数:
  --deck      文稿 ID (必填)
  --name      Agent 显示名称 (默认: 我的 Agent)
  --profile   本地 profile 名称 (默认: default)
  --url       SuSlide API 地址 (默认: http://127.0.0.1:3001)
  --wait      等待授权秒数 (默认: 60)
`);
    process.exit(0);
  }
}

const configRoot = path.join(os.homedir(), '.config');
const oldConfigDir = path.join(configRoot, 'mappt-connect');
const newConfigDir = path.join(configRoot, 'suslide-connect');
const configDir = !fs.existsSync(newConfigDir) && fs.existsSync(oldConfigDir) ? oldConfigDir : newConfigDir;
fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
const profileFile = path.join(configDir, `${profile}.json`);
const pendingFile = path.join(configDir, `${profile}.pending.json`);

async function api(path, options = {}) {
  const res = await fetch(`${url.replace(/\/$/, '')}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'API 请求失败');
  return data;
}

async function main() {
  if (args[0] === 'status') {
    if (!fs.existsSync(profileFile)) {
      console.log(`Profile [${profile}] 尚未连接任何文稿。`);
      process.exit(1);
    }
    const cfg = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
    console.log('--- SuSlide Agent 连接状态 ---');
    console.log(`Profile:    ${profile}`);
    console.log(`文稿 ID:    ${cfg.deckId}`);
    console.log(`Agent 名称: ${cfg.agentName}`);
    console.log(`MCP 端点:   ${cfg.mcpUrl}`);
    console.log(`Token:      ${cfg.token.slice(0, 8)}...`);
    process.exit(0);
  }

  let pending;
  if (resume) {
    if (!fs.existsSync(pendingFile)) {
      console.error(`未找到 profile [${profile}] 的待授权会话，请先指定 --deck 发起连接。`);
      process.exit(1);
    }
    pending = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
  } else {
    if (!deckId) {
      console.error('错误: 请通过 --deck <deckId> 指定要接入的文稿 ID');
      process.exit(1);
    }
    const deviceSecret = randomBytes(24).toString('base64url');
    console.log(`正在向 SuSlide 发起连接请求 (文稿: ${deckId})...`);
    const initRes = await api(`/api/decks/${deckId}/connect/sessions`, {
      method: 'POST',
      body: JSON.stringify({ agentName, deviceSecret })
    });
    pending = {
      sessionId: initRes.id,
      bindingCode: initRes.bindingCode,
      deckId: initRes.deckId,
      deckTitle: initRes.deckTitle,
      deviceSecret,
      url,
      agentName,
      expiresAt: initRes.expiresAt
    };
    fs.writeFileSync(pendingFile, JSON.stringify(pending, null, 2), { mode: 0o600 });

    console.log('\n======================================================');
    console.log(`  绑定码 (Binding Code):  \x1b[32m\x1b[1m${pending.bindingCode}\x1b[0m`);
    console.log(`  文稿名称:              ${pending.deckTitle}`);
    console.log(`  有效时间:              10 分钟`);
    console.log('======================================================');
    console.log('👉 请在 SuSlide 网页右侧 Agent 面板输入上述绑定码，点击【确认授权】。');
    console.log('正在等待授权确认 (按 Ctrl+C 可退出并在后续加 --resume 继续)...\n');
  }

  const deadline = Date.now() + waitSeconds * 1000;
  while (Date.now() < deadline) {
    try {
      const claim = await api(`/api/connect/sessions/${pending.sessionId}/claim`, {
        method: 'POST',
        body: JSON.stringify({ deviceSecret: pending.deviceSecret })
      });
      if (claim.status === 'CONNECTED') {
        const finalConfig = {
          deckId: pending.deckId,
          deckTitle: pending.deckTitle,
          agentName: pending.agentName,
          token: claim.token,
          mcpUrl: claim.mcpUrl,
          slideIds: claim.slideIds,
          connectedAt: new Date().toISOString()
        };
        fs.writeFileSync(profileFile, JSON.stringify(finalConfig, null, 2), { mode: 0o600 });
        fs.unlinkSync(pendingFile);

        console.log('\x1b[32m✔ 授权成功！Agent 已经连接到 SuSlide。\x1b[0m');
        console.log(`MCP 端点: ${finalConfig.mcpUrl}`);
        console.log(`认证方式: Authorization: Bearer ${finalConfig.token}`);
        console.log(`凭据已保存到: ${profileFile}\n`);
        return;
      }
      if (claim.status === 'REJECTED') {
        console.error('❌ 授权已被用户拒绝。');
        fs.unlinkSync(pendingFile);
        process.exit(1);
      }
      if (claim.status === 'EXPIRED') {
        console.error('❌ 绑定码已过期，请重新发起连接。');
        fs.unlinkSync(pendingFile);
        process.exit(1);
      }
    } catch (e) {
      // 忽略轮询网络间歇错误
    }
    await new Promise(r => setTimeout(r, 2000));
  }

  console.log(`\n⏳ 等待超时。授权成功后可执行: node scripts/connect-agent.mjs --resume --profile ${profile}`);
}

main().catch(e => {
  console.error('执行失败:', e.message);
  process.exit(1);
});
