import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, makeElement, newDeck, tableGrid, tableLayout, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'table_import', ops, readSet: dependenciesFor(deck, ops) });
const imported = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Editable table', sourceId: 'source',
  render: async requests => requests.map(() => ({ image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' })) });
async function fixture() {
  let id = 0;
  const table = createTable('table', 2, 2, () => `cell_${++id}`, [['项目', '数量'], ['A & <B>', '001\n002']]);
  table.geometry = { x: 120, y: 160, width: 420, height: 180, rotation: 0 };
  table.table!.rows[1].cells[1].style = { fontFamily: 'Arial', fontSizePt: 16, bold: true, italic: true, underline: true, align: 'right', valign: 'bottom', color: '#224466', fill: '#DDEEFF', fillOpacity: .5,
    padding: { top: 2, right: 12, bottom: 4, left: 16 }, borders: { top: { color: '#FF0000', width: 2 }, right: { color: '#000000', width: 0 } } };
  const deck = apply(newDeck('fixture', 'Table source', 'slide'), [
    { type: 'addElement', slideId: 'slide', element: table },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'box', type: 'rect', geometry: { x: 700, y: 100, width: 200, height: 100, rotation: 0 } }) },
    { type: 'addSlide', slideId: 'other_slide', name: 'Unchanged', elements: [makeElement({ id: 'other_text', type: 'text', text: 'Keep this page unchanged' })] },
  ]).deck;
  const bytes = await exportPptx(deck, new Map());
  return { bytes, original: table, ...await imported(bytes) };
}

test('常规表格原生导入，文字、前导零、换行、边距、单边边框和透明填充保留', async () => {
  const f = await fixture(), table = f.deck.slides[0].elements.find(e => e.table)!;
  assert.ok(table); assert.equal(f.source.warnings.length, 0); assert.equal(f.assets.length, 0);
  assert.deepEqual(table.table!.rows.map(r => r.cells.map(c => c.text)), [['项目', '数量'], ['A & <B>', '001\n002']]);
  assert.deepEqual(table.geometry, f.original.geometry);
  const cell = table.table!.rows[1].cells[1];
  assert.deepEqual(cell.style!.padding, f.original.table!.rows[1].cells[1].style!.padding);
  assert.deepEqual(cell.style!.borders!.top, { color: '#ff0000', width: 2 });
  assert.equal(cell.style!.borders!.right!.width, 0);
  assert.equal(cell.style!.fillOpacity, .5); assert.equal(cell.style!.align, 'right'); assert.equal(cell.style!.valign, 'bottom');
  assert.equal(cell.style!.fontFamily, 'Arial'); assert.equal(cell.style!.fontSizePt, 16); assert.equal(cell.style!.bold, true); assert.equal(cell.style!.italic, true); assert.equal(cell.style!.underline, true);
  assert.deepEqual(tableGrid(table), tableGrid(f.original));
  assert.equal((await exportPreservedPptx(f.deck, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('导入表格的单元格修改、撤销和再导出保留原生表格，其他页面逐字节不变', async () => {
  const f = await fixture(), slide = f.deck.slides[0], table = slide.elements.find(e => e.table)!, cell = table.table!.rows[1].cells[1];
  const edit = apply(f.deck, [{ type: 'setTableCell', slideId: slide.id, objectId: table.id, cellId: cell.id, text: '003\n004' }]);
  const bytes = await exportPreservedPptx(edit.deck, new Map(), f.bytes, f.source), output = await JSZip.loadAsync(bytes), input = await JSZip.loadAsync(f.bytes);
  const doc = await readXml(output, 'ppt/slides/slide1.xml');
  assert.equal(doc.getElementsByTagNameNS(ns.a, 'tbl').length, 1); assert.match(doc.documentElement.textContent ?? '', /003004/);
  assert.equal(await output.file('ppt/slides/slide2.xml')!.async('string'), await input.file('ppt/slides/slide2.xml')!.async('string'));
  const reopened = await imported(bytes), current = reopened.deck.slides[0].elements.find(e => e.table)!;
  assert.equal(current.table!.rows[1].cells[1].text, '003\n004');
  assert.deepEqual(current.table!.rows[1].cells[1].style, cell.style);
  const undone = applyBatch(edit.deck, { idempotencyKey: 'undo_table_import', ops: edit.inverse, readSet: edit.undoReadSet }, { restore: true }).deck;
  assert.equal((await exportPreservedPptx(undone, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('导入表格移动不改原生表格内容，缩放同步原生列宽和行高', async () => {
  const f = await fixture(), slide = f.deck.slides[0], table = slide.elements.find(e => e.table)!;
  const source = await readXml(await JSZip.loadAsync(f.bytes), 'ppt/slides/slide1.xml');
  const moved = apply(f.deck, [{ type: 'setGeometry', slideId: slide.id, objectId: table.id, geometry: { x: table.geometry.x + 30, y: table.geometry.y + 20 } }]).deck;
  const movedDoc = await readXml(await JSZip.loadAsync(await exportPreservedPptx(moved, new Map(), f.bytes, f.source)), 'ppt/slides/slide1.xml');
  assert.equal(serializeXml(descendant(movedDoc, 'tbl')!), serializeXml(descendant(source, 'tbl')!));
  const resized = apply(moved, [{ type: 'setGeometry', slideId: slide.id, objectId: table.id, geometry: { width: 630, height: 270 } }]).deck;
  const bytes = await exportPreservedPptx(resized, new Map(), f.bytes, f.source), doc = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide1.xml'), tbl = descendant(doc, 'tbl')!;
  assert.deepEqual(children(child(tbl, 'tblGrid'), 'gridCol').map(c => Number(c.getAttribute('w'))), [315 * 9525, 315 * 9525]);
  assert.deepEqual(children(tbl, 'tr').map(r => Number(r.getAttribute('h'))), [135 * 9525, 135 * 9525]);
  const reopened = (await imported(bytes)).deck.slides[0].elements.find(e => e.table)!;
  assert.deepEqual(reopened.geometry, { x: 150, y: 180, width: 630, height: 270, rotation: 0 });
  assert.deepEqual(reopened.table!.rows[1].cells[1].style, table.table!.rows[1].cells[1].style);
});

test('第二页的表格与其他图形不产生重复原生 ID，组合和连接点导入保持正确', async () => {
  let id = 0; const table = createTable('table', 2, 2, () => `part_${++id}`), box = makeElement({ id: 'box', type: 'rect' });
  const base = newDeck('fixture', 'Native IDs', 'first');
  const deck = apply(base, [{ type: 'addSlide', slideId: 'second', name: 'Tables and shapes', elements: [table, box, makeElement({ id: 'line', type: 'line', connector: { start: { objectId: table.id, anchor: 'right' }, end: { objectId: box.id, anchor: 'bottom' }, endArrow: true } })], groups: [{ id: 'group', name: 'Grouped table', objectIds: [table.id, box.id] }] }]).deck;
  const bytes = await exportPptx(deck, new Map()), doc = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide2.xml');
  const ids = Array.from(doc.getElementsByTagNameNS(ns.p, 'cNvPr')).map(n => n.getAttribute('id'));
  assert.equal(new Set(ids).size, ids.length);
  const result = await imported(bytes), slide = result.deck.slides[1];
  assert.equal(slide.groups?.length, 1); assert.equal(slide.elements.filter(e => e.table).length, 1);
  const line = slide.elements.find(e => e.connector)!, importedTable = slide.elements.find(e => e.table)!;
  assert.deepEqual(line.connector!.start, { objectId: importedTable.id, anchor: 'right' });
});

test('合并单元格和混合字体明确回退单个对象，周围图形仍可编辑，原生表格保留', async () => {
  const f = await fixture();
  for (const mode of ['merge', 'rich', 'theme'] as const) {
    const zip = await JSZip.loadAsync(f.bytes), doc = await readXml(zip, 'ppt/slides/slide1.xml'), tbl = descendant(doc, 'tbl')!, cell = descendant(tbl, 'tc')!;
    if (mode === 'merge') cell.setAttribute('gridSpan', '2');
    if (mode === 'rich') {
      const p = descendant(cell, 'p')!, run = descendant(p, 'r')!.cloneNode(true) as Element;
      descendant(run, 'rPr')!.setAttribute('sz', '2400'); p.appendChild(run);
    }
    if (mode === 'theme') {
      const ref = doc.createElementNS(ns.a, 'a:tableStyleId'); ref.textContent = '{unknown-style}'; child(tbl, 'tblPr')!.appendChild(ref);
      const fill = child(child(cell, 'tcPr'), 'solidFill')!; fill.parentNode!.removeChild(fill);
    }
    zip.file('ppt/slides/slide1.xml', serializeXml(doc)); const bytes = await zip.generateAsync({ type: 'nodebuffer' }), result = await imported(bytes);
    assert.equal(result.deck.slides[0].elements.filter(e => e.officeFallback).length, 1, mode);
    assert.ok(result.deck.slides[0].elements.some(e => e.type === 'rect'), mode);
    assert.match(result.source.warnings.join('\n'), mode === 'merge' ? /合并单元格/ : mode === 'rich' ? /混合字体/ : /主题样式/);
    assert.equal((await exportPreservedPptx(result.deck, new Map(result.assets.map(a => [a.id, a])), bytes, result.source)).equals(bytes), true);
  }
});

test('不对称边距参与换行和行高，边框覆盖与旧表格默认边框共存', async () => {
  const f = await fixture(), table = f.deck.slides[0].elements.find(e => e.table)!;
  const cell = tableLayout(table)[3];
  assert.deepEqual(cell.padding, { top: 2, right: 12, bottom: 4, left: 16 });
  assert.equal(cell.borders[0].width, 2); assert.equal(cell.borders[1].width, 0); assert.equal(cell.borders[2].width, 1);
  const before = tableGrid(table).rowHeights[1];
  table.table!.rows[1].cells[1].text = 'W'.repeat(80);
  assert.ok(tableGrid(table).rowHeights[1] > before);
  assert.ok(tableLayout(table)[3].text.fragments.length > cell.text.fragments.length);
});

test('解析表格主题的表头、交替行、字体与直接覆盖，浅色与 WPS 的 sRGB 结果一致', async () => {
  let id = 0; const table = createTable('themed_table', 3, 2, () => `part_${++id}`, [['Name', 'Count'], ['A', '001'], ['B', '002']]);
  const base = newDeck('fixture', 'Table theme', 'slide'), deck = apply(base, [{ type: 'addElement', slideId: 'slide', element: table }]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), doc = await readXml(zip, 'ppt/slides/slide1.xml'), tbl = descendant(doc, 'tbl')!, props = child(tbl, 'tblPr')!;
  props.setAttribute('firstRow', '1'); props.setAttribute('bandRow', '1');
  const ref = doc.createElementNS(ns.a, 'a:tableStyleId'); ref.textContent = 'mappt-table-theme'; props.appendChild(ref);
  for (const cell of Array.from(tbl.getElementsByTagNameNS(ns.a, 'tc'))) {
    const cp = child(cell, 'tcPr')!; while (cp.firstChild) cp.removeChild(cp.firstChild);
    for (const p of Array.from(cell.getElementsByTagNameNS(ns.a, 'rPr'))) {
      while (p.attributes.length) p.removeAttribute(p.attributes[0].name);
      while (p.firstChild) p.removeChild(p.firstChild);
    }
  }
  const last = Array.from(tbl.getElementsByTagNameNS(ns.a, 'tc')).at(-1)!, fill = doc.createElementNS(ns.a, 'a:solidFill'), c = doc.createElementNS(ns.a, 'a:srgbClr');
  c.setAttribute('val', 'FFEEDD'); fill.appendChild(c); child(last, 'tcPr')!.appendChild(fill);
  zip.file('ppt/slides/slide1.xml', serializeXml(doc));
  zip.file('ppt/tableStyles.xml', `<a:tblStyleLst xmlns:a="${ns.a}" def="mappt-table-theme"><a:tblStyle styleId="mappt-table-theme" styleName="SuSlide test style">
    <a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"/><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:insideH><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:insideH></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="20000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:wholeTbl>
    <a:band1H><a:tcStyle><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:band1H>
    <a:firstRow><a:tcTxStyle b="on"><a:schemeClr val="lt1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:bottom><a:ln w="38100"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:bottom></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:firstRow>
    </a:tblStyle></a:tblStyleLst>`);
  const theme = await readXml(zip, 'ppt/theme/theme1.xml');
  child(descendant(theme, 'accent1'), 'srgbClr')!.setAttribute('val', '4874CB'); child(descendant(theme, 'minorFont'), 'latin')!.setAttribute('typeface', 'Arial');
  zip.file('ppt/theme/theme1.xml', serializeXml(theme));
  const result = await imported(await zip.generateAsync({ type: 'nodebuffer' })), t = result.deck.slides[0].elements.find(e => e.table)!;
  assert.ok(t); assert.equal(result.source.warnings.length, 0);
  const first = t.table!.rows[0].cells[0].style!, second = t.table!.rows[1].cells[0].style!, third = t.table!.rows[2].cells[0].style!;
  assert.equal(first.fill, '#4874cb'); assert.equal(first.color, '#ffffff'); assert.equal(first.bold, true); assert.equal(first.fontFamily, 'Arial');
  assert.equal(first.borders!.bottom!.width, 4);
  assert.equal(second.fill, '#cfd6ec'); assert.equal(second.bold, false);
  assert.equal(third.fill, '#e9ecf6'); assert.equal(t.table!.rows[2].cells[1].style!.fill, '#ffeedd');
});
