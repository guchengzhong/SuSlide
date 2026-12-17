import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { parseOfficeDrawing } from './officeClipboard.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

async function packet() {
  let id = 0; const table = createTable('table', 2, 2, () => `part_${++id}`, [['Name', 'Count'], ['Native table', '001']]);
  const deck = newDeck('fixture', 'Table clipboard', 'slide'), ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element: table }];
  const source = await JSZip.loadAsync(await exportPptx(applyBatch(deck, { idempotencyKey: 'seed', ops, readSet: dependenciesFor(deck, ops) }).deck, new Map())), drawing = await readXml(source, 'ppt/slides/slide1.xml');
  const zip = new JSZip(), drawingPath = 'clipboard/drawings/drawing1.xml'; zip.file(drawingPath, serializeXml(descendant(drawing, 'graphic')!));
  return { zip, drawingPath, parseXml };
}

test('Art::Table 的独立 graphic 包装为原生表格并居中，原始包不会被修改', async () => {
  const source = await packet(), original = await source.zip.file(source.drawingPath)!.async('string');
  const result = await parseOfficeDrawing(source, async () => { throw new Error('Native table should not upload a preview'); });
  assert.equal(result.elements.length, 1); assert.equal(result.elements[0].type, 'table'); assert.equal(result.fallbacks.length, 0);
  const table = result.elements[0]; assert.equal(table.table!.rows[1].cells[1].text, '001');
  assert.ok(Math.abs(table.geometry.x + table.geometry.width / 2 - 640) < .001); assert.ok(Math.abs(table.geometry.y + table.geometry.height / 2 - 360) < .001);
  assert.equal(await source.zip.file(source.drawingPath)!.async('string'), original);
});

test('补充的原生表格主题 XML 恢复背景和边框，非法样式 XML 不能解析实体', async () => {
  const source = await packet(), doc = await readXml(source.zip, source.drawingPath), table = descendant(doc, 'tbl')!, props = child(table, 'tblPr')!;
  const style = doc.createElementNS(ns.a, 'a:tableStyleId'); style.textContent = 'owned-style'; props.appendChild(style);
  for (const cp of Array.from(table.getElementsByTagNameNS(ns.a, 'tcPr'))) while (cp.firstChild) cp.removeChild(cp.firstChild);
  source.zip.file(source.drawingPath, serializeXml(doc));
  const tableStylesXml = `<a:tblStyleLst xmlns:a="${ns.a}"><a:tblStyle styleId="owned-style" styleName="Owned test"><a:wholeTbl><a:tcStyle><a:fill><a:solidFill><a:srgbClr val="225588"/></a:solidFill></a:fill><a:tcBdr><a:bottom><a:ln w="25400"><a:solidFill><a:srgbClr val="113355"/></a:solidFill></a:ln></a:bottom></a:tcBdr></a:tcStyle></a:wholeTbl></a:tblStyle></a:tblStyleLst>`;
  const result = await parseOfficeDrawing({ ...source, tableStylesXml }, async () => { throw new Error('Expected editable table'); });
  assert.equal(result.elements[0].table!.rows[0].cells[0].style!.fill, '#225588'); assert.equal(result.elements[0].table!.rows[0].cells[0].style!.borders!.bottom!.width, 25400 / 9525);
  await assert.rejects(() => parseOfficeDrawing({ ...source, tableStylesXml: '<!DOCTYPE x [<!ENTITY y SYSTEM "file:///private">]><x>&y;</x>' }, async () => ({ id: 'unused' })));
});

test('独立表格不支持的合并仍按一个原生对象请求预览', async () => {
  const source = await packet(), doc = await readXml(source.zip, source.drawingPath); descendant(doc, 'tc')!.setAttribute('gridSpan', '2'); source.zip.file(source.drawingPath, serializeXml(doc));
  const result = await parseOfficeDrawing(source, async () => ({ id: 'preview' }), async (objects, count) => {
    assert.equal(count, 1); assert.deepEqual(objects.map(o => o.path), [[0]]); assert.match(objects[0].reason, /合并单元格/);
    return [{ image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' }];
  });
  assert.equal(result.elements[0].type, 'image'); assert.equal(result.elements[0].assetId, 'preview'); assert.equal(result.fallbacks.length, 1);
});

test('Art::Table 的零行高使用内容尺寸，居中后仍为可编辑单元格', async () => {
  const source = await packet(), doc = await readXml(source.zip, source.drawingPath);
  for (const row of Array.from(doc.getElementsByTagNameNS(ns.a, 'tr'))) row.setAttribute('h', '0');
  source.zip.file(source.drawingPath, serializeXml(doc));
  const result = await parseOfficeDrawing(source, async () => { throw new Error('Expected native table'); }), table = result.elements[0];
  assert.equal(result.fallbacks.length, 0); assert.equal(table.table!.rows[1].cells[1].text, '001');
  assert.ok(table.geometry.height > 60); assert.ok(Math.abs(table.geometry.y + table.geometry.height / 2 - 360) < .001);
});
