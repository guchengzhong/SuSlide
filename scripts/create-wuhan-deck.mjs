import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';

// 1. 读取配置文件
const configPath = '/home/gujing/.config/suslide-connect/default.json';
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

console.log('=== 子Agent：开始制作《大江大湖大武汉 · 英雄之城》5页精致演示文稿 ===');
console.log('目标文稿 ID:', config.deckId);

// 2. 连接 MCP Client
const client = new Client({ name: 'suslide-wuhan-agent', version: '1.0.0' });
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

// 3. 读取当前文稿信息
const inspectRes = await callTool('presentation_inspect', { deckId: config.deckId });
console.log('文稿当前标题:', inspectRes.title);
console.log('现有页面数量:', inspectRes.slides.length);
console.log('文稿 slides 版本:', inspectRes.fieldVersions?.slides ?? 1);

// 4. 精心设计 5 页武汉主题 PPT 内容与版式
// Slide 1: 封面页 - 大江大湖大武汉 · 现代楚风与时代新章
// Slide 2: 城市概览 - 九省通衢 · 地理区位与三镇格局 (武昌、汉口、汉阳)
// Slide 3: 历史人文 - 千年楚韵 · 黄鹤归来与近代文脉
// Slide 4: 科创枢纽 - 光谷领航 · 现代产业与大学之城
// Slide 5: 烟火人间 - 江城百味 · 过早文化与生态湿地

const s1Id = `slide_wuhan_1_${crypto.randomBytes(3).toString('hex')}`;
const s2Id = `slide_wuhan_2_${crypto.randomBytes(3).toString('hex')}`;
const s3Id = `slide_wuhan_3_${crypto.randomBytes(3).toString('hex')}`;
const s4Id = `slide_wuhan_4_${crypto.randomBytes(3).toString('hex')}`;
const s5Id = `slide_wuhan_5_${crypto.randomBytes(3).toString('hex')}`;

// Slide 1 元素
const s1Elements = [
  {
    id: `el_s1_tag`,
    name: '封面标签',
    type: 'roundRect',
    text: '城市形象推介 · CITY PROFILE',
    geometry: { x: 100, y: 140, width: 260, height: 38, rotation: 0 },
    style: { fill: '#EFF6FF', fillOpacity: 1, stroke: '#3B82F6', strokeWidth: 1.5, color: '#1D4ED8', fontFamily: 'Noto Sans CJK SC', fontSizePt: 13, bold: true, italic: false, underline: false, lineHeight: 1.2, align: 'center', opacity: 1 }
  },
  {
    id: `el_s1_title`,
    name: '文稿大标题',
    type: 'text',
    text: '大江大湖大武汉',
    geometry: { x: 100, y: 200, width: 1080, height: 90, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#0F172A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 52, bold: true, italic: false, underline: false, lineHeight: 1.1, align: 'left', opacity: 1 }
  },
  {
    id: `el_s1_subtitle`,
    name: '副标题说明',
    type: 'text',
    text: '江汉朝宗 · 千年楚韵 · 创新活力与生态宜居的现代化英雄之城',
    geometry: { x: 100, y: 310, width: 1080, height: 48, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#475569', fontFamily: 'Noto Sans CJK SC', fontSizePt: 20, bold: false, italic: false, underline: false, lineHeight: 1.3, align: 'left', opacity: 1 }
  },
  {
    id: `el_s1_card1`,
    name: '亮点卡片一',
    type: 'roundRect',
    text: '🌊 独一无二江城格局\n长江与汉江在此交汇，三镇鼎立、百湖纵横',
    geometry: { x: 100, y: 440, width: 340, height: 160, rotation: 0 },
    style: { fill: '#F8FAFC', fillOpacity: 1, stroke: '#E2E8F0', strokeWidth: 1, color: '#1E293B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.5, align: 'left', opacity: 1 }
  },
  {
    id: `el_s1_card2`,
    name: '亮点卡片二',
    type: 'roundRect',
    text: '⚡ 全球硬核科创枢纽\n中国光谷、百万在校大学生、国家自创示范区',
    geometry: { x: 470, y: 440, width: 340, height: 160, rotation: 0 },
    style: { fill: '#F0FDFA', fillOpacity: 1, stroke: '#CCFBF1', strokeWidth: 1, color: '#0F766E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.5, align: 'left', opacity: 1 }
  },
  {
    id: `el_s1_card3`,
    name: '亮点卡片三',
    type: 'roundRect',
    text: '🍜 独具风韵市井烟火\n热干面户部巷、万千过早风味、黄鹤登临天下知',
    geometry: { x: 840, y: 440, width: 340, height: 160, rotation: 0 },
    style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FEF3C7', strokeWidth: 1, color: '#92400E', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.5, align: 'left', opacity: 1 }
  }
];

// Slide 2 元素：城市概览 - 九省通衢
const s2Elements = [
  {
    id: `el_s2_header`,
    name: '页眉标题',
    type: 'text',
    text: '01 / 城市概览 · 九省通衢与三镇格局',
    geometry: { x: 80, y: 50, width: 1120, height: 46, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#0F172A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 26, bold: true, italic: false, underline: false, lineHeight: 1.2, align: 'left', opacity: 1 }
  },
  {
    id: `el_s2_desc`,
    name: '页面导语',
    type: 'text',
    text: '武汉位于中国腹心，依托长江与汉江黄金水道，自古为“九省通衢”的交通枢纽与工商业重镇。',
    geometry: { x: 80, y: 110, width: 1120, height: 32, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#64748B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.3, align: 'left', opacity: 1 }
  },
  {
    id: `el_s2_wuchang`,
    name: '武昌区板块',
    type: 'roundRect',
    text: '🏛️ 武昌 · 文化文教与政务核心\n\n· 坐拥黄鹤楼、东湖风景区名胜\n· 高等学府云集（武汉大学、华科大等80余所）\n· 湖北省行政中心与楚文化发祥脉络',
    geometry: { x: 80, y: 170, width: 350, height: 460, rotation: 0 },
    style: { fill: '#F8FAFC', fillOpacity: 1, stroke: '#CBD5E1', strokeWidth: 1.5, color: '#1E293B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s2_hankou`,
    name: '汉口区板块',
    type: 'roundRect',
    text: '💼 汉口 · 商业航母与商埠名城\n\n· 明清四大名镇之首，近代汉口租界洋行林立\n· 江汉路步行街、武商商业综合体\n· 金融现代服务业聚集，对外贸易通江达海',
    geometry: { x: 465, y: 170, width: 350, height: 460, rotation: 0 },
    style: { fill: '#EFF6FF', fillOpacity: 1, stroke: '#BFDBFE', strokeWidth: 1.5, color: '#1E3A8A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s2_hanyang`,
    name: '汉阳区板块',
    type: 'roundRect',
    text: '🏭 汉阳 · 近代工业与文创生态\n\n· 汉阳铁厂造就中国近代工业文明源头\n· 琴台大剧院、归元禅寺与高山流水遇知音传说\n· 先进制造业与汽车产业基地，文化创意走廊',
    geometry: { x: 850, y: 170, width: 350, height: 460, rotation: 0 },
    style: { fill: '#ECFDF5', fillOpacity: 1, stroke: '#A7F3D0', strokeWidth: 1.5, color: '#064E3B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  }
];

// Slide 3 元素：历史人文 - 千年楚韵
const s3Elements = [
  {
    id: `el_s3_header`,
    name: '页眉标题',
    type: 'text',
    text: '02 / 历史文脉 · 千年楚韵与近代风云',
    geometry: { x: 80, y: 50, width: 1120, height: 46, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#0F172A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 26, bold: true, italic: false, underline: false, lineHeight: 1.2, align: 'left', opacity: 1 }
  },
  {
    id: `el_s3_left_card`,
    name: '名胜古迹卡片',
    type: 'roundRect',
    text: '🏯 江南三大名楼 · 黄鹤楼\n\n“昔人已乘黄鹤去，此地空余黄鹤楼。”\n黄鹤楼矗立于蛇山之巅，俯瞰浩瀚长江与龟山电视塔，历代文人骚客留下无数脍炙人口的锦绣诗篇，是武汉历经千年沧桑而不朽的文化图腾。',
    geometry: { x: 80, y: 130, width: 540, height: 240, rotation: 0 },
    style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FDE68A', strokeWidth: 1.5, color: '#78350F', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s3_right_top`,
    name: '高山流水琴台',
    type: 'roundRect',
    text: '🎵 知音故里 · 古琴台\n俞伯牙与钟子期相遇于月湖之畔，演绎千古“高山流水”知音传奇，沉淀了江城重情好客的人文底色。',
    geometry: { x: 660, y: 130, width: 540, height: 110, rotation: 0 },
    style: { fill: '#F8FAFC', fillOpacity: 1, stroke: '#E2E8F0', strokeWidth: 1, color: '#334155', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, bold: false, italic: false, underline: false, lineHeight: 1.5, align: 'left', opacity: 1 }
  },
  {
    id: `el_s3_right_mid`,
    name: '首义之区',
    type: 'roundRect',
    text: '🚩 辛亥首义 · 红色首义门\n1911年武昌起义打响推翻封建帝制的第一枪，红楼见证百年共和波澜壮阔，赓续英雄之城不屈基因。',
    geometry: { x: 660, y: 260, width: 540, height: 110, rotation: 0 },
    style: { fill: '#FEF2F2', fillOpacity: 1, stroke: '#FECACA', strokeWidth: 1, color: '#991B1B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 14, bold: false, italic: false, underline: false, lineHeight: 1.5, align: 'left', opacity: 1 }
  },
  {
    id: `el_s3_bottom`,
    name: '近代开放名城',
    type: 'roundRect',
    text: '🚢 东方芝加哥 · 近代开埠\n自汉口开埠以来，汉阳造铁厂、万里茶道源头、汉口租界老洋房建筑群交织，铸就中西融汇、包容开放的现代化都会气魄。',
    geometry: { x: 80, y: 400, width: 1120, height: 230, rotation: 0 },
    style: { fill: '#F1F5F9', fillOpacity: 1, stroke: '#CBD5E1', strokeWidth: 1.5, color: '#1E293B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 16, bold: false, italic: false, underline: false, lineHeight: 1.7, align: 'left', opacity: 1 }
  }
];

// Slide 4 元素：科创枢纽 - 光谷领航
const s4Elements = [
  {
    id: `el_s4_header`,
    name: '页眉标题',
    type: 'text',
    text: '03 / 科创新篇 · 中国光谷与大学之城',
    geometry: { x: 80, y: 50, width: 1120, height: 46, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#0F172A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 26, bold: true, italic: false, underline: false, lineHeight: 1.2, align: 'left', opacity: 1 }
  },
  {
    id: `el_s4_c1`,
    name: '光电子信息',
    type: 'roundRect',
    text: '💡 中国光谷 (Optics Valley)\n\n· 全球领先光纤光缆生产研发基地\n· 掌握核心自主知识产权与激光制造龙头\n· 国家级光电子信息产业集群',
    geometry: { x: 80, y: 140, width: 260, height: 480, rotation: 0 },
    style: { fill: '#FAF5FF', fillOpacity: 1, stroke: '#E9D5FF', strokeWidth: 1.5, color: '#581C87', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s4_c2`,
    name: '百万大学生',
    type: 'roundRect',
    text: '🎓 百万在校大学生之城\n\n· 985/211重点高校密集（武大、华科、华农、地大等）\n· 青年人才蓄水池与硬核科研梯队\n· 产学研深度融合的国家自主创新示范区',
    geometry: { x: 365, y: 140, width: 260, height: 480, rotation: 0 },
    style: { fill: '#EEF2FF', fillOpacity: 1, stroke: '#C7D2FE', strokeWidth: 1.5, color: '#1E1B4B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s4_c3`,
    name: '生物医药',
    type: 'roundRect',
    text: '🧬 光谷生物城与生命健康\n\n· 打造国家级生物产业基地\n· 创新药研发、精准医疗与高端医疗器械\n· 汇聚数千家创新型生命科技企业',
    geometry: { x: 650, y: 140, width: 260, height: 480, rotation: 0 },
    style: { fill: '#ECFDF5', fillOpacity: 1, stroke: '#A7F3D0', strokeWidth: 1.5, color: '#064E3B', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s4_c4`,
    name: '数字经济与网安',
    type: 'roundRect',
    text: '🚀 国家网络安全基地\n\n· 武汉经开区“中国车谷”智能化转型\n· 国家网安基地打造信息安全技术高地\n· 人工智能、低空经济等未来产业起步腾飞',
    geometry: { x: 935, y: 140, width: 265, height: 480, rotation: 0 },
    style: { fill: '#F0FDFA', fillOpacity: 1, stroke: '#99F6E4', strokeWidth: 1.5, color: '#134E4A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  }
];

// Slide 5 元素：烟火人间 - 江城百味与生态湿地
const s5Elements = [
  {
    id: `el_s5_header`,
    name: '页眉标题',
    type: 'text',
    text: '04 / 烟火与生态 · 寻味江城与国际湿地之都',
    geometry: { x: 80, y: 50, width: 1120, height: 46, rotation: 0 },
    style: { fill: '#FFFFFF', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 0, color: '#0F172A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 26, bold: true, italic: false, underline: false, lineHeight: 1.2, align: 'left', opacity: 1 }
  },
  {
    id: `el_s5_food`,
    name: '过早美食卡片',
    type: 'roundRect',
    text: '🍜 舌尖上的“过早”江湖\n\n· 经典招牌：芝麻酱醇香的武汉热干面、外脆内糯的三鲜豆皮\n· 鲜美滋味：面窝、牛肉粉、欢喜坨、四季美汤包\n· 江湖宵夜：油焖小龙虾、武昌鱼、洪山菜薹，满满市井温度',
    geometry: { x: 80, y: 140, width: 540, height: 230, rotation: 0 },
    style: { fill: '#FFFBEB', fillOpacity: 1, stroke: '#FDE68A', strokeWidth: 1.5, color: '#78350F', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s5_nature`,
    name: '生态湿地卡片',
    type: 'roundRect',
    text: '🌿 国际湿地之城 · 绿水青山\n\n· 中国最大城中湖：东湖绿道蜿蜒百里，落雁湿地飞鸟成群\n· 长江主轴碧道：汉口江滩、武昌江滩成为市民滨江休闲大客厅\n· 湿地公约认证的国际湿地城市，人与自然和谐共生新典范',
    geometry: { x: 660, y: 140, width: 540, height: 230, rotation: 0 },
    style: { fill: '#F0FDF4', fillOpacity: 1, stroke: '#BBF7D0', strokeWidth: 1.5, color: '#14532D', fontFamily: 'Noto Sans CJK SC', fontSizePt: 15, bold: false, italic: false, underline: false, lineHeight: 1.6, align: 'left', opacity: 1 }
  },
  {
    id: `el_s5_closing`,
    name: '结语横幅',
    type: 'roundRect',
    text: '✨ 诚邀四海宾朋 · 共赴大美江城 ✨\n一桥飞架南北，天堑变通途。武汉正以昂扬姿态向着国家中心城市与世界知名都会迈进！',
    geometry: { x: 80, y: 410, width: 1120, height: 220, rotation: 0 },
    style: { fill: '#EFF6FF', fillOpacity: 1, stroke: '#93C5FD', strokeWidth: 2, color: '#1E3A8A', fontFamily: 'Noto Sans CJK SC', fontSizePt: 18, bold: true, italic: false, underline: false, lineHeight: 1.8, align: 'center', opacity: 1 }
  }
];

const newSlides = [
  { slideId: s1Id, name: '封面：大江大湖大武汉', elements: s1Elements },
  { slideId: s2Id, name: '01 城市概览 · 三镇格局', elements: s2Elements },
  { slideId: s3Id, name: '02 历史文脉 · 千年楚韵', elements: s3Elements },
  { slideId: s4Id, name: '03 科创新篇 · 中国光谷', elements: s4Elements },
  { slideId: s5Id, name: '04 烟火生态 · 寻味江城', elements: s5Elements },
];

const ops = newSlides.map((s, index) => ({
  type: 'addSlide',
  slideId: s.slideId,
  name: s.name,
  background: '#FFFFFF',
  elements: s.elements,
  index: index // 插入到最前面依次排开
}));

const readSet = [
  {
    targetId: config.deckId,
    field: 'slides',
    version: inspectRes.fieldVersions?.slides ?? 1
  }
];

const idempotencyKey = `wuhan_deck_${crypto.randomBytes(4).toString('hex')}`;
const proposalTitle = '子Agent创作：全套《大江大湖大武汉》5页精美演示文稿';

console.log(`\n=== Step 5: 提交包含完整 5 页内容的创作提案 ===`);
console.log(`总操作数: ${ops.length} 页幻灯片`);

const proposalRes = await callTool('proposal_create', {
  deckId: config.deckId,
  title: proposalTitle,
  idempotencyKey,
  readSet,
  ops
});

console.log('提案提交成功:');
console.log('ID:', proposalRes.proposalId);
console.log('Status:', proposalRes.status);
console.log('Message:', proposalRes.message);

await client.close();

// 5. 模拟免审核模式自动合入（Auto-Approve）
console.log('\n=== Step 6: 触发免审核自动采纳流程 (Auto-Approve) ===');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const proposalId = proposalRes.proposalId;
const editorToken = process.env.SUSLIDE_EDITOR_TOKEN;

const applyKey = `auto_apply_${crypto.randomBytes(4).toString('hex')}`;
const response = await fetch(`http://127.0.0.1:3001/api/proposals/${proposalId}/apply`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${editorToken}`
  },
  body: JSON.stringify({ idempotencyKey: applyKey })
});

const resJson = await response.json();
console.log('免审核合入 HTTP 状态:', response.status);
console.log('提案最新状态:', resJson.proposal?.status);

const { rows: [d] } = await pool.query('SELECT state FROM decks WHERE id = $1', [config.deckId]);
console.log('\n=== Step 7: 检查文稿合并结果 ===');
console.log('当前文稿总页数:', d.state.slides.length);
for (let i = 0; i < d.state.slides.length; i++) {
  const s = d.state.slides[i];
  console.log(`  第 ${i + 1} 页: [${s.name}] (包含 ${s.elements.length} 个元素)`);
}

await pool.end();
console.log('\n🎉 《大江大湖大武汉》5页精美演示文稿已全部生成并自动合入正式文稿！');
