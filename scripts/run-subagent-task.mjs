import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import crypto from 'node:crypto';

// 1. 读取配置文件
const configPath = '/home/gujing/.config/suslide-connect/default.json';
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

console.log('=== Step 1: 读取配置文件 ===');
console.log('Deck ID:', config.deckId);
console.log('Deck Title:', config.deckTitle);
console.log('MCP URL:', config.mcpUrl);
console.log('Token (masked):', config.token.slice(0, 10) + '...' + config.token.slice(-6));
console.log('Slide IDs Scope:', config.slideIds ?? '全稿/未限制');

// 2. 初始化并连接 MCP Client
console.log('\n=== Step 2: 连接 SuSlide MCP 服务 ===');
const client = new Client({ name: 'suslide-eval-subagent', version: '1.0.0' });

await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: {
    headers: {
      Authorization: `Bearer ${config.token}`
    }
  }
}));
console.log('MCP 客户端已成功连接到:', config.mcpUrl);

async function callTool(name, args) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    console.error(`Tool [${name}] error:`, JSON.stringify(res, null, 2));
    throw new Error(`MCP Tool Error in ${name}`);
  }
  const textItem = res.content?.find(c => c.type === 'text');
  return textItem ? JSON.parse(textItem.text) : res;
}

try {
  // 3. 调用 presentation_inspect
  console.log('\n=== Step 3: 调用 presentation_inspect ===');
  const inspectData = await callTool('presentation_inspect', { deckId: config.deckId });
  console.log('文稿标题:', inspectData.title);
  console.log('文稿Revision:', inspectData.revision);
  console.log('页面总数:', inspectData.slides.length);
  console.log('当前页面列表:');
  for (const s of inspectData.slides) {
    console.log(`  - 页面ID: ${s.id}, 名称: ${s.name}, 元素数: ${s.objectCount}, 版本: ${s.version}`);
  }
  console.log('当前对象总数:', inspectData.totalObjects);

  const firstSlide = inspectData.slides[0];
  const slideId = firstSlide.id;

  // 4. 构建提案：在第一页添加一个精美的技术演进卡片
  console.log('\n=== Step 4: 准备提案内容 ===');
  // 设计一个技术演进卡片组合（或大卡片+多文本）
  // 尺寸规划：
  // 页面尺寸一般是 1280x720 或 960x540，检查 pageSize:
  console.log('页面尺寸:', inspectData.pageSize);
  const pageWidth = inspectData.pageSize?.width ?? 1280;
  const pageHeight = inspectData.pageSize?.height ?? 720;

  // 构建一个包含标题、副标题、卡片容器、卡片标题和3个技术演进阶段的展示块
  const cardId = `card_bg_${crypto.randomBytes(4).toString('hex')}`;
  const titleId = `title_${crypto.randomBytes(4).toString('hex')}`;
  const subtitleId = `sub_${crypto.randomBytes(4).toString('hex')}`;
  
  const step1Id = `step_1_${crypto.randomBytes(4).toString('hex')}`;
  const step2Id = `step_2_${crypto.randomBytes(4).toString('hex')}`;
  const step3Id = `step_3_${crypto.randomBytes(4).toString('hex')}`;

  const elements = [
    // 页面大标题
    {
      id: titleId,
      type: 'text',
      name: '文稿主标题',
      text: 'AI Agent 驱动的下一代协同演示文稿',
      geometry: { x: 80, y: 60, width: 1120, height: 60, rotation: 0 },
      style: {
        fill: '#FFFFFF',
        fillOpacity: 0,
        stroke: '#FFFFFF',
        strokeWidth: 0,
        color: '#1E293B',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 36,
        bold: true,
        italic: false,
        underline: false,
        lineHeight: 1.2,
        align: 'left',
        opacity: 1
      }
    },
    // 副标题
    {
      id: subtitleId,
      type: 'text',
      name: '副标题说明',
      text: '从静态排版走向智能提案审查与多人实时协作演进',
      geometry: { x: 80, y: 130, width: 1120, height: 36, rotation: 0 },
      style: {
        fill: '#FFFFFF',
        fillOpacity: 0,
        stroke: '#FFFFFF',
        strokeWidth: 0,
        color: '#64748B',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 18,
        bold: false,
        italic: false,
        underline: false,
        lineHeight: 1.2,
        align: 'left',
        opacity: 1
      }
    },
    // 技术演进卡片 1: 单机 Office / 静态生成
    {
      id: step1Id,
      type: 'roundRect',
      name: '演进阶段一卡片',
      text: '阶段 01 · 传统静态生成\n\n- 依赖本地 PPT 软件与手工排版\n- Agent 脚本离线覆写\n- 缺乏实时多人冲突控制',
      geometry: { x: 80, y: 220, width: 340, height: 380, rotation: 0 },
      style: {
        fill: '#F8FAFC',
        fillOpacity: 1,
        stroke: '#E2E8F0',
        strokeWidth: 1,
        color: '#334155',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 16,
        bold: false,
        italic: false,
        underline: false,
        lineHeight: 1.5,
        align: 'left',
        opacity: 1
      }
    },
    // 技术演进卡片 2: 云端协同与在线编辑
    {
      id: step2Id,
      type: 'roundRect',
      name: '演进阶段二卡片',
      text: '阶段 02 · 云端多人协同\n\n- Web 渲染与实时状态同步\n- 基础协同锁定机制\n- 人类操作为主，AI 仅作为辅助补丁',
      geometry: { x: 470, y: 220, width: 340, height: 380, rotation: 0 },
      style: {
        fill: '#EEF2FF',
        fillOpacity: 1,
        stroke: '#C7D2FE',
        strokeWidth: 1,
        color: '#1E1B4B',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 16,
        bold: false,
        italic: false,
        underline: false,
        lineHeight: 1.5,
        align: 'left',
        opacity: 1
      }
    },
    // 技术演进卡片 3: SuSlide Agent 驱动原生架构
    {
      id: step3Id,
      type: 'roundRect',
      name: '演进阶段三卡片',
      text: '阶段 03 · SuSlide 提案驱动协同\n\n- MCP 协议标准化交互\n- 乐观并发与 ReadSet 字段级依赖保护\n- AI 提案审阅机制，人类确认后合并\n- 细粒度权限边界与全链路审计',
      geometry: { x: 860, y: 220, width: 340, height: 380, rotation: 0 },
      style: {
        fill: '#ECFDF5',
        fillOpacity: 1,
        stroke: '#A7F3D0',
        strokeWidth: 2,
        color: '#064E3B',
        fontFamily: 'Noto Sans CJK SC',
        fontSizePt: 16,
        bold: false,
        italic: false,
        underline: false,
        lineHeight: 1.5,
        align: 'left',
        opacity: 1
      }
    }
  ];

  const ops = elements.map(el => ({
    type: 'addElement',
    slideId: slideId,
    element: el
  }));

  // readSet 需要对被修改的对象的版本进行依赖声明
  // 对于 addElement 操作，根据 SuSlide 内部实现，修改的是 slide 的 elements 字段
  // slide.fieldVersions.elements
  const elementsVersion = firstSlide.fieldVersions?.elements ?? 1;
  const readSet = [
    {
      targetId: slideId,
      field: 'elements',
      version: elementsVersion
    }
  ];

  console.log('准备的 ReadSet:', JSON.stringify(readSet, null, 2));
  console.log(`准备提交 ${ops.length} 个元素的操作批次...`);

  // 先调用 proposal_validate 进行预验证
  console.log('\n=== Step 5: 调用 proposal_validate 验证操作 ===');
  const validateRes = await callTool('proposal_validate', {
    deckId: config.deckId,
    readSet,
    ops
  });
  console.log('proposal_validate 结果:', JSON.stringify(validateRes, null, 2));

  // 正式调用 proposal_create
  console.log('\n=== Step 6: 调用 proposal_create 提交提案 ===');
  const idempotencyKey = `proposal_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const proposalRes = await callTool('proposal_create', {
    deckId: config.deckId,
    title: '演练子Agent：添加首屏技术演进卡片组与主副标题',
    idempotencyKey,
    readSet,
    ops
  });

  console.log('proposal_create 执行结果:');
  console.log(JSON.stringify(proposalRes, null, 2));

  // 查询提案状态
  if (proposalRes.proposalId) {
    console.log('\n=== Step 7: 调用 proposal_status 查询提案状态 ===');
    const statusRes = await callTool('proposal_status', {
      proposalId: proposalRes.proposalId
    });
    console.log('proposal_status 查询结果:');
    console.log(JSON.stringify(statusRes, null, 2));
  }

} finally {
  await client.close();
  console.log('\nMCP 客户端连接已关闭。');
}
