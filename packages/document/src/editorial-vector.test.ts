import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  buildBooleanVectorElement,
  buildMaskClipPath,
  defaultStyle,
  dependenciesFor,
  diagnoseDeck,
  DocumentError,
  editorialCompositions,
  importSvgToElements,
  layoutText,
  layoutWarnings,
  makeElement,
  measureFontText,
  newDeck,
  routeAvoidingPathCommands,
  validateDeck,
  type Deck,
  type Operation,
} from './index.ts';
import {
  buildPresentationPlan,
  planSlideCreate,
  planVectorCreate,
  reviewPresentation,
  type CompactPage,
} from './composition.ts';
import { readObjects } from '../../../apps/web/src/clipboard.ts';

const scientificSchematicSvg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 380">
  <defs>
    <linearGradient id="beamGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#2B5B84" stop-opacity="0.85"/>
      <stop offset="100%" stop-color="#6E9BFF" stop-opacity="0.25"/>
    </linearGradient>
    <clipPath id="chamberClip">
      <rect x="40" y="30" width="520" height="310" rx="18"/>
    </clipPath>
    <marker id="arrowTip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <polygon points="0,0 10,5 0,10" fill="#2B5B84"/>
    </marker>
  </defs>
  <g id="chamber" clip-path="url(#chamberClip)">
    <rect x="52" y="46" width="496" height="278" rx="14" fill="#EAF0F6" fill-opacity="0.45" stroke="#2B5B84" stroke-width="1.5"/>
    <path d="M 84 210 C 170 95, 290 95, 380 190 S 500 260, 524 148" fill="none" stroke="#2B5B84" stroke-width="3"/>
    <path d="M 96 250 L 500 250 L 500 282 L 96 282 Z" fill="url(#beamGrad)"/>
  </g>
  <g id="sensors" transform="translate(20, 10)">
    <circle cx="150" cy="140" r="18" fill="#2B5B84" fill-opacity="0.9"/>
    <circle cx="360" cy="180" r="22" fill="#FFFFFF" stroke="#2B5B84" stroke-width="2.5"/>
    <line x1="172" y1="144" x2="334" y2="176" stroke="#162436" stroke-width="2" marker-end="url(#arrowTip)"/>
    <text x="150" y="108" font-size="22" font-weight="bold" text-anchor="middle" fill="#162436">入射激发腔</text>
    <text x="360" y="142" font-size="22" font-weight="bold" text-anchor="middle" fill="#162436">谐振耦合端</text>
  </g>
</svg>
`;

test('6 类 Editorial 构图轮廓迥异、零卡片堆砌、严格保留原文数据且零排版与审查告警', () => {
  const plan = buildPresentationPlan({
    topic: '新一代固态电池界面机理与产业化进展',
    domain: 'academic',
    pageCount: 7,
    visualStyle: 'editorial',
  });
  assert.equal(plan.pageTemplates.length, 7);
  assert.equal(plan.pageTemplates[0].layout, 'cover');
  assert.equal(plan.pageTemplates[0].recommendedComposition, 'editorial-cover');
  for (const key of editorialCompositions) {
    assert.ok(plan.editorialCompositions[key], `Missing catalog entry for ${key}`);
  }

  const initial = newDeck('deck_editorial_7', '空白文稿', 's_init');
  const pages: CompactPage[] = [
    {
      composition: 'editorial-cover',
      kicker: 'NATURE ENERGY 专题复现汇报',
      title: '固态电解质界面晶界调控与倍率突破',
      subtitle: '基于原位同步辐射表征与跨尺度相场模拟的机理验证',
      body: ['材料科学与工程系 · 储能课题组', '实验批次：2026-Q4 核证样本'],
      notes: '开场强调高留白版面聚焦晶界阻抗这唯一核心科学矛盾。',
    },
    {
      composition: 'thesis-bars',
      kicker: '核心定量发现 01',
      title: '晶界原位修饰使室温临界电流密度提升至基线 3.4 倍',
      body: [
        '消除枝晶成核孔隙后，界面电荷转移阻抗由 148 Ω·cm² 降至 19 Ω·cm²。',
        '在 5C 快充循环 1000 次后容量保持率达 91.6%。',
      ],
      bars: [
        { label: '晶界原位修饰组（本研究）', value: 6.8, displayValue: '6.8 mA/cm²', note: '1000 次循环无短路', emphasis: true },
        { label: '常规热压致密组', value: 3.4, displayValue: '3.4 mA/cm²', note: '局部微裂纹扩展' },
        { label: '未修饰多晶基线组', value: 2.0, displayValue: '2.0 mA/cm²', note: '晶界优先析锂' },
      ],
      source: '课题组对称电池恒流阶跃实测（N=24，25 °C，2026.11）',
      notes: '左侧只放大字核心论点，右侧用零基线对齐条形直接对比三组临界电流密度。',
    },
    {
      composition: 'thesis-bars',
      focalSide: 'right',
      kicker: '批次一致性核对',
      title: '中试放大批次与实验室小试在极化电压上保持高度收敛',
      body: ['中试 10 Ah 软包电芯极化增幅控制在 8 mV 以内。'],
      chart: {
        kind: 'horizontalBar',
        title: '不同倍率下平均过电位对比（mV）',
        categories: ['1C 常温', '2C 常温', '3C 常温', '5C 快充'],
        series: [
          { name: '实验室扣式基线', values: [32, 58, 86, 134] },
          { name: '10Ah 中试软包', values: [35, 62, 91, 142] },
        ],
        valueTitle: '过电位 (mV)',
      },
      source: '中试线电化学工作站批次抽检台账（2026Q4）',
      notes: '翻转 focalSide 到右侧，避免连续两页同侧视觉疲劳，同时保留原生可编辑图表。',
    },
    {
      composition: 'asymmetric-figure',
      kicker: 'FIG. 02 · 原位光学腔机理',
      title: '双腔耦合同步辐射追踪界面应力耗散路径',
      body: [
        '激发束穿过曲面波导后在耦合端形成稳态驻波。',
        '原位监测证实修饰层可将局部体积应变峰值削减 62%。',
      ],
      svg: scientificSchematicSvg,
      caption: '图 2：原位光学激发腔体几何分解与双传感器耦合示意',
      source: '国家同步辐射线站 BL14W1 原位实验装置记录（2026）',
      notes: 'SVG 插画已被分解为独立可编辑路径、圆形、箭头与文字对象。',
    },
    {
      composition: 'hero-spotlight',
      kicker: '微观形貌实证',
      title: '循环千次后致密修饰界面无任何锂枝晶穿刺痕迹',
      body: [
        '横截面聚焦离子束切片展现纳米级均匀共形包覆。',
        '局部放大区晶界交汇处保持连续晶格过渡。',
      ],
      assetId: 'asset_sem_cross_section',
      spotlight: {
        crop: { x: 0.28, y: 0.32, width: 0.24, height: 0.24 },
        shape: 'circle',
        label: '晶界三叉区 50,000× 无孔隙共形层',
      },
      caption: '图 3：1000 次循环后 FIB-SEM 截面全幅实景与局部晶界放大',
      source: '电镜表征中心 FIB-SEM 原始图像编号 #SEM-2026-884',
      notes: '主图与圆形矢量遮罩局部放大特写共享同一已授权真实图片 assetId。',
    },
    {
      composition: 'editorial-section',
      kicker: '02',
      title: '从单电芯机理验证走向卷对卷连续干法成膜工艺',
      subtitle: '围绕溶剂零排放、面密度均匀性与模组热失控抑制三条工程主线展开',
      notes: '极简留白章节页，用大号序号与垂直细线切换叙事节奏。',
    },
    {
      composition: 'curve-architecture',
      title: '干法成膜至车载固态模组四阶段工艺演进轨迹',
      steps: [
        { title: '粉体纤维化混炼', detail: '无溶剂剪切成网，孔隙率 < 1.8%' },
        { title: '多辊梯度热压', detail: '厚度公差控制在 ±1.2 μm' },
        { title: '原位界面钝化', detail: '卷对卷等离子体秒级成膜' },
        { title: '等静压电堆封装', detail: '350 Wh/kg 车载级样品定型' },
      ],
      body: ['全链路能耗较传统湿法涂布烘干工艺下降 47%。'],
      source: '工程中心中试线工艺验证规程 v1.4（2026）',
      notes: '采用有机贝塞尔上升轨迹与上下交错悬浮标签替代传统方框流程卡。',
    },
  ];

  const created = planSlideCreate(
    initial,
    {
      domain: 'academic',
      deckTitle: '固态电解质界面晶界调控与倍率突破',
      footerText: '储能课题组 · 2026 专题汇报',
      showSlideNumber: true,
      pages,
    },
    { seed: 'editorial_v03_suite' },
  );

  assert.equal(created.deck.slides.length, 7);
  assert.deepEqual(created.reusedSlideIds, ['s_init']);
  validateDeck(created.deck);
  assert.deepEqual(layoutWarnings(created.deck, measureFontText), []);

  const diagnosis = diagnoseDeck(created.deck, { profile: 'general', measure: measureFontText });
  assert.equal(diagnosis.counts.errors, 0, JSON.stringify(diagnosis.issues.filter(i => i.severity === 'error')));
  assert.equal(diagnosis.counts.advice, 0, JSON.stringify(diagnosis.issues));

  const review = reviewPresentation(
    created.deck,
    { expectedPages: 7, requireSource: true, requireNotes: true, profile: 'general' },
    initial,
  );
  assert.equal(review.passed, true, JSON.stringify(review.introduced));

  // Ensure zero legacy square "卡片" rectangles were emitted across all 7 editorial slides
  for (const slide of created.deck.slides) {
    assert.ok(
      !slide.elements.some(e => /卡片/.test(e.name)),
      `Editorial slide "${slide.name}" should not emit boxy background cards`,
    );
  }

  // Verify verbatim preservation of caller strings and data
  const slide2Texts = created.deck.slides[1].elements.filter(e => e.type === 'text').map(e => e.text).join('\n');
  assert.ok(slide2Texts.includes('6.8 mA/cm²'));
  assert.ok(slide2Texts.includes('晶界原位修饰组（本研究）'));
  assert.ok(slide2Texts.includes('1000 次循环无短路'));

  // Slide 4 SVG was decomposed into editable paths, ellipses, arrow line, and texts
  const slide4 = created.deck.slides[3];
  assert.ok(slide4.elements.some(e => e.type === 'path' && e.path && e.path[0].commands.some(c => c.type === 'C')));
  assert.ok(slide4.elements.some(e => e.type === 'text' && e.text === '入射激发腔'));
  assert.ok(slide4.elements.some(e => e.type === 'line' && e.connector?.endArrow === true));
  assert.ok(slide4.elements.some(e => e.text.includes('图 2：原位光学激发腔体几何分解与双传感器耦合示意')));

  // Slide 5 hero-spotlight created full-height hero image + circular vector-masked zoom spotlight sharing real assetId
  const slide5 = created.deck.slides[4];
  const slide5Images = slide5.elements.filter(e => e.type === 'image');
  assert.equal(slide5Images.length, 2);
  assert.equal(slide5Images[0].geometry.height, 720);
  assert.equal(slide5Images[0].assetId, 'asset_sem_cross_section');
  assert.equal(slide5Images[1].assetId, 'asset_sem_cross_section');
  assert.ok(slide5Images[1].image?.clipPath?.length);
  assert.deepEqual(slide5Images[1].image?.crop, { x: 0.28, y: 0.32, width: 0.24, height: 0.24 });

  // Slide 7 curve-architecture emitted smooth Bezier evolution trajectory path
  const slide7 = created.deck.slides[6];
  assert.ok(slide7.elements.some(e => e.name === '演进主曲线' && e.type === 'path'));
});

test('Editorial 构图在超长文本或过多条目时清晰拒绝并提供拆页/移入备注/切换常规版式选择，绝不截断原文', () => {
  const deck = newDeck('deck_overflow_guard', '超长拒绝测试', 's1');
  const hugeParagraph = '这是一段刻意超出高留白杂志构图容量的冗长实验细节描述，用于验证系统不会静默截断用户文本或将正文字号压缩至可读阈值以下。'.repeat(5);

  assert.throws(
    () =>
      planSlideCreate(deck, {
        pages: [
          {
            composition: 'editorial-cover',
            title: '留白封面超容量检查',
            body: [hugeParagraph],
          },
        ],
      }),
    (err: unknown) => {
      assert.ok(err instanceof DocumentError);
      assert.equal(err.code, 'EDITORIAL_CONTENT_OVERFLOW');
      const details = err.details as { choices?: string[] };
      assert.deepEqual(details.choices, ['split_pages', 'move_detail_to_notes', 'use_standard_layout']);
      return true;
    },
  );

  assert.throws(
    () =>
      planSlideCreate(deck, {
        pages: [
          {
            composition: 'thesis-bars',
            title: '条形比较超容量检查',
            bars: Array.from({ length: 8 }, (_, i) => ({ label: `对比样本 ${i + 1}`, value: (i + 1) * 10 })),
          },
        ],
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'EDITORIAL_CONTENT_OVERFLOW',
  );
});

test('受限安全 SVG 分解导入与网页剪贴板粘贴：支持路径/弧线/渐变/裁剪分解，严格拦截脚本、外链、滤镜与超大输入', () => {
  const decomposed = importSvgToElements(scientificSchematicSvg, {
    targetBox: { x: 160, y: 100, width: 800, height: 480 },
  });
  assert.ok(decomposed.elements.length >= 8);
  assert.ok(decomposed.groups.length >= 2);
  assert.ok(decomposed.elements.some(e => e.type === 'path'));
  assert.ok(decomposed.elements.some(e => e.type === 'ellipse'));
  assert.ok(decomposed.elements.some(e => e.type === 'line' && e.connector?.endArrow));
  assert.ok(decomposed.elements.some(e => e.type === 'text' && e.text === '谐振耦合端'));

  // Test elliptical arc (A/a) with compact 0/1 flags + smooth quadratic (Q/T) via web clipboard readObjects
  const arcIconSvg = `<svg viewBox="0 0 120 120"><path d="M20,60 a40,40 0 1,0 80,0 a40,40 0 1,0 -80,0 Z" fill="#3B63E6" fill-opacity="0.2" stroke="#3B63E6" stroke-width="3"/><path d="M35 62 Q 52 38 62 60 T 90 58" fill="none" stroke="#17213B" stroke-width="2.5"/></svg>`;
  const pasted = readObjects({ objects: '', html: '', text: arcIconSvg, files: [] });
  assert.ok(pasted);
  assert.equal(pasted.elements.length, 2);
  assert.equal(pasted.groups.length, 1);
  assert.equal(pasted.groups[0].name, '粘贴的 SVG 图形');

  // Ordinary plain text must NOT be hijacked as SVG
  assert.equal(readObjects({ objects: '', html: '', text: '普通粘贴段落，讨论 <svg> 矢量标签用法', files: [] }), null);

  // Security & unsupported rejections
  const badCases: [string, string][] = [
    ['<svg><script>alert(1)</script></svg>', 'SVG_UNSAFE'],
    ['<svg><foreignObject><div>html</div></foreignObject></svg>', 'SVG_UNSAFE'],
    ['<svg onload="evil()"><rect width="10" height="10"/></svg>', 'SVG_UNSAFE'],
    ['<svg><use href="https://evil.example/icon.svg#x"/></svg>', 'SVG_UNSAFE'],
    ['<svg><image href="data:image/png;base64,AAAA" width="10" height="10"/></svg>', 'SVG_UNSAFE'],
    ['<!DOCTYPE svg [<!ENTITY xxe "boom">]><svg><text>&xxe;</text></svg>', 'SVG_UNSAFE'],
    ['<svg><filter id="f"><feGaussianBlur stdDeviation="2"/></filter><rect width="10" height="10" filter="url(#f)"/></svg>', 'SVG_UNSUPPORTED'],
    [`<svg>${'<path d="M0 0 L10 10"/>'.repeat(6000)}</svg>`, 'SVG_TOO_LARGE'],
  ];

  for (const [badSvg, expectedCode] of badCases) {
    assert.throws(
      () => importSvgToElements(badSvg),
      (err: unknown) => err instanceof DocumentError && err.code === expectedCode,
      `Expected ${expectedCode} for ${badSvg.slice(0, 48)}`,
    );
  }
});

test('planVectorCreate 支持布尔几何镂空、障碍自动避让连接、贝塞尔科学标注与图像矢量遮罩更新撤销', () => {
  // 1. Direct unit check on boolean subtract (outer rounded rect minus inner circle = compound ring with hole)
  const cutout = buildBooleanVectorElement({
    id: 'bool_cutout',
    name: '镂空徽章',
    op: 'subtract',
    shapes: [
      { kind: 'rect', x: 100, y: 100, width: 200, height: 140, radius: 16 },
      { kind: 'ellipse', cx: 200, cy: 170, rx: 38, ry: 38 },
    ],
    fill: '#3B63E6',
    stroke: '#17213B',
    strokeWidth: 1.5,
  });
  assert.equal(cutout.type, 'path');
  const closeCount = cutout.path![0].commands.filter(c => c.type === 'Z').length;
  assert.equal(closeCount, 2, 'Expected outer contour + inner hole contour in compound boolean path');

  // 2. Direct unit check on obstacle-avoiding router
  const obstacle = { x: 420, y: 240, width: 180, height: 160 };
  const routed = routeAvoidingPathCommands({
    start: { x: 300, y: 320 },
    end: { x: 720, y: 320 },
    startAnchor: 'right',
    endAnchor: 'left',
    obstacles: [obstacle],
    routing: 'orthogonal',
  });
  assert.equal(routed.avoidedObstacles, true);
  // Every explicit waypoint in routed commands must stay outside the obstacle interior
  for (const cmd of routed.commands) {
    if (cmd.type === 'Z') continue;
    const inside = cmd.x > obstacle.x + 2 && cmd.x < obstacle.x + obstacle.width - 2 && cmd.y > obstacle.y + 2 && cmd.y < obstacle.y + obstacle.height - 2;
    assert.equal(inside, false, `Routed point (${cmd.x}, ${cmd.y}) must bypass obstacle interior`);
  }

  // 3. Full planVectorCreate on a slide + setImage clipPath undo/redo
  let deck: Deck = newDeck('deck_vec_tool', '矢量创作测试', 's_vec');
  const vecPlan = planVectorCreate(
    deck,
    {
      slideId: 's_vec',
      title: '多级反应腔避让管路与局部观测窗',
      items: [
        { kind: 'shape', key: 'srcNode', shape: 'pill', x: 120, y: 280, width: 180, height: 76, label: '前驱体注入', fill: '#EDF2FF', stroke: '#3B63E6' },
        { kind: 'boolean', key: 'blocker', name: '中心环形反应腔', op: 'subtract', shapes: [{ kind: 'ellipse', cx: 560, cy: 318, rx: 92, ry: 92 }, { kind: 'ellipse', cx: 560, cy: 318, rx: 42, ry: 42 }], fill: '#3B63E6', fillOpacity: 0.85 },
        { kind: 'shape', key: 'dstNode', shape: 'hexagon', x: 860, y: 274, width: 196, height: 88, label: '质谱在线检测', fill: '#EDF2FF', stroke: '#3B63E6' },
        { kind: 'maskedImage', key: 'lens', name: '观测窗实景', assetId: 'asset_authorized_sample', x: 900, y: 440, width: 140, height: 140, mask: 'arch', ringStroke: '#3B63E6', ringWidth: 2 },
      ],
      connections: [
        { from: { ref: 'srcNode', anchor: 'right' }, to: { ref: 'dstNode', anchor: 'left' }, routing: 'auto', label: '旁路避让载气' },
      ],
      callouts: [
        { target: { ref: 'blocker', anchor: 'top' }, label: '双层中空温控区', detail: '维持 420 °C 恒温场', side: 'top', curve: 'bezier' },
      ],
      caption: '图 1：反应腔体布尔环形截面、自动避让管路与观测窗遮罩',
      source: '反应工程实验室装置图纸 v2.0',
      notes: '所有矢量构件、避让路径与遮罩图框均为原生可编辑对象。',
    },
    { seed: 'vec_tool_seed' },
  );

  deck = vecPlan.deck;
  validateDeck(deck);
  assert.deepEqual(layoutWarnings(deck, measureFontText), []);
  assert.ok(vecPlan.keyedObjectIds.lens);
  const lensEl = deck.slides[0].elements.find(e => e.id === vecPlan.keyedObjectIds.lens)!;
  assert.equal(lensEl.type, 'image');
  assert.ok(lensEl.image?.clipPath?.length);

  // Update image mask via setImage -> diamond, then clear mask -> null, then apply inverse to verify undo
  const diamondMask = buildMaskClipPath('diamond');
  const setMaskOp: Operation[] = [{ type: 'setImage', slideId: 's_vec', objectId: lensEl.id, image: { clipPath: diamondMask } }];
  const maskedBatch = applyBatch(deck, { idempotencyKey: 'mask_diamond', ops: setMaskOp, readSet: dependenciesFor(deck, setMaskOp) });
  assert.deepEqual(maskedBatch.deck.slides[0].elements.find(e => e.id === lensEl.id)?.image?.clipPath, diamondMask);

  const undone = applyBatch(maskedBatch.deck, { idempotencyKey: 'undo_mask', ops: maskedBatch.inverse, readSet: maskedBatch.undoReadSet }, { restore: true }).deck;
  assert.deepEqual(undone.slides[0].elements.find(e => e.id === lensEl.id)?.image?.clipPath, lensEl.image?.clipPath);
});

test('真实行高与全字段保真回归：20字 thesis-bars 标题、4字 MAZE 眉题、全部 6 类构图保留 title/subtitle/body/kicker/caption/source 且明确拒绝不适用字段', () => {
  const initial = newDeck('deck_review_fields', '全字段与真实行高核验', 's_f1');
  const commonFields = {
    subtitle: '集群实验',
    body: ['8个A100节点'],
    kicker: 'MAZE',
    caption: '125%负载',
    source: '原稿第18页',
    notes: '原稿第18页集群实验补充备注',
  };

  const pages: CompactPage[] = [
    {
      composition: 'editorial-cover',
      title: '大规模分布式推理吞吐与尾延迟边界实验',
      ...commonFields,
    },
    {
      composition: 'editorial-section',
      title: '跨节点张量并行通信瓶颈与拓扑收敛分析',
      ...commonFields,
    },
    {
      composition: 'thesis-bars',
      // Exact 20-character CJK title + long bar label+note + 4-char MAZE kicker
      title: '二十字整中心论断标题验证真实行高绝不误判',
      ...commonFields,
      bars: [
        { label: '全互联 NVSwitch 调度实验组（8卡并发）', value: 125, displayValue: '125% 负载', note: '零丢包稳态运行', emphasis: true },
        { label: '传统跨机架 PCIe 树状基线对照组', value: 78, displayValue: '78% 负载', note: '尾延迟抖动显著' },
      ],
    },
    {
      composition: 'asymmetric-figure',
      title: '环形通信流水线重叠率与显存带宽实测',
      ...commonFields,
      svg: scientificSchematicSvg,
    },
    {
      composition: 'hero-spotlight',
      title: '机柜液冷背板与光模块热成像全幅巡检',
      ...commonFields,
      assetId: 'asset_authorized_rack',
    },
    {
      composition: 'curve-architecture',
      title: '从单机单卡验证到八卡满载压测演进路径',
      ...commonFields,
      steps: [
        { title: '拓扑自检', detail: '链路校准完成' },
        { title: '满载压测', detail: 'A100-80G 持续吞吐' },
      ],
    },
  ];

  const created = planSlideCreate(
    initial,
    { domain: 'tech', pages },
    { seed: 'review_all_fields_seed' },
  );

  assert.equal(created.deck.slides.length, 6);
  validateDeck(created.deck);
  assert.deepEqual(layoutWarnings(created.deck, measureFontText), []);
  const diag = diagnoseDeck(created.deck, { profile: 'general', measure: measureFontText });
  assert.equal(diag.counts.errors, 0, JSON.stringify(diag.issues));

  // Every single slide across all 6 editorial compositions must retain all 6 visible text fields + notes verbatim
  created.deck.slides.forEach((slide, idx) => {
    const visibleText = slide.elements.filter(e => e.type === 'text').map(e => e.text).join('\n');
    for (const token of [pages[idx].title, '集群实验', '8个A100节点', 'MAZE', '125%负载', '原稿第18页']) {
      assert.ok(
        visibleText.includes(token),
        `Slide ${idx + 1} (${pages[idx].composition}) dropped "${token}". Actual text:\n${visibleText}`,
      );
    }
    assert.equal(slide.notes, '原稿第18页集群实验补充备注');
    // Ensure every rect/element satisfies geometry >= 4
    for (const el of slide.elements) {
      assert.ok(el.geometry.width >= 4 && el.geometry.height >= 4, `Element ${el.name} violated 4px minimum`);
    }
  });

  // curve-architecture with 2 body items (including hyphenated "A100-80G") preserves strings verbatim without stripping '-'
  const bodyDrivenCurve = planSlideCreate(newDeck('deck_curve_body', '曲线正文驱动', 's_cb'), {
    pages: [
      {
        composition: 'curve-architecture',
        kicker: 'MAZE',
        title: '双阶段节点扩容曲线',
        subtitle: '集群实验',
        body: ['8个A100节点', 'A100-80G 互联扩展'],
        caption: '125%负载',
        source: '原稿第18页',
      },
    ],
  }).deck;
  validateDeck(bodyDrivenCurve);
  assert.deepEqual(layoutWarnings(bodyDrivenCurve, measureFontText), []);
  const curveTxt = bodyDrivenCurve.slides[0].elements.map(e => e.text).join('\n');
  assert.ok(curveTxt.includes('A100-80G 互联扩展'));
  assert.ok(curveTxt.includes('MAZE'));

  // curve-architecture with only 1 body item and no steps/diagram/svg/illustration explicitly rejects with MISSING_CURVE_STEPS
  assert.throws(
    () =>
      planSlideCreate(newDeck('deck_curve_1', '单条拒绝', 's_c1'), {
        pages: [{ composition: 'curve-architecture', title: '单节点不足以构成曲线', ...commonFields }],
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'MISSING_CURVE_STEPS',
  );

  // Inapplicable structured fields on editorial compositions must explicitly throw EDITORIAL_FIELD_UNSUPPORTED (never silently drop!)
  const unsupportedFieldPages: CompactPage[] = [
    {
      composition: 'editorial-cover',
      title: '封面不应静默吞掉条形数据',
      bars: [{ label: 'A', value: 10 }, { label: 'B', value: 20 }],
    },
    {
      composition: 'editorial-section',
      title: '过渡页不应静默吞掉表格',
      table: { headers: ['指标', '数值'], rows: [['A100', '8']] },
    },
    {
      composition: 'thesis-bars',
      title: '条形页不应同时传 bars 与 chart 导致其一丢失',
      bars: [{ label: 'A', value: 10 }, { label: 'B', value: 20 }],
      chart: { kind: 'bar', categories: ['A', 'B'], series: [{ name: 'S1', values: [10, 20] }] },
    },
    {
      composition: 'curve-architecture',
      title: '架构页不应静默吞掉分栏卡片',
      steps: [{ title: 'S1' }, { title: 'S2' }],
      columns: [{ title: 'C1', items: ['X'] }, { title: 'C2', items: ['Y'] }],
    },
  ];
  for (const badPage of unsupportedFieldPages) {
    assert.throws(
      () => planSlideCreate(newDeck('deck_bad_field', '不适用字段检查', 's_bf'), { pages: [badPage] }),
      (err: unknown) => err instanceof DocumentError && err.code === 'EDITORIAL_FIELD_UNSUPPORTED',
      `Expected EDITORIAL_FIELD_UNSUPPORTED for ${badPage.composition}`,
    );
  }
});

test('SVG 精确语义与拒绝边界回归：反向/垂直线性渐变、radialGradient 拒绝、多节点并集 clipPath、tspan 独立样式与坐标偏移拒绝', () => {
  // 1. Reversed horizontal linearGradient (x1="100%" -> x2="0%"): stop 0% (#FF0000) must appear on RIGHT, stop 100% (#0000FF) on LEFT
  const reversedGradSvg = `
    <svg viewBox="0 0 200 80">
      <defs>
        <linearGradient id="revX" x1="100%" y1="0%" x2="0%" y2="0%">
          <stop offset="0%" stop-color="#FF0000"/>
          <stop offset="100%" stop-color="#0000FF"/>
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="200" height="80" fill="url(#revX)"/>
    </svg>
  `;
  const revImported = importSvgToElements(reversedGradSvg, {
    targetBox: { x: 100, y: 100, width: 400, height: 160 },
  });
  assert.ok(revImported.warnings.some(w => w.includes('linearGradient')), 'Must emit explicit linearGradient degradation warning');
  const sortedByX = [...revImported.elements].sort((a, b) => a.geometry.x - b.geometry.x);
  assert.ok(sortedByX.length >= 5);
  const leftmostFill = sortedByX[0].style.fill;
  const rightmostFill = sortedByX.at(-1)!.style.fill;
  const redChannel = (hex: string) => Number.parseInt(hex.slice(1, 3), 16);
  const blueChannel = (hex: string) => Number.parseInt(hex.slice(5, 7), 16);
  assert.ok(
    blueChannel(leftmostFill) > redChannel(leftmostFill),
    `Expected leftmost band of x1=100%->x2=0% gradient to be blue-dominant, got ${leftmostFill}`,
  );
  assert.ok(
    redChannel(rightmostFill) > blueChannel(rightmostFill),
    `Expected rightmost band of x1=100%->x2=0% gradient to be red-dominant, got ${rightmostFill}`,
  );

  // 2. radialGradient must be explicitly rejected with SVG_UNSUPPORTED
  const radialSvg = `
    <svg viewBox="0 0 100 100">
      <defs>
        <radialGradient id="rg"><stop offset="0%" stop-color="#FF0000"/><stop offset="100%" stop-color="#0000FF"/></radialGradient>
      </defs>
      <circle cx="50" cy="50" r="40" fill="url(#rg)"/>
    </svg>
  `;
  assert.throws(
    () => importSvgToElements(radialSvg),
    (err: unknown) => err instanceof DocumentError && err.code === 'SVG_UNSUPPORTED',
  );

  // 3. Multi-node <clipPath> must compute boolean UNION (two disjoint windows -> 2 closed sub-contours, NOT empty intersection!)
  const unionClipSvg = `
    <svg viewBox="0 0 200 100">
      <defs>
        <clipPath id="dualWindow">
          <rect x="10" y="15" width="60" height="70"/>
          <rect x="130" y="15" width="60" height="70"/>
        </clipPath>
      </defs>
      <rect x="0" y="0" width="200" height="100" fill="#2563EB" clip-path="url(#dualWindow)"/>
    </svg>
  `;
  const clippedUnion = importSvgToElements(unionClipSvg, {
    targetBox: { x: 0, y: 0, width: 200, height: 100 },
  });
  assert.equal(clippedUnion.elements.length, 1);
  const clippedPathEl = clippedUnion.elements[0];
  assert.equal(clippedPathEl.type, 'path');
  const closedSubRings = clippedPathEl.path![0].commands.filter(c => c.type === 'Z').length;
  assert.equal(closedSubRings, 2, 'Disjoint 2-rect <clipPath> union must yield 2 closed regions');
  assert.ok(clippedPathEl.geometry.width >= 178, `Expected union bounds spanning x=10..190 (width ~180), got ${clippedPathEl.geometry.width}`);

  // 4. <tspan> with independent inline style / attributes preserves rich runs; <tspan> with x/y/dx/dy/rotate rejects with SVG_UNSUPPORTED
  const styledTspanSvg = `
    <svg viewBox="0 0 420 80">
      <text x="20" y="48" font-size="20" fill="#17213B">状态：<tspan fill="#DC2626" font-weight="bold">125%负载</tspan><tspan style="fill:#2563EB;font-style:italic;text-decoration:underline">（集群实验）</tspan></text>
    </svg>
  `;
  const tspanImported = importSvgToElements(styledTspanSvg, {
    targetBox: { x: 80, y: 80, width: 420, height: 80 },
  });
  assert.equal(tspanImported.elements.length, 1);
  const richTextEl = tspanImported.elements[0];
  assert.equal(richTextEl.type, 'text');
  assert.equal(richTextEl.text, '状态：125%负载（集群实验）');
  assert.ok(richTextEl.paragraphs?.length === 1);
  const runs = richTextEl.paragraphs![0].runs;
  assert.equal(runs.length, 3);
  assert.equal(runs[1].text, '125%负载');
  assert.equal(runs[1].style?.color, '#DC2626');
  assert.equal(runs[1].style?.bold, true);
  assert.equal(runs[2].text, '（集群实验）');
  assert.equal(runs[2].style?.color, '#2563EB');
  assert.equal(runs[2].style?.italic, true);
  assert.equal(runs[2].style?.underline, true);

  for (const positionedTspan of [
    '<svg viewBox="0 0 200 80"><text x="10" y="30">第一行<tspan x="10" dy="24">第二行</tspan></text></svg>',
    '<svg viewBox="0 0 200 80"><text x="10" y="30">偏移<tspan dx="12">片段</tspan></text></svg>',
    '<svg viewBox="0 0 200 80"><text x="10" y="30">绝对<tspan y="55">纵坐标</tspan></text></svg>',
    '<svg viewBox="0 0 200 80"><text x="10" y="30">字距<tspan style="letter-spacing:4px">拉开</tspan></text></svg>',
  ]) {
    assert.throws(
      () => importSvgToElements(positionedTspan),
      (err: unknown) => err instanceof DocumentError && err.code === 'SVG_UNSUPPORTED',
      `Expected SVG_UNSUPPORTED for ${positionedTspan}`,
    );
  }

  // 5. <text> with own or inherited <g clip-path="..."> must explicitly reject with SVG_UNSUPPORTED
  for (const clippedTextSvg of [
    '<svg viewBox="0 0 200 80"><defs><clipPath id="c"><rect x="0" y="0" width="80" height="40"/></clipPath></defs><g clip-path="url(#c)"><text x="10" y="25">被裁文字</text></g></svg>',
    '<svg viewBox="0 0 200 80"><defs><clipPath id="c"><rect x="0" y="0" width="80" height="40"/></clipPath></defs><text x="10" y="25" clip-path="url(#c)">被裁文字</text></svg>',
  ]) {
    assert.throws(
      () => importSvgToElements(clippedTextSvg),
      (err: unknown) => err instanceof DocumentError && err.code === 'SVG_UNSUPPORTED',
    );
  }

  // 6. SVG namedColors must match CSS standard hex values
  const cssColorSvg = `
    <svg viewBox="0 0 400 100">
      <rect id="c_red" x="0" y="0" width="50" height="50" fill="red"/>
      <rect id="c_green" x="60" y="0" width="50" height="50" fill="green"/>
      <rect id="c_blue" x="120" y="0" width="50" height="50" fill="blue"/>
      <rect id="c_yellow" x="180" y="0" width="50" height="50" fill="yellow"/>
    </svg>
  `;
  const cssColorsImported = importSvgToElements(cssColorSvg, { targetBox: { x: 0, y: 0, width: 400, height: 100 } });
  assert.deepEqual(
    cssColorsImported.elements.map(e => e.style.fill),
    ['#FF0000', '#008000', '#0000FF', '#FFFF00'],
  );
});

test('thesis-bars 真实数据比例与防孤行回归：0 不绘制数据条、1/1000 超微比例精确 path 不夸大、负值明确拒绝、数字与 % 不孤行', () => {
  // 1. Negative bar values must explicitly reject and recommend native chart (never point right!)
  assert.throws(
    () =>
      planSlideCreate(newDeck('deck_neg_bar', '负值检查', 's_nb'), {
        pages: [
          {
            composition: 'thesis-bars',
            title: '负值收益不应向右侧正向绘制',
            bars: [
              { label: '对照组', value: -2, displayValue: '-2%' },
              { label: '优化组', value: 1, displayValue: '+1%' },
            ],
          },
        ],
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'NEGATIVE_THESIS_BAR',
  );

  // 2. Zero (0) draws NO data bar; ultra-small 1/1000 uses exact sub-pixel vector path (never inflated to 4% / 8px!)
  const honestDeck = planSlideCreate(newDeck('deck_honest_bars', '精确比例与防孤行', 's_hb'), {
    pages: [
      {
        composition: 'thesis-bars',
        title: '高负载下，P95 响应时间降低约 54%',
        bars: [
          { label: '满载峰值基线', value: 1000, displayValue: '1000' },
          { label: '千分之一超微残余', value: 1, displayValue: '1' },
          { label: '完全清零组', value: 0, displayValue: '0' },
        ],
        source: '压测监控实测（2026）',
      },
    ],
  }).deck;

  validateDeck(honestDeck);
  assert.deepEqual(layoutWarnings(honestDeck, measureFontText), []);
  const slide = honestDeck.slides[0];

  // Only bars 1 and 2 (values 1000 and 1) may emit a "比较数据条"; value 0 must NOT emit "比较数据条 3"
  const bar1 = slide.elements.find(e => e.name === '比较数据条 1');
  const bar2 = slide.elements.find(e => e.name === '比较数据条 2');
  const bar3 = slide.elements.find(e => e.name === '比较数据条 3');
  assert.ok(bar1 && bar1.type === 'rect');
  assert.ok(bar2 && bar2.type === 'path', '1/1000 bar (< 4px) must use exact sub-4px vector path');
  assert.equal(bar3, undefined, 'Zero-valued bar must not draw a filled bar');

  const fullTrackW = bar1.geometry.width;
  const microMaxU = Math.max(
    ...bar2.path![0].commands.map(c => (c.type === 'M' || c.type === 'L' ? c.x : 0)),
  );
  const renderedMicroPx = bar2.geometry.width * microMaxU;
  assert.ok(
    Math.abs(renderedMicroPx - fullTrackW / 1000) < 0.02,
    `Expected 1/1000 bar painted width ~${(fullTrackW / 1000).toFixed(3)}px, got ${renderedMicroPx.toFixed(3)}px`,
  );

  // 3. Title "高负载下，P95 响应时间降低约 54%" must retain exact text and never leave "%" orphaned on its own line
  const titleEl = slide.elements.find(e => e.name === '标题')!;
  assert.equal(titleEl.text, '高负载下，P95 响应时间降低约 54%');
  const laidOut = layoutText(titleEl, measureFontText);
  assert.equal(laidOut.overflow, false);
  const visualLines: string[] = [];
  let lastY: number | null = null;
  for (const frag of laidOut.fragments) {
    if (frag.marker) continue;
    if (lastY === null || Math.abs(frag.y - lastY) > 1.5) {
      visualLines.push(frag.text);
      lastY = frag.y;
    } else {
      visualLines[visualLines.length - 1] += frag.text;
    }
  }
  for (const ln of visualLines) {
    assert.notEqual(ln.trim(), '%', `Orphan "%" line detected in lines: ${JSON.stringify(visualLines)}`);
    assert.equal(/^%/.test(ln.trim()), false, `"%" must stay attached to "54" on the same line: ${JSON.stringify(visualLines)}`);
  }

  // Verify the same title across narrow side-rail compositions (324px asymmetric-figure & 416px hero-spotlight) also never orphans "%"
  const multiWidthDeck = planSlideCreate(newDeck('deck_no_orphan_multi', '多栏宽防孤行', 's_nom'), {
    pages: [
      { composition: 'asymmetric-figure', title: '高负载下，P95 响应时间降低约 54%', body: ['窄栏 324px 宽度验证。'] },
      { composition: 'hero-spotlight', title: '高负载下，P95 响应时间降低约 54%', body: ['侧栏 416px 宽度验证。'] },
    ],
  }).deck;
  for (const s of multiWidthDeck.slides) {
    const tEl = s.elements.find(e => e.name === '标题')!;
    assert.equal(tEl.text, '高负载下，P95 响应时间降低约 54%');
    const frags = layoutText(tEl, measureFontText).fragments.filter(f => !f.marker);
    const lines: string[] = [];
    let y0: number | null = null;
    for (const f of frags) {
      if (y0 === null || Math.abs(f.y - y0) > 1.5) { lines.push(f.text); y0 = f.y; }
      else lines[lines.length - 1] += f.text;
    }
    assert.equal(lines.some(l => /^%/.test(l.trim())), false, `Orphan "%" in ${s.name}: ${JSON.stringify(lines)}`);
  }

  // 4. hero-spotlight (default & focalSide='right', with & without spotlight) fits 20-45 char caption + source without overlapping hero image, loupe, or footer
  const heroCapDeck = planSlideCreate(newDeck('deck_hero_cap', '主图图注容量核验', 's_hc'), {
    footerText: '课题组实验复核 · 2026',
    showSlideNumber: true,
    pages: [
      {
        composition: 'hero-spotlight',
        kicker: '封面摘要',
        title: '高倍率循环后电解质界面微观形貌对照',
        assetId: 'asset_sem_0',
        notes: '首页验证。',
      },
      {
        composition: 'hero-spotlight',
        kicker: '微观形貌实证',
        title: '循环千次后致密修饰界面无任何锂枝晶穿刺痕迹',
        body: ['横截面聚焦离子束切片展现纳米级均匀共形包覆。', '局部放大区晶界交汇处保持连续晶格过渡。'],
        assetId: 'asset_sem_1',
        spotlight: { crop: { x: 0.25, y: 0.3, width: 0.25, height: 0.25 }, shape: 'circle', label: '晶界三叉区 50,000× 无孔隙共形层' },
        caption: '图 3：1000 次循环后 FIB-SEM 截面全幅实景与局部晶界放大观测结果',
        source: '电镜表征中心 FIB-SEM 原始图像编号 #SEM-2026-884（25 °C）',
        notes: '左侧主图+放大镜+长图注来源验证。',
      },
      {
        composition: 'hero-spotlight',
        focalSide: 'right',
        kicker: '对照复现',
        title: '右侧全幅主图与左侧叙事栏图注容量验证',
        body: ['翻转重心后底部图注与来源同样保持不重叠且字号合规。'],
        assetId: 'asset_sem_2',
        caption: '图 4：标准二十余字图注说明在右侧主图构图中完整显示',
        source: '同步辐射原位成像台账第 42 页实验记录',
        notes: '右侧主图默认无放大镜长图注来源验证。',
      },
    ],
  }).deck;
  validateDeck(heroCapDeck);
  assert.deepEqual(layoutWarnings(heroCapDeck, measureFontText), []);
  const heroDiag = diagnoseDeck(heroCapDeck, { profile: 'general', measure: measureFontText });
  assert.equal(heroDiag.counts.errors, 0, JSON.stringify(heroDiag.issues));
  assert.equal(heroDiag.counts.advice, 0, JSON.stringify(heroDiag.issues));
});
