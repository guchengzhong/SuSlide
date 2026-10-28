import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, chartDrawing, chartEditOperations, chartSchema, chartSvg, copyChart, createChart, dependenciesFor, makeElement, newDeck, parseChartTsv, themes, type Deck, type Operation } from './index.ts';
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
