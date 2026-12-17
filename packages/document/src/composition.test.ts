import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  contrastRatio,
  defaultStyle,
  dependenciesFor,
  diagnoseDeck,
  DocumentError,
  layoutWarnings,
  makeElement,
  measureFontText,
  newDeck,
  qualityContent,
  validateDeck,
  type Deck,
  type Operation,
} from './index.ts';
import {
  buildPresentationPlan,
  compositionDomains,
  domainProfiles,
  planChartCreate,
  planDiagramCreate,
  planSlideCreate,
  planSlideLayout,
  planSlideRepair,
  planTableCreate,
  reviewPresentation,
  type CompactPage,
} from './composition.ts';

function buildTwentyMixedPages(): CompactPage[] {
  return [
    {
      layout: 'cover',
      title: '2026 智慧城市低碳交通升级年度报告',
      subtitle: '公共交通电动化、信号协同与慢行网络建设成效评估',
      kicker: '年度专题汇报',
      body: ['编制部门：城市交通研究院', '统计周期：2025Q1—2026Q4'],
      notes: '开场点明本报告聚焦低碳交通三大抓手：公交电动化、路口信号协同与慢行接驳闭环。',
    },
    {
      layout: 'agenda',
      title: '报告主线涵盖总体指标、分项成效、机制协同与推进时序',
      body: [
        '总体成效：核心减排与通行效率双达标',
        '分项进展：电动化、智能信号与慢行接驳数据拆解',
        '治理协同：跨部门数据闭环与技术选型对比',
        '实施路径：分片区建设预算与三阶段里程碑',
      ],
      notes: '向评审专家说明四部分结构及前后证据衔接关系。',
    },
    {
      layout: 'metrics',
      title: '核心运行指标全面达成年度规划目标',
      metrics: [
        { value: '92.4%', label: '公交新能源占比', detail: '较上年提升 8.6 个百分点' },
        { value: '18.5%', label: '主干道高峰延误降幅', detail: '覆盖 360 个联网信控路口' },
        { value: '146 万吨', label: '年度碳减排总量', detail: '经第三方核证口径核算' },
        { value: '86.0%', label: '轨道站点慢行接驳率', detail: '500 米半径接驳设施全覆盖' },
      ],
      body: ['四项核心指标均优于年初批复基线，高峰通勤平均耗时缩短 6.4 分钟。'],
      source: '市交通运行监测中心 2026 年度统计公报',
      notes: '重点解读延误降幅与碳减排两项结果指标的统计边界。',
    },
    {
      layout: 'data',
      title: '近四季公共交通客运分担率稳步攀升',
      body: ['轨道与地面公交联动优化后，高峰绿色出行分担率连续四个季度增长。', '第四季度达到 64.2%，创历史新高。'],
      chart: {
        kind: 'line',
        title: '绿色出行分担率季度走势（%）',
        categories: ['2026Q1', '2026Q2', '2026Q3', '2026Q4'],
        series: [
          { name: '绿色出行分担率', values: [58.1, 60.4, 62.5, 64.2] },
          { name: '规划基准线', values: [57.0, 58.5, 60.0, 61.5] },
        ],
        valueTitle: '占比(%)',
      },
      source: '城市客运刷卡与信令融合监测平台（2026Q1-Q4）',
      notes: '说明 Q3 至 Q4 增幅来自新开通微循环接驳线与换乘优惠政策叠加。',
    },
    {
      layout: 'data',
      title: '四大片区新能源公交车队置换进度均衡推进',
      body: ['中心片区与东部科创片区已率先突破 95%。', '北部工业片区受场站电力扩容周期影响，将于明年一季度收官。'],
      chart: {
        kind: 'bar',
        title: '各片区清洁能源车辆投入量（辆）',
        categories: ['中心片区', '东部片区', '南部片区', '西部片区', '北部片区'],
        series: [
          { name: '纯电动公交', values: [1420, 1180, 960, 890, 750] },
          { name: '氢能示范线', values: [120, 160, 80, 60, 140] },
        ],
        valueTitle: '车辆数',
      },
      source: '市公交集团装备台账（截至 2026 年 11 月）',
      notes: '补充北部片区两座枢纽变电站增容工程进展。',
    },
    {
      layout: 'data',
      title: '干线协调信控改造带动车均延误下降与通行量同步提升',
      chart: {
        kind: 'combo',
        title: '改造走廊高峰小时流量与延误对比',
        categories: ['东西轴线', '南北中轴', '环科大道', '滨江通道', '空港快线'],
        series: [
          { name: '小时通行量(百辆)', values: [48, 52, 43, 39, 45], plotKind: 'bar' },
          { name: '路口车均延误(秒)', values: [34, 31, 29, 27, 25], plotKind: 'line', markers: true },
        ],
      },
      source: '交警支队智能信控平台实测周报（2026 年第 45 周）',
      notes: '柱线组合图直观展示流量上升同时延误反而下降的协同收益。',
    },
    {
      layout: 'data',
      title: '交通碳减排贡献以公交电动化与轨道分流为主体',
      body: ['公交与出租电动化合计贡献 65% 减排量。', '慢行接驳与智慧信控贡献其余 35%，边际成本更低。'],
      chart: {
        kind: 'pie',
        title: '年度减排量构成占比（%）',
        categories: ['公交电动化', '巡游与网约电动化', '轨道客流分流', '智慧信控降怠速', '慢行骑行替代'],
        series: [{ name: '减排贡献占比', values: [38, 27, 17, 10, 8] }],
      },
      source: '市生态环境局移动源减排核算专报（2026）',
      notes: '各项占比之和严格为 100%，核证方法遵循国家温室气体自愿减排方法学。',
    },
    {
      layout: 'data',
      title: '重点走廊慢行骑行道改造满意度横向排名',
      chart: {
        kind: 'horizontalBar',
        title: '市民骑行体验满意度得分（百分制）',
        categories: ['滨水绿道走廊', '高新园区环线', '老城林荫慢行带', '大学城接驳线', '枢纽站前大道'],
        series: [{ name: '满意度得分', values: [93.5, 91.0, 88.6, 89.8, 86.4] }],
      },
      source: '第三方市民出行抽样调查（N=12,000，2026Q4）',
      notes: '针对站前大道非机动车驻车拥挤痛点将在下一阶段扩建地下停车区。',
    },
    {
      layout: 'data',
      title: '分片区低碳交通专项投资与分项预算平衡表',
      table: {
        headers: ['项目分类', '工程投资(万)', '设备投资(万)', '合计(万)', '执行率'],
        rows: [
          ['公交充电枢纽改造', '12000', '8000', '20000', '96.5%'],
          ['氢能加注示范站', '4500', '3500', '8000', '92.0%'],
          ['场站建设小计', '16500', '11500', '28000', '95.2%'],
          ['全域信控联网升级', '3200', '6800', '10000', '98.0%'],
          ['慢行绿道连续贯通', '9800', '2200', '12000', '94.0%'],
          ['总计', '29500', '20500', '50000', '95.5%'],
        ],
      },
      source: '市财政局专项债与城建资金执行台账（2026Q4）',
      notes: '表内纵向分项小计（16500+3200+9800=29500）及横向行合计均严格配平。',
    },
    {
      layout: 'section',
      kicker: 'PART 02',
      title: '治理架构升级与技术方案选型对比',
      subtitle: '从单点设施改造走向路网级感知—决策—控制闭环',
      notes: '过渡到第二部分，聚焦技术路线权衡与多部门运行机制。',
    },
    {
      layout: 'comparison',
      title: '新一代区域自适应信控较传统定时配时具备显著优势',
      columns: [
        {
          title: '传统单点定时方案',
          items: [
            '配时更新周期按季度人工标定，难以应对突发客流',
            '相邻路口缺乏绿波协调，干线二次排队频发',
            '公交优先依赖人工经验，准点率波动较大',
          ],
        },
        {
          title: '全域车路云自适应方案',
          items: [
            '融合雷视与浮动车轨迹，分钟级动态滚动寻优',
            '干线双向绿波自动联动，停车次数下降 24%',
            '内置准点偏差触发式公交优先，平均提速 14%',
          ],
        },
      ],
      source: '城市交通数字孪生实验室对比评测报告（2026）',
      notes: '强调新方案复用既有前端杆件，单路口改造成本降低 32%。',
    },
    {
      layout: 'process',
      title: '交通信号与公交调度实时闭环控制链路',
      steps: [
        { title: '1. 多源路况感知', detail: '雷视一体机与公交车载定位秒级接入' },
        { title: '2. 状态融合诊断', detail: '识别排队溢出、瓶颈转移与班次晚点' },
        { title: '3. 协同配时寻优', detail: '干线绿波与公交优先相位联合求解' },
        { title: '4. 边缘信控下发', detail: '安全校验后下发路口机并回传效果' },
      ],
      body: ['端到端控制闭环延迟小于 3 秒，断网场景下边缘节点自动降级为安全本地配时。'],
      source: '《智慧路口统一接入与边缘协同技术规范 v2.1》',
      notes: '四个步骤通过原生连接箭头串联，支持在编辑器内拖拽调整。',
    },
    {
      layout: 'process',
      title: '跨部门低碳交通治理分层架构',
      diagram: {
        kind: 'hierarchy',
        direction: 'vertical',
        nodes: [
          { key: 'root', label: '市低碳交通联席调度专班', detail: '统筹目标考核与资金平衡' },
          { key: 'bus', label: '公交与轨道运营组', detail: '线网优化与时刻协同' },
          { key: 'signal', label: '公安交管信控组', detail: '绿波干线与优先相位' },
          { key: 'road', label: '城管慢行设施组', detail: '非机动车道连续整治' },
        ],
      },
      source: '市政府办公厅《低碳交通协同工作机制方案》（2026）',
      notes: '层级图使用根节点到三个专项执行组的原生连接箭头。',
    },
    {
      layout: 'columns',
      title: '充电基础设施与慢行空间同步推进双轮保障',
      columns: [
        {
          title: '光储充一体化公交场站',
          items: [
            '利用场站顶棚铺设分布式光伏 42 兆瓦',
            '谷电储能削峰填谷，度电成本下降 0.21 元',
            '夜间智能群充调度，电网冲击降低 35%',
          ],
        },
        {
          title: '全龄友好慢行接驳街区',
          items: [
            '消除轨交出入口 380 处断头路与路缘高差',
            '增设风雨连廊与电子发车屏提升换乘体验',
            '实施机非硬隔离 260 公里保障骑行安全',
          ],
        },
      ],
      source: '市住建委与供电公司联合验收简报（2026Q3）',
      notes: '左右双栏均衡呈现能源侧与空间侧两类基础设施配套。',
    },
    {
      layout: 'picture',
      title: '枢纽站前“轨道+公交+骑行”零距离换乘示范样板',
      body: [
        '出站步行至公交站台距离由 210 米缩短至 45 米。',
        '地面风雨连廊串联共享单车电子围栏停放区。',
        '早高峰换乘疏散效率提升 41%，秩序投诉下降 68%。',
      ],
      assetId: 'asset_station_demo',
      source: '东站综合交通枢纽改造后评估报告（2026.10）',
      notes: '右侧绑定已上传的真实改造实景图资产，支持双击裁剪替换。',
    },
    {
      layout: 'content',
      title: '数据安全、韧性降级与民生无障碍三大底线机制',
      body: [
        '隐私合规：出行轨迹在采集端完成脱敏聚合，严禁留存个人身份标识。',
        '运行韧性：信控中心、区域分中心与路口机三级冗余，故障秒级无感切换。',
        '适老无障碍：过街行人二次安全岛与语音提示覆盖率提升至 100%。',
        '公众监督：开放重点走廊月度通行体检报告，吸纳市民点位微改造建议。',
      ],
      source: '市大数据局网络安全审查意见及无障碍环境评估（2026）',
      notes: '回应评审常见的安全合规与弱势群体出行公平性关切。',
    },
    {
      layout: 'data',
      title: '各运营主体年度服务质量与能耗考核对照表',
      table: {
        headers: ['考核维度', '第一客运公司', '第二客运公司', '东部公交公司', '轨道运营公司'],
        rows: [
          ['首末班准点率', '99.2%', '98.9%', '99.4%', '99.9%'],
          ['百公里电耗降幅', '6.8%', '6.2%', '7.4%', '5.1%'],
          ['万车公里有责投诉', '0.18', '0.21', '0.15', '0.09'],
          ['乘客综合满意度', '92.6', '91.4', '93.8', '95.1'],
        ],
      },
      source: '市交通委 2026 年度公共交通服务质量考评通报',
      notes: '四家骨干运营企业核心服务指标全部达到优秀档基准。',
    },
    {
      layout: 'timeline',
      title: '2027—2028 下一步深化扩面三阶段推进时序',
      steps: [
        { title: '2027H1 扩面攻坚', detail: '外围新城 180 个路口完成自适应联网改造' },
        { title: '2027H2 枢纽提质', detail: '完成 12 座重点轨道大站零距离慢行微枢纽改造' },
        { title: '2028H1 车网互动', detail: '公交场站 V2G 反向调峰规模达到 50 兆瓦' },
        { title: '2028H2 全域评估', detail: '建成市域绿色出行比例 70% 标杆示范区' },
      ],
      source: '《城市综合交通体系十五五近期建设行动计划（草案）》',
      notes: '四个时间节点通过原生箭头串联，下方卡片明确每阶段可量化交付物。',
    },
    {
      layout: 'metrics',
      title: '2028 远期建设预期综合社会与经济效益',
      metrics: [
        { value: '70%+', label: '绿色出行目标比例', detail: '中心城区高峰期稳步达成' },
        { value: '220 万吨', label: '年均碳减排潜力', detail: '较 2025 基线再增 50%' },
        { value: '12 分钟', label: '通勤圈平均节省', detail: '惠及日均 680 万出行人次' },
      ],
      source: '城市交通规划院宏观仿真模型预测（2026.11）',
      notes: '总结远期投入产出比，呼应开篇低碳与便民双重目标。',
    },
    {
      layout: 'closing',
      title: '构建更低碳、更高效、更有温度的城市出行体系',
      subtitle: '恳请各位专家审议指正 · 城市交通研究院',
      body: ['联系人：综合规划组', '核证资料编号：CTRI-2026-AR08'],
      notes: '致谢并准备回答关于资金分担、北部场站扩容进度及极端天气应急预案的提问。',
    },
  ];
}

test('八大领域模板对比度达标，presentation_plan 支持多页蓝图与空白页/受限范围识别', () => {
  for (const domain of compositionDomains) {
    const spec = domainProfiles[domain];
    const c = spec.theme.colors;
    assert.ok(contrastRatio(c.heading, c.background) >= 4.5, `${domain} heading vs background`);
    assert.ok(contrastRatio(c.text, c.background) >= 4.5, `${domain} text vs background`);
    assert.ok(contrastRatio(c.heading, c.softAccent) >= 4.5, `${domain} heading vs softAccent`);
    assert.ok(contrastRatio(c.text, c.softAccent) >= 4.5, `${domain} text vs softAccent`);

    const plan = buildPresentationPlan({ topic: '年度总结', domain, pageCount: 12 });
    assert.equal(plan.pageTemplates.length, 12);
    assert.equal(plan.pageTemplates[0].layout, 'cover');
    assert.equal(plan.pageTemplates[11].layout, 'closing');
  }

  const blankDeck = newDeck('deck_plan', '空白演示', 'slide_init');
  const fullPlan = buildPresentationPlan({ topic: '路演汇报', domain: 'pitch', pageCount: 6 }, { deck: blankDeck });
  assert.equal(fullPlan.scope?.reusesFirstBlankSlide, true);
  assert.deepEqual(fullPlan.scope?.reusableBlankSlideIds, ['slide_init']);

  const scopedPlan = buildPresentationPlan(
    { topic: '局部页规划', domain: 'tech', pageCount: 1 },
    { deck: blankDeck, allowedSlideIds: ['slide_init'] },
  );
  assert.equal(scopedPlan.scope?.pageLimited, true);
  assert.equal(scopedPlan.scope?.reusesFirstBlankSlide, false);
});

test('单次 planSlideCreate 生成真实 20 页混合演示：复用首张空白页、单批低 op 数、零排版警告且通过审查', () => {
  const initial = newDeck('deck_urban_20', '新建文稿', 'slide_blank_1');
  const pages = buildTwentyMixedPages();
  const planned = planSlideCreate(
    initial,
    {
      domain: 'urban',
      deckTitle: '2026 智慧城市低碳交通升级年度报告',
      footerText: '城市交通研究院 · 2026 年度专题汇报',
      showSlideNumber: true,
      pages,
    },
    { seed: 'draft_urban:batch_20' },
  );

  // Reuses initial blank slide instead of leaving a 21st blank slide, and keeps ops under 40 (1 chunk).
  assert.equal(planned.deck.slides.length, 20);
  assert.deepEqual(planned.reusedSlideIds, ['slide_blank_1']);
  assert.equal(planned.createdSlideIds.length, 19);
  assert.equal(planned.chunks.length, 1);
  assert.ok(planned.totalOps <= 40, `Expected compact op count <= 40, got ${planned.totalOps}`);

  validateDeck(planned.deck);
  assert.deepEqual(layoutWarnings(planned.deck, measureFontText), []);

  const diagnosis = diagnoseDeck(planned.deck, { profile: 'general', measure: measureFontText });
  assert.equal(diagnosis.counts.errors, 0, JSON.stringify(diagnosis.issues.filter(i => i.severity === 'error')));

  const review = reviewPresentation(
    planned.deck,
    { expectedPages: 20, requireSource: true, requireNotes: true, profile: 'general' },
    initial,
  );
  assert.equal(review.passed, true, JSON.stringify(review.introduced));
  assert.equal(review.summary.pageCountMatched, true);
  assert.equal(review.summary.slidesWithNotes, 20);
  assert.ok(review.summary.nativeCharts >= 5);
  assert.ok(review.summary.nativeTables >= 2);
  assert.ok(review.summary.nativeArrows >= 9);
  assert.ok(review.resolved.some(f => f.id.includes('blank_slide')));
  assert.ok(review.manualReviewLimitations.length >= 3);

  // Deterministic seed yields identical operations for idempotent retries.
  const repeated = planSlideCreate(
    initial,
    {
      domain: 'urban',
      deckTitle: '2026 智慧城市低碳交通升级年度报告',
      footerText: '城市交通研究院 · 2026 年度专题汇报',
      showSlideNumber: true,
      pages,
    },
    { seed: 'draft_urban:batch_20' },
  );
  assert.deepEqual(repeated.chunks, planned.chunks);
});

test('原生图表、表格与多形态箭头流程图构造器单独调用合法且不覆盖已有内容', () => {
  let deck = newDeck('deck_components', '组件测试', 's1');
  const addSlides: Operation[] = [
    { type: 'addSlide', slideId: 's2', name: '表格页' },
    { type: 'addSlide', slideId: 's3', name: '中心辐射图' },
  ];
  deck = applyBatch(deck, { idempotencyKey: 'init_slides', ops: addSlides, readSet: dependenciesFor(deck, addSlides) }).deck;

  const chartPlan = planChartCreate(
    deck,
    {
      slideId: 's1',
      slideTitle: '研发投入与专利产出双增长',
      takeaways: ['研发费用年复合增长 22%', '核心发明专利授权量翻倍'],
      kind: 'combo',
      title: '2023-2026 研发投入与专利量',
      categories: ['2023', '2024', '2025', '2026'],
      series: [
        { name: '研发投入(千万)', values: [120, 148, 182, 220] },
        { name: '发明专利(件)', values: [35, 48, 66, 84] },
      ],
      source: '企业年报审计附注（2026）',
      notes: '说明投入转化滞后周期约 9 个月。',
    },
    { seed: 'chart_seed' },
  );
  deck = chartPlan.deck;
  assert.ok(deck.slides[0].elements.some(e => e.id === chartPlan.objectId && e.chart?.options.kind === 'combo'));
  assert.deepEqual(layoutWarnings(deck, measureFontText), []);

  // Attempting to overwrite s1's occupied content area or existing title is rejected.
  assert.throws(
    () =>
      planChartCreate(deck, {
        slideId: 's1',
        slideTitle: '试图篡改已有标题',
        kind: 'bar',
        title: '冲突图表',
        categories: ['A', 'B'],
        series: [{ name: 'S', values: [1, 2] }],
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'CONTENT_EXISTS',
  );

  const tablePlan = planTableCreate(
    deck,
    {
      slideId: 's2',
      slideTitle: '季度区域营收汇总',
      headers: ['区域', '上半年(万)', '下半年(万)', '合计(万)'],
      rows: [
        ['华东区', '320', '380', '700'],
        ['华南区', '210', '290', '500'],
        ['总计', '530', '670', '1200'],
      ],
      bandedRows: true,
      source: '财务结算系统（2026）',
      notes: '核对华东与华南分项加总无误。',
    },
    { seed: 'table_seed' },
  );
  deck = tablePlan.deck;
  assert.ok(deck.slides[1].elements.some(e => e.id === tablePlan.objectId && e.table?.rows.length === 4));

  const diagramPlan = planDiagramCreate(
    deck,
    {
      slideId: 's3',
      title: '统一数据中台核心枢纽关系',
      kind: 'hub',
      direction: 'horizontal',
      nodes: [
        { key: 'core', label: '实时数据总线', detail: '统一 Schema 与权限审计' },
        { key: 'crm', label: '客户交易域' },
        { key: 'supply', label: '供应链履约域' },
        { key: 'bi', label: '经营决策看板' },
        { key: 'ai', label: '智能预测引擎' },
      ],
      edges: [
        { from: 'crm', to: 'core', endArrow: true },
        { from: 'supply', to: 'core', endArrow: true },
        { from: 'core', to: 'bi', endArrow: true },
        { from: 'core', to: 'ai', endArrow: true },
      ],
      source: '数据平台架构委员会文档 v3.0',
      notes: '上游业务域汇入核心总线后分发至分析与预测下游。',
    },
    { seed: 'diag_seed' },
  );
  deck = diagramPlan.deck;
  assert.equal(diagramPlan.nodeIds.length, 5);
  assert.equal(diagramPlan.connectorIds.length, 4);
  const lines = deck.slides[2].elements.filter(e => e.type === 'line');
  assert.equal(lines.length, 4);
  assert.ok(lines.every(l => l.connector && 'objectId' in l.connector.start && 'objectId' in l.connector.end && l.connector.endArrow));
  validateDeck(deck);
  assert.deepEqual(layoutWarnings(deck, measureFontText), []);
});

test('已有内容文稿追加页面不覆盖原页；受限页授权仅可填写授权空白页且越界零写入', () => {
  let deck = newDeck('deck_existing', '存量文稿', 's_keep');
  const seedOp: Operation[] = [
    {
      type: 'addElement',
      slideId: 's_keep',
      element: makeElement({ id: 'keep_title', type: 'text', name: '标题', text: '必须保留的既有页面内容' }),
    },
    { type: 'addSlide', slideId: 's_scoped_blank', name: '待填授权页', elements: [] },
  ];
  deck = applyBatch(deck, { idempotencyKey: 'seed', ops: seedOp, readSet: dependenciesFor(deck, seedOp) }).deck;

  // Full-deck slide_create appends without touching non-empty slide 1.
  const appended = planSlideCreate(deck, {
    pages: [{ title: '新增总结页', body: ['不改动原有第一页与第二页'], notes: '新增页备注', source: '内部纪要' }],
  });
  assert.equal(appended.reusedSlideIds.length, 0);
  assert.equal(appended.deck.slides.length, 3);
  assert.equal(appended.deck.slides[0].elements[0].text, '必须保留的既有页面内容');

  // Targeting non-empty slideId explicitly is rejected.
  assert.throws(
    () => planSlideCreate(deck, { pages: [{ slideId: 's_keep', title: '禁止覆盖' }] }),
    (err: unknown) => err instanceof DocumentError && err.code === 'SLIDE_NOT_EMPTY',
  );

  // Page-scoped agent authorized only on ['s_scoped_blank'] fills it in-place without addSlide or global ops.
  const scopedView: Deck = { ...deck, slides: deck.slides.filter(s => s.id === 's_scoped_blank') };
  const scopedPlan = planSlideCreate(
    scopedView,
    {
      pages: [
        {
          layout: 'comparison',
          title: '授权单页内的方案对比',
          columns: [
            { title: '方案甲', items: ['部署简单，两周上线'] },
            { title: '方案乙', items: ['吞吐更高，支持多活'] },
          ],
          source: '架构评审记录',
          notes: '受限 Agent 在授权空白页内完成创作。',
        },
      ],
    },
    { allowedSlideIds: ['s_scoped_blank'], seed: 'scoped_1' },
  );
  assert.deepEqual(scopedPlan.reusedSlideIds, ['s_scoped_blank']);
  assert.ok(scopedPlan.chunks.every(c => c.ops.every(op => 'slideId' in op && op.slideId === 's_scoped_blank' && op.type !== 'addSlide')));

  // Page-scoped agent cannot set deck theme or add more slides than authorized blank slides.
  assert.throws(
    () =>
      planSlideCreate(
        scopedView,
        { domain: 'tech', pages: [{ title: '越权改主题' }] },
        { allowedSlideIds: ['s_scoped_blank'] },
      ),
    (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_SCOPE',
  );
  assert.throws(
    () =>
      planSlideCreate(
        scopedView,
        { pages: [{ title: '第一页' }, { title: '超出授权数量的第二页' }] },
        { allowedSlideIds: ['s_scoped_blank'] },
      ),
    (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_SCOPE',
  );
});

test('slide_layout 与 slide_repair 在重排及修复溢出/小字号/对齐时严格保留全部文字与数据', () => {
  let deck = newDeck('deck_repair', '重排与修复', 's1');
  const ops: Operation[] = [
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 't1',
        type: 'text',
        name: '标题',
        text: '保留原始结论标题',
        geometry: { x: -20, y: 60, width: 900, height: 80, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 16, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'b1',
        type: 'text',
        name: '左栏',
        text: '第一行事实数据 420 万\n第二行关键约束\n第三行交付节点',
        geometry: { x: 100, y: 240, width: 500, height: 24, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 22 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'b2',
        type: 'text',
        name: '右栏',
        text: '右栏对照事实 580 万\n右栏完整口径保留',
        geometry: { x: 650, y: 260, width: 450, height: 120, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20 },
      }),
    },
  ];
  deck = applyBatch(deck, { idempotencyKey: 'seed_bad', ops, readSet: dependenciesFor(deck, ops) }).deck;
  const originalFingerprint = qualityContent(deck);

  const repaired = planSlideRepair(deck, { slideId: 's1', profile: 'business' });
  assert.ok(repaired.fixedCount >= 2);
  assert.equal(repaired.contentPreserved, true);
  assert.equal(qualityContent(repaired.deck), originalFingerprint);
  assert.equal(diagnoseDeck(repaired.deck, { profile: 'business' }).counts.errors, 0);

  const relaid = planSlideLayout(repaired.deck, { slideId: 's1', layout: 'columns' });
  assert.equal(qualityContent(relaid.deck), originalFingerprint);
  assert.equal(relaid.deck.slides[0].layout?.type, 'columns');
  assert.deepEqual(layoutWarnings(relaid.deck, measureFontText), []);
});

test('presentation_review 精准识别页数、来源、备注、空项、重复、小计合计不一致，并区分原有与新增问题', () => {
  let baseline = newDeck('deck_audit', '基线文稿', 's_old');
  const oldOps: Operation[] = [
    {
      type: 'addElement',
      slideId: 's_old',
      element: makeElement({
        id: 'old_title',
        type: 'text',
        name: '标题',
        text: '基线遗留问题页',
        geometry: { x: 88, y: 56, width: 900, height: 80, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 34, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_old',
      element: makeElement({
        id: 'old_empty_box',
        type: 'text',
        name: '遗留空文本框',
        text: '',
        geometry: { x: 88, y: 200, width: 400, height: 80, rotation: 0 },
      }),
    },
  ];
  baseline = applyBatch(baseline, { idempotencyKey: 'base', ops: oldOps, readSet: dependenciesFor(baseline, oldOps) }).deck;

  // Add two new slides in draft with intentional defects: bad table subtotal/total, duplicate title, missing source/notes, and YoY column that must NOT false-positive.
  const draftCreated = planSlideCreate(baseline, {
    pages: [
      {
        layout: 'data',
        title: '重复的业务核算标题',
        table: {
          headers: ['业务线', 'Q1收入(万)', 'Q2收入(万)', '合计(万)', '同比增长'],
          rows: [
            ['企业服务', '120', '180', '300', '+25%'],
            ['政务服务', '80', '120', '200', '+15%'],
            ['核心业务小计', '210', '300', '500', '+21%'], // 120+80=200 != 210 (vertical subtotal error & horizontal row error 210+300=510 != 500)
            ['海外业务', '50', '70', '120', '+40%'],
            ['总计', '250', '390', '620', '+24%'], // Q2: 180+120+70=370 != 390 (grand total error)
          ],
        },
      },
      {
        layout: 'content',
        title: '重复的业务核算标题',
        body: ['重复要点文本用于核验重复检测机制', '重复要点文本用于核验重复检测机制'],
      },
    ],
  }).deck;

  const review = reviewPresentation(
    draftCreated,
    { expectedPages: 5, requireSource: true, requireNotes: true, profile: 'business' },
    baseline,
  );
  assert.equal(review.mode, 'draft_vs_formal');
  assert.equal(review.passed, false);
  assert.equal(review.summary.pageCountMatched, false);

  // Pre-existing empty box on s_old stays in `existing`, NOT in `introduced`.
  assert.ok(review.existing.some(f => f.slideId === 's_old' && f.kind === 'empty-content'));
  assert.ok(!review.introduced.some(f => f.slideId === 's_old' && f.id.includes('old_empty_box')));

  // Newly introduced findings capture page-count, missing-source, missing-notes, duplicate-content, and data-sum-mismatch.
  const kinds = new Set(review.introduced.map(f => f.kind));
  for (const expectedKind of ['page-count', 'missing-source', 'missing-notes', 'duplicate-content', 'data-sum-mismatch'] as const) {
    assert.ok(kinds.has(expectedKind), `Missing expected finding kind: ${expectedKind}`);
  }
  const mathFindings = review.introduced.filter(f => f.kind === 'data-sum-mismatch');
  assert.ok(mathFindings.some(f => f.evidence.includes('Q1收入(万)') && f.evidence.includes('核心业务小计')));
  assert.ok(mathFindings.some(f => f.evidence.includes('Q2收入(万)') && f.evidence.includes('总计')));
  assert.ok(mathFindings.some(f => f.title.includes('横向行合计')));
  assert.ok(!mathFindings.some(f => f.evidence.includes('同比增长')), 'Rate/YoY columns must not be summed');
});

test('独立文本框“全年合计（万元）”与附近数值 585 对比单系列季度图表 [120,150,145,180]（实际 595）精准告警且不误报增长率与百分比', () => {
  let mismatchDeck = newDeck('deck_standalone_kpi', '季度营收独立卡片核对', 's_kpi');
  const kpiOps: Operation[] = [
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'lbl_annual_total',
        type: 'text',
        name: '全年合计标签',
        text: '全年合计（万元）',
        geometry: { x: 88, y: 188, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'val_annual_total',
        type: 'text',
        name: '全年合计数值',
        text: '585',
        geometry: { x: 88, y: 244, width: 280, height: 64, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 32, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'lbl_growth_rate',
        type: 'text',
        name: '增长率标签',
        text: '同比增长率',
        geometry: { x: 88, y: 340, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'val_growth_rate',
        type: 'text',
        name: '增长率数值',
        text: '+18.5%',
        geometry: { x: 88, y: 394, width: 280, height: 56, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 26, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'lbl_pct_share',
        type: 'text',
        name: '百分比占比标签',
        text: '下半年占比（%）',
        geometry: { x: 88, y: 482, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_kpi',
      element: makeElement({
        id: 'val_pct_share',
        type: 'text',
        name: '百分比占比数值',
        text: '54.6%',
        geometry: { x: 88, y: 536, width: 280, height: 56, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 26, bold: true },
      }),
    },
  ];
  mismatchDeck = applyBatch(mismatchDeck, {
    idempotencyKey: 'seed_kpi_boxes',
    ops: kpiOps,
    readSet: dependenciesFor(mismatchDeck, kpiOps),
  }).deck;

  mismatchDeck = planChartCreate(
    mismatchDeck,
    {
      slideId: 's_kpi',
      slideTitle: '2026 各季度营收与全年业绩达成',
      kind: 'bar',
      title: '2026 年各季度营收（万元）',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: '季度营收（万元）', values: [120, 150, 145, 180] }],
      source: '财务结算中心 2026 年度快报',
      notes: '四季度分项实际加总为 595 万元，用于验证独立文本框标称 585 万元时的不一致提示。',
    },
    { seed: 'kpi_chart_mismatch' },
  ).deck;

  validateDeck(mismatchDeck);
  assert.deepEqual(layoutWarnings(mismatchDeck, measureFontText), []);

  const mismatchReview = reviewPresentation(mismatchDeck, {
    expectedPages: 1,
    requireSource: true,
    requireNotes: true,
    profile: 'business',
  });
  assert.equal(mismatchReview.passed, false);
  const sumFindings = mismatchReview.existing.filter(f => f.kind === 'data-sum-mismatch');
  assert.equal(sumFindings.length, 1);
  assert.ok(sumFindings[0].evidence.includes('全年合计（万元）'));
  assert.ok(sumFindings[0].evidence.includes('585'));
  assert.ok(sumFindings[0].evidence.includes('595'));
  assert.ok(sumFindings[0].objectIds?.includes('lbl_annual_total'));
  assert.ok(sumFindings[0].objectIds?.includes('val_annual_total'));
  assert.ok(!sumFindings.some(f => f.evidence.includes('增长率') || f.evidence.includes('占比')));

  // When standalone total matches 595 and adjacent growth-rate / percentage boxes even share a similar numeric magnitude, zero false positives occur.
  let cleanDeck = newDeck('deck_standalone_clean', '季度核对无误与比率不误报', 's_ok');
  const cleanOps: Operation[] = [
    {
      type: 'addElement',
      slideId: 's_ok',
      element: makeElement({
        id: 'ok_lbl_total',
        type: 'text',
        name: '全年合计标签',
        text: '全年合计（万元）',
        geometry: { x: 88, y: 188, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_ok',
      element: makeElement({
        id: 'ok_val_total',
        type: 'text',
        name: '全年合计正确数值',
        text: '595',
        geometry: { x: 88, y: 244, width: 280, height: 64, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 32, bold: true },
      }),
    },
    { type: 'addSlide', slideId: 's_rates_only', name: '增长率与百分比卡片页' },
    {
      type: 'addElement',
      slideId: 's_rates_only',
      element: makeElement({
        id: 'rate_lbl_growth',
        type: 'text',
        name: '合计增长率标签',
        text: '全年合计增长率（%）',
        geometry: { x: 88, y: 196, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_rates_only',
      element: makeElement({
        id: 'rate_val_growth',
        type: 'text',
        name: '合计增长率纯数字文本',
        text: '95.5',
        geometry: { x: 88, y: 252, width: 280, height: 60, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 30, bold: true },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_rates_only',
      element: makeElement({
        id: 'rate_lbl_pct',
        type: 'text',
        name: '核心占比标签',
        text: '核心渠道占比',
        geometry: { x: 88, y: 360, width: 280, height: 48, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 20 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's_rates_only',
      element: makeElement({
        id: 'rate_val_pct',
        type: 'text',
        name: '核心占比百分比文本',
        text: '92.0%',
        geometry: { x: 88, y: 416, width: 280, height: 56, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 26, bold: true },
      }),
    },
  ];
  cleanDeck = applyBatch(cleanDeck, {
    idempotencyKey: 'seed_clean_boxes',
    ops: cleanOps,
    readSet: dependenciesFor(cleanDeck, cleanOps),
  }).deck;

  cleanDeck = planChartCreate(
    cleanDeck,
    {
      slideId: 's_ok',
      slideTitle: '2026 各季度营收与全年合计核对一致',
      kind: 'bar',
      title: '2026 年各季度营收（万元）',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: '季度营收（万元）', values: [120, 150, 145, 180] }],
      source: '财务结算中心 2026 年报',
      notes: '全年合计 595 万元与四季度加总严格一致。',
    },
    { seed: 'kpi_chart_ok' },
  ).deck;

  cleanDeck = planChartCreate(
    cleanDeck,
    {
      slideId: 's_rates_only',
      slideTitle: '2026 分季度新增门店数量（家）',
      kind: 'bar',
      title: '各季度新增门店（家）',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: '新增门店（家）', values: [22, 24, 25, 26] }],
      source: '渠道拓展部 2026 年度台账',
      notes: '季度新增门店加总为 97 家，左侧增长率 95.5% 与占比 92.0% 不应被误判为合计不一致。',
    },
    { seed: 'kpi_chart_rates' },
  ).deck;

  const cleanReview = reviewPresentation(cleanDeck, {
    expectedPages: 2,
    requireSource: true,
    requireNotes: true,
    profile: 'business',
  });
  assert.deepEqual(
    cleanReview.existing.filter(f => f.kind === 'data-sum-mismatch'),
    [],
  );
  assert.equal(cleanReview.passed, true, JSON.stringify(cleanReview.existing));
});
