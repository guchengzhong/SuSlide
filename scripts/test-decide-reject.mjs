import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';

const configPath = '/home/gujing/.config/suslide-connect/default.json';
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

// 1. MCP 提交待拒绝提案
const client = new Client({ name: 'suslide-reject-subagent', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: { headers: { Authorization: `Bearer ${config.token}` } }
}));

async function callTool(name, args) {
  const result = await client.callTool({ name, arguments: args });
  const textContent = result.content?.find(c => c.type === 'text')?.text;
  return textContent ? JSON.parse(textContent) : result;
}

const inspectRes = await callTool('presentation_inspect', { deckId: config.deckId });
const slide = inspectRes.slides[0];
const slideId = slide.id;
const elementsVersion = slide.fieldVersions?.elements ?? 1;

const randomSuffix = crypto.randomBytes(3).toString('hex');
const newElementId = `candidate_reject_${randomSuffix}`;

const ops = [
  {
    type: 'addElement',
    slideId: slideId,
    element: {
      id: newElementId,
      name: '测试拒绝图元',
      type: 'rect',
      text: '这是一个待拒绝的测试形状',
      geometry: { x: 200, y: 200, width: 200, height: 100, rotation: 0 },
      style: { fill: '#FEE2E2', stroke: '#EF4444', strokeWidth: 1, color: '#991B1B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, bold: false, italic: false, underline: false, lineHeight: 1.2, align: 'center', opacity: 1 }
    }
  }
];

const proposalRes = await callTool('proposal_create', {
  deckId: config.deckId,
  title: '演练子Agent：提交一份待拒绝提案',
  idempotencyKey: `idemp_${randomSuffix}`,
  readSet: [{ targetId: slideId, field: 'elements', version: elementsVersion }],
  ops
});

console.log('提交待拒绝提案:', proposalRes.proposalId, proposalRes.status);
await client.close();

// 2. 调用 /api/proposals/:id/reject 模拟用户原地点击拒绝
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const proposalId = proposalRes.proposalId;
const editorToken = process.env.SUSLIDE_EDITOR_TOKEN;

const rejectRes = await fetch(`http://127.0.0.1:3001/api/proposals/${proposalId}/reject`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${editorToken}`
  },
  body: JSON.stringify({ idempotencyKey: `reject_${randomSuffix}` })
});

const rejectJson = await rejectRes.json();
console.log('拒绝接口返回状态:', rejectRes.status);
console.log('提案当前状态:', rejectJson.proposal?.status);

// 3. 验证文稿状态：确保该元素未合入正式文稿
const { rows: [d] } = await pool.query('SELECT state FROM decks WHERE id = $1', [config.deckId]);
const existsInFormal = d.state.slides[0].elements.some(e => e.id === newElementId);
console.log('正式文稿是否包含已拒绝元素:', existsInFormal);

await pool.end();
