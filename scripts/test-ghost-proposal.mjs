import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import crypto from 'node:crypto';

// 1. 读取配置文件
const configPath = '/home/gujing/.config/suslide-connect/default.json';
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

console.log('=== Step 1: 读取配置文件 ===');
console.log('Deck ID:', config.deckId);
console.log('MCP URL:', config.mcpUrl);

// 2. 初始化并连接 MCP Client
const client = new Client({ name: 'suslide-ghost-subagent', version: '1.0.0' });

await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: {
    headers: {
      Authorization: `Bearer ${config.token}`
    }
  }
}));
console.log('MCP 客户端已成功连接');

async function callTool(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    console.error(`Tool [${name}] error:`, JSON.stringify(result, null, 2));
    throw new Error(`MCP Tool Error in ${name}`);
  }
  const textContent = result.content?.find(c => c.type === 'text')?.text;
  return textContent ? JSON.parse(textContent) : result;
}

// 3. 读取第 1 页信息
const inspectRes = await callTool('presentation_inspect', { deckId: config.deckId });
const firstSlide = inspectRes.slides[0];
const slideId = firstSlide.id;
console.log('目标幻灯片 ID:', slideId);
console.log('页面 elements 版本:', firstSlide.fieldVersions?.elements);

// 4. 提交一个幽灵态测试提案：在第 1 页右下方添加一个“Ghost Mode 实测胶囊卡片”
const randomSuffix = crypto.randomBytes(3).toString('hex');
const newElementId = `ghost_card_${randomSuffix}`;

const ops = [
  {
    type: 'addElement',
    slideId: slideId,
    element: {
      id: newElementId,
      name: '幽灵态即时感知卡片',
      type: 'roundRect',
      text: '👻 Ghost Mode 即时感知\n\n- 无需手动点击预览，主画布即可实时感知待审草稿\n- 流光描边与状态徽标就地展示\n- 浮动审阅胶囊支持原地采纳与拒绝',
      geometry: {
        x: 80,
        y: 620,
        width: 1120,
        height: 70,
        rotation: 0
      },
      style: {
        fill: '#FAF5FF',
        stroke: '#8B5CF6',
        strokeWidth: 2,
        color: '#6D28D9',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 13,
        bold: false,
        italic: false,
        underline: false,
        lineHeight: 1.3,
        align: 'left',
        opacity: 0.95
      }
    }
  }
];

// 计算 readSet
const readSet = [
  {
    targetId: slideId,
    field: 'elements',
    version: firstSlide.fieldVersions?.elements ?? 1
  }
];

const idempotencyKey = `ghost_test_${randomSuffix}`;
const proposalTitle = '演练子Agent：新增 Ghost Mode 幽灵态即时感知测试条';

console.log('\n=== Step 3: 提交修改提案 (createProposal) ===');
const proposalRes = await callTool('proposal_create', {
  deckId: config.deckId,
  title: proposalTitle,
  idempotencyKey,
  readSet,
  ops
});

console.log('提案提交结果:');
console.log(JSON.stringify(proposalRes, null, 2));

await client.close();
console.log('\n子 Agent 提案已成功提交并通知前端！');
