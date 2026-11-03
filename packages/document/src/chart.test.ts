import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, chartDrawing, chartEditOperations, chartSchema, chartSvg, copyChart, createChart, dependenciesFor, makeElement, measureFontText, newDeck, parseChartTsv, themes, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[]) { return applyBatch(deck, { idempotencyKey: 'chart_test', readSet: dependenciesFor(deck, ops), ops }); }
function fixture() { let n = 0; const t = createChart('chart', 'bar', () => `series_${++n}`); t.chart!.series.push({ id: 'series_2', name: '成本', values: [12, -10, 0, 24] }); return apply(newDeck('chart_deck', '数据图表', 'slide'), [{ type: 'addElement', slideId: 'slide', element: t }]).deck; }
const element = (d: Deck) => d.slides[0].elements[0];
test('不同系列可并发、同一系列过期被拒绝；分类变化使旧索引读取过期', () => {
  const deck = fixture(), ops: Operation[] = [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', values: [9, 8, 7, 6] }], old = { idempotencyKey: 'old_series', readSet: dependenciesFor(deck, ops), ops };
  const other = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_2', values: [1, 2, 3, 4] }]).deck, updated = applyBatch(other, old).deck;
  assert.deepEqual(element(updated).chart!.series.map(s => s.values), [[9, 8, 7, 6], [1, 2, 3, 4]]); assert.throws(() => applyBatch(updated, old), /内容已被修改/);
  const c = structuredClone(element(deck).chart!); c.categories.reverse(); const structural = apply(deck, [{ type: 'setChartData', slideId: 'slide', objectId: 'chart', categories: c.categories, series: c.series }]).deck;
  assert.throws(() => applyBatch(structural, old), /内容已被修改/);
});
test('系列撤销保留后来几何和另一系列数据；删除/恢复后旧系列不能重用', () => {
  const deck = fixture(), edited = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', values: [9, 8, 7, 6], color: '#FF0000' }]);
  const moved = apply(edited.deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'chart', geometry: { x: 300 } }, { type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_2', values: [1, 2, 3, 4] }]).deck;
  const restored = applyBatch(moved, { idempotencyKey: 'undo_chart', readSet: edited.undoReadSet, ops: edited.inverse }, { restore: true }).deck;
  assert.equal(element(restored).geometry.x, 300); assert.deepEqual(element(restored).chart!.series[0].values, element(deck).chart!.series[0].values); assert.deepEqual(element(restored).chart!.series[1].values, [1, 2, 3, 4]); assert.equal(element(restored).chart!.series[0].color, undefined);
  const ops: Operation[] = [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', name: '旧值' }], old = { idempotencyKey: 'old_chart', readSet: dependenciesFor(deck, ops), ops }, deleted = apply(deck, [{ type: 'deleteElement', slideId: 'slide', objectId: 'chart' }]);
  const back = applyBatch(deleted.deck, { idempotencyKey: 'restore_chart', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck; assert.throws(() => applyBatch(back, old), /内容已被修改/);
});
test('类型/分类/系列修改原子撤销，饼图拒绝负数、多系列和全零，结构替换不会覆盖并发系列', () => {
  const deck = fixture(), draft = structuredClone(element(deck)); draft.chart!.options.kind = 'pie'; draft.chart!.series.splice(1); draft.chart!.categories = ['甲', '乙']; draft.chart!.series[0].values = [10, 20];
  const ops = chartEditOperations('slide', element(deck), draft), changed = apply(deck, ops), undone = applyBatch(changed.deck, { idempotencyKey: 'undo_pie', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.equal(element(undone).chart!.options.kind, 'bar'); assert.equal(element(undone).chart!.series.length, 2); assert.equal(element(undone).chart!.categories.length, 4);
  const concurrent = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_2', name: '后来修改' }]).deck;
  assert.throws(() => applyBatch(concurrent, { idempotencyKey: 'stale_data', readSet: dependenciesFor(deck, ops), ops }), /内容已被修改/);
  for (const values of [[-1, 2], [0, 0]]) { const c = structuredClone(draft.chart!); c.series[0].values = values; assert.equal(chartSchema.safeParse(c).success, false); }
  assert.throws(() => apply(deck, [{ type: 'setChartOptions', slideId: 'slide', objectId: 'chart', options: { kind: 'pie' } }]));
});
test('图表复制重建系列 ID，主题保留手工系列颜色和锁定对象，几何边界受保护', () => {
  const deck = fixture(), custom = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', color: '#FF0000' }]).deck, themed = apply(custom, [{ type: 'setTheme', theme: themes[2] }]).deck;
  assert.equal(element(themed).chart!.options.colors[0], themes[2].colors.accent); assert.equal(element(themed).chart!.series[0].color, '#FF0000');
  const locked = apply(custom, [{ type: 'setObjectState', slideId: 'slide', objectId: 'chart', state: { locked: true } }]).deck; assert.deepEqual(element(apply(locked, [{ type: 'setTheme', theme: themes[3] }]).deck), element(locked));
  assert.throws(() => apply(locked, [{ type: 'setChartOptions', slideId: 'slide', objectId: 'chart', options: { title: '不可写' } }]), /已锁定/);
  let n = 0; const clone = makeElement({ ...element(deck), id: 'copy', chart: copyChart(element(deck).chart!, () => `copied_${++n}`) }); apply(deck, [{ type: 'addElement', slideId: 'slide', element: clone }]);
  assert.throws(() => apply(deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'series_1', type: 'rect' }) }]));
  for (const geometry of [{ rotation: 30 }, { width: 100 }]) assert.throws(() => apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'chart', geometry }]));
});
test('图表 TSV 保留文字分类并校验真实数值；负数、零、小数与科学记数法可绘制，SVG 转义文本', () => {
  const deck = fixture(), c = element(deck).chart!, parsed = parseChartTsv('分类\t收入\t成本\n001\t-2.5\t0\n002\t1e3\t.25', c, () => 'new_series');
  assert.deepEqual(parsed.categories, ['001', '002']); assert.deepEqual(parsed.series[0].values, [-2.5, 1000]); assert.equal(parsed.series[0].id, c.series[0].id);
  for (const text of ['分类\t数据\n甲\t', '分类\t数据\n甲\tNaN', '分类\t数据\n甲\t1,000']) assert.throws(() => parseChartTsv(text, c, () => 'new_series'));
  const e = structuredClone(element(deck)); e.chart!.options.title = '<script>&"'; e.chart!.series[0].values = [0, -1e-300, 1e12, -2];
  assert.ok(chartDrawing(e).some(p => p.kind === 'rect' && p.fill === c.options.colors[0])); const svg = chartSvg(e); assert.doesNotMatch(svg, /NaN|Infinity|<script>/); assert.match(svg, /&lt;script&gt;&amp;&quot;/);
  e.chart!.options.kind = 'line'; assert.ok(chartDrawing(e).some(p => p.kind === 'line' && p.width === 2.5));
});
test('水平条形保持正负方向、Office 分类顺序和逐点配色，反转只改变显示顺序', () => {
  const e = createChart('horizontal', 'horizontalBar', () => 'series'); e.chart!.categories = ['负数', '正数', '零']; e.chart!.series[0].values = [-20, 40, 0]; e.chart!.series[0].pointColors = ['#FF0000', '#00AA00', '#0000FF']; e.chart!.options.legend = false;
  const bars = chartDrawing(e).filter((p): p is Extract<typeof p, { kind: 'rect' }> => p.kind === 'rect' && ['#FF0000', '#00AA00', '#0000FF'].includes(p.fill));
  assert.equal(bars.length, 3); assert.ok(bars[0].x < bars[1].x); assert.ok(Math.abs(bars[0].x + bars[0].width - bars[1].x) < .01); assert.ok(bars[0].y > bars[1].y);
  assert.ok(Math.abs(bars[1].width / bars[0].width - 2) < .001); assert.ok(bars.every(b => b.height > 0 && b.width > 0));
  e.chart!.options.reverseCategories = true; const reversed = chartDrawing(e).filter((p): p is Extract<typeof p, { kind: 'rect' }> => p.kind === 'rect' && ['#FF0000', '#00AA00', '#0000FF'].includes(p.fill)); assert.ok(reversed[0].y < reversed[1].y); assert.deepEqual(e.chart!.categories, ['负数', '正数', '零']);
  Object.assign(e.chart!.options, { labels: true, valueFormat: '0.0" s"', showValueAxis: false }); assert.ok(chartDrawing(e).some(p => p.kind === 'text' && p.text === '40.0 s')); assert.doesNotMatch(chartSvg(e), /NaN|Infinity/);
});
test('逐点颜色按系列并发检查、原子撤销和复制；数据重排与长度错误不会串色', () => {
  const deck = fixture(), before = element(deck), draft = structuredClone(before); draft.chart!.options.kind = 'horizontalBar'; draft.chart!.series[0].pointColors = ['#FF0000', null, '#00FF00', null];
  const changed = apply(deck, chartEditOperations('slide', before, draft)); assert.deepEqual(element(changed.deck).chart!.series[0].pointColors, draft.chart!.series[0].pointColors);
  const other = apply(changed.deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_2', pointColors: [null, '#0000FF', null, null] }]).deck;
  const undone = applyBatch(other, { idempotencyKey: 'undo_points', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck; assert.equal(element(undone).chart!.series[0].pointColors, undefined); assert.equal(element(undone).chart!.series[1].pointColors![1], '#0000FF'); assert.equal(element(undone).chart!.options.kind, 'bar');
  const cleared = apply(changed.deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', pointColors: null }]); assert.equal(element(cleared.deck).chart!.series[0].pointColors, undefined);
  assert.throws(() => apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series_1', pointColors: ['#FF0000'] }]));
  let n = 0; const copy = copyChart(draft.chart!, () => `copy_${++n}`); assert.equal(copy.options.kind, 'horizontalBar'); assert.deepEqual(copy.series[0].pointColors, draft.chart!.series[0].pointColors); copy.series[0].pointColors![0] = null; assert.equal(draft.chart!.series[0].pointColors![0], '#FF0000');
  const pasted = parseChartTsv('分类\t收入\n第一季度\t1\n第三季度\t2\n新分类\t3', draft.chart!, () => 'unused'); assert.deepEqual(pasted.series[0].pointColors, ['#FF0000', null, null]);
  assert.equal(chartSchema.safeParse({ ...draft.chart!, options: { ...draft.chart!.options, valueMin: 10, valueMax: 5 } }).success, false);
});
test('旧图表首次设置可选轴参数后撤销恢复默认语义，不残留反转和固定范围', () => {
  const deck = fixture(), changed = apply(deck, [{ type: 'setChartOptions', slideId: 'slide', objectId: 'chart', options: { reverseCategories: true, showValueAxis: false, valueMin: -30, valueMax: 100, valueFormat: '0.00" s"', gapWidth: 125 } }]);
  const undone = applyBatch(changed.deck, { idempotencyKey: 'undo_axis_options', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck, options = element(undone).chart!.options;
  assert.equal(Boolean(options.reverseCategories), false); assert.notEqual(options.showValueAxis, false); assert.equal(options.valueMin ?? null, null); assert.equal(options.valueMax ?? null, null); assert.equal(options.valueFormat ?? 'General', 'General'); assert.equal(options.gapWidth ?? 50, 50);
  assert.deepEqual(options, element(deck).chart!.options);
});
test('紧凑水平条形图可保持源高度，类型切换与不完整选项替换不能破坏文稿约束', () => {
  const e = createChart('compact', 'horizontalBar', () => 'series'); e.geometry.height = 115.5;
  const base = newDeck('compact_deck', 'Compact chart', 'slide'), deck = apply(base, [{ type: 'addElement', slideId: 'slide', element: e }]).deck;
  assert.equal(deck.slides[0].elements[0].geometry.height, 115.5);
  assert.throws(() => apply(deck, [{ type: 'setChartOptions', slideId: 'slide', objectId: e.id, options: { kind: 'bar' } }]));
  assert.throws(() => apply(deck, [{ type: 'setChartOptions', slideId: 'slide', objectId: e.id, options: { labels: true }, replace: true }]));
  const draft = structuredClone(deck.slides[0].elements[0]); draft.chart!.options.kind = 'bar'; draft.geometry.height = 180;
  const changed = apply(deck, chartEditOperations('slide', deck.slides[0].elements[0], draft));
  assert.equal(changed.deck.slides[0].elements[0].geometry.height, 180);
  const restored = applyBatch(changed.deck, { idempotencyKey: 'undo_compact_type', ops: changed.inverse, readSet: changed.undoReadSet }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements[0].geometry.height, 115.5); assert.equal(restored.slides[0].elements[0].chart!.options.kind, 'horizontalBar');
});
test('分类和数据标签使用各自字号，极端单边固定范围不会生成无效坐标', () => {
  const e = createChart('sized_labels', 'horizontalBar', () => 'series');
  e.geometry = { x: 0, y: 0, width: 348, height: 116, rotation: 0 }; e.chart!.categories = ['Ray', 'Maze']; e.chart!.series[0].values = [.007, .021];
  Object.assign(e.chart!.options, { title: '', legend: false, labels: true, showValueAxis: false, valueMin: 0, valueMax: .04, categoryFontSizePt: 18, dataLabelFontSizePt: 12 });
  const drawing = chartDrawing(e);
  assert.ok(drawing.some(p => p.kind === 'text' && p.text === 'Maze' && p.size === 24));
  assert.ok(drawing.some(p => p.kind === 'text' && p.text === '0.021' && p.size === 16));
  for (const bounds of [{ valueMin: 1e12, valueMax: null }, { valueMin: null, valueMax: -1e12 }, { valueMin: 0, valueMax: 1e-200 }]) {
    Object.assign(e.chart!.options, bounds); assert.doesNotMatch(chartSvg(e), /NaN|Infinity/);
  }
});

test('分类和图例按实际字宽截断，放得下的窄字保持完整，长中文标签保留数据', () => {
  const e = createChart('labels', 'horizontalBar', () => 'series'); e.geometry.width = 470; e.style.fontFamily = 'Arial'; e.style.fontSizePt = 13;
  e.chart!.categories = ['Baseline', 'iiiiiiiiiiiiiiii', '很长的分类名称需要省略显示']; e.chart!.series[0].values = [54, 78, 86]; e.chart!.series[0].name = 'iiiiiiiiiiiiiiiiiiii';
  Object.assign(e.chart!.options, { categoryFontSizePt: 15, title: '', legend: true });
  const original = structuredClone(e.chart), labels = chartDrawing(e).filter(p => p.kind === 'text');
  for (const full of ['Baseline', 'iiiiiiiiiiiiiiii', 'iiiiiiiiiiiiiiiiiiii']) assert.ok(labels.some(p => p.text === full), full);
  const shortened = labels.find(p => p.text.startsWith('很长'))!; assert.ok(shortened.text.endsWith('…'));
  assert.ok(measureFontText(shortened.text, { fontFamily: 'Arial', fontSizePt: 15, bold: false, italic: false, underline: false, color: '#000000' }) <= e.geometry.width * .35 - 10);
  assert.deepEqual(e.chart, original);
});
