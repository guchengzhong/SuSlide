import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'combo_native', ops, readSet: dependenciesFor(deck, ops) });
const imported = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Combo import', sourceId: 'source', render: async items => items.map(() => ({ image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' })) });
async function fixture() {
  let id = 0; const e = createChart('chart', 'combo', () => `series_${++id}`);
  e.chart!.categories = ['First', 'Second'];
  e.chart!.series = [{ id: 'line', name: 'Reference', plotKind: 'line', markers: false, values: [1, 1], color: '#777777' }, { id: 'bar_a', name: 'Data A', plotKind: 'bar', values: [.9, 2.5], pointColors: ['#065980', '#8844AA'] }, { id: 'bar_b', name: 'Data B', plotKind: 'bar', values: [1.2, 3], color: '#AA5500' }];
  Object.assign(e.chart!.options, { title: '', categoryTitle: 'Requests sorted', valueTitle: 'Speedup', categoryTitleStyle: { fontFamily: 'Arial', fontSizePt: 18, bold: true, color: '#52616A' }, valueMax: 4, valueStep: .5, valueFormat: '0.0"×"', categoryFontSizePt: 13.5, valueFontSizePt: 17.25 });
  const source = apply(newDeck('source', 'Combo fixture', 'slide'), [{ type: 'addElement', slideId: 'slide', element: e }]).deck;
  const bytes = await exportPptx(source, new Map()); return { bytes, ...await imported(bytes) };
}

test('同轴柱线组合图导出/导入保留全部系列、绘图类型、点颜色、标记、刻度和轴标题', async () => {
  const f = await fixture(), chart = f.deck.slides[0].elements[0].chart!; assert.ok(chart); assert.equal(f.assets.length, 0);
  assert.equal(chart.options.kind, 'combo'); assert.equal(chart.options.title, ''); assert.equal(chart.options.categoryTitle, 'Requests sorted'); assert.equal(chart.options.valueTitle, 'Speedup');
  assert.equal(chart.options.categoryTitleStyle!.fontSizePt, 18); assert.equal(chart.options.categoryTitleStyle!.bold, true); assert.equal(chart.options.categoryTitleStyle!.color, '#52616a');
  assert.equal(chart.options.valueStep, .5); assert.equal(chart.options.valueFontSizePt, 17.25);
  assert.deepEqual(chart.series.map(s => [s.name, s.plotKind]), [['Data A', 'bar'], ['Data B', 'bar'], ['Reference', 'line']]);
  assert.deepEqual(chart.series[0].pointColors, ['#065980', '#8844aa']); assert.equal(chart.series[1].color, '#aa5500'); assert.equal(chart.series[2].markers, false);
  assert.equal((await exportPreservedPptx(f.deck, new Map(), f.bytes, f.source)).equals(f.bytes), true);
  const zip = await JSZip.loadAsync(f.bytes), doc = await readXml(zip, zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name), plot = descendant(doc, 'plotArea')!, axes = new Set(['catAx', 'valAx'].flatMap(name => children(plot, name).map(axis => child(axis, 'axId')?.getAttribute('val'))));
  for (const type of [...children(plot, 'barChart'), ...children(plot, 'lineChart')]) { assert.equal(children(type, 'axId').length, 2); assert.ok(children(type, 'axId').every(ref => axes.has(ref.getAttribute('val')))); }
  const line = child(descendant(doc, 'lineChart'), 'ser')!, order = xmlElements(line).map(n => n.localName);
  assert.ok(order.indexOf('marker') < order.indexOf('dLbls')); assert.equal(child(line, 'invertIfNegative'), undefined);
});

test('修改柱形和参考线数值只回写同一个原生图表及工作簿，撤销恢复原文件', async () => {
  const f = await fixture(), slide = f.deck.slides[0], e = slide.elements[0], bar = e.chart!.series[0], line = e.chart!.series[2];
  const result = apply(f.deck, [{ type: 'setChartSeries', slideId: slide.id, objectId: e.id, seriesId: bar.id, values: [1.1, 2.7], pointColors: ['#008855', '#8844AA'] }, { type: 'setChartSeries', slideId: slide.id, objectId: e.id, seriesId: line.id, values: [1.05, 1.05], color: '#555555' }]);
  const bytes = await exportPreservedPptx(result.deck, new Map(), f.bytes, f.source), r = await imported(bytes), chart = r.deck.slides[0].elements[0].chart!;
  assert.deepEqual(chart.series.find(s => s.name === 'Data A')!.values, [1.1, 2.7]); assert.deepEqual(chart.series.find(s => s.name === 'Reference')!.values, [1.05, 1.05]); assert.equal(chart.series.find(s => s.name === 'Reference')!.color, '#555555');
  const zip = await JSZip.loadAsync(bytes), book = await JSZip.loadAsync(await zip.file(/\.xlsx$/)[0].async('nodebuffer')), sheet = await readXml(book, 'xl/worksheets/sheet1.xml');
  const value = (address: string) => Number(child(Array.from(sheet.getElementsByTagNameNS('*', 'c')).find(c => c.getAttribute('r') === address), 'v')?.textContent);
  assert.equal(value('B2'), 1.1); assert.equal(value('D2'), 1.05); assert.equal(value('D3'), 1.05);
  const undone = applyBatch(result.deck, { idempotencyKey: 'undo_combo', ops: result.inverse, readSet: result.undoReadSet }, { restore: true }).deck;
  assert.equal((await exportPreservedPptx(undone, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('不同数值轴的组合图明确使用预览，原始双轴结构仍能原样导出', async () => {
  const f = await fixture(), zip = await JSZip.loadAsync(f.bytes), doc = await readXml(zip, zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name), plot = descendant(doc, 'plotArea')!, second = child(plot, 'valAx')!.cloneNode(true) as Element;
  child(second, 'axId')!.setAttribute('val', '999'); plot.appendChild(second); children(child(plot, 'lineChart'), 'axId')[1].setAttribute('val', '999'); zip.file(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name, serializeXml(doc));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' }), result = await imported(bytes);
  assert.equal(result.deck.slides[0].elements.filter(e => e.officeFallback).length, 1);
  assert.equal((await exportPreservedPptx(result.deck, new Map(result.assets.map(a => [a.id, a])), bytes, result.source)).equals(bytes), true);
});
