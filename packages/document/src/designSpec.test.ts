import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  buildDeckDesignSpec,
  compareVariantSkeletons,
  createChart,
  createTable,
  defaultStyle,
  dependenciesFor,
  designPlanContentSchema,
  evaluateDeckDesignSpec,
  evaluateDeckVisualHardCheck,
  evaluateSlideDesignSpec,
  evaluateSlideHardCheck,
  extractSlideLayoutSkeleton,
  makeElement,
  newDeck,
  type Deck,
  type ElementInput,
  type Operation,
  type Slide,
} from './index.ts';

function buildMultiSlideDeck(slidesData: { id: string; background?: string; elements: ElementInput[]; notes?: string }[]): Deck {
  const first = slidesData[0] ?? { id: 's1', elements: [] };
  let deck = newDeck('spec_deck', 'v0.6 设计规范单测文稿', first.id);
  const ops: Operation[] = [];
  if (first.background) {
    ops.push({ type: 'setBackground', slideId: first.id, background: first.background, followTheme: null });
  }
  if (first.notes) {
    ops.push({ type: 'setNotes', slideId: first.id, notes: first.notes });
  }
  for (const el of first.elements) {
    ops.push({ type: 'addElement', slideId: first.id, element: el });
  }
  for (let i = 1; i < slidesData.length; i++) {
    const s = slidesData[i];
    ops.push({
      type: 'addSlide',
      slideId: s.id,
      name: `第 ${i + 1} 页`,
      background: s.background ?? '#F8FAFC',
      ...(s.notes ? { notes: s.notes } : {}),
      elements: s.elements,
    });
  }
  if (ops.length > 0) {
    deck = applyBatch(deck, { idempotencyKey: 'seed_spec', ops, readSet: dependenciesFor(deck, ops) }).deck;
  }
  return deck;
}

function makeSlideOnly(id: string, background: string, elements: ElementInput[]): Slide {
  return buildMultiSlideDeck([{ id, background, elements }]).slides[0];
}

test('buildDeckDesignSpec 支持显式与自动整稿节奏编排，覆盖中文科研报告、数据汇报与单页兼容', () => {
  const researchPlan = designPlanContentSchema.parse({
    goal: '阐述多模态蛋白折叠预测模型的机理路径与消融实验结果',
    audience: '计算机与生物信息学术同行评审',
    storyline: '研究假设开场 → 算法机理拓扑 → 对照组定量消融实验 → 总结展望',
    palette: {
      name: '学术深海蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '浅底高对比契合科研图表阅读',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 46,
      slideTitlePt: 32,
      bodyPt: 18,
      rationale: '清晰区分章节结论与实验正文',
    },
    slides: [
      {
        slideId: 's1',
        title: '几何等变注意力驱动的蛋白构象预测',
        intent: '建立课题研究核心命题',
        composition: '左文右景大留白封面',
        evidence: '课题组 2026 年度研究报告',
        keySlide: true,
        candidates: [
          { id: 'ca', label: '左锚点标题', composition: '左标题右分子拓扑', focalType: 'hero' },
          { id: 'cb', label: '顶栏宽景', composition: '顶栏标题下全景', focalType: 'minimal' },
        ],
        selectedCandidateId: 'ca',
      },
      {
        slideId: 's2',
        title: '双通道几何消息传递机理',
        intent: '解释残基图与局部标架协同更新机制',
        composition: '65:35 机理连接拓扑图',
        evidence: '模型架构定义第 2 节',
        rhythm: 'focus',
        compositionType: 'diagram-flow',
        primaryMessage: '双通道消息传递将旋转等变误差降低一个数量级',
        visualRole: '右侧连接拓扑展示编码器到等变更新模块的数据流',
        candidates: [{ id: 'c1', label: '机理流程图', composition: '横向三阶拓扑', focalType: 'diagram' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's3',
        title: 'CASP 基准集对照组与消融实验对比',
        intent: '展示 GDT-TS 与 RMSD 定量对比数据',
        composition: '顶栏结论标题 + 柱状图与消融数据',
        evidence: 'CASP 测试集 N=94 实验记录',
        candidates: [{ id: 'c1', label: '定量柱状图', composition: '实验对照图表', focalType: 'chart' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's4',
        title: '研究局限与下一阶段冷冻电镜联合验证',
        intent: '总结收束并留出答辩讨论空间',
        composition: '高留白收束结论页',
        evidence: '后续实验排期计划',
        candidates: [{ id: 'c1', label: '留白收束', composition: '中央核心展望', focalType: 'minimal' }],
        selectedCandidateId: 'c1',
      },
    ],
  });

  const spec = buildDeckDesignSpec(researchPlan);
  assert.equal(spec.specVersion, 'v0.6');
  assert.equal(spec.domainProfile, 'research');
  assert.equal(spec.isSingleSlide, false);
  assert.equal(spec.slides.length, 4);

  assert.equal(spec.slides[0].rhythm, 'whitespace');
  assert.equal(spec.slides[0].compositionType, 'cover-hero');
  assert.equal(spec.slides[0].rhythmSource, 'inferred');

  assert.equal(spec.slides[1].rhythm, 'focus');
  assert.equal(spec.slides[1].rhythmSource, 'explicit');
  assert.equal(spec.slides[1].compositionType, 'diagram-flow');
  assert.equal(spec.slides[1].primaryMessage, '双通道消息传递将旋转等变误差降低一个数量级');

  assert.equal(spec.slides[2].rhythm, 'information');
  assert.equal(spec.slides[2].compositionType, 'data-evidence');

  assert.equal(spec.slides[3].rhythm, 'whitespace');
  assert.equal(spec.slides[3].compositionType, 'closing-anchor');

  // Single-page cover plan compatibility (no extra multi-page pacing noise)
  const singleCoverPlan = designPlanContentSchema.parse({
    ...researchPlan,
    goal: '2026 季度经营数据汇报封面',
    slides: [researchPlan.slides[0]],
  });
  const singleSpec = buildDeckDesignSpec(singleCoverPlan);
  assert.equal(singleSpec.isSingleSlide, true);
  assert.equal(singleSpec.domainProfile, 'data-report');
  assert.equal(singleSpec.slides.length, 1);

  // Mixed-cue financial report mentioning research terms in body slides must prioritize main goal ('data-report')
  const mixedFinancePlan = designPlanContentSchema.parse({
    ...researchPlan,
    goal: '2026 Q3 财报营收与利润率分析汇报',
    storyline: '结合抽样样本与预测算法基准，复盘季度营收同比增速与毛利走势',
  });
  assert.equal(buildDeckDesignSpec(mixedFinancePlan).domainProfile, 'data-report');
});

test('铺满画布的同色装饰底板与不可见元素在提取版式骨架时提前排除，两页重复标题+正文换色仍稳定检出相邻同构', () => {
  const plan = designPlanContentSchema.parse({
    goal: '产品战略叙事双页对比测试',
    audience: '产品团队',
    storyline: '论点页A → 论点页B',
    palette: {
      name: '清透蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '高对比浅底',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 42,
      slideTitlePt: 30,
      bodyPt: 18,
      rationale: '无衬线现代层级',
    },
    slides: [
      {
        slideId: 'p1',
        title: '边缘节点弹性调度策略',
        intent: '阐述节点冷启动优化',
        composition: '左文右焦点块',
        evidence: '线上集群监控',
        rhythm: 'focus',
        compositionType: 'asymmetric-split',
        candidates: [{ id: 'c1', label: '分栏', composition: '左文右块', focalType: 'split' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 'p2',
        title: '跨区流量容灾切换策略',
        intent: '阐述多活故障收敛时间',
        composition: '左文右焦点块',
        evidence: '容灾演练日志',
        rhythm: 'focus',
        compositionType: 'asymmetric-split',
        candidates: [{ id: 'c2', label: '分栏', composition: '左文右块', focalType: 'split' }],
        selectedCandidateId: 'c2',
      },
    ],
  });

  const baseP1: ElementInput[] = [
    makeElement({
      id: 'p1_t',
      type: 'text',
      name: '标题1',
      text: '边缘节点弹性调度使冷启动耗时降低一半',
      geometry: { x: 88, y: 56, width: 1020, height: 56, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, color: '#0F172A' },
    }),
    makeElement({
      id: 'p1_body',
      type: 'text',
      name: '正文1',
      text: '通过镜像预热与增量层按需挂载，高峰扩缩容响应保持在秒级以内，兼顾资源利用率与稳定性。',
      geometry: { x: 88, y: 168, width: 520, height: 320, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 18, color: '#334155' },
    }),
    makeElement({
      id: 'p1_stage',
      type: 'roundRect',
      name: '右焦点1',
      text: '核心指标：P99 启动 0.8s',
      geometry: { x: 668, y: 168, width: 520, height: 340, rotation: 0 },
      style: { ...defaultStyle, fill: '#DBEAFE', stroke: '#2563EB', strokeWidth: 1, fontFamily: 'Noto Sans SC', fontSizePt: 20, color: '#0F172A' },
    }),
  ];

  // p2 has identical layout coordinates, with swapped palette colors (within spec)
  const baseP2: ElementInput[] = [
    makeElement({
      id: 'p2_t',
      type: 'text',
      name: '标题2',
      text: '跨区流量容灾切换实现零感知故障隔离',
      geometry: { x: 88, y: 56, width: 1020, height: 56, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, color: '#2563EB' },
    }),
    makeElement({
      id: 'p2_body',
      type: 'text',
      name: '正文2',
      text: '多活健康探针结合权重平滑排空机制，在单可用区抖动时自动迁移长连接流量并保持状态一致。',
      geometry: { x: 88, y: 168, width: 520, height: 320, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 18, color: '#0F172A' },
    }),
    makeElement({
      id: 'p2_stage',
      type: 'roundRect',
      name: '右焦点2',
      text: '核心指标：切换收敛 1.2s',
      geometry: { x: 668, y: 168, width: 520, height: 340, rotation: 0 },
      style: { ...defaultStyle, fill: '#2563EB', stroke: '#0F172A', strokeWidth: 1, fontFamily: 'Noto Sans SC', fontSizePt: 20, color: '#FFFFFF' },
    }),
  ];

  const deckWithoutBackdrop = buildMultiSlideDeck([
    { id: 'p1', background: '#F8FAFC', elements: baseP1 },
    { id: 'p2', background: '#F8FAFC', elements: baseP2 },
  ]);
  const deckWithBackdrop = buildMultiSlideDeck([
    {
      id: 'p1',
      background: '#F8FAFC',
      elements: [
        makeElement({
          id: 'p1_bg_rect',
          type: 'rect',
          name: '1280x720同色底板',
          text: '',
          geometry: { x: 0, y: 0, width: 1280, height: 720, rotation: 0 },
          style: { ...defaultStyle, fill: '#F8FAFC', strokeWidth: 0 },
        }),
        makeElement({
          id: 'p1_invisible',
          type: 'rect',
          name: '透明辅助框',
          text: '',
          geometry: { x: 20, y: 20, width: 900, height: 600, rotation: 0 },
          style: { ...defaultStyle, fill: '#2563EB', opacity: 0, strokeWidth: 0 },
        }),
        ...baseP1,
      ],
    },
    {
      id: 'p2',
      background: '#F8FAFC',
      elements: [
        makeElement({
          id: 'p2_bg_rect',
          type: 'rect',
          name: '1280x720同色底板',
          text: '',
          geometry: { x: 0, y: 0, width: 1280, height: 720, rotation: 0 },
          style: { ...defaultStyle, fill: '#F8FAFC', strokeWidth: 0 },
        }),
        ...baseP2,
      ],
    },
  ]);

  const skelBefore = extractSlideLayoutSkeleton(deckWithoutBackdrop.slides[0]);
  const skelAfter = extractSlideLayoutSkeleton(deckWithBackdrop.slides[0]);
  assert.equal(skelAfter.visibleCount, skelBefore.visibleCount);
  assert.equal(skelAfter.whitespaceRatio, skelBefore.whitespaceRatio);
  assert.equal(skelAfter.isFullBleedVisual, false);
  assert.deepEqual(skelAfter.focalBox, skelBefore.focalBox);
  assert.deepEqual(skelAfter.gridOccupancy, skelBefore.gridOccupancy);

  const spec = buildDeckDesignSpec(plan);
  const evalBefore = evaluateDeckDesignSpec(deckWithoutBackdrop, spec);
  const evalAfter = evaluateDeckDesignSpec(deckWithBackdrop, spec);
  assert.ok(evalBefore.slideChecks[1].findings.some(f => f.code === 'ADJACENT_ISOMORPHIC_LAYOUT'));
  assert.ok(evalAfter.slideChecks[1].findings.some(f => f.code === 'ADJACENT_ISOMORPHIC_LAYOUT'));
});

test('evaluateDeckVisualHardCheck 与规范检查衔接：多页不同数据的同布局原生图表不误罚，内容相同复制图表仍被检出', () => {
  const makeChartPage = (id: string, title: string, values: number[]): { id: string; background: string; elements: ElementInput[] } => {
    let seq = 0;
    const chartEl = createChart(`${id}_chart`, 'bar', () => `${id}_ser_${++seq}`);
    chartEl.geometry = { x: 88, y: 140, width: 1104, height: 480, rotation: 0 };
    chartEl.chart!.categories = ['Q1', 'Q2', 'Q3', 'Q4'];
    chartEl.chart!.series = [{ id: `${id}_s1`, name: '指标实绩', values, color: '#2563EB' }];
    chartEl.chart!.options.title = title;
    return {
      id,
      background: '#F8FAFC',
      elements: [
        makeElement({
          id: `${id}_h`,
          type: 'text',
          name: '标题',
          text: title,
          geometry: { x: 88, y: 48, width: 1000, height: 54, rotation: 0 },
          style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, color: '#0F172A' },
        }),
        chartEl,
      ],
    };
  };

  // 3 native chart slides reusing the exact same layout coordinates with genuinely distinct data
  const distinctSeriesDeck = buildMultiSlideDeck([
    makeChartPage('c1', '华北区季度营收增长趋势', [110, 128, 145, 169]),
    makeChartPage('c2', '华东区季度毛利率演进趋势', [31, 34, 36, 39]),
    makeChartPage('c3', '华南区季度获客转化率趋势', [12, 15, 18, 22]),
  ]);
  const distinctHard = evaluateDeckVisualHardCheck(distinctSeriesDeck);
  assert.equal(distinctHard.duplicateGroups.length, 0, 'Distinct multi-page chart series reusing layout must not be penalized');
  assert.equal(distinctHard.hardScoreCap, 100);

  // 3 native chart slides with copied identical content/data -> duplicate check MUST NOT be cancelled!
  const copiedSeriesDeck = buildMultiSlideDeck([
    makeChartPage('d1', '华北区季度营收增长趋势', [110, 128, 145, 169]),
    makeChartPage('d2', '华北区季度营收增长趋势', [110, 128, 145, 169]),
    makeChartPage('d3', '华北区季度营收增长趋势', [110, 128, 145, 169]),
  ]);
  const copiedHard = evaluateDeckVisualHardCheck(copiedSeriesDeck);
  assert.equal(copiedHard.duplicateGroups.length, 1, 'Copied identical chart slides must still trigger duplicateGroups');
  assert.ok(copiedHard.hardScoreCap <= 90);
});

test('几何视觉规范检查：准确识别相邻同构、连续方卡、字体配色偏离与节奏密度不符，同时豁免封面、全幅图与同类数据图序列且不新增强制阻断', () => {
  const plan = designPlanContentSchema.parse({
    goal: '季度经营数据汇报与渠道效率复盘',
    audience: '经营管理委员会',
    storyline: '封面 → 渠道洞察A → 渠道洞察B → 区域营收图1 → 区域营收图2 → 偏色过密焦点页',
    palette: {
      name: '商务靛蓝',
      background: '#F8FAFC',
      heading: '#0F172A',
      text: '#334155',
      accent: '#2563EB',
      softAccent: '#DBEAFE',
      rationale: '稳重高对比度汇报色板',
    },
    typography: {
      headingFont: 'Noto Sans SC',
      bodyFont: 'Noto Sans SC',
      coverTitlePt: 44,
      slideTitlePt: 30,
      bodyPt: 16,
      rationale: '无衬线现代层级',
    },
    slides: [
      {
        slideId: 's1',
        title: 'Q3 经营数据复盘',
        intent: '开场锚定汇报主题',
        composition: '简洁高留白封面',
        evidence: '财务审计口径',
        candidates: [{ id: 'c1', label: '封面', composition: '左标题封面', focalType: 'hero' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's2',
        title: '华东渠道获客结构拆解',
        intent: '说明线上与直客转化构成',
        composition: '左右双卡并列',
        evidence: 'CRM Q3 台账',
        rhythm: 'focus',
        compositionType: 'asymmetric-split',
        candidates: [{ id: 'c1', label: '双栏', composition: '左右分栏', focalType: 'split' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's3',
        title: '华南渠道留存结构拆解',
        intent: '说明续费率与客单价表现',
        composition: '焦点分析页',
        evidence: 'CRM Q3 台账',
        rhythm: 'focus',
        compositionType: 'focal-statement',
        candidates: [{ id: 'c1', label: '焦点', composition: '焦点舞台', focalType: 'hero' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's4',
        title: '分月营收增长趋势',
        intent: '展示 7-9 月营收柱状图',
        composition: '结论标题 + 原生柱状图',
        evidence: '月度报表',
        rhythm: 'information',
        compositionType: 'data-evidence',
        candidates: [{ id: 'c1', label: '图表1', composition: '柱状图', focalType: 'chart' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's5',
        title: '分月毛利率变化趋势',
        intent: '展示 7-9 月毛利柱状图',
        composition: '结论标题 + 原生柱状图',
        evidence: '月度报表',
        rhythm: 'information',
        compositionType: 'data-evidence',
        candidates: [{ id: 'c1', label: '图表2', composition: '柱状图', focalType: 'chart' }],
        selectedCandidateId: 'c1',
      },
      {
        slideId: 's6',
        title: 'Q4 核心战略聚焦主张',
        intent: '单一战略口号聚光留白',
        composition: '极简留白金句页',
        evidence: '董事会决议',
        rhythm: 'whitespace',
        compositionType: 'focal-statement',
        candidates: [{ id: 'c1', label: '留白焦点', composition: '高留白单焦点', focalType: 'minimal' }],
        selectedCandidateId: 'c1',
      },
    ],
  });

  const makeTwoCardBodyElements = (prefix: string): ElementInput[] => [
    makeElement({
      id: `${prefix}_h`,
      type: 'text',
      name: '页标题',
      text: `${prefix} 渠道核心分析结论`,
      geometry: { x: 88, y: 52, width: 920, height: 56, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, color: '#0F172A' },
    }),
    makeElement({
      id: `${prefix}_c1`,
      type: 'roundRect',
      name: '左卡片',
      text: '重点渠道指标稳步提升，转化漏斗首层效率改善。',
      geometry: { x: 88, y: 156, width: 520, height: 420, rotation: 0 },
      style: { ...defaultStyle, fill: '#DBEAFE', stroke: '#2563EB', strokeWidth: 1, fontFamily: 'Noto Sans SC', fontSizePt: 16, color: '#0F172A' },
    }),
    makeElement({
      id: `${prefix}_c2`,
      type: 'roundRect',
      name: '右卡片',
      text: '重点客户续约周期缩短，交付满意度保持高位。',
      geometry: { x: 656, y: 156, width: 536, height: 420, rotation: 0 },
      style: { ...defaultStyle, fill: '#DBEAFE', stroke: '#2563EB', strokeWidth: 1, fontFamily: 'Noto Sans SC', fontSizePt: 16, color: '#0F172A' },
    }),
  ];

  const makeChartSlideElements = (prefix: string, vals: number[]): ElementInput[] => {
    let serSeq = 0;
    const chartEl = createChart(`${prefix}_chart`, 'bar', () => `${prefix}_ser_${++serSeq}`);
    chartEl.geometry = { x: 88, y: 136, width: 1100, height: 490, rotation: 0 };
    chartEl.chart!.categories = ['7月', '8月', '9月'];
    chartEl.chart!.series = [{ id: `${prefix}_ser_main`, name: '实绩', values: vals, color: '#2563EB' }];
    chartEl.chart!.options.title = '季度分月实绩';
    return [
      makeElement({
        id: `${prefix}_h`,
        type: 'text',
        name: '图表标题',
        text: `${prefix} 连续三个月稳健增长`,
        geometry: { x: 88, y: 48, width: 980, height: 54, rotation: 0 },
        style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, color: '#0F172A' },
      }),
      chartEl,
    ];
  };

  // s6 is planned as 'whitespace', yet packed with off-palette neon magenta/orange cards + Times New Roman flat 16pt title!
  const crowdedDriftedS6: ElementInput[] = [
    makeElement({
      id: 's6_flat_title',
      type: 'text',
      name: '标题字号失衡',
      text: 'Q4 战略主张但字号与正文平齐且用衬线体',
      geometry: { x: 48, y: 36, width: 1180, height: 52, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Times New Roman', fontSizePt: 16, bold: false, color: '#EC4899' },
    }),
    makeElement({
      id: 's6_big_box1',
      type: 'rect',
      name: '偏色大块1',
      text: '大量密集填充文案占据原本规划为高留白呼吸页的画布区域，导致视觉喘息感完全丧失。'.repeat(3),
      geometry: { x: 48, y: 100, width: 570, height: 560, rotation: 0 },
      style: { ...defaultStyle, fill: '#F97316', stroke: '#EC4899', strokeWidth: 2, fontFamily: 'Times New Roman', fontSizePt: 15, color: '#0F172A' },
    }),
    makeElement({
      id: 's6_big_box2',
      type: 'rect',
      name: '偏色大块2',
      text: '第二块高饱和橙粉大色块继续铺满右半幅画布，偏离商务靛蓝色板与无衬线字体规范。'.repeat(3),
      geometry: { x: 644, y: 100, width: 584, height: 560, rotation: 0 },
      style: { ...defaultStyle, fill: '#EC4899', stroke: '#F97316', strokeWidth: 2, fontFamily: 'Times New Roman', fontSizePt: 15, color: '#FFFFFF' },
    }),
  ];

  const deck = buildMultiSlideDeck([
    {
      id: 's1',
      background: '#F8FAFC',
      elements: [
        makeElement({
          id: 's1_cover_t',
          type: 'text',
          name: '封面主标题',
          text: 'Q3 经营数据复盘',
          geometry: { x: 88, y: 210, width: 760, height: 110, rotation: 0 },
          style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 44, bold: true, color: '#0F172A' },
        }),
      ],
    },
    { id: 's2', background: '#F8FAFC', elements: makeTwoCardBodyElements('s2') },
    { id: 's3', background: '#F8FAFC', elements: makeTwoCardBodyElements('s3') },
    { id: 's4', background: '#F8FAFC', elements: makeChartSlideElements('s4', [120, 148, 176]) },
    { id: 's5', background: '#F8FAFC', elements: makeChartSlideElements('s5', [32, 35, 39]) },
    { id: 's6', background: '#F8FAFC', elements: crowdedDriftedS6 },
  ]);

  const spec = buildDeckDesignSpec(plan, deck);
  const evaluation = evaluateDeckDesignSpec(deck, spec);

  // s2 & s3: consecutive multi-card pages sharing identical 2-column skeleton -> flagged!
  const s3Codes = evaluation.slideChecks[2].findings.map(f => f.code);
  assert.ok(s3Codes.includes('ADJACENT_ISOMORPHIC_LAYOUT'), `Expected ADJACENT_ISOMORPHIC_LAYOUT on s3, got ${s3Codes}`);
  assert.ok(s3Codes.includes('CONSECUTIVE_CARD_LAYOUTS'), `Expected CONSECUTIVE_CARD_LAYOUTS on s3, got ${s3Codes}`);

  // s1 (cover) -> s2: cover is exempt from adjacent isomorphism!
  const s2Codes = evaluation.slideChecks[1].findings.map(f => f.code);
  assert.ok(!s2Codes.includes('ADJACENT_ISOMORPHIC_LAYOUT'));

  // s4 -> s5: consecutive legitimate data-chart series in a data report -> exempt from adjacent isomorphism & consecutive cards!
  const s5Codes = evaluation.slideChecks[4].findings.map(f => f.code);
  assert.ok(!s5Codes.includes('ADJACENT_ISOMORPHIC_LAYOUT'), `Legitimate chart series s4->s5 must not be penalized: ${s5Codes}`);
  assert.ok(!s5Codes.includes('CONSECUTIVE_CARD_LAYOUTS'));

  // s6: catches palette drift, typography drift, and overcrowded whitespace rhythm mismatch!
  const s6Codes = evaluation.slideChecks[5].findings.map(f => f.code);
  assert.ok(s6Codes.includes('STYLE_PALETTE_DRIFT'), `Expected STYLE_PALETTE_DRIFT on s6, got ${s6Codes}`);
  assert.ok(s6Codes.includes('STYLE_TYPOGRAPHY_DRIFT'), `Expected STYLE_TYPOGRAPHY_DRIFT on s6, got ${s6Codes}`);
  assert.ok(s6Codes.includes('RHYTHM_DENSITY_MISMATCH'), `Expected RHYTHM_DENSITY_MISMATCH on s6, got ${s6Codes}`);
  assert.ok(evaluation.suggestions.length >= 4);

  // Full-bleed visual slide exemption check
  const fullBleedSlide = makeSlideOnly('s_bleed', '#0F172A', [
    makeElement({
      id: 'bleed_bg_shape',
      type: 'ellipse',
      name: '全幅视觉焦点',
      text: '',
      geometry: { x: 60, y: 40, width: 1160, height: 640, rotation: 0 },
      style: { ...defaultStyle, fill: '#2563EB', stroke: '#DBEAFE', strokeWidth: 2 },
    }),
    makeElement({
      id: 'bleed_caption',
      type: 'text',
      name: '角标标题',
      text: '全幅实验成像总览',
      geometry: { x: 88, y: 590, width: 520, height: 64, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 32, bold: true, color: '#FFFFFF' },
    }),
  ]);
  const fullBleedEval = evaluateSlideDesignSpec(fullBleedSlide, spec, spec.slides[5]);
  assert.ok(
    !fullBleedEval.check.findings.some(f => f.code === 'RHYTHM_DENSITY_MISMATCH'),
    'Full-bleed visual slide should not be falsely penalized as overcrowded whitespace mismatch',
  );

  // Ensure existing hardCheck gate is NOT weakened and clean slides are NOT newly blocked
  const s4Hard = evaluateSlideHardCheck(deck, deck.slides[3], plan.slides[3]);
  assert.equal(s4Hard.passed, true);
  assert.ok(s4Hard.hardScoreCap >= 85);
});

test('studio 双候选骨架相似度检测：精准识别“仅换色/同位置”伪双方案并给出科研/数据差异化建议，认可真实跨象限构图差异', () => {
  const varColorA = makeSlideOnly('s_key', '#F8FAFC', [
    makeElement({
      id: 'va_t',
      type: 'text',
      name: '标题A',
      text: '实验机理对比方案 A',
      geometry: { x: 88, y: 120, width: 520, height: 96, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 40, bold: true, color: '#0F172A' },
    }),
    makeElement({
      id: 'va_vis',
      type: 'ellipse',
      name: '右视觉A',
      text: '',
      geometry: { x: 740, y: 110, width: 430, height: 430, rotation: 0 },
      style: { ...defaultStyle, fill: '#2563EB', stroke: '#1E40AF', strokeWidth: 2 },
    }),
  ]);

  // Variant B only swaps colors and tweaks text wording at the exact same coordinates!
  const varColorB = makeSlideOnly('s_key', '#0F172A', [
    makeElement({
      id: 'vb_t',
      type: 'text',
      name: '标题B',
      text: '实验机理对比方案 B（仅深色换肤）',
      geometry: { x: 88, y: 120, width: 520, height: 96, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 40, bold: true, color: '#F8FAFC' },
    }),
    makeElement({
      id: 'vb_vis',
      type: 'ellipse',
      name: '右视觉B',
      text: '',
      geometry: { x: 740, y: 110, width: 430, height: 430, rotation: 0 },
      style: { ...defaultStyle, fill: '#10B981', stroke: '#34D399', strokeWidth: 2 },
    }),
  ]);

  const sameSkelCmp = compareVariantSkeletons(
    's_key',
    [
      { variantId: 'var_a', label: '方案A·浅底右环', slide: varColorA },
      { variantId: 'var_b', label: '方案B·深底右环', slide: varColorB },
    ],
    { domainProfile: 'research' },
  );
  assert.equal(sameSkelCmp.status, 'similar_skeleton');
  assert.equal(sameSkelCmp.colorOnlySwap, true);
  assert.ok(sameSkelCmp.maxSkeletonSimilarity >= 0.85);
  assert.ok(sameSkelCmp.suggestions.some(s => s.includes('仅更换了配色') || s.includes('主视觉')));
  assert.ok(sameSkelCmp.suggestions.some(s => s.includes('科研报告')));

  // Truly distinct Variant C: top centered compact thesis + wide bottom comparison table with distinct whitespace
  let tblSeq = 0;
  const tblEl = createTable('vc_tbl', 3, 4, () => `vc_cell_${++tblSeq}`);
  tblEl.geometry = { x: 88, y: 260, width: 1104, height: 360, rotation: 0 };
  const sampleRows = [
    ['模型组别', 'GDT-TS ↑', 'RMSD ↓', '推理耗时'],
    ['Baseline-SE3', '78.4', '2.31 Å', '4.2 s'],
    ['本文双通道模型', '86.9', '1.42 Å', '1.8 s'],
  ];
  tblEl.table!.rows.forEach((row, rIdx) => {
    row.cells.forEach((cell, cIdx) => {
      cell.text = sampleRows[rIdx]?.[cIdx] ?? '';
    });
  });

  const varDistinctC = makeSlideOnly('s_key', '#F8FAFC', [
    makeElement({
      id: 'vc_t',
      type: 'text',
      name: '顶栏结论标题',
      text: '定量对照组矩阵：新机理在三项指标上全面领先',
      geometry: { x: 140, y: 44, width: 1000, height: 56, rotation: 0 },
      style: { ...defaultStyle, fontFamily: 'Noto Sans SC', fontSizePt: 30, bold: true, align: 'center', color: '#0F172A' },
    }),
    tblEl,
  ]);

  const distinctCmp = compareVariantSkeletons(
    's_key',
    [
      { variantId: 'var_a', label: '方案A·左文右景聚焦', slide: varColorA },
      { variantId: 'var_c', label: '方案C·顶栏结论+下幅实证矩阵', slide: varDistinctC },
    ],
    { domainProfile: 'research' },
  );
  assert.equal(distinctCmp.status, 'distinct');
  assert.equal(distinctCmp.colorOnlySwap, false);
  assert.equal(distinctCmp.sameFocalZone, false);
  assert.equal(distinctCmp.suggestions.length, 0);
});
