import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  createChart,
  createTable,
  deckContentSignature,
  defaultFooter,
  defaultLogoBox,
  defaultStyle,
  dependenciesFor,
  detectStackedCards,
  evaluateDeckVisualHardCheck,
  evaluateSlideHardCheck,
  extractReferenceLayoutProfile,
  injectSvgOverlay,
  makeElement,
  newDeck,
  plannedSlideSchema,
  renderVerificationBadgeSvg,
  replaceSlideContentOps,
  slideContentSignature,
  slideReviewScoresSchema,
  slideVisualContentFingerprint,
  sumSlideReviewScores,
  themes,
  type Deck,
  type ElementInput,
  type Operation,
  type PlannedSlideSpec,
} from './index.ts';

function buildDeckWithElements(elements: ElementInput[], notes?: string): Deck {
  const base = newDeck('vtest_deck', '视觉设计单元测试稿', 'slide_1');
  const ops: Operation[] = elements.map(element => ({
    type: 'addElement',
    slideId: 'slide_1',
    element,
  }));
  if (notes !== undefined) {
    ops.push({ type: 'setNotes', slideId: 'slide_1', notes });
  }
  return ops.length
    ? applyBatch(base, { idempotencyKey: 'seed', ops, readSet: dependenciesFor(base, ops) }).deck
    : base;
}

const samplePlanSlide: PlannedSlideSpec = plannedSlideSchema.parse({
  slideId: 'slide_1',
  title: '核心架构演进',
  intent: '阐明三层解耦收益',
  composition: '顶栏结论标题 + 左右分栏架构对比',
  evidence: '基于内部基准测试 Q4 数据',
  assets: ['原生架构图'],
  notesRequirement: '强调延迟下降 42% 的关键路径',
  keySlide: true,
  candidates: [
    { id: 'cand_a', label: '左右双栏架构图', composition: '左痛点右新架构流程图', focalType: 'diagram' },
    { id: 'cand_b', label: '上下分层拓扑', composition: '三层横向总线拓扑', focalType: 'diagram' },
  ],
  selectedCandidateId: 'cand_a',
});

test('八维评分模型精确匹配权重（总分100），硬检查对空页、溢出、低对比与缺备注严格封顶', () => {
  const fullScores = slideReviewScoresSchema.parse({
    expression: 20,
    hierarchy: 15,
    composition: 15,
    graphics: 15,
    typography: 10,
    color: 10,
    creativity: 10,
    coherence: 5,
  });
  assert.equal(sumSlideReviewScores(fullScores), 100);
  assert.throws(() => slideReviewScoresSchema.parse({ ...fullScores, expression: 21 }));
  assert.throws(() => slideReviewScoresSchema.parse({ ...fullScores, coherence: 6 }));

  // Empty slide cannot pass hard check even if model self-evaluates 100
  const emptyDeck = buildDeckWithElements([]);
  const emptyCheck = evaluateSlideHardCheck(emptyDeck, emptyDeck.slides[0], samplePlanSlide);
  assert.equal(emptyCheck.passed, false);
  assert.ok(emptyCheck.hardScoreCap <= 20);
  assert.ok(emptyCheck.findings.some(f => f.code === 'EMPTY_SLIDE'));

  // Overflowing + low-contrast + out-of-bounds + missing planned notes slide is capped & blocked
  const badDeck = buildDeckWithElements([
    makeElement({
      id: 'bad_title',
      type: 'text',
      name: '标题',
      text: '低对比度且溢出的超长标题\n第二行\n第三行\n第四行',
      geometry: { x: 1050, y: 40, width: 320, height: 26, rotation: 0 },
      style: { ...defaultStyle, color: '#EAEAEA', fontSizePt: 30, bold: true },
    }),
  ]);
  const badCheck = evaluateSlideHardCheck(badDeck, badDeck.slides[0], samplePlanSlide);
  assert.equal(badCheck.passed, false);
  assert.ok(badCheck.hardScoreCap < 70);
  assert.ok(badCheck.findings.some(f => f.code === 'OUT_OF_BOUNDS'));
  assert.ok(badCheck.findings.some(f => f.code === 'TEXT_OVERFLOW'));
  assert.ok(badCheck.findings.some(f => f.code === 'LOW_CONTRAST'));
  assert.ok(badCheck.findings.some(f => f.code === 'MISSING_PLANNED_NOTES'));

  // Clean balanced slide with clear hierarchy and planned notes passes hard check cleanly
  const goodDeck = buildDeckWithElements(
    [
      makeElement({
        id: 'good_title',
        type: 'text',
        name: '标题',
        text: '三层解耦使端到端延迟下降 42%',
        geometry: { x: 88, y: 56, width: 1100, height: 64, rotation: 0 },
        style: { ...defaultStyle, color: '#17213B', fontSizePt: 34, bold: true },
      }),
      makeElement({
        id: 'good_left',
        type: 'roundRect',
        name: '左栏焦点',
        text: '网关与状态分离',
        geometry: { x: 88, y: 170, width: 520, height: 340, rotation: 0 },
        style: { ...defaultStyle, fill: '#EDF2FF', color: '#17213B', fontSizePt: 22 },
      }),
      createChart('good_chart', 'bar', () => 'ser_1'),
    ],
    '本页讲稿：先指出网关解耦后关键路径延迟下降 42%。',
  );
  const goodCheck = evaluateSlideHardCheck(goodDeck, goodDeck.slides[0], samplePlanSlide);
  assert.equal(goodCheck.passed, true);
  assert.ok(goodCheck.hardScoreCap >= 85);
});

test('堆叠卡片反模式检测识别互相遮挡与单调重复卡片，整稿硬检查识别连续雷同构图', () => {
  const overlappingPile = buildDeckWithElements([
    makeElement({ id: 'c1', type: 'roundRect', text: '卡片1', geometry: { x: 200, y: 180, width: 420, height: 200, rotation: 0 } }),
    makeElement({ id: 'c2', type: 'roundRect', text: '卡片2', geometry: { x: 240, y: 210, width: 420, height: 200, rotation: 0 } }),
    makeElement({ id: 'c3', type: 'roundRect', text: '卡片3', geometry: { x: 280, y: 240, width: 420, height: 200, rotation: 0 } }),
  ]);
  const pileRes = detectStackedCards(overlappingPile.slides[0]);
  assert.ok(pileRes.count >= 3);
  assert.match(pileRes.reason ?? '', /遮挡/);

  const monotonous = buildDeckWithElements(
    [0, 1, 2, 3, 4, 5].map(i =>
      makeElement({
        id: `m_${i}`,
        type: 'roundRect',
        text: `卡片 ${i}`,
        geometry: { x: 80 + (i % 3) * 380, y: 180 + Math.floor(i / 3) * 220, width: 340, height: 170, rotation: 0 },
      }),
    ),
  );
  const monoRes = detectStackedCards(monotonous.slides[0]);
  assert.equal(monoRes.count, 6);

  // "两个同面积色块+文字" anti-pattern: cannot score >= 75 or pass hard check, and emits concrete rework suggestions
  const twoEqualBlocks = buildDeckWithElements(
    [
      makeElement({
        id: 'eq_title',
        type: 'text',
        text: '双栏常规介绍页',
        geometry: { x: 88, y: 56, width: 1000, height: 60, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 32, bold: true },
      }),
      makeElement({
        id: 'eq_card_1',
        type: 'roundRect',
        text: '左栏说明文字内容',
        geometry: { x: 88, y: 170, width: 530, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#EDF2FF', fontSizePt: 20 },
      }),
      makeElement({
        id: 'eq_card_2',
        type: 'roundRect',
        text: '右栏说明文字内容',
        geometry: { x: 662, y: 170, width: 530, height: 360, rotation: 0 },
        style: { ...defaultStyle, fill: '#EDF2FF', fontSizePt: 20 },
      }),
    ],
    '补充备注说明文字',
  );
  const twoEqualCheck = evaluateSlideHardCheck(twoEqualBlocks, twoEqualBlocks.slides[0], samplePlanSlide);
  assert.equal(twoEqualCheck.passed, false, 'Two equal-area plain blocks + text must not pass hard check');
  assert.ok(twoEqualCheck.hardScoreCap <= 72);
  assert.ok((twoEqualCheck.reworkSuggestions?.length ?? 0) >= 1);
  assert.match(twoEqualCheck.reworkSuggestions!.join(' '), /slide_redesign|非对称|editorial/);

  // Build 4 slides with identical element geometry layout -> evaluateDeckVisualHardCheck flags duplicate composition
  let multi = buildDeckWithElements([
    makeElement({ id: 't0', type: 'text', text: '标题0', geometry: { x: 88, y: 60, width: 900, height: 60, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 34, bold: true } }),
    makeElement({ id: 'b0', type: 'text', text: '正文0', geometry: { x: 88, y: 180, width: 900, height: 320, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 20 } }),
  ]);
  const addOps: Operation[] = [1, 2, 3].map(i => ({
    type: 'addSlide',
    slideId: `dup_${i}`,
    name: `重复页 ${i}`,
    elements: [
      makeElement({ id: `t_${i}`, type: 'text', text: `标题${i}`, geometry: { x: 88, y: 60, width: 900, height: 60, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 34, bold: true } }),
      makeElement({ id: `b_${i}`, type: 'text', text: `正文${i}`, geometry: { x: 88, y: 180, width: 900, height: 320, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 20 } }),
    ],
  }));
  multi = applyBatch(multi, { idempotencyKey: 'dups', ops: addOps, readSet: dependenciesFor(multi, addOps) }).deck;
  const deckCheck = evaluateDeckVisualHardCheck(multi);
  assert.ok(deckCheck.duplicateGroups.length >= 1);
  assert.equal(deckCheck.rhythmSequence.length, 4);
});

test('参考稿布局分析提供可解释几何与比例特征，严禁泄露原稿标题、正文、备注、图表数据或素材ID', () => {
  const secretTitle = '绝密商业并购项目代号麒麟';
  const secretBody = '核心客户名单与未公开财务预测 987654';
  const secretNotes = '内部谈判底价备注绝不可外泄';
  const secretAsset = 'asset_private_confidential_99';

  let refDeck = newDeck('deck_ref_01', secretTitle, 'ref_s1');
  const chart = createChart('ref_chart', 'bar', () => 'ref_series_secret');
  chart.chart!.options.title = '机密营收预测曲线';
  chart.chart!.categories = ['机密分部A', '机密分部B'];
  for (const s of chart.chart!.series) {
    s.values = [42, 68];
  }
  let cellSeq = 0;
  const table = createTable('ref_table', 2, 2, () => `ref_cell_${++cellSeq}`);
  table.table!.rows[0].cells[0].text = '机密客户甲';

  const ops: Operation[] = [
    {
      type: 'addElement',
      slideId: 'ref_s1',
      element: makeElement({
        id: 'ref_h1',
        type: 'text',
        text: secretBody,
        geometry: { x: 92, y: 58, width: 1080, height: 64, rotation: 0 },
        style: { ...defaultStyle, fontSizePt: 36, bold: true, color: '#142038' },
      }),
    },
    {
      type: 'addElement',
      slideId: 'ref_s1',
      element: makeElement({
        id: 'ref_img',
        type: 'image',
        assetId: secretAsset,
        geometry: { x: 92, y: 170, width: 480, height: 360, rotation: 0 },
      }),
    },
    { type: 'setNotes', slideId: 'ref_s1', notes: secretNotes },
    {
      type: 'addSlide',
      slideId: 'ref_s2',
      name: '机密财务页',
      elements: [chart, table],
    },
  ];
  refDeck = applyBatch(refDeck, { idempotencyKey: 'ref_seed', ops, readSet: dependenciesFor(refDeck, ops) }).deck;

  const profile = extractReferenceLayoutProfile(refDeck);
  assert.equal(profile.contentOnlyExcluded, true);
  assert.equal(profile.slideCount, 2);
  assert.ok(profile.explanations.length >= 4);
  // Slide 1 minLeft = 92 (ref_h1/ref_img), Slide 2 minLeft = 160 (default createTable x=160, createChart x=180) -> median([92, 160]) = 126
  assert.equal(profile.margins.leftPx, 126);
  assert.ok(profile.typographyScale.headingPt >= 24);
  assert.ok(profile.paletteRoles.inkContrastRatio >= 7);

  const serialized = JSON.stringify(profile);
  for (const forbidden of [
    secretTitle,
    secretBody,
    secretNotes,
    secretAsset,
    '麒麟',
    '987654',
    '机密营收预测曲线',
    '机密分部A',
    '机密客户甲',
    '机密财务页',
  ]) {
    assert.ok(!serialized.includes(forbidden), `Reference profile leaked confidential token: ${forbidden}`);
  }
});

test('视觉校验角标使用纯矢量路径与几何图形绘制，不含明文 <text> 节点且不污染源文档签名', () => {
  const deck = buildDeckWithElements([
    makeElement({ id: 't1', type: 'text', text: '正式页面标题' }),
  ]);
  const sigBefore = slideContentSignature(deck.slides[0]);
  const deckSigBefore = deckContentSignature(deck);

  const badge = renderVerificationBadgeSvg('K7P9', 'diamond', 1280);
  assert.ok(badge.includes('<path'));
  assert.ok(!badge.includes('<text'), 'Verification badge must not embed <text> tags');
  assert.ok(!badge.includes('K7P9'), 'Verification badge SVG must not contain literal ASCII code string');

  const wrapped = injectSvgOverlay('<svg width="1280" height="720"><rect width="1280" height="720"/></svg>', badge);
  assert.ok(wrapped.endsWith('</svg>'));
  assert.equal(slideContentSignature(deck.slides[0]), sigBefore);
  assert.equal(deckContentSignature(deck), deckSigBefore);
});

test('候选方案切换与整页重设计自动重映射元素/组合/连线/图表/表格ID，避免 ID_RETIRED 且支持一次撤销', () => {
  const initial = buildDeckWithElements([
    makeElement({ id: 'n1', type: 'roundRect', name: '节点1', text: '输入', geometry: { x: 100, y: 200, width: 240, height: 100, rotation: 0 } }),
    makeElement({ id: 'n2', type: 'roundRect', name: '节点2', text: '输出', geometry: { x: 500, y: 200, width: 240, height: 100, rotation: 0 } }),
    makeElement({
      id: 'edge_1',
      type: 'line',
      name: '连接线',
      connector: { start: { objectId: 'n1', anchor: 'right' }, end: { objectId: 'n2', anchor: 'left' }, endArrow: true },
    }),
  ]);
  const grouped = applyBatch(initial, {
    idempotencyKey: 'grp',
    ops: [{ type: 'groupElements', slideId: 'slide_1', groupId: 'g_init', name: '流程图组', objectIds: ['n1', 'n2'] }],
    readSet: dependenciesFor(initial, [{ type: 'groupElements', slideId: 'slide_1', groupId: 'g_init', name: '流程图组', objectIds: ['n1', 'n2'] }]),
  }).deck;

  const variantASnapshot = structuredClone(grouped.slides[0]);
  let cSeq = 0;
  const variantBDeck = buildDeckWithElements(
    [
      makeElement({ id: 'vb_title', type: 'text', text: '方案 B 数据视图' }),
      createChart('vb_chart', 'line', () => 'vb_ser'),
      createTable('vb_tbl', 2, 2, () => `vb_c_${++cSeq}`),
    ],
    '方案 B 讲稿',
  );
  const variantBSnapshot = variantBDeck.slides[0];

  // Switch to Variant B, then switch BACK to Variant A (whose original IDs 'n1','n2','g_init' are now retired in deletedIds!)
  const toB = replaceSlideContentOps(grouped, 'slide_1', variantBSnapshot, 'sw_b');
  const afterB = applyBatch(grouped, { idempotencyKey: 'to_b', ops: toB.ops, readSet: toB.readSet });
  assert.equal(afterB.deck.slides[0].notes, '方案 B 讲稿');
  assert.ok(afterB.deck.slides[0].elements.some(e => e.type === 'chart'));

  const backToA = replaceSlideContentOps(afterB.deck, 'slide_1', variantASnapshot, 'sw_a');
  const afterA = applyBatch(afterB.deck, { idempotencyKey: 'back_a', ops: backToA.ops, readSet: backToA.readSet });
  const line = afterA.deck.slides[0].elements.find(e => e.type === 'line')!;
  assert.ok(line.connector && 'objectId' in line.connector.start);
  assert.equal(afterA.deck.slides[0].groups?.length, 1);

  // Undo backToA in a single atomic batch restores Variant B cleanly
  const undone = applyBatch(
    afterA.deck,
    { idempotencyKey: 'undo_a', ops: afterA.inverse, readSet: afterA.undoReadSet },
    { restore: true },
  );
  assert.equal(undone.deck.slides[0].notes, '方案 B 讲稿');
  assert.ok(undone.deck.slides[0].elements.some(e => e.type === 'table'));
});

test('视觉签名覆盖可见主题、页脚、Logo 与页面顺序，候选指纹忽略临时对象ID识别相同候选', () => {
  let deck = buildDeckWithElements([
    makeElement({ id: 's1_t', type: 'text', text: '第1页标题', geometry: { x: 88, y: 60, width: 800, height: 60, rotation: 0 } }),
  ]);
  const addS2: Operation[] = [
    {
      type: 'addSlide',
      slideId: 'slide_2',
      name: '第 2 页',
      elements: [
        makeElement({ id: 's2_t', type: 'text', text: '第2页标题', geometry: { x: 88, y: 60, width: 800, height: 60, rotation: 0 } }),
      ],
    },
  ];
  deck = applyBatch(deck, { idempotencyKey: 'add_s2', ops: addS2, readSet: dependenciesFor(deck, addS2) }).deck;

  const s2SigBase = slideContentSignature(deck.slides[1], deck);
  const deckSigForward = deckContentSignature(deck, ['slide_1', 'slide_2']);
  const deckSigReverse = deckContentSignature(deck, ['slide_2', 'slide_1']);
  assert.notEqual(deckSigForward, deckSigReverse, 'Reversed slide order must produce a different deck signature');

  // Footer with showOnFirstSlide=false alters visible footer on slide_2 -> slide_2 signature & deck signature must change
  const footerOp: Operation[] = [
    {
      type: 'setFooter',
      footer: { ...defaultFooter, text: '内部审阅版', showSlideNumber: true, showOnFirstSlide: false },
    },
  ];
  const withFooter = applyBatch(deck, {
    idempotencyKey: 'set_ft',
    ops: footerOp,
    readSet: dependenciesFor(deck, footerOp),
  }).deck;
  assert.notEqual(slideContentSignature(withFooter.slides[1], withFooter), s2SigBase);
  assert.notEqual(deckContentSignature(withFooter, ['slide_1', 'slide_2']), deckSigForward);

  // Logo & Theme changes must also alter slide & deck visual signatures
  const logoOp: Operation[] = [
    {
      type: 'setLogo',
      logo: {
        assetId: 'asset_brand_logo',
        box: { ...defaultLogoBox },
        opacity: 0.9,
        showOnFirstSlide: true,
      },
    },
  ];
  const withLogo = applyBatch(withFooter, {
    idempotencyKey: 'set_lg',
    ops: logoOp,
    readSet: dependenciesFor(withFooter, logoOp),
  }).deck;
  assert.notEqual(slideContentSignature(withLogo.slides[0], withLogo), slideContentSignature(withFooter.slides[0], withFooter));

  const themeOp: Operation[] = [{ type: 'setTheme', theme: themes[0] }];
  const withTheme = applyBatch(withLogo, {
    idempotencyKey: 'set_th',
    ops: themeOp,
    readSet: dependenciesFor(withLogo, themeOp),
  }).deck;
  assert.notEqual(slideContentSignature(withTheme.slides[0], withTheme), slideContentSignature(withLogo.slides[0], withLogo));

  // Candidate content fingerprint: same visual content with fresh IDs matches; distinct layout differs
  const cand1 = buildDeckWithElements([
    makeElement({ id: 'id_alpha_1', type: 'text', name: 'A', text: '相同构图标题', geometry: { x: 90, y: 80, width: 700, height: 64, rotation: 0 } }),
    makeElement({ id: 'id_alpha_2', type: 'roundRect', name: 'B', text: '相同焦点框', geometry: { x: 90, y: 190, width: 520, height: 260, rotation: 0 } }),
  ]).slides[0];
  const cand2SameContentFreshIds = buildDeckWithElements([
    makeElement({ id: 'id_beta_9', type: 'roundRect', name: '不同对象名B', text: '相同焦点框', geometry: { x: 90, y: 190, width: 520, height: 260, rotation: 0 } }),
    makeElement({ id: 'id_beta_8', type: 'text', name: '不同对象名A', text: '相同构图标题', geometry: { x: 90, y: 80, width: 700, height: 64, rotation: 0 } }),
  ]).slides[0];
  const cand3Distinct = buildDeckWithElements([
    makeElement({ id: 'id_gamma_1', type: 'text', text: '右侧主视觉构图标题', geometry: { x: 90, y: 80, width: 700, height: 64, rotation: 0 } }),
    makeElement({ id: 'id_gamma_2', type: 'ellipse', text: '圆形舞台焦点', geometry: { x: 760, y: 180, width: 360, height: 360, rotation: 0 } }),
  ]).slides[0];
  assert.equal(slideVisualContentFingerprint(cand1), slideVisualContentFingerprint(cand2SameContentFreshIds));
  assert.notEqual(slideVisualContentFingerprint(cand1), slideVisualContentFingerprint(cand3Distinct));
});
