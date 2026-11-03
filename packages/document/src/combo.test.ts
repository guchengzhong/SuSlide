import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, chartDrawing, chartEditOperations, chartSchema, chartSeriesOrder, chartSvg, copyChart, createChart, dependenciesFor, newDeck, parseChartTsv, type Deck, type Operation } from './index.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'combo', ops, readSet: dependenciesFor(deck, ops) });
function fixture() {
  let id = 0; const chart = createChart('chart', 'combo', () => `series_${++id}`);
  chart.chart!.categories = ['A', 'B', 'C']; chart.chart!.series[0].values = [-1, 2, 3]; chart.chart!.series[0].pointColors = ['#FF0000', '#00AA00', '#0000FF'];
  chart.chart!.series[1].values = [1, 1, 1]; chart.chart!.series[1].color = '#777777';
  return apply(newDeck('combo_deck', 'Combo', 'slide'), [{ type: 'addElement', slideId: 'slide', element: chart }]).deck;
}

test('组合图绘制柱形和覆盖其上的参考线，原有数值/分类不改变，隐藏标记不变成圆点', () => {
  const e = fixture().slides[0].elements[0], original = structuredClone(e.chart), drawing = chartDrawing(e);
  const bars = drawing.map((p, i) => ({ p, i })).filter(v => v.p.kind === 'rect' && ['#FF0000', '#00AA00', '#0000FF'].includes(v.p.fill));
  const baseline = drawing.findIndex(p => p.kind === 'line' && p.color === '#777777');
  assert.equal(bars.length, 3); assert.ok(baseline > Math.max(...bars.map(v => v.i))); assert.equal(drawing.some(p => p.kind === 'circle'), false);
  assert.deepEqual(e.chart, original);
  e.chart!.series[1].markers = true; assert.equal(chartDrawing(e).filter(p => p.kind === 'circle' && p.fill === '#777777').length, 3);
});

test('柱/线画法、标记和数值按系列并发检查，批量互换画法可撤销且不覆盖另一系列新值', () => {
  const deck = fixture(), chart = deck.slides[0].elements[0];
  const changed = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: chart.id, seriesId: 'series_2', markers: true }]);
  const concurrent = apply(changed.deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: chart.id, seriesId: 'series_1', values: [-1, 2, 4] }]).deck;
  const undone = applyBatch(concurrent, { idempotencyKey: 'undo_markers', ops: changed.inverse, readSet: changed.undoReadSet }, { restore: true }).deck;
  assert.equal(undone.slides[0].elements[0].chart!.series[1].markers, false); assert.deepEqual(undone.slides[0].elements[0].chart!.series[0].values, [-1, 2, 4]);
  assert.throws(() => apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: chart.id, seriesId: 'series_1', plotKind: 'line' }]));
  const draft = structuredClone(chart); draft.chart!.series[0].plotKind = 'line'; draft.chart!.series[1].plotKind = 'bar';
  const swapped = apply(deck, chartEditOperations('slide', chart, draft)); assert.deepEqual(chartSeriesOrder(swapped.deck.slides[0].elements[0].chart!), [1, 0]);
  const restored = applyBatch(swapped.deck, { idempotencyKey: 'undo_roles', ops: swapped.inverse, readSet: swapped.undoReadSet }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements[0].chart!.series[0].plotKind, undefined); assert.equal(restored.slides[0].elements[0].chart!.series[1].plotKind, 'line');
});

test('组合图复制和 TSV 更新保留系列画法与配色，单一画法不能假装成有效组合图', () => {
  const chart = fixture().slides[0].elements[0].chart!; let id = 0;
  const copy = copyChart(chart, () => `copy_${++id}`); assert.notEqual(copy.series[0].id, chart.series[0].id); assert.equal(copy.series[1].plotKind, 'line'); assert.equal(copy.series[1].markers, false);
  const data = parseChartTsv('分类\t柱\t参考线\nA\t2\t1\nB\t3\t1\nC\t4\t1', chart, () => 'unused'); assert.equal(data.series[1].plotKind, 'line'); assert.equal(data.series[1].markers, false); assert.deepEqual(data.series[0].pointColors, chart.series[0].pointColors);
  assert.equal(chartSchema.safeParse({ ...chart, series: chart.series.map(s => ({ ...s, plotKind: 'bar' })) }).success, false);
});

test('坐标轴标题、颜色与刻度独立绘制，极密数值刻度有界且不会出现 Infinity', () => {
  const e = fixture().slides[0].elements[0];
  Object.assign(e.chart!.options, { title: '', categoryTitle: 'Requests <&"', valueTitle: 'Speedup', categoryTitleStyle: { fontSizePt: 18, color: '#52616A', bold: true }, valueStep: .5, valueMin: -1, valueMax: 4, valueFormat: '0.0"×"', categoryColor: '#52616A', valueColor: '#52616A' });
  const drawing = chartDrawing(e);
  assert.ok(drawing.some(p => p.kind === 'text' && p.text === 'Requests <&"' && p.size === 24 && p.bold && p.y > e.geometry.height / 2));
  assert.ok(drawing.some(p => p.kind === 'text' && p.text === 'Speedup' && p.rotation === -90));
  assert.ok(drawing.some(p => p.kind === 'text' && p.text === '0.5×' && p.color === '#52616A'));
  assert.match(chartSvg(e), /Requests &lt;&amp;&quot;/);
  e.chart!.options.valueStep = Number.MIN_VALUE; assert.ok(chartDrawing(e).length < 500); assert.doesNotMatch(chartSvg(e), /NaN|Infinity/);
});
