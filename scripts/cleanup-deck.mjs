import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import crypto from 'node:crypto';

const config = JSON.parse(fs.readFileSync('/home/gujing/.config/suslide-connect/default.json', 'utf8'));

const client = new Client({ name: 'cleanup-agent', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: { headers: { Authorization: `Bearer ${config.token}` } }
}));

async function callTool(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    console.error(`Tool [${name}] error:`, JSON.stringify(result, null, 2));
    throw new Error(`MCP Tool Error in ${name}`);
  }
  const textContent = result.content?.find(c => c.type === 'text')?.text;
  return textContent ? JSON.parse(textContent) : result;
}

const inspectRes = await callTool('presentation_inspect', { deckId: config.deckId });
console.log('当前文稿页面:');
inspectRes.slides.forEach((s, idx) => console.log(`  ${idx + 1}. [${s.id}] ${s.name}`));

// 找到原本的测试页并删除，保留武汉的 5 页
const oldSlide1 = inspectRes.slides.find(s => s.name === '第 1 页');
const oldSlide2 = inspectRes.slides.find(s => s.name === '第 2 页');

const ops = [];
if (oldSlide1) ops.push({ type: 'deleteSlide', slideId: oldSlide1.id });
if (oldSlide2) ops.push({ type: 'deleteSlide', slideId: oldSlide2.id });

// 顺便将文稿重命名为《大江大湖大武汉 · 城市推介演示文稿》
ops.push({ type: 'renameDeck', title: '大江大湖大武汉 · 城市推介演示文稿' });

const readSet = [
  { targetId: config.deckId, field: 'slides', version: inspectRes.fieldVersions?.slides ?? 1 },
  { targetId: config.deckId, field: 'title', version: inspectRes.fieldVersions?.title ?? 1 },
  { targetId: oldSlide1.id, field: 'all', version: oldSlide1.version },
  { targetId: oldSlide2.id, field: 'all', version: oldSlide2.version }
];

const proposalRes = await callTool('proposal_create', {
  deckId: config.deckId,
  title: '整理文稿：保留精美5页武汉PPT并更新文稿主名称',
  idempotencyKey: `cleanup_${crypto.randomBytes(4).toString('hex')}`,
  readSet,
  ops
});

console.log('提交清理提案:', proposalRes.proposalId);
await client.close();

// 自动采纳
const applyRes = await fetch(`http://127.0.0.1:3001/api/proposals/${proposalRes.proposalId}/apply`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}`
  },
  body: JSON.stringify({ idempotencyKey: `apply_clean_${crypto.randomBytes(4).toString('hex')}` })
});

console.log('自动采纳状态:', applyRes.status);
