import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';
test('柱/线/饼图为原生 chart 及真实 XLSX，完整中文分类、负数、零、小数与系列配色保留', async () => {
  let n = 0; const base = newDeck('native_charts', 'Native charts', 'bar'), ops: Operation[] = [];
  for (const kind of ['bar', 'line', 'pie'] as const) {
    const e = createChart(kind + '_chart', kind, () => `series_${++n}`); e.chart!.categories = ['001', '二月 & <测试>', '三月']; e.chart!.series[0].name = '销售'; e.chart!.series[0].values = kind === 'pie' ? [12.5, 0, 25] : [12.5, -5, 0]; e.chart!.series[0].color = '#C5532F'; e.chart!.options.labels = true;
    if (kind !== 'bar') ops.push({ type: 'addSlide', slideId: kind, name: kind }); ops.push({ type: 'addElement', slideId: kind, element: e });
  }
  const deck = applyBatch(base, { idempotencyKey: 'chart_export', readSet: dependenciesFor(base, ops), ops }).deck, zip = await JSZip.loadAsync(await exportPptx(deck, new Map()));
  assert.equal(zip.file(/^ppt\/charts\/chart\d+\.xml$/).length, 3); const books = zip.file(/^ppt\/embeddings\/.*\.xlsx$/); assert.equal(books.length, 3);
  for (const [i, kind] of ['bar', 'line', 'pie'].entries()) {
    const slide = await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async('string'), rel = await zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`)!.async('string');
    assert.match(slide, /<p:graphicFrame>/); assert.match(slide, /<c:chart\b/); assert.match(rel, /relationships\/chart/);
    const chart = await zip.file(`ppt/charts/chart${i + 1}.xml`)!.async('string'); assert.match(chart, new RegExp(`<c:${kind}Chart>`)); assert.match(chart, /二月 &amp; &lt;测试&gt;/); assert.match(chart, /<c:v>001<\/c:v>/); assert.match(chart, /<c:v>12\.5<\/c:v>/); assert.match(chart, /<c:externalData\b/);
    if (kind !== 'pie') { assert.match(chart, /<c:v>-5<\/c:v>/); assert.match(chart, /<a:srgbClr val="C5532F"/); }
    assert.match(chart, /<a:ea typeface="Noto Sans SC"\/>/); assert.match(chart, /<a:cs typeface="Noto Sans SC"\/>/);
    const workbook = await JSZip.loadAsync(await books[i].async('nodebuffer')), strings = await workbook.file('xl/sharedStrings.xml')!.async('string'), sheet = await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
    assert.match(strings, />001</); assert.match(strings, /销售/); assert.match(sheet, /<v>12\.5<\/v>/);
    assert.equal(workbook.file(/^xl\/worksheets\/sheet\d+\.xml$/).length, 1);
  }
  assert.equal(zip.file(/^ppt\/media\//).length, 0);
});
test('图表可与形状原生组合、连接，锁定与隐藏作用于 graphicFrame', async () => {
  const base = newDeck('chart_group', 'Chart group', 'slide'), c = createChart('chart', 'bar', () => 'series'), ops: Operation[] = [
    { type: 'addElement', slideId: 'slide', element: c }, { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'box', type: 'rect' }) },
    { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '图表组', objectIds: ['chart', 'box'] },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'chart', anchor: 'right' }, end: { x: 1200, y: 500 }, endArrow: true } }) },
    { type: 'setObjectState', slideId: 'slide', objectId: 'chart', state: { locked: true, hidden: true } },
  ];
  const deck = applyBatch(base, { idempotencyKey: 'group_export', readSet: dependenciesFor(base, ops), ops }).deck, zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xml, /<p:grpSp>[\s\S]*<p:graphicFrame>/); assert.match(xml, /name="chart"[^>]*hidden="1"/); assert.match(xml, /<a:graphicFrameLocks\b[^>]*noMove="1" noResize="1"/); assert.match(xml, /<a:stCxn\b[^>]*idx="3"/);
});
