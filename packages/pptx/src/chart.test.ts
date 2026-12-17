import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { readXml, relationships, resolvePart } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

test('带数据标签的饼图按六个原生扇区导入，空效果列表不生成预览', async () => {
  const base = newDeck('pie_labels','Labelled pie','first');
  const element = createChart('pie','pie',() => 'series');
  element.chart!.categories = ['一','二','三','四','五','六'];
  element.chart!.series[0].values = [12,11,10,9,8,7];
  element.chart!.options.labels = true;
  const ops: Operation[] = [{type:'addElement',slideId:'first',element}];
  const deck = applyBatch(base,{idempotencyKey:'pie',ops,readSet:dependenciesFor(base,ops)}).deck;
  const bytes = await exportPptx(deck,new Map());
  const imported = await importPptx(bytes,{deckId:'reopened',sourceId:'source',title:'Pie'});
  const chart = imported.deck.slides[0].elements[0].chart!;
  assert.equal(chart.options.kind,'pie');
  assert.equal(chart.options.labels,true);
  assert.deepEqual(chart.categories,element.chart!.categories);
  assert.deepEqual(chart.series[0].values,element.chart!.series[0].values);
});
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
    const slidePath = `ppt/slides/slide${i + 1}.xml`;
    const chartRel = (await relationships(zip,slidePath)).find(r => r.type.endsWith('/chart'))!;
    const chartPath = resolvePart(slidePath,chartRel.target);
    const chart = await zip.file(chartPath)!.async('string'); assert.match(chart, new RegExp(`<c:${kind}Chart>`)); assert.match(chart, /二月 &amp; &lt;测试&gt;/); assert.match(chart, /<c:v>001<\/c:v>/); assert.match(chart, /<c:v>12\.5<\/c:v>/); assert.match(chart, /<c:externalData\b/);
    if (kind !== 'pie') { assert.match(chart, /<c:v>-5<\/c:v>/); assert.match(chart, /<a:srgbClr val="C5532F"/); }
    assert.match(chart, /<a:ea typeface="Noto Sans SC"\/>/); assert.match(chart, /<a:cs typeface="Noto Sans SC"\/>/);
    const bookRel = (await relationships(zip,chartPath)).find(r => r.type.endsWith('/package'))!;
    const workbook = await JSZip.loadAsync(await zip.file(resolvePart(chartPath,bookRel.target))!.async('nodebuffer')), strings = await workbook.file('xl/sharedStrings.xml')!.async('string'), sheet = await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
    assert.match(strings, />001</); assert.match(strings, /销售/); assert.match(sheet, /<v>12\.5<\/v>/);
    assert.equal(workbook.file(/^xl\/worksheets\/sheet\d+\.xml$/).length, 1);
  }
  assert.equal(zip.file(/^ppt\/media\//).length, 0);
});
test('水平条形图及逐点颜色进入原生图表和工作簿，导入修改后保真导出仍可编辑', async () => {
  const base = newDeck('horizontal', 'Horizontal chart', 'slide'), element = createChart('horizontal_chart', 'horizontalBar', () => 'series');
  element.chart!.categories = ['Ray', 'Maze']; element.chart!.series[0].values = [.00734565, .02102165]; element.chart!.series[0].pointColors = ['#A5ADB4', '#065980'];
  Object.assign(element.chart!.options, { title: '', labels: true, legend: false, grid: false, valueMin: 0, valueMax: .04, valueFormat: '0.0000" req/s"', gapWidth: 125, showValueAxis: false, categoryFontSizePt: 18, dataLabelFontSizePt: 12 });
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }], deck = applyBatch(base, { idempotencyKey: 'horizontal', ops, readSet: dependenciesFor(base, ops) }).deck;
  const bytes = await exportPptx(deck, new Map()), zip = await JSZip.loadAsync(bytes), xml = await zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].async('string');
  assert.match(xml, /<c:barDir val="bar"/); assert.match(xml, /<c:gapWidth val="125"/); assert.match(xml, /formatCode="0\.0000&quot; req\/s&quot;"/); assert.match(xml, /<c:dPt><c:idx val="0"\/>[\s\S]*A5ADB4/);
  const imported = await importPptx(bytes, { deckId: 'imported', title: 'Imported horizontal', sourceId: 'source' }), slide = imported.deck.slides[0], chart = slide.elements.find(e => e.chart)!;
  assert.equal(chart.chart!.options.categoryFontSizePt, 18); assert.equal(chart.chart!.options.dataLabelFontSizePt, 12);
  assert.equal(imported.source.warnings.length, 0); assert.equal(chart.chart!.options.kind, 'horizontalBar'); assert.deepEqual(chart.chart!.series[0].pointColors, ['#a5adb4', '#065980']); assert.equal(chart.chart!.options.showValueAxis, false); assert.equal(chart.chart!.options.valueMax, .04); assert.equal(chart.chart!.options.valueFormat, '0.0000" req/s"');
  const changes: Operation[] = [{ type: 'setChartSeries', slideId: slide.id, objectId: chart.id, seriesId: chart.chart!.series[0].id, values: [.01, .03], pointColors: ['#AA4400', '#0066AA'] }], changed = applyBatch(imported.deck, { idempotencyKey: 'edit_horizontal', ops: changes, readSet: dependenciesFor(imported.deck, changes) }).deck;
  const output = await exportPreservedPptx(changed, new Map(), bytes, imported.source), restored = await importPptx(output, { deckId: 'restored', title: 'Restored horizontal', sourceId: 'restored_source' }), actual = restored.deck.slides[0].elements.find(e => e.chart)!.chart!;
  assert.deepEqual(actual.series[0].values, [.01, .03]); assert.deepEqual(actual.series[0].pointColors, ['#aa4400', '#0066aa']); assert.equal(actual.options.kind, 'horizontalBar'); assert.equal(actual.options.valueMax, .04); assert.equal(actual.options.showValueAxis, false);
  const outputZip = await JSZip.loadAsync(output), books = outputZip.file(/\.xlsx$/); assert.equal(books.length, 1); const book = await JSZip.loadAsync(await books[0].async('nodebuffer')); assert.match(await book.file('xl/worksheets/sheet1.xml')!.async('string'), /<v>0\.03<\/v>/);
});
test('点颜色在柱、水平条形、折线和饼图中往返，未指定的数据点保持默认配色', async () => {
  for (const kind of ['bar', 'horizontalBar', 'line', 'pie'] as const) {
    const base = newDeck('points', 'Point colors', 'slide'), element = createChart('chart', kind, () => 'series'); element.chart!.series[0].pointColors = ['#112233', null, '#445566', null]; element.chart!.options.reverseCategories = true;
    const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }], deck = applyBatch(base, { idempotencyKey: 'points', ops, readSet: dependenciesFor(base, ops) }).deck, bytes = await exportPptx(deck, new Map());
    const imported = await importPptx(bytes, { deckId: 'imported', title: 'Point colors', sourceId: 'source' }), actual = imported.deck.slides[0].elements[0].chart!;
    assert.ok(actual, kind); assert.equal(actual.options.kind, kind); assert.equal(actual.series[0].pointColors![0], '#112233'); assert.equal(actual.series[0].pointColors![2], '#445566');
    if (kind !== 'pie') { assert.equal(actual.series[0].pointColors![1], null); assert.equal(actual.options.reverseCategories, true); }
    else assert.equal(actual.series[0].pointColors![1], element.chart!.options.colors[1].toLowerCase());
  }
});
test('损坏的点索引、渐变点填充和堆叠图仍回退预览，不会伪装成普通可编辑条形图', async () => {
  const base = newDeck('unsupported', 'Unsupported points', 'slide'), element = createChart('chart', 'horizontalBar', () => 'series'); element.chart!.series[0].pointColors = ['#112233', null, null, null];
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }], deck = applyBatch(base, { idempotencyKey: 'unsupported', ops, readSet: dependenciesFor(base, ops) }).deck, original = await exportPptx(deck, new Map());
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
  for (const mutate of [
    (xml: string) => xml.replace('<c:dPt><c:idx val="0"/>', '<c:dPt><c:idx val="99"/>'),
    (xml: string) => xml.replace('<c:dPt><c:idx val="0"/><c:spPr>', '<c:dPt><c:idx val="0"/><c:spPr><a:gradFill/>'),
    (xml: string) => xml.replace('<c:grouping val="clustered"/>', '<c:grouping val="stacked"/>'),
  ]) {
    const zip = await JSZip.loadAsync(original); zip.file(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name, mutate(await zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].async('string')));
    const imported = await importPptx(await zip.generateAsync({ type: 'nodebuffer' }), { deckId: 'imported', title: 'Unsupported', sourceId: 'source', render: async requests => requests.map(() => ({ image: png })) });
    assert.equal(imported.source.warnings.length, 1); assert.ok(imported.deck.slides[0].elements[0].officeFallback); assert.equal(imported.deck.slides[0].elements[0].chart, undefined);
  }
  const sourceZip = await JSZip.loadAsync(original), doc = await readXml(sourceZip, sourceZip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name); assert.equal(child(descendant(doc, 'valAx'), 'delete')?.getAttribute('val'), '0');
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
