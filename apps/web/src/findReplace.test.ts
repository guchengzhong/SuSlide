import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  applyBatch,
  createChart,
  createTable,
  defaultStyle,
  dependenciesFor,
  DocumentError,
  makeElement,
  newDeck,
  type Deck,
  type Operation,
} from '@suslide/document';
import {
  collectFontUsages,
  createFrozenScopeAnchor,
  findDeckMatches,
  nextMatchIndexAfterSingleReplace,
  planFontReplacement,
  planReplaceAll,
  planSingleReplace,
} from './findReplace.ts';
import { FindReplaceDialog } from './FindReplaceDialog.tsx';

function commitOps(base: Deck, ops: Operation[], key: string) {
  return applyBatch(base, {
    idempotencyKey: key,
    readSet: dependenciesFor(base, ops),
    ops,
  });
}

function buildMultiSlideFixture(): Deck {
  let idSeq = 0;
  const freshId = () => `part_${++idSeq}`;
  const d0 = newDeck('deck_fr', '查找替换测试稿', 's1');

  const tableEl = createTable('tbl_1', 2, 2, freshId, [
    ['季度指标', 'SuSlide 渗透率'],
    ['2025 Q4', 'SuSlide 增长 120%'],
  ]);
  tableEl.style = { ...tableEl.style, fontFamily: 'Arial' };
  tableEl.table!.rows[0].cells[0].style = {
    fontFamily: 'Arial',
    bold: true,
    fill: '#FFF4E6',
  };
  tableEl.table!.rows[0].cells[1].style = {
    fontFamily: 'Calibri',
  };

  const chartEl = createChart('chart_1', 'bar', freshId);
  chartEl.style = { ...chartEl.style, fontFamily: 'Arial' };
  chartEl.chart!.options = {
    ...chartEl.chart!.options,
    categoryTitle: '季度',
    valueTitle: '收入',
    categoryTitleStyle: { fontFamily: 'Arial', bold: true },
    valueTitleStyle: { fontFamily: 'Calibri' },
  };

  const setupOps: Operation[] = [
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'txt_rich_1',
        type: 'text',
        name: '封面富文本',
        style: { ...defaultStyle, fontFamily: 'Noto Sans CJK SC' },
        paragraphs: [
          {
            align: 'center',
            list: 'bullet',
            level: 1,
            runs: [
              { text: '欢迎体验 ' },
              { text: 'Su', style: { bold: true, color: '#D9480F', fontSizePt: 32 } },
              { text: 'Slide', style: { italic: true, color: '#2B50EC', fontFamily: 'Arial' } },
              { text: ' 智能演示', style: { underline: true } },
            ],
          },
          {
            runs: [
              { text: '第 ' },
              { text: '1', field: 'slideNumber', style: { bold: true, fontFamily: 'Arial' } },
              { text: ' 页 · SuSlide 第1版' },
            ],
          },
        ],
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'txt_locked_1',
        type: 'text',
        name: '公式预览（只读）',
        text: 'SuSlide 锁定公式 E=mc^2',
        locked: true,
        style: { ...defaultStyle, fontFamily: 'Arial' },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'decor_rect',
        type: 'rect',
        name: '纯装饰底框',
        text: '',
        style: { ...defaultStyle, fontFamily: 'Arial' },
      }),
    },
    {
      type: 'setNotes',
      slideId: 's1',
      notes: '首页讲稿：介绍 SuSlide 核心亮点与 SuSlide 架构。',
    },
    {
      type: 'addSlide',
      slideId: 's2',
      name: '第 2 页',
      notes: '第二页备注：对比传统工具与 SuSlide 流程。',
      elements: [
        makeElement({
          id: 'shape_btn_2',
          type: 'roundRect',
          name: '行动按钮',
          text: '立即打开 SuSlide 工作台',
          style: { ...defaultStyle, fontFamily: 'Arial' },
        }),
        tableEl,
      ],
    },
    {
      type: 'addSlide',
      slideId: 's3',
      name: '第 3 页',
      notes: '第三页备注：总结 SuSlide 路线图。',
      elements: [
        makeElement({
          id: 'txt_plain_3',
          type: 'text',
          name: '尾页标题',
          text: 'SuSlide 2025 与 suslide 生态',
          style: { ...defaultStyle, fontFamily: 'Arial' },
        }),
        chartEl,
      ],
    },
  ];

  return commitOps(d0, setupOps, 'init_fixture').deck;
}

test('跨 run 富文本匹配、局部样式保留、动态页码字段保护及单步撤销恢复', () => {
  const deck = buildMultiSlideFixture();
  const snapshotBefore = structuredClone(deck);

  // 动态页码字段 '1' 不可被文本查找或替换破坏，仅匹配普通文字中的 '1'
  const numSearch = findDeckMatches(deck, {
    query: '1',
    scope: 'current',
    currentSlideId: 's1',
    targets: { body: true, table: false, notes: false },
  });
  assert.equal(numSearch.totalMatches, 1);
  assert.equal(numSearch.matches[0].objectId, 'txt_rich_1');
  assert.ok(numSearch.matches[0].previewBefore.includes('SuSlide 第'));

  // 跨 'Su' + 'Slide' 两个不同样式 run 命中，同时跳过锁定文本框
  const plan = planReplaceAll(deck, {
    query: 'SuSlide',
    replacement: '速Slide',
    scope: 'current',
    currentSlideId: 's1',
    targets: { body: true, table: false, notes: false },
    matchCase: true,
  });
  assert.equal(plan.error, undefined);
  assert.equal(plan.replacedCount, 2);
  assert.equal(plan.skippedLockedCount, 1);
  assert.equal(plan.ops.length, 1);

  // 原 deck 未被直接原地修改
  assert.deepEqual(deck, snapshotBefore);

  const applied = commitOps(deck, plan.ops, 'replace_rich');
  const richAfter = applied.deck.slides[0].elements.find(e => e.id === 'txt_rich_1')!;
  const lockedAfter = applied.deck.slides[0].elements.find(e => e.id === 'txt_locked_1')!;

  assert.equal(richAfter.text, '欢迎体验 速Slide 智能演示\n第 1 页 · 速Slide 第1版');
  assert.equal(richAfter.paragraphs?.[0].align, 'center');
  assert.equal(richAfter.paragraphs?.[0].list, 'bullet');
  assert.equal(richAfter.paragraphs?.[0].level, 1);
  assert.deepEqual(richAfter.paragraphs?.[0].runs[1], {
    text: '速Slide',
    style: { bold: true, color: '#D9480F', fontSizePt: 32 },
  });
  assert.deepEqual(richAfter.paragraphs?.[0].runs[2], {
    text: ' 智能演示',
    style: { underline: true },
  });
  assert.equal(richAfter.paragraphs?.[1].runs[1].field, 'slideNumber');
  assert.equal(richAfter.paragraphs?.[1].runs[1].text, '1');
  assert.equal(lockedAfter.text, 'SuSlide 锁定公式 E=mc^2');

  // 单批一次撤销完整恢复原富文本段落与样式
  const undone = applyBatch(
    applied.deck,
    { idempotencyKey: 'undo_rich', readSet: applied.undoReadSet, ops: applied.inverse },
    { restore: true },
  ).deck;
  assert.deepEqual(
    undone.slides[0].elements.find(e => e.id === 'txt_rich_1')?.paragraphs,
    deck.slides[0].elements.find(e => e.id === 'txt_rich_1')?.paragraphs,
  );
  assert.equal(
    undone.slides[0].elements.find(e => e.id === 'txt_rich_1')?.text,
    deck.slides[0].elements.find(e => e.id === 'txt_rich_1')?.text,
  );
});

test('scoped 选择在定位跳页后仍保持初始页范围，正文/表格/备注与大小写独立控制', () => {
  const deck = buildMultiSlideFixture();

  // 用户初始在 s1 并多选了 ['s1', 's3']（不含 s2）
  const anchor = createFrozenScopeAnchor(deck, 's1', ['s1', 's3']);

  // 模拟点击命中调用 onLocate('s3', ...) 导致父组件 currentSlideId 跳到 's3' 且 selectedSlideIds 退化为 ['s3']
  const jumpedCurrentSlideId = 's3';
  const collapsedSelectedSlideIds = ['s3'];

  const selectedSearch = findDeckMatches(deck, {
    query: 'SuSlide',
    scope: 'selected',
    currentSlideId: jumpedCurrentSlideId,
    selectedSlideIds: collapsedSelectedSlideIds,
    anchor,
    matchCase: false,
  });
  assert.deepEqual(selectedSearch.scopedSlideIds, ['s1', 's3']);
  assert.ok(selectedSearch.matches.some(m => m.slideId === 's1'));
  assert.ok(selectedSearch.matches.some(m => m.slideId === 's3'));
  assert.equal(
    selectedSearch.matches.some(m => m.slideId === 's2'),
    false,
  );

  // 当前页范围同样保持初始 s1，不会因定位跳页漂移到 s3
  const currentSearch = findDeckMatches(deck, {
    query: 'SuSlide',
    scope: 'current',
    currentSlideId: jumpedCurrentSlideId,
    selectedSlideIds: collapsedSelectedSlideIds,
    anchor,
  });
  assert.deepEqual(currentSearch.scopedSlideIds, ['s1']);
  assert.ok(currentSearch.matches.every(m => m.slideId === 's1'));

  // 仅勾选表格与备注（关闭正文）+ 大小写开关验证
  const tableOnly = findDeckMatches(deck, {
    query: 'SuSlide',
    scope: 'deck',
    currentSlideId: 's1',
    targets: { body: false, table: true, notes: false },
  });
  assert.equal(tableOnly.totalMatches, 2);
  assert.deepEqual(tableOnly.byKind, { body: 0, table: 2, notes: 0 });

  const caseSensitiveS3 = findDeckMatches(deck, {
    query: 'suslide',
    scope: 'current',
    currentSlideId: 's3',
    targets: { body: true, table: false, notes: false },
    matchCase: true,
  });
  assert.equal(caseSensitiveS3.totalMatches, 1);
  assert.equal(caseSensitiveS3.matches[0].matchedText, 'suslide');

  // 在选定多页 ['s1', 's3'] 执行全部替换：s2 的正文/表格/备注完全不受影响，且单批可撤销
  const scopedReplace = planReplaceAll(deck, {
    query: 'SuSlide',
    replacement: '速Slide',
    scope: 'selected',
    currentSlideId: jumpedCurrentSlideId,
    selectedSlideIds: collapsedSelectedSlideIds,
    anchor,
    targets: { body: true, table: true, notes: true },
    matchCase: false,
  });
  assert.equal(scopedReplace.error, undefined);
  assert.equal(scopedReplace.affectedSlidesCount, 2);
  assert.equal(scopedReplace.skippedLockedCount, 1);

  const applied = commitOps(deck, scopedReplace.ops, 'scoped_replace_all');
  assert.equal(
    applied.deck.slides[1].elements.find(e => e.id === 'shape_btn_2')?.text,
    '立即打开 SuSlide 工作台',
  );
  assert.equal(applied.deck.slides[1].notes, '第二页备注：对比传统工具与 SuSlide 流程。');
  assert.equal(
    applied.deck.slides[2].elements.find(e => e.id === 'txt_plain_3')?.text,
    '速Slide 2025 与 速Slide 生态',
  );
  assert.equal(applied.deck.slides[2].notes, '第三页备注：总结 速Slide 路线图。');

  const undone = applyBatch(
    applied.deck,
    { idempotencyKey: 'undo_scoped', readSet: applied.undoReadSet, ops: applied.inverse },
    { restore: true },
  ).deck;
  assert.equal(
    undone.slides[2].elements.find(e => e.id === 'txt_plain_3')?.text,
    'SuSlide 2025 与 suslide 生态',
  );
  assert.equal(undone.slides[0].notes, deck.slides[0].notes);
});

test('单项替换精确定位单个命中、避免包含原词时死循环，并校验并发冲突与表格越界安全', () => {
  const deck = buildMultiSlideFixture();
  const s1NotesMatches = findDeckMatches(deck, {
    query: 'SuSlide',
    scope: 'current',
    currentSlideId: 's1',
    targets: { body: false, table: false, notes: true },
  }).matches;
  assert.equal(s1NotesMatches.length, 2);

  // 仅替换第 2 处备注命中，第 1 处保持原样
  const singlePlan = planSingleReplace(deck, s1NotesMatches[1], '速Slide平台');
  assert.equal(singlePlan.error, undefined);
  assert.equal(singlePlan.replacedCount, 1);
  const afterSingle = commitOps(deck, singlePlan.ops, 'single_notes').deck;
  assert.equal(afterSingle.slides[0].notes, '首页讲稿：介绍 SuSlide 核心亮点与 速Slide平台 架构。');

  // 替换词包含搜索词（如 SuSlide -> 新版SuSlide）时，索引推进跳过新增匹配防止死循环
  assert.equal(nextMatchIndexAfterSingleReplace(0, 3, '新版SuSlide', 'SuSlide', false), 1);
  assert.equal(nextMatchIndexAfterSingleReplace(1, 2, '速Slide', 'SuSlide', false), 1);
  assert.equal(nextMatchIndexAfterSingleReplace(2, 2, '速Slide', 'SuSlide', false), 0);

  // 锁定命中在单项替换中安全跳过
  const lockedMatch = findDeckMatches(deck, {
    query: 'E=mc^2',
    scope: 'deck',
    currentSlideId: 's1',
  }).matches[0];
  assert.equal(lockedMatch.locked, true);
  const lockedPlan = planSingleReplace(deck, lockedMatch, 'F=ma');
  assert.equal(lockedPlan.ops.length, 0);
  assert.equal(lockedPlan.skippedLockedCount, 1);

  // 并发版本冲突保护：基于旧版本的 readSet 在他人并发修改后必须被 checkDependencies 拒绝
  const staleReadSet = dependenciesFor(deck, singlePlan.ops);
  const concurrentEdit = commitOps(
    deck,
    [{ type: 'setNotes', slideId: 's1', notes: '协作者并发更新的讲稿' }],
    'concurrent_notes',
  ).deck;
  assert.throws(
    () =>
      applyBatch(concurrentEdit, {
        idempotencyKey: 'stale_apply',
        readSet: staleReadSet,
        ops: singlePlan.ops,
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'VERSION_CONFLICT',
  );

  // 表格单元格超长保护（超过 2000 字）在预检阶段安全拦截，不产出非法操作
  const tableMatch = findDeckMatches(deck, {
    query: 'SuSlide',
    scope: 'current',
    currentSlideId: 's2',
    targets: { body: false, table: true, notes: false },
  }).matches[0];
  const overflowPlan = planSingleReplace(deck, tableMatch, '超'.repeat(2005));
  assert.equal(overflowPlan.ops.length, 0);
  assert.ok(overflowPlan.error);
});

test('全稿字体统计与替换覆盖正文、富文本片段、带字形状、表格单元格及图表轴标题，跳过锁定对象与纯装饰图形且可一次撤销', () => {
  const deck = buildMultiSlideFixture();
  const usages = collectFontUsages(deck);
  const arialUsage = usages.find(u => u.fontFamily === 'Arial');
  const calibriUsage = usages.find(u => u.fontFamily === 'Calibri');

  assert.ok(arialUsage);
  assert.ok(calibriUsage);
  // 纯装饰空矩形 decor_rect 不计入字体对象，锁定文本框 txt_locked_1 计入 lockedObjects
  assert.equal(
    arialUsage.locations.some(loc => loc.objectId === 'decor_rect'),
    false,
  );
  assert.equal(arialUsage.lockedObjects, 1);

  const fontPlan = planFontReplacement(deck, {
    fromFont: 'Arial',
    toFont: 'Noto Sans CJK SC',
    scope: 'deck',
  });
  assert.equal(fontPlan.error, undefined);
  assert.equal(fontPlan.skippedLockedCount, 1);
  assert.equal(fontPlan.replacedObjectsCount, 5); // txt_rich_1, shape_btn_2, tbl_1, txt_plain_3, chart_1
  assert.equal(fontPlan.affectedSlidesCount, 3);

  const applied = commitOps(deck, fontPlan.ops, 'font_replace_all');
  const afterDeck = applied.deck;

  // 1. 富文本局部 Arial 与页码字段 Arial 已统一归并到基础字体 Noto Sans CJK SC，保留粗斜体颜色与页码字段
  const rich = afterDeck.slides[0].elements.find(e => e.id === 'txt_rich_1')!;
  assert.equal(rich.paragraphs?.[0].runs[2].style?.fontFamily, undefined);
  assert.equal(rich.paragraphs?.[0].runs[2].style?.italic, true);
  assert.equal(rich.paragraphs?.[1].runs[1].field, 'slideNumber');
  assert.equal(rich.paragraphs?.[1].runs[1].style?.fontFamily, undefined);

  // 2. 锁定对象与纯装饰矩形保持原样
  assert.equal(
    afterDeck.slides[0].elements.find(e => e.id === 'txt_locked_1')?.style.fontFamily,
    'Arial',
  );
  assert.equal(
    afterDeck.slides[0].elements.find(e => e.id === 'decor_rect')?.style.fontFamily,
    'Arial',
  );

  // 3. 表格默认字体及显式 Arial 单元格更新，保留单元格底色/粗体且不影响 Calibri 单元格
  const tbl = afterDeck.slides[1].elements.find(e => e.id === 'tbl_1')!;
  assert.equal(tbl.style.fontFamily, 'Noto Sans CJK SC');
  assert.equal(tbl.table?.rows[0].cells[0].style?.fontFamily, 'Noto Sans CJK SC');
  assert.equal(tbl.table?.rows[0].cells[0].style?.fill, '#FFF4E6');
  assert.equal(tbl.table?.rows[0].cells[0].style?.bold, true);
  assert.equal(tbl.table?.rows[0].cells[1].style?.fontFamily, 'Calibri');

  // 4. 图表主字体与 categoryTitleStyle 更新，valueTitleStyle 的 Calibri 保持不变
  const chart = afterDeck.slides[2].elements.find(e => e.id === 'chart_1')!;
  assert.equal(chart.style.fontFamily, 'Noto Sans CJK SC');
  assert.equal(chart.chart?.options.categoryTitleStyle?.fontFamily, 'Noto Sans CJK SC');
  assert.equal(chart.chart?.options.categoryTitleStyle?.bold, true);
  assert.equal(chart.chart?.options.valueTitleStyle?.fontFamily, 'Calibri');

  // 5. 替换后全稿可编辑对象不再剩余 Arial，且单次撤销完整还原所有对象字体
  const afterArial = collectFontUsages(afterDeck).find(u => u.fontFamily === 'Arial');
  assert.equal(afterArial?.editableObjects ?? 0, 0);
  assert.equal(afterArial?.lockedObjects ?? 0, 1);

  const undone = applyBatch(
    afterDeck,
    { idempotencyKey: 'undo_font', readSet: applied.undoReadSet, ops: applied.inverse },
    { restore: true },
  ).deck;
  assert.equal(
    undone.slides[1].elements.find(e => e.id === 'tbl_1')?.table?.rows[0].cells[0].style?.fontFamily,
    'Arial',
  );
  assert.equal(
    undone.slides[2].elements.find(e => e.id === 'chart_1')?.chart?.options.categoryTitleStyle
      ?.fontFamily,
    'Arial',
  );
  assert.deepEqual(
    undone.slides[0].elements.find(e => e.id === 'txt_rich_1')?.paragraphs,
    deck.slides[0].elements.find(e => e.id === 'txt_rich_1')?.paragraphs,
  );
});

test('FindReplaceDialog 支持查找、替换、字体替换三种初始模式与只读保护渲染', () => {
  const deck = buildMultiSlideFixture();
  for (const mode of ['find', 'replace', 'font'] as const) {
    const html = renderToStaticMarkup(
      createElement(FindReplaceDialog, {
        deck,
        currentSlideId: 's1',
        selectedSlideIds: ['s1', 's2'],
        initialMode: mode,
        readOnly: mode === 'replace',
        onClose: () => {},
        onLocate: () => {},
        onApply: async () => true,
      }),
    );
    assert.ok(html.includes('查找与替换'));
    if (mode === 'replace') {
      assert.ok(html.includes('只读模式'));
      assert.ok(html.includes('全部替换'));
    }
    if (mode === 'font') {
      assert.ok(html.includes('替换全稿字体'));
      assert.ok(html.includes('Arial'));
    }
  }
});
