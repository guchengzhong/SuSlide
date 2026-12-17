import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { readXml, relationships, resolvePart } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'pie_test', ops, readSet: dependenciesFor(deck, ops) }).deck;

async function readChartDoc(bytes: Uint8Array, slidePart = 'ppt/slides/slide1.xml') {
  const zip = await JSZip.loadAsync(bytes);
  const chartRel = (await relationships(zip, slidePart)).find(r => r.type.endsWith('/chart'))!;
  return readXml(zip, resolvePart(slidePart, chartRel.target));
}

test('原生饼图 labels 开/关与图例组合完全往返，所有层级数据标签开关一致且关闭时关闭分类标签', async () => {
  for (const labels of [false, true]) {
    for (const legend of [true, false]) {
      const base = newDeck(`pie_${labels}_${legend}`, 'Pie labels', 'first');
      const element = createChart('pie', 'pie', () => 'series');
      element.chart!.categories = ['华东', '华北', '华南', '西部'];
      element.chart!.series[0].values = [40, 25, 20, 15];
      element.chart!.options.labels = labels;
      element.chart!.options.legend = legend;
      element.chart!.options.dataLabelFontSizePt = 14;
      const deck = apply(base, [{ type: 'addElement', slideId: 'first', element }]);
      const bytes = await exportPptx(deck, new Map());

      const doc = await readChartDoc(bytes);
      const pie = descendant(doc, 'pieChart')!;
      assert.ok(pie);
      assert.equal(Boolean(descendant(doc, 'legend')), legend);

      const groups = [...children(pie, 'dLbls'), ...children(pie, 'ser').flatMap(s => children(s, 'dLbls'))];
      assert.ok(groups.length >= 1);
      const expectedPercent = labels ? '1' : '0';
      for (const group of groups) {
        const points = children(group, 'dLbl');
        assert.equal(points.length, 4);
        for (const node of [group, ...points]) {
          assert.equal(child(node, 'showPercent')?.getAttribute('val'), expectedPercent);
          assert.equal(child(node, 'showCatName')?.getAttribute('val'), '0');
          assert.equal(child(node, 'showVal')?.getAttribute('val'), '0');
          assert.equal(child(node, 'showSerName')?.getAttribute('val'), '0');
          assert.equal(child(node, 'showLegendKey')?.getAttribute('val'), '0');
          assert.equal(child(node, 'showBubbleSize')?.getAttribute('val'), '0');
        }
      }

      const imported = await importPptx(bytes, { deckId: 'reopened', sourceId: 'src', title: 'Reopened pie' });
      assert.equal(imported.source.warnings.length, 0);
      const actual = imported.deck.slides[0].elements[0].chart!;
      assert.equal(actual.options.kind, 'pie');
      assert.equal(actual.options.labels, labels);
      assert.equal(actual.options.legend, legend);
      assert.equal(actual.options.dataLabelFontSizePt, 14);
      assert.deepEqual(actual.categories, ['华东', '华北', '华南', '西部']);
      assert.deepEqual(actual.series[0].values, [40, 25, 20, 15]);
    }
  }
});

test('导入饼图后切换 labels 与 legend 保真导出再回读保持精确开关状态', async () => {
  const base = newDeck('pie_toggle', 'Pie toggle', 'first');
  const element = createChart('pie', 'pie', () => 'series');
  element.chart!.options.labels = true;
  element.chart!.options.legend = true;
  const initialBytes = await exportPptx(apply(base, [{ type: 'addElement', slideId: 'first', element }]), new Map());

  const imported = await importPptx(initialBytes, { deckId: 'imported_pie', sourceId: 'src', title: 'Toggle' });
  const slideId = imported.deck.slides[0].id;
  const chartElement = imported.deck.slides[0].elements[0];
  assert.equal(chartElement.chart!.options.labels, true);
  assert.equal(chartElement.chart!.options.legend, true);

  const turnedOff = apply(imported.deck, [{
    type: 'setChartOptions',
    slideId,
    objectId: chartElement.id,
    options: { labels: false, legend: true },
  }]);
  const offBytes = await exportPreservedPptx(turnedOff, new Map(), initialBytes, imported.source);
  const offDoc = await readChartDoc(offBytes, imported.source.slides[0].part);
  for (const node of Array.from(offDoc.getElementsByTagNameNS('*', 'showPercent'))) {
    assert.equal(node.getAttribute('val'), '0');
  }
  for (const node of Array.from(offDoc.getElementsByTagNameNS('*', 'showCatName'))) {
    assert.equal(node.getAttribute('val'), '0');
  }
  assert.ok(descendant(offDoc, 'legend'));

  const reopenedOff = await importPptx(offBytes, { deckId: 'reopened_off', sourceId: 'src_off', title: 'Off' });
  const offChart = reopenedOff.deck.slides[0].elements[0];
  assert.equal(offChart.chart!.options.labels, false);
  assert.equal(offChart.chart!.options.legend, true);

  const turnedOnNoLegend = apply(reopenedOff.deck, [{
    type: 'setChartOptions',
    slideId: reopenedOff.deck.slides[0].id,
    objectId: offChart.id,
    options: { labels: true, legend: false },
  }]);
  const onBytes = await exportPreservedPptx(turnedOnNoLegend, new Map(), offBytes, reopenedOff.source);
  const reopenedOn = await importPptx(onBytes, { deckId: 'reopened_on', sourceId: 'src_on', title: 'On' });
  assert.equal(reopenedOn.deck.slides[0].elements[0].chart!.options.labels, true);
  assert.equal(reopenedOn.deck.slides[0].elements[0].chart!.options.legend, false);
});
