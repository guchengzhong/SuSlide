import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, parseXml, readXml, relationships, resolvePart, serializeXml, relationshipPath } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'chart_native_data', ops, readSet: dependenciesFor(deck, ops) });
const importSource = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Animated chart', sourceId: 'source' });
async function fixture(twoSeries = false) {
  const chart = createChart('native_chart', 'horizontalBar', () => 'series');
  chart.chart!.categories = ['Ray', 'Maze']; chart.chart!.series[0].values = [.007, .021]; chart.chart!.series[0].pointColors = ['#A5ADB4', '#065980'];
  if (twoSeries) chart.chart!.series.push({ id: 'other_series', name: 'Other series', values: [.007, .021] });
  const deck = apply(newDeck('chart_source', 'Native chart source', 'slide'), [
    { type: 'addElement', slideId: 'slide', element: chart },
    { type: 'addSlide', slideId: 'untouched', name: 'Untouched', elements: [makeElement({ id: 'text', type: 'text', text: 'Keep this page' })] },
  ]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), slide = await readXml(zip, 'ppt/slides/slide1.xml'), frame = descendant(slide, 'graphicFrame')!, id = descendant(frame, 'cNvPr')!.getAttribute('id')!;
  const timing = parseXml(`<p:timing xmlns:p="${ns.p}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:set><p:cBhvr><p:cTn id="2" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`);
  slide.documentElement.appendChild(slide.importNode(timing.documentElement, true)); zip.file('ppt/slides/slide1.xml', serializeXml(slide));
  const chartPart = zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name, doc = await readXml(zip, chartPart);
  const bookRef = (await relationships(zip, chartPart)).find(r => r.type.endsWith('/package'))!, bookPart = resolvePart(chartPart, bookRef.target);
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  return { zip, bytes, chartPart, bookPart, chartXml: doc, ...await importSource(bytes) };
}

test('带动画引用的原生条形图直接回写缓存和 XLSX，原对象与动画保持完整', async () => {
  const f = await fixture(), slide = f.deck.slides[0], chart = slide.elements.find(e => e.chart)!, series = chart.chart!.series[0];
  const edit = apply(f.deck, [{ type: 'setChartSeries', slideId: slide.id, objectId: chart.id, seriesId: series.id, values: [.009, .025], pointColors: ['#A5ADB4', '#008855'] }]);
  const bytes = await exportPreservedPptx(edit.deck, new Map(), f.bytes, f.source), zip = await JSZip.loadAsync(bytes);
  const before = await readXml(f.zip, 'ppt/slides/slide1.xml'), after = await readXml(zip, 'ppt/slides/slide1.xml');
  assert.equal(serializeXml(descendant(after, 'timing')!), serializeXml(descendant(before, 'timing')!));
  assert.equal(serializeXml(descendant(after, 'graphicFrame')!), serializeXml(descendant(before, 'graphicFrame')!));
  assert.equal(await zip.file('ppt/slides/slide2.xml')!.async('string'), await f.zip.file('ppt/slides/slide2.xml')!.async('string'));
  const chartDoc = await readXml(zip, f.chartPart);
  for (const name of ['catAx', 'valAx', 'legend', 'title']) assert.equal(serializeXml(descendant(chartDoc, name)!), serializeXml(descendant(f.chartXml, name)!));
  const book = await JSZip.loadAsync(await zip.file(f.bookPart)!.async('nodebuffer')), sheet = await readXml(book, 'xl/worksheets/sheet1.xml');
  const numberAt = (address: string) => Number(child(Array.from(sheet.getElementsByTagNameNS('*', 'c')).find(c => c.getAttribute('r') === address), 'v')?.textContent);
  assert.equal(numberAt('B2'), .009); assert.equal(numberAt('B3'), .025);
  const reopened = (await importSource(bytes)).deck.slides[0].elements.find(e => e.chart)!;
  assert.deepEqual(reopened.chart!.series[0].values, [.009, .025]); assert.deepEqual(reopened.chart!.series[0].pointColors, ['#a5adb4', '#008855']);
  const undone = applyBatch(edit.deck, { idempotencyKey: 'undo_native_data', ops: edit.inverse, readSet: edit.undoReadSet }, { restore: true }).deck;
  assert.equal((await exportPreservedPptx(undone, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('只修改数据点颜色保持工作簿字节不变，清空覆盖后恢复系列颜色继承', async () => {
  const f = await fixture(), slide = f.deck.slides[0], chart = slide.elements.find(e => e.chart)!;
  const edit = apply(f.deck, [{ type: 'setChartSeries', slideId: slide.id, objectId: chart.id, seriesId: chart.chart!.series[0].id, pointColors: null }]).deck;
  const zip = await JSZip.loadAsync(await exportPreservedPptx(edit, new Map(), f.bytes, f.source));
  assert.equal((await zip.file(f.bookPart)!.async('nodebuffer')).equals(await f.zip.file(f.bookPart)!.async('nodebuffer')), true);
  const doc = await readXml(zip, f.chartPart); assert.equal(children(descendant(doc, 'ser'), 'dPt').length, 0);
});

test('只改一个数值时，同一数据范围内其他单元格的公式保留', async () => {
  const f = await fixture();
  const workbook = await JSZip.loadAsync(await f.zip.file(f.bookPart)!.async('nodebuffer'));
  const part = 'xl/worksheets/sheet1.xml', sheet = await readXml(workbook,part);
  const cellAt = (doc:Document, ref:string) => Array.from(doc.getElementsByTagNameNS('*','c')).find(c => c.getAttribute('r') === ref)!;
  const unchanged = cellAt(sheet,'B3'), formula = sheet.createElementNS(unchanged.namespaceURI,'f');
  formula.textContent = '21/1000';
  unchanged.insertBefore(formula,child(unchanged,'v')!);
  workbook.file(part,serializeXml(sheet));
  f.zip.file(f.bookPart,await workbook.generateAsync({type:'nodebuffer'}));
  const original = await f.zip.generateAsync({type:'nodebuffer'}), imported = await importSource(original);
  const slide = imported.deck.slides[0], chart = slide.elements.find(e => e.chart)!;
  const edited = apply(imported.deck,[{type:'setChartSeries',slideId:slide.id,objectId:chart.id,seriesId:chart.chart!.series[0].id,values:[.009,.021]}]).deck;
  const result = await JSZip.loadAsync(await exportPreservedPptx(edited,new Map(),original,imported.source));
  const output = await JSZip.loadAsync(await result.file(f.bookPart)!.async('nodebuffer'));
  const checked = await readXml(output,part);
  assert.equal(child(cellAt(checked,'B2'),'v')?.textContent,'0.009');
  assert.equal(serializeXml(cellAt(checked,'B3')), serializeXml(unchanged));
});

test('公式单元格、共享工作簿和重叠数值范围不会被静默重写', async () => {
  for (const mode of ['formula', 'shared', 'overlap'] as const) {
    const f = await fixture(mode === 'overlap');
    if (mode === 'formula') {
      const book = await JSZip.loadAsync(await f.zip.file(f.bookPart)!.async('nodebuffer')), sheet = await readXml(book, 'xl/worksheets/sheet1.xml');
      const cell = Array.from(sheet.getElementsByTagNameNS('*', 'c')).find(c => c.getAttribute('r') === 'B2')!, formula = sheet.createElementNS(cell.namespaceURI, 'f'); formula.textContent = '7/1000'; cell.insertBefore(formula, cell.firstChild);
      book.file('xl/worksheets/sheet1.xml', serializeXml(sheet)); f.zip.file(f.bookPart, await book.generateAsync({ type: 'nodebuffer' }));
    } else if (mode === 'shared') {
      const relPart = relationshipPath(f.chartPart), rels = await readXml(f.zip, relPart), copy = rels.documentElement.firstChild!.cloneNode(true) as Element;
      copy.setAttribute('Id', 'another_reference'); rels.documentElement.appendChild(copy); f.zip.file(relPart, serializeXml(rels));
    } else {
      const doc = await readXml(f.zip, f.chartPart), series = children(descendant(doc, 'barChart'), 'ser');
      descendant(child(series[1], 'val'), 'f')!.textContent = descendant(child(series[0], 'val'), 'f')!.textContent;
      f.zip.file(f.chartPart, serializeXml(doc));
    }
    const bytes = await f.zip.generateAsync({ type: 'nodebuffer' }), imported = await importSource(bytes), slide = imported.deck.slides[0], chart = slide.elements.find(e => e.chart)!;
    const edited = apply(imported.deck, [{ type: 'setChartSeries', slideId: slide.id, objectId: chart.id, seriesId: chart.chart!.series[0].id, values: [.01, .03] }]).deck;
    await assert.rejects(() => exportPreservedPptx(edited, new Map(), bytes, imported.source), /数据来源暂不支持保真回写/, mode);
    assert.equal((await exportPreservedPptx(imported.deck, new Map(), bytes, imported.source)).equals(bytes), true);
  }
});
