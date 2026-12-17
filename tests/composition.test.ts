import { stopTestServer } from './stop-test-server.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import zlib from 'node:zlib';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { defaultStyle, dependenciesFor, makeElement, qualityContent, type Deck, type Operation } from '@suslide/document';
import { taskTools } from '../apps/api/src/codex.ts';
import type { CompactPage } from '../packages/document/src/composition.ts';

const uid = () => randomUUID().replaceAll('-', '');
const database = 'suslide_composition_' + uid();
const root = fs.mkdtempSync(path.join(tmpdir(), 'mappt-composition-'));
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });

let db: pg.Client;
let server: ChildProcess;
let base: string;
type User = { id: string; cookie: string; workspaceId: string };
let owner: User;
const clients: Client[] = [];

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, sum]);
}

function makeSolidPngBase64(width = 16, height = 16): string {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(height * rowSize);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 3;
      raw[p] = 59;
      raw[p + 1] = 99;
      raw[p + 2] = 230;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

async function until(check: () => Promise<boolean>, message: string) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(message);
}

async function request(user: User | null, route: string, body?: unknown, status = 200) {
  const r = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
      ...(user ? { Cookie: user.cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  assert.equal(r.status, status, JSON.stringify(data));
  return { data, r };
}

async function account(name: string): Promise<User> {
  const { data, r } = await request(null, '/api/auth/register', {
    username: 'comp_' + uid().slice(0, 14),
    name,
    password: 'Test-' + uid(),
  });
  return {
    id: data.user.id,
    cookie: r.headers.get('set-cookie')!.split(';')[0],
    workspaceId: data.user.defaultWorkspaceId,
  };
}

async function agent(deck: Deck, slideIds: string[] | null = null) {
  const credential = (await request(owner, `/api/decks/${deck.id}/agents`, { name: 'Composition Agent', slideIds })).data;
  const client = new Client({ name: 'composition-test', version: '1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + credential.token } },
    }),
  );
  clients.push(client);
  return { client, credential };
}

async function tool(client: Client, name: string, args: Record<string, unknown>, expectError = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(Boolean(result.isError), expectError, JSON.stringify(result));
  const textPart = (result.content as { type: string; text?: string }[]).find(item => item.type === 'text');
  return JSON.parse(textPart!.text!);
}

async function editDeck(deck: Deck, ops: Operation[]): Promise<Deck> {
  return (
    await request(owner, `/api/decks/${deck.id}/operations`, {
      idempotencyKey: 'edit_' + uid(),
      ops,
      readSet: dependenciesFor(deck, ops),
    })
  ).data.deck;
}

function makeTwentyBusinessPages(realAssetId: string): CompactPage[] {
  return [
    {
      layout: 'cover',
      title: '2026 企业级智能制造平台年度经营与发布汇报',
      subtitle: '核心经营指标、产线数字化成效、架构升级与下一年度路线图',
      kicker: '年度经营复盘',
      body: ['汇报部门：智能制造事业部', '核算口径：2026 财年经审计数据'],
      notes: '封面介绍年度汇报背景、参与事业部与数据审计基准。',
    },
    {
      layout: 'agenda',
      title: '本次汇报围绕经营结果、客户价值、技术演进与预算规划展开',
      body: [
        '经营总览：营收、毛利与续约率全面超额完成',
        '业务拆解：分行业增长图表与区域核算明细表',
        '技术突破：边缘云协同架构、新旧方案对比与现场实景',
        '未来规划：2027 关键里程碑与研发资源配置',
      ],
      notes: '概述四大板块结构，明确数据均来自财务与生产实测系统。',
    },
    {
      layout: 'metrics',
      title: '年度四大北极星经营指标均优于预算目标',
      metrics: [
        { value: '12.8 亿元', label: '年度确认营收', detail: '同比增长 34.2%' },
        { value: '118%', label: '净收入留存率(NDR)', detail: '头部客户持续增购模块' },
        { value: '99.95%', label: '工业云服务可用性', detail: '全年零重大生产中断' },
        { value: '26.4 天', label: '标准产线交付周期', detail: '较上年缩短 11.6 天' },
      ],
      body: ['规模增长与交付效率同步改善，毛利率稳步提升至 64.5%。'],
      source: '集团财务审计年报及交付运营看板（2026FY）',
      notes: '重点解释交付周期缩短得益于标准化连接器与预置行业模板。',
    },
    {
      layout: 'data',
      title: '四个季度经常性订阅收入占比持续攀升',
      body: ['订阅收入增速显著快于一次性实施服务。', 'Q4 订阅收入达 2.45 亿元。'],
      chart: {
        kind: 'line',
        title: '季度订阅与实施服务收入走势（百万元）',
        categories: ['2026Q1', '2026Q2', '2026Q3', '2026Q4'],
        series: [
          { name: '订阅收入', values: [165, 192, 218, 245] },
          { name: '实施收入', values: [105, 113, 122, 120] },
        ],
        valueTitle: '百万元',
      },
      source: '财务 ERP 收入分部台账（2026Q1-Q4）',
      notes: '订阅占比在 Q4 已达 67.1%，现金流可预测性大幅增强。',
    },
    {
      layout: 'data',
      title: '装备制造与新能源行业领跑客户签单增长',
      body: ['新能源与高端装备贡献逾六成新增合同额。'],
      chart: {
        kind: 'bar',
        title: '重点行业年度签约金额对比（百万元）',
        categories: ['高端装备', '新能源电池', '汽车零部件', '精密电子', '医药化工'],
        series: [
          { name: '2025签约额', values: [240, 210, 185, 160, 125] },
          { name: '2026签约额', values: [340, 320, 245, 215, 160] },
        ],
      },
      source: 'CRM 合同归档统计系统（截至 2026-12-15）',
      notes: '新能源电池头部十强企业已完成七家规模化复制。',
    },
    {
      layout: 'data',
      title: '存量工厂扩产带动单客产线接入数与健康度同步改善',
      chart: {
        kind: 'combo',
        title: '各区域接入产线规模与平均健康得分',
        categories: ['长三角', '珠三角', '京津冀', '成渝经济圈', '中部制造带'],
        series: [
          { name: '接入产线(十条)', values: [86, 74, 52, 46, 42], plotKind: 'bar' },
          { name: '健康度得分', values: [94, 92, 90, 91, 89], plotKind: 'line', markers: true },
        ],
      },
      source: '客户成功平台遥测数据库（2026.12）',
      notes: '健康度高于 90 分的区域续约率均保持在 98% 以上。',
    },
    {
      layout: 'data',
      title: '研发费用重点投向工业大模型质检与边缘实时控制',
      body: ['核心算法与工业底座合计占研发总投入 66%。'],
      chart: {
        kind: 'pie',
        title: '2026 研发投入结构占比（%）',
        categories: ['视觉质检引擎', '边缘控制底座', '低代码工艺流', '行业连接器', '安全合规平台'],
        series: [{ name: '投入占比', values: [36, 30, 16, 10, 8] }],
      },
      source: '研发项目管理与工时核算系统（2026FY）',
      notes: '五项研发方向占比合计 100%，与资本化审计口径一致。',
    },
    {
      layout: 'data',
      title: '五大标准化产品模块客户净推荐值横向评估',
      chart: {
        kind: 'horizontalBar',
        title: '各产品模块客户 NPS 得分',
        categories: ['视觉质检套件', '设备预测维护', '能源碳排管家', '数字排产引擎', '质量追溯中心'],
        series: [{ name: 'NPS得分', values: [72, 68, 65, 63, 70] }],
      },
      source: '年度独立第三方客户满意度调研（样本量 420 家）',
      notes: '排产引擎针对离散制造混线场景将在 Q1 发布约束求解器升级包。',
    },
    {
      layout: 'data',
      title: '各区域分部营收、小计与全口径总计核算表',
      table: {
        headers: ['大区与分部', '订阅营收(万)', '服务营收(万)', '合计(万)', '毛利率'],
        rows: [
          ['华东大区', '32000', '14000', '46000', '66.2%'],
          ['华南大区', '24000', '11000', '35000', '64.8%'],
          ['沿海大区小计', '56000', '25000', '81000', '65.6%'],
          ['华北大区', '14000', '9000', '23000', '62.5%'],
          ['中西部大区', '12000', '12000', '24000', '63.0%'],
          ['总计', '82000', '46000', '128000', '64.5%'],
        ],
      },
      source: '集团合并财务报表分部附注（单位：万元）',
      notes: '沿海小计（56000+25000=81000）与全国总计（82000+46000=128000）纵横均严格闭合。',
    },
    {
      layout: 'section',
      kicker: 'SECTION 02',
      title: '云边协同架构升级与产线落地样板',
      subtitle: '以低延迟边缘底座与标准化实施工艺构筑竞争护城河',
      notes: '进入技术与产品实现章节，展示架构对比、流程图及现场实景。',
    },
    {
      layout: 'comparison',
      title: '云边协同新架构较传统本地烟囱式部署显著降本提效',
      columns: [
        {
          title: '传统驻场烟囱式架构',
          items: [
            '异构 PLC 协议需逐厂定制脚本，联调耗时 3 周以上',
            '质检模型升级依赖人工进厂拷贝，版本碎片化严重',
            '单厂独立配置冗余服务器，硬件投资高昂',
          ],
        },
        {
          title: 'v3.0 云边协同统一底座',
          items: [
            '内置 180+ 工业协议即插即用，产线接入缩短至 2 天',
            '云端训练—边缘灰度热更新闭环，模型周级迭代',
            '轻量化边缘盒子集群化调度，综合硬件成本降低 42%',
          ],
        },
      ],
      source: '工程效能实验室 50 家标杆工厂迁移实测（2026）',
      notes: '对比突出新架构在实施工期、远程运维和硬件 TCO 三方面的代差。',
    },
    {
      layout: 'process',
      title: '工业视觉质检从采集到闭环微调全链路流程',
      steps: [
        { title: '1. 高速线阵采集', detail: '毫秒级触发多光源图像同步捕获' },
        { title: '2. 边缘实时推理', detail: '8ms 内完成缺陷定位与分级判定' },
        { title: '3. PLC 分拣联动', detail: '自动剔除不良品并回写工位工艺参数' },
        { title: '4. 难例回流增量学习', detail: '脱敏难例上云复核并增量下发新权重' },
      ],
      body: ['端到端检测漏检率控制在 0.02% 以内，过检率较传统规则算法下降 75%。'],
      source: '《工业视觉质检系统技术白皮书 v3.0》',
      notes: '四个环节采用原生箭头连接，方便客户按自身产线节拍增删节点。',
    },
    {
      layout: 'process',
      title: '集团总部与多基地工厂分层技术架构',
      diagram: {
        kind: 'hierarchy',
        direction: 'vertical',
        nodes: [
          { key: 'hq', label: '集团经营与工艺指挥云', detail: '跨基地产能协同与全局算法仓' },
          { key: 'f1', label: '苏州精密智造基地', detail: '24 条全自动 SMT 产线' },
          { key: 'f2', label: '合肥新能源模组基地', detail: '18 条电芯装配与检测线' },
          { key: 'f3', label: '重庆汽配压铸基地', detail: '16 台大型压铸岛能耗智控' },
        ],
      },
      source: '多基地集团客户参考架构手册（2026）',
      notes: '树状分层图通过原生连接箭头连接集团云与三大制造基地。',
    },
    {
      layout: 'picture',
      title: '标杆客户黑灯车间数字孪生中控示范现场',
      body: [
        '单班巡检人力由 18 人减少至 4 人远程值守。',
        '设备综合效率(OEE)由 76.5% 提升至 88.2%。',
        '单位产值综合能耗同比下降 14.3%。',
      ],
      assetId: realAssetId,
      source: '华东示范工厂联合验收报告（2026Q3）',
      notes: '右侧图框引用本次已上传的真实 PNG 资产 ID，严禁虚构素材。',
    },
    {
      layout: 'columns',
      title: '生态伙伴赋能体系与信息安全合规双支柱建设',
      columns: [
        {
          title: '区域集成商伙伴赋能',
          items: [
            '认证实施工程师突破 1,600 人，覆盖 28 个工业城市',
            '开放标准 SDK 与工艺组件市场，伙伴交付占比达 45%',
            '建立联合仿真测试中心缩短方案验证周期',
          ],
        },
        {
          title: '工业数据安全与合规',
          items: [
            '通过等保三级与 ISO 27001 / IEC 62443 双重认证',
            '核心工艺配方支持客户本地密钥独享加密存储',
            '全链路操作留痕满足汽车与医药行业审计追溯',
          ],
        },
      ],
      source: '生态合作部与安全合规部年度报告（2026）',
      notes: '伙伴生态解决规模扩张人力瓶颈，安全合规打消头部大客户顾虑。',
    },
    {
      layout: 'content',
      title: '客户复购驱动力集中于跨产线扩建与碳排合规新模块',
      body: [
        '老客扩线：首年试点 2 条产线后，次年平均扩展至 9.5 条产线。',
        '模块交叉销售：62% 的质检客户在半年内增购设备预测维护或能耗管理套件。',
        '供应链带动：链主企业推广带动上下游 130 余家配套商标准化接入。',
        '低流失保障：深度嵌入生产执行闭环后，年化客户流失率仅 1.8%。',
      ],
      source: '客户生命周期价值队列分析（2024-2026 Cohort）',
      notes: '解释 118% NDR 背后的具体扩展路径与队列留存数据。',
    },
    {
      layout: 'data',
      title: '2027 财年研发与市场资源预算配置平衡表',
      table: {
        headers: ['预算科目', '上半年预算(万)', '下半年预算(万)', '合计(万)', '占总预算比'],
        rows: [
          ['核心底座与AI研发', '9500', '10500', '20000', '50%'],
          ['行业解决方案团队', '4200', '4800', '9000', '22.5%'],
          ['渠道生态与品牌市场', '3300', '3700', '7000', '17.5%'],
          ['客户成功与安全运维', '1900', '2100', '4000', '10%'],
          ['总计', '18900', '21100', '40000', '100%'],
        ],
      },
      source: '集团预算委员会 2027FY 批复草案',
      notes: '各项预算上下半年加总、纵向总计 40000 万及占比 100% 全部核对一致。',
    },
    {
      layout: 'timeline',
      title: '2027 年度产品演进与国际化拓展四大里程碑',
      steps: [
        { title: '2027Q1 求解器升级', detail: '发布万级工序秒级重排产引擎 v3.2' },
        { title: '2027Q2 东南亚交付', detail: '在泰国与越南落地海外制造合规节点' },
        { title: '2027Q3 零样本质检', detail: '上线冷启动少样本工业视觉大模型' },
        { title: '2027Q4 生态大会', detail: '伙伴自研行业工艺包突破 300 个' },
      ],
      source: '产品战略委员会 2027 年度路线图',
      notes: '时间线四节点以原生连接箭头串联，里程碑目标均已绑定季度 OKR。',
    },
    {
      layout: 'metrics',
      title: '2027 财年关键经营目标指引',
      metrics: [
        { value: '17.5 亿元', label: '营收目标指引', detail: '预期同比增长 36%+' },
        { value: '72%+', label: '订阅收入占比', detail: '持续优化收入质量结构' },
        { value: '15%', label: '营业利润率目标', detail: '规模效应带动盈利加速释放' },
      ],
      source: '董事会 2027 财年经营计划纲要',
      notes: '说明目标指引建立在存量续约与已锁定在手订单基础之上。',
    },
    {
      layout: 'closing',
      title: '以坚实工业智能底座陪伴制造业高质量跃升',
      subtitle: '感谢审阅 · 欢迎针对 2027 预算与路线图提出宝贵意见',
      body: ['汇报人：智能制造事业部管理团队', '文档归档号：IMBU-2026-FINAL'],
      notes: '总结核心结论并进入董事会问答环节。',
    },
  ];
}

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = '/' + database;
  db = new pg.Client({ connectionString: url.toString() });
  await db.connect();

  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  base = 'http://127.0.0.1:' + port;

  fs.writeFileSync(path.join(root, 'auth.json'), '{}', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'config.toml'), 'model="fixture-model"\n');
  const log = fs.openSync(path.join(root, 'server.log'), 'a', 0o600);
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/index.ts'], {
    env: {
      ...process.env,
      DATABASE_URL: url.toString(),
      API_PORT: String(port),
      SUSLIDE_CODEX_PROFILE_DIR: root,
    },
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  await until(async () => {
    if (server.exitCode !== null) throw new Error('Isolated composition API exited: ' + root);
    try {
      return (await fetch(base + '/health')).ok;
    } catch {
      return false;
    }
  }, 'API not ready');
  owner = await account('Composition Owner');
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await stopTestServer(server);
  await db?.end();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  } finally {
    await admin.end();
  }
});

test('八个高层创作与审查工具均已注册进 taskTools 与 MCP 服务，且 Schema 精简不撑爆上下文', async () => {
  const expectedNewTools = [
    'presentation_plan',
    'slide_create',
    'diagram_create',
    'chart_create',
    'table_create',
    'slide_layout',
    'slide_repair',
    'presentation_review',
  ];
  for (const name of expectedNewTools) {
    assert.ok(taskTools.includes(name), `taskTools missing ${name}`);
  }

  const deck: Deck = (await request(owner, '/api/decks', { title: '工具发现校验' })).data;
  const { client } = await agent(deck);
  const listed = await client.listTools();
  const byName = new Map(listed.tools.map(t => [t.name, t]));
  for (const name of [...expectedNewTools, 'draft_begin', 'draft_update', 'draft_finish', 'proposal_create', 'presentation_inspect']) {
    assert.ok(byName.has(name), `MCP listTools missing ${name}`);
  }
  const newToolsPayloadSize = expectedNewTools.reduce((sum, name) => sum + JSON.stringify(byName.get(name)).length, 0);
  assert.ok(newToolsPayloadSize < 28000, `Expected compact tool schemas (<28KB), got ${newToolsPayloadSize} bytes`);
});

test('少数 MCP 调用一次完成真实 20 页混合演示创作、幂等重试、审查、预览、审阅合入、PPTX 导出与单步撤销', async () => {
  const deck: Deck = (await request(owner, '/api/decks', { title: '新建空白稿' })).data;
  const initialSlideId = deck.slides[0].id;
  const { client } = await agent(deck);

  // Upload a real PNG image asset so the picture slide binds an authentic assetId.
  const uploaded = await tool(client, 'image_upload', {
    deckId: deck.id,
    name: 'factory-center.png',
    mime: 'image/png',
    data: makeSolidPngBase64(24, 16),
  });
  assert.ok(uploaded.id);

  const plan = await tool(client, 'presentation_plan', {
    deckId: deck.id,
    topic: '2026 企业级智能制造平台年度经营与发布汇报',
    domain: 'business',
    pageCount: 20,
  });
  assert.equal(plan.pageTemplates.length, 20);
  assert.equal(plan.scope.reusesFirstBlankSlide, true);

  const draft = await tool(client, 'draft_begin', {
    deckId: deck.id,
    title: '一次生成 20 页智能制造年度汇报',
    idempotencyKey: 'begin_20',
  });

  const pages = makeTwentyBusinessPages(uploaded.id);
  const created = await tool(client, 'slide_create', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'batch_create_20',
    domain: 'business',
    deckTitle: '2026 企业级智能制造平台年度汇报',
    footerText: '智能制造事业部 · 2026 年度经营汇报',
    showSlideNumber: true,
    pages,
  });

  assert.equal(created.duplicate, false);
  assert.equal(created.stepsUsed, 1);
  assert.equal(created.slideCount, 20);
  assert.deepEqual(created.reusedSlideIds, [initialSlideId]);
  assert.equal(created.createdSlideIds.length, 19);
  assert.equal(created.warnings.length, 0);

  // Formal deck MUST remain untouched (1 blank page) while building draft.
  const formalDuringBuild: Deck = (await request(owner, `/api/decks/${deck.id}`)).data;
  assert.equal(formalDuringBuild.revision, 1);
  assert.equal(formalDuringBuild.slides.length, 1);
  assert.equal(formalDuringBuild.slides[0].elements.length, 0);

  // Duplicate request with same idempotencyKey returns idempotent summary without adding duplicate pages.
  const retried = await tool(client, 'slide_create', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'batch_create_20',
    domain: 'business',
    deckTitle: '2026 企业级智能制造平台年度汇报',
    footerText: '智能制造事业部 · 2026 年度经营汇报',
    showSlideNumber: true,
    pages,
  });
  assert.equal(retried.duplicate, true);
  assert.equal(retried.version, created.version);
  assert.equal(retried.slideCount, 20);

  // Same idempotencyKey with different content fails with IDEMPOTENCY_MISMATCH.
  const mismatch = await tool(
    client,
    'slide_create',
    {
      deckId: deck.id,
      draftId: draft.draftId,
      idempotencyKey: 'batch_create_20',
      pages: [{ title: '篡改同幂等键请求' }],
    },
    true,
  );
  assert.equal(mismatch.code, 'IDEMPOTENCY_MISMATCH');

  // Review draft: verifies 20 pages, sources, notes, native charts/tables/arrows, and math totals.
  const review = await tool(client, 'presentation_review', {
    deckId: deck.id,
    draftId: draft.draftId,
    expectedPages: 20,
    requireSource: true,
    requireNotes: true,
    profile: 'business',
  });
  assert.equal(review.passed, true, JSON.stringify(review.introduced));
  assert.equal(review.summary.slideCount, 20);
  assert.equal(review.summary.pageCountMatched, true);
  assert.equal(review.summary.slidesWithNotes, 20);
  assert.equal(review.summary.nativeCharts, 5);
  assert.equal(review.summary.nativeTables, 2);
  assert.ok(review.summary.nativeArrows >= 9);
  assert.ok(review.manualReviewLimitations.length >= 3);

  // Render real PNG preview for a chart slide and the uploaded-image slide in the draft.
  for (const previewSlideId of [created.slideIds[5], created.slideIds[11], created.slideIds[13]]) {
    const previewRes = await client.callTool({
      name: 'slide_preview',
      arguments: { deckId: deck.id, slideId: previewSlideId, draftId: draft.draftId },
    });
    assert.equal(Boolean(previewRes.isError), false);
    const imgPart = (previewRes.content as { type: string; data?: string }[]).find(c => c.type === 'image');
    assert.ok(imgPart?.data && Buffer.from(imgPart.data, 'base64').subarray(0, 4).equals(Buffer.from([137, 80, 78, 71])));
  }

  // Finish draft -> enters pending review -> apply once -> export PPTX -> single-step undo!
  const finished = await tool(client, 'draft_finish', {
    deckId: deck.id,
    draftId: draft.draftId,
    expectedVersion: created.version,
    idempotencyKey: 'finish_20',
  });
  assert.equal(finished.status, 'pending');

  const applied = (
    await request(owner, `/api/proposals/${draft.proposalId}/apply`, {
      idempotencyKey: 'apply_20_' + uid(),
      expectedVersion: finished.version,
    })
  ).data;
  assert.equal(applied.deck.revision, 2);
  assert.equal(applied.deck.slides.length, 20);

  const pptxRes = await fetch(`${base}/api/decks/${deck.id}/export.pptx`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(pptxRes.status, 200);
  const pptxBytes = Buffer.from(await pptxRes.arrayBuffer());
  assert.ok(pptxBytes.length > 10000 && pptxBytes[0] === 0x50 && pptxBytes[1] === 0x4b);

  const undone: Deck = (
    await request(owner, `/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, {
      idempotencyKey: 'undo_20_' + uid(),
    })
  ).data.deck;
  assert.equal(undone.slides.length, 1);
  assert.equal(undone.slides[0].id, initialSlideId);
  assert.equal(undone.slides[0].elements.length, 0);
});

test('单页组件工具、重排与自动修复协同工作，审查准确区分基线原有问题、已解决问题与草稿新增问题', async () => {
  let deck: Deck = (await request(owner, '/api/decks', { title: '增量组件与审查区分' })).data;
  const s1 = deck.slides[0].id;
  deck = await editDeck(deck, [
    {
      type: 'addElement',
      slideId: s1,
      element: makeElement({
        id: 'legacy_title',
        type: 'text',
        name: '标题',
        text: '基线存量页明确标题',
        geometry: { x: -18, y: 55, width: 900, height: 80, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 16, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: s1,
      element: makeElement({
        id: 'legacy_body',
        type: 'text',
        name: '正文',
        text: '保留的原始业务结论第一条\n保留的原始业务结论第二条\n保留的原始业务结论第三条',
        geometry: { x: 90, y: 210, width: 880, height: 22, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 22 },
      }),
    },
    {
      type: 'addElement',
      slideId: s1,
      element: makeElement({
        id: 'legacy_empty',
        type: 'text',
        name: '历史空框',
        text: '',
        geometry: { x: 90, y: 500, width: 300, height: 50, rotation: 0 },
      }),
    },
    { type: 'addSlide', slideId: 's_diag', name: '流程图页', elements: [] },
    { type: 'addSlide', slideId: 's_chart', name: '图表页', elements: [] },
    { type: 'addSlide', slideId: 's_table', name: '核算表页', elements: [] },
  ]);
  const s1BaselineContent = qualityContent({ ...deck, slides: [deck.slides[0]] });

  const { client } = await agent(deck);
  const draft = await tool(client, 'draft_begin', { deckId: deck.id, title: '组件创作与修复', idempotencyKey: 'cmp_begin' });

  const diag = await tool(client, 'diagram_create', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'mk_diag',
    slideId: 's_diag',
    title: '订单履约自动化四步闭环',
    kind: 'flow',
    nodes: [
      { label: '订单校验', detail: '库存与信用实时预占' },
      { label: '智能波次', detail: '按仓网距离合并拣货' },
      { label: '自动打包', detail: '视觉复核耗材规格' },
      { label: '干线发运', detail: '全链路温控签收回传' },
    ],
    source: '仓储物流系统 SOP v4.2',
    notes: '展示履约主流程节点及原生连接箭头。',
  });
  assert.equal(diag.nodeIds.length, 4);
  assert.equal(diag.connectorIds.length, 3);

  const chartArgs = {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'mk_chart',
    slideId: 's_chart',
    slideTitle: '各仓配中心准时送达率对比',
    takeaways: ['华东与华南中心准时率均超 98%'],
    kind: 'bar',
    title: '四大仓配中心准时达率（%）',
    categories: ['华东仓', '华南仓', '华北仓', '西南仓'],
    series: [{ name: '准时送达率', values: [98.8, 98.2, 96.9, 97.4] }],
    source: 'TMS 运输管理系统（2026Q4）',
    notes: '各仓均达标。',
  };
  const chartCreated = await tool(client, 'chart_create', chartArgs);
  const chartRetry = await tool(client, 'chart_create', chartArgs);
  assert.equal(chartRetry.duplicate, true);
  assert.equal(chartRetry.objectId, chartCreated.objectId);

  // Create a table with an intentional subtotal/total discrepancy so presentation_review catches it as introduced.
  await tool(client, 'table_create', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'mk_bad_table',
    slideId: 's_table',
    slideTitle: '分渠道获客成本与转化人数统计',
    headers: ['渠道', '上半年人数', '下半年人数', '合计'],
    rows: [
      ['直客团队', '120', '180', '300'],
      ['生态渠道', '80', '120', '200'],
      ['小计', '225', '300', '525'], // 120+80=200 != 225
      ['线上自助', '50', '70', '120'],
      ['总计', '250', '370', '620'],
    ],
    source: '营销归因报表（草稿待核）',
    notes: '测试核对小计不一致告警。',
  });

  // Repair s1 layout errors and reflow non-empty content without altering s1 text.
  const repaired = await tool(client, 'slide_repair', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'fix_s1',
    slideId: s1,
    profile: 'business',
  });
  assert.ok(repaired.fixedCount >= 2);
  assert.equal(repaired.contentPreserved, true);

  await tool(client, 'slide_layout', {
    deckId: deck.id,
    draftId: draft.draftId,
    idempotencyKey: 'layout_s1',
    slideId: s1,
    layout: 'content',
    slots: { title: 'legacy_title', body: 'legacy_body' },
  });

  const proposalSnapshot = (await request(owner, `/api/proposals/${draft.proposalId}`)).data;
  assert.equal(qualityContent({ ...proposalSnapshot.draft, slides: [proposalSnapshot.draft.slides[0]] }), s1BaselineContent);

  const review = await tool(client, 'presentation_review', {
    deckId: deck.id,
    draftId: draft.draftId,
    expectedPages: 4,
    requireSource: true,
    requireNotes: true,
    profile: 'business',
  });
  assert.equal(review.mode, 'draft_vs_formal');
  // Legacy empty textbox on s1 is reported under `existing`, NOT `introduced`.
  assert.ok(review.existing.some((f: any) => f.slideId === s1 && f.id.includes('legacy_empty')));
  assert.ok(!review.introduced.some((f: any) => f.id.includes('legacy_empty')));
  // Repaired overflow on s1 is reported under `resolved`.
  assert.ok(review.resolved.some((f: any) => f.slideId === s1 && f.kind === 'layout-warning'));
  // Intentional subtotal mismatch on s_table is reported under `introduced`.
  assert.ok(review.introduced.some((f: any) => f.slideId === 's_table' && f.kind === 'data-sum-mismatch'));
});

test('错误与权限边界：编造图片资产、覆盖非空页、版本冲突与越权页均拒绝且草稿零部分写入', async () => {
  let deck: Deck = (await request(owner, '/api/decks', { title: '权限与原子性校验' })).data;
  const privateSlideId = deck.slides[0].id;
  deck = await editDeck(deck, [
    {
      type: 'addElement',
      slideId: privateSlideId,
      element: makeElement({
        id: 'secret_heading',
        type: 'text',
        name: '标题',
        text: 'CONFIDENTIAL_PRIVATE_SLIDE_991',
      }),
    },
    { type: 'addSlide', slideId: 'scoped_blank', name: '授权空白页', elements: [] },
  ]);

  // 1. Full-deck agent: fabricated assetId on page 2 of a multi-page batch must fail atomically with 0 ops written.
  const { client: fullClient } = await agent(deck);
  const fullDraft = await tool(fullClient, 'draft_begin', {
    deckId: deck.id,
    title: '防编造素材校验',
    idempotencyKey: 'begin_atomic',
  });

  const badAssetErr = await tool(
    fullClient,
    'slide_create',
    {
      deckId: deck.id,
      draftId: fullDraft.draftId,
      idempotencyKey: 'fabricated_asset_batch',
      pages: [
        { title: '合法第一页', body: ['如果部分写入就会残留此页'], source: '内部报告', notes: '备注一' },
        { layout: 'picture', title: '编造素材的第二页', body: ['引用不存在的图片'], assetId: 'asset_fabricated_nonexistent', source: '内部报告', notes: '备注二' },
      ],
    },
    true,
  );
  assert.equal(badAssetErr.code, 'ASSET_NOT_FOUND');
  const afterFailedAsset = await tool(fullClient, 'draft_get', { deckId: deck.id, draftId: fullDraft.draftId });
  assert.equal(afterFailedAsset.operationCount, 0);
  assert.equal(afterFailedAsset.version, fullDraft.version);

  // Stale expectedVersion fails cleanly with zero writes.
  const versionErr = await tool(
    fullClient,
    'slide_create',
    {
      deckId: deck.id,
      draftId: fullDraft.draftId,
      expectedVersion: 99,
      idempotencyKey: 'stale_version',
      pages: [{ title: '过期版本写入' }],
    },
    true,
  );
  assert.equal(versionErr.code, 'DRAFT_VERSION_CONFLICT');

  // Trying to overwrite non-empty privateSlideId fails cleanly with zero writes.
  const overwriteErr = await tool(
    fullClient,
    'slide_create',
    {
      deckId: deck.id,
      draftId: fullDraft.draftId,
      idempotencyKey: 'overwrite_attempt',
      pages: [{ slideId: privateSlideId, title: '试图覆盖非空首页' }],
    },
    true,
  );
  assert.equal(overwriteErr.code, 'SLIDE_NOT_EMPTY');
  assert.equal((await tool(fullClient, 'draft_get', { deckId: deck.id, draftId: fullDraft.draftId })).operationCount, 0);

  // 2. Page-scoped agent authorized ONLY for ['scoped_blank']: never leaks privateSlideId and cannot exceed scope.
  const { client: scopedClient } = await agent(deck, ['scoped_blank']);
  const scopedPlan = await tool(scopedClient, 'presentation_plan', {
    deckId: deck.id,
    topic: '单页局部补充',
    domain: 'tech',
    pageCount: 1,
  });
  assert.equal(scopedPlan.scope.pageLimited, true);
  assert.equal(scopedPlan.scope.authorizedSlideCount, 1);
  assert.ok(!JSON.stringify(scopedPlan).includes('CONFIDENTIAL_PRIVATE_SLIDE_991'));

  const scopedReviewBefore = await tool(scopedClient, 'presentation_review', { deckId: deck.id });
  assert.equal(scopedReviewBefore.summary.slideCount, 1);
  assert.ok(!JSON.stringify(scopedReviewBefore).includes('CONFIDENTIAL_PRIVATE_SLIDE_991'));

  const scopedDraft = await tool(scopedClient, 'draft_begin', {
    deckId: deck.id,
    title: '授权单页创作',
    idempotencyKey: 'scoped_begin',
  });

  // Unauthorized slideId, global theme setting, and exceeding authorized blank page count all fail with AGENT_SCOPE and 0 writes.
  assert.equal(
    (
      await tool(
        scopedClient,
        'chart_create',
        {
          deckId: deck.id,
          draftId: scopedDraft.draftId,
          slideId: privateSlideId,
          title: '越权图表',
          categories: ['A'],
          series: [{ name: 'S', values: [10] }],
        },
        true,
      )
    ).code,
    'AGENT_SCOPE',
  );
  assert.equal(
    (
      await tool(
        scopedClient,
        'slide_create',
        {
          deckId: deck.id,
          draftId: scopedDraft.draftId,
          domain: 'launch',
          pages: [{ title: '越权设置全局主题' }],
        },
        true,
      )
    ).code,
    'AGENT_SCOPE',
  );
  assert.equal(
    (
      await tool(
        scopedClient,
        'slide_create',
        {
          deckId: deck.id,
          draftId: scopedDraft.draftId,
          pages: [{ title: '合法页一' }, { title: '超额新增页二' }],
        },
        true,
      )
    ).code,
    'AGENT_SCOPE',
  );
  assert.equal((await tool(scopedClient, 'draft_get', { deckId: deck.id, draftId: scopedDraft.draftId })).operationCount, 0);

  // Filling the single authorized blank page succeeds cleanly via drafts.updateDraft and can finish for review.
  const scopedCreated = await tool(scopedClient, 'slide_create', {
    deckId: deck.id,
    draftId: scopedDraft.draftId,
    idempotencyKey: 'scoped_ok',
    pages: [
      {
        layout: 'process',
        title: '授权页内的微服务灰度发布流程',
        steps: [
          { title: '金丝雀引流', detail: '1% 流量验证核心指标' },
          { title: '分批放量', detail: '25% -> 50% -> 100% 滚动观察' },
          { title: '全量固化', detail: '清理旧实例并归档变更单' },
        ],
        source: 'SRE 变更管理规范 v2.4',
        notes: '本页仅修改已授权空白页，不影响其他页面。',
      },
    ],
  });
  assert.deepEqual(scopedCreated.reusedSlideIds, ['scoped_blank']);
  const scopedReviewAfter = await tool(scopedClient, 'presentation_review', {
    deckId: deck.id,
    draftId: scopedDraft.draftId,
    expectedPages: 1,
    requireSource: true,
    requireNotes: true,
  });
  assert.equal(scopedReviewAfter.passed, true, JSON.stringify(scopedReviewAfter.introduced));
  assert.ok(!JSON.stringify(scopedReviewAfter).includes('CONFIDENTIAL_PRIVATE_SLIDE_991'));

  const scopedFinished = await tool(scopedClient, 'draft_finish', {
    deckId: deck.id,
    draftId: scopedDraft.draftId,
    expectedVersion: scopedCreated.version,
    idempotencyKey: 'scoped_finish',
  });
  assert.equal(scopedFinished.status, 'pending');
});
