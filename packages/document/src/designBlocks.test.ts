import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  blockStateSchema,
  blockUserControlInputSchema,
  cloneBlockElementsWithFreshIds,
  compileBlockItemsToElements,
  computeBlockBounds,
  dependenciesFor,
  isAbusiveWholeSlideSingleBlock,
  newDeck,
  type ElementInput,
  type Operation,
} from './index.ts';

function applyElementsToDeck(elements: ElementInput[]) {
  const base = newDeck('blk_unit_deck', '语义内容块契约单测稿', 'slide_1');
  const addNonLines = elements.filter(e => e.type !== 'line');
  const addLines = elements.filter(e => e.type === 'line');
  const ops: Operation[] = [...addNonLines, ...addLines].map(element => ({
    type: 'addElement',
    slideId: 'slide_1',
    element,
  }));
  return ops.length
    ? applyBatch(base, { idempotencyKey: 'blk_seed', ops, readSet: dependenciesFor(base, ops) }).deck
    : base;
}

test('BlockState / BlockPlan / DesignBlock 与用户控制协议契约校验严格匹配 v0.4 规范', () => {
  const parsed = blockStateSchema.parse({
    version: 3,
    activeSlideId: 'slide_1',
    activeBlockId: 'hero',
    activeVariantId: 'var_a',
    updatedAt: '2026-12-17T08:00:00.000Z',
    plans: [
      {
        slideId: 'slide_1',
        blocks: [
          {
            id: 'title',
            title: '封面主标题',
            intent: '建立单一核心视觉结论',
            status: 'done',
            bounds: { x: 96, y: 120, width: 1080, height: 96 },
            objectIds: ['el_1'],
            locked: true,
            feedback: ['保留该字号与位置'],
            historyCount: 1,
            review: '对比度与留白通过',
          },
        ],
      },
      {
        slideId: 'slide_1',
        variantId: 'var_a',
        variantLabel: '非对称焦点版',
        retired: false,
        blocks: [
          {
            id: 'hero',
            title: '左侧主舞台视觉',
            intent: '65:35 非对称焦点',
            status: 'building',
            objectIds: ['el_2'],
          },
        ],
      },
    ],
  });
  assert.equal(parsed.version, 3);
  assert.equal(parsed.plans.length, 2);
  assert.equal(parsed.plans[0].blocks[0].locked, true);

  // User control input checks
  assert.equal(
    blockUserControlInputSchema.parse({
      slideId: 'slide_1',
      blockId: 'title',
      expectedVersion: 3,
      idempotencyKey: 'ctrl_lock_1',
      action: 'lock',
    }).action,
    'lock',
  );
  // feedback requires non-empty comment
  assert.throws(() =>
    blockUserControlInputSchema.parse({
      slideId: 'slide_1',
      blockId: 'title',
      expectedVersion: 3,
      idempotencyKey: 'ctrl_fb_bad',
      action: 'feedback',
    }),
  );
  // adoptVariant requires variantId
  assert.throws(() =>
    blockUserControlInputSchema.parse({
      slideId: 'slide_1',
      blockId: 'hero',
      expectedVersion: 3,
      idempotencyKey: 'ctrl_adopt_bad',
      action: 'adoptVariant',
    }),
  );
  assert.equal(
    blockUserControlInputSchema.parse({
      slideId: 'slide_1',
      variantId: 'var_a',
      blockId: 'hero',
      expectedVersion: 3,
      idempotencyKey: 'ctrl_adopt_ok',
      action: 'adoptVariant',
    }).variantId,
    'var_a',
  );
});

test('简洁块元素描述自动编译为合法可编辑元素（文本、形状/card、连接线、表格、图表、矢量路径）并精确计算包围盒与无冲突克隆', () => {
  const compiled = compileBlockItemsToElements(
    [
      {
        id: 'node_a',
        kind: 'card',
        text: '网关解耦',
        x: 100,
        y: 180,
        w: 220,
        h: 90,
        fill: '#EDF2FF',
        color: '#17213B',
        bold: true,
      },
      {
        id: 'node_b',
        type: 'roundRect',
        text: '状态外置',
        x: 420,
        y: 180,
        width: 220,
        height: 90,
        fill: '#EDF2FF',
        color: '#17213B',
      },
      {
        type: 'line',
        from: { objectId: 'node_a', anchor: 'right' },
        to: { objectId: 'node_b', anchor: 'left' },
        endArrow: true,
      },
      {
        text: '吞吐提升 2.4x\nP99 延迟下降 42%',
        x: 100,
        y: 60,
        width: 820,
        height: 88,
        fontSizePt: 30,
        bold: true,
      },
      {
        x: 700,
        y: 180,
        width: 460,
        height: 200,
        tableSpec: {
          headers: ['阶段', '收益'],
          rows: [
            ['一期', '+65%'],
            ['二期', '+140%'],
          ],
        },
      },
      {
        x: 100,
        y: 420,
        width: 480,
        height: 230,
        chartSpec: {
          kind: 'bar',
          title: '各季度吞吐表现',
          categories: ['Q1', 'Q2', 'Q3'],
          series: [{ name: 'QPS(万)', values: [12, 19, 29] }],
        },
      },
      {
        type: 'path',
        x: 720,
        y: 430,
        width: 180,
        height: 120,
        fill: '#3B63E6',
        path: [
          {
            commands: [
              { type: 'M', x: 0.1, y: 0.8 },
              { type: 'Q', x1: 0.5, y1: 0.1, x: 0.9, y: 0.8 },
              { type: 'Z' },
            ],
            fill: true,
            stroke: false,
          },
        ],
      },
    ],
    { idPrefix: 'ut_blk', slideBackground: '#0F172A' },
  );

  assert.equal(compiled.length, 7);
  // Dark background auto-selects light readable text color when color is omitted
  assert.equal(compiled[3].style.color, '#F8FAFC');

  const deck = applyElementsToDeck(compiled);
  const slide = deck.slides[0];
  assert.equal(slide.elements.length, 7);

  const bounds = computeBlockBounds(slide, ['node_a', 'node_b', compiled[2].id]);
  assert.deepEqual(bounds, { x: 100, y: 180, width: 540, height: 90 });

  // Clone subset with fresh IDs and verify internal connector remapping + table/chart sub-ID remapping
  const cloned = cloneBlockElementsWithFreshIds(slide, slide.elements.map(e => e.id), 'fresh_clone');
  assert.equal(cloned.elements.length, 7);
  const clonedLine = cloned.elements.find(e => e.type === 'line')!;
  assert.ok(clonedLine.connector && 'objectId' in clonedLine.connector.start);
  if (clonedLine.connector && 'objectId' in clonedLine.connector.start && 'objectId' in clonedLine.connector.end) {
    assert.equal(clonedLine.connector.start.objectId, cloned.idMap.get('node_a'));
    assert.equal(clonedLine.connector.end.objectId, cloned.idMap.get('node_b'));
  }
  // Applying cloned elements alongside originals on the same slide has zero ID collisions
  const addClones: Operation[] = [
    ...cloned.elements.filter(e => e.type !== 'line'),
    ...cloned.elements.filter(e => e.type === 'line'),
  ].map(element => ({ type: 'addElement', slideId: 'slide_1', element }));
  const doubled = applyBatch(deck, {
    idempotencyKey: 'clone_apply',
    ops: addClones,
    readSet: dependenciesFor(deck, addClones),
  }).deck;
  assert.equal(doubled.slides[0].elements.length, 14);
});

test('反整页偷懒单块检测：拒绝一口气塞入多区域“整页”单块，同时放行真正一句话极简页与单幅复杂关系图', () => {
  // 1. Genuine 1-sentence minimalist slide in 1 block -> allowed
  const minimalistEls = compileBlockItemsToElements(
    [{ text: '让每一次演示都成为实时共创。', x: 120, y: 280, width: 1040, height: 110, fontSizePt: 44, bold: true }],
    { idPrefix: 'min' },
  );
  const minDeck = applyElementsToDeck(minimalistEls);
  assert.equal(
    isAbusiveWholeSlideSingleBlock(1, '核心金句', minDeck.slides[0], minimalistEls.map(e => e.id)).rejected,
    false,
  );

  // 2. Single complex diagram (nodes + >=45% connector lines) in 1 block -> allowed
  const diagItems = [
    ...[0, 1, 2, 3, 4].map(i => ({
      id: `dn_${i}`,
      kind: 'card' as const,
      text: `节点 ${i + 1}`,
      x: 80 + i * 230,
      y: 280,
      w: 180,
      h: 90,
      fill: '#EDF2FF',
    })),
    ...[0, 1, 2, 3].map(i => ({
      type: 'line' as const,
      from: { objectId: `dn_${i}`, anchor: 'right' as const },
      to: { objectId: `dn_${i + 1}`, anchor: 'left' as const },
    })),
  ];
  const diagEls = compileBlockItemsToElements(diagItems, { idPrefix: 'dg' });
  const diagDeck = applyElementsToDeck(diagEls);
  assert.equal(
    isAbusiveWholeSlideSingleBlock(1, '端到端调用链路图', diagDeck.slides[0], diagEls.map(e => e.id)).rejected,
    false,
  );

  // 3. Abusive whole-slide dump titled "整页" with >5 elements -> rejected even without connected bypass
  const unconnectedSix = compileBlockItemsToElements(
    Array.from({ length: 6 }, (_, i) => ({
      kind: 'card' as const,
      text: `块 ${i + 1}`,
      x: 88 + (i % 3) * 360,
      y: 120 + Math.floor(i / 3) * 220,
      w: 300,
      h: 120,
      fill: '#EDF2FF',
    })),
    { idPrefix: 'unconn' },
  );
  const unconnDeck = applyElementsToDeck(unconnectedSix);
  assert.equal(
    isAbusiveWholeSlideSingleBlock(1, '整页', unconnDeck.slides[0], unconnectedSix.map(e => e.id)).rejected,
    true,
  );

  // 4. Abusive 2-block plan where block 1 dumps top title + middle cards + bottom source all at once (leaving block 2 empty) -> rejected!
  const twoBlockDumpEls = compileBlockItemsToElements(
    [
      { text: '顶栏主标题：两块计划第一块塞满整页', x: 88, y: 48, w: 960, h: 64, fontSizePt: 34, bold: true },
      { kind: 'card' as const, text: '中区卡片 A', x: 88, y: 210, w: 340, h: 180, fill: '#EDF2FF' },
      { kind: 'card' as const, text: '中区卡片 B', x: 468, y: 210, w: 340, h: 180, fill: '#EDF2FF' },
      { kind: 'card' as const, text: '中区卡片 C', x: 848, y: 210, w: 340, h: 180, fill: '#EDF2FF' },
      { text: '补充分析要点说明', x: 88, y: 430, w: 820, h: 48, fontSizePt: 18 },
      { text: '来源：内部实测基线数据', x: 88, y: 636, w: 620, h: 28, fontSizePt: 12 },
    ],
    { idPrefix: 'twob' },
  );
  const twoBlockDumpDeck = applyElementsToDeck(twoBlockDumpEls);
  const twoBlockDumpRes = isAbusiveWholeSlideSingleBlock(
    2,
    '主视觉区域',
    twoBlockDumpDeck.slides[0],
    twoBlockDumpEls.map(e => e.id),
  );
  assert.equal(twoBlockDumpRes.rejected, true);

  // 5. Abusive multi-zone 16-element dump across top/mid/bottom crammed into 1 block even with custom title -> rejected
  const dumpEls = compileBlockItemsToElements(
    [
      { text: '顶栏主标题', x: 88, y: 48, w: 900, h: 56, fontSizePt: 34, bold: true },
      { text: '顶栏副标题', x: 88, y: 108, w: 760, h: 36, fontSizePt: 18 },
      ...[0, 1, 2, 3].flatMap(i => [
        { kind: 'card' as const, text: `中区模块 ${i + 1}`, x: 88 + i * 280, y: 210, w: 250, h: 160, fill: '#EDF2FF' },
        { text: `模块 ${i + 1} 补充指标说明`, x: 98 + i * 280, y: 390, w: 230, h: 60, fontSizePt: 15 },
      ]),
      ...[0, 1, 2].map(i => ({
        kind: 'card' as const,
        text: `次级卡片 ${i + 1}`,
        x: 88 + i * 360,
        y: 470,
        w: 320,
        h: 84,
        fill: '#F8FAFC',
      })),
      { text: '底栏来源口径一', x: 88, y: 630, w: 420, h: 28, fontSizePt: 12 },
      { text: '底栏页脚说明二', x: 560, y: 630, w: 420, h: 28, fontSizePt: 12 },
      { text: '底栏保密标注三', x: 1020, y: 630, w: 180, h: 28, fontSizePt: 12 },
    ],
    { idPrefix: 'dmp' },
  );
  const dumpDeck = applyElementsToDeck(dumpEls);
  const dumpRes = isAbusiveWholeSlideSingleBlock(1, '核心主内容', dumpDeck.slides[0], dumpEls.map(e => e.id));
  assert.equal(dumpRes.rejected, true);
  assert.match(dumpRes.reason ?? '', /标题块/);
});
