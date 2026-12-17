import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { parseOfficeDrawing } from './officeClipboard.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
async function packet() {
  let id = 0; const table = createTable('table', 2, 1, () => `part_${++id}`, [['Item'], ['001']]);
  const deck = newDeck('fixture', 'Mixed table clipboard', 'slide'), ops: Operation[] = [
    { type: 'addElement', slideId: 'slide', element: table },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'caption', name: 'Caption', type: 'text', text: 'Independent text' }) },
  ];
  const source = await JSZip.loadAsync(await exportPptx(applyBatch(deck, { idempotencyKey: 'seed', ops, readSet: dependenciesFor(deck, ops) }).deck, new Map()));
  const native = await readXml(source, 'ppt/slides/slide1.xml'), tree = descendant(native, 'spTree')!, frame = descendant(native, 'graphicFrame')!, caption = children(tree, 'sp')[0];
  const paint = child(caption, 'spPr')!;
  for (const name of ['solidFill', 'noFill', 'ln']) { const old = child(paint, name); if (old) paint.removeChild(old); }
  paint.appendChild(native.createElementNS(ns.a, 'a:noFill'));
  const line = native.createElementNS(ns.a, 'a:ln'); line.setAttribute('w', '0'); line.appendChild(native.createElementNS(ns.a, 'a:noFill')); paint.appendChild(line);
  const frameXml = serializeXml(child(frame, 'xfrm')!).replaceAll('p:xfrm', 'a:xfrm');
  const picture = (id: string, name: string, relationship: string) => `<a:pic><a:nvPicPr><a:cNvPr id="${id}" name="${name}"/><a:cNvPicPr/></a:nvPicPr><a:blipFill><a:blip r:embed="${relationship}"/></a:blipFill><a:spPr>${frameXml}<a:prstGeom prst="rect"/></a:spPr></a:pic>`;
  const primary = `<a:graphic xmlns:a="${ns.a}" xmlns:p="${ns.p}" xmlns:r="${ns.r}" xmlns:lc="http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas"><lc:lockedCanvas>${picture('0', 'table', 'tableImage')}${serializeXml(caption)}${picture('99', 'Source photo', 'photo')}</lc:lockedCanvas></a:graphic>`;
  // The alternate part is allowed to use different image references. Only the
  // table is restored, so the ordinary picture must keep the primary resource.
  const extra = parseXml(`<root xmlns:a="${ns.a}" xmlns:r="${ns.r}">${picture('99', 'Source photo', 'unavailableOriginalImage')}</root>`);
  tree.appendChild(native.importNode(extra.documentElement.firstChild!, true));
  const zip = new JSZip(), drawingPath = 'clipboard/drawings/drawing1.xml';
  zip.file(drawingPath, primary); zip.file('clipboard/drawings/drawingEx.xml', serializeXml(native));
  zip.file('clipboard/drawings/_rels/drawing1.xml.rels', `<Relationships xmlns="${ns.rel}"><Relationship Id="tableImage" Target="../media/table.png"/><Relationship Id="photo" Target="../media/photo.png"/></Relationships>`);
  zip.file('clipboard/media/table.png', Buffer.from(png, 'base64')); zip.file('clipboard/media/photo.png', Buffer.from(png, 'base64'));
  return { zip, drawingPath, parseXml };
}

test('混合 GVML 选区从扩展描述恢复表格，文字与原图仍使用主绘图及其资源', async () => {
  const source = await packet(), before = await source.zip.file(source.drawingPath)!.async('string'), uploads: File[] = [];
  const result = await parseOfficeDrawing(source, async file => { uploads.push(file); return { id: 'photo' }; });
  assert.deepEqual(result.elements.map(e => e.type), ['table', 'text', 'image']); assert.equal(result.fallbacks.length, 0);
  assert.equal(result.elements[0].table!.rows[1].cells[0].text, '001'); assert.equal(result.elements[1].text, 'Independent text');
  assert.equal(uploads.length, 1); assert.equal(uploads[0].name, 'Source photo'); assert.deepEqual(Buffer.from(await uploads[0].arrayBuffer()), Buffer.from(png, 'base64'));
  assert.equal(await source.zip.file(source.drawingPath)!.async('string'), before);
});

test('扩展描述与主选区数量或身份不匹配时，不能带入未选择的对象', async () => {
  for (const mode of ['extra', 'identity', 'position']) {
    const source = await packet(), native = await readXml(source.zip, 'clipboard/drawings/drawingEx.xml'), tree = descendant(native, 'spTree')!;
    if (mode === 'extra') tree.appendChild(children(tree, 'sp')[0].cloneNode(true));
    if (mode === 'identity') descendant(children(tree, 'sp')[0], 'cNvPr')!.setAttribute('id', 'unselected');
    if (mode === 'position') child(child(descendant(native, 'graphicFrame'), 'xfrm'), 'off')!.setAttribute('x', '1');
    source.zip.file('clipboard/drawings/drawingEx.xml', serializeXml(native));
    const result = await parseOfficeDrawing(source, async () => ({ id: 'original_image' }));
    assert.deepEqual(result.elements.map(e => e.type), ['image', 'text', 'image'], mode); assert.equal(result.elements.length, 3);
  }
});

test('扩展描述中的合并表格仅回退自身，预览路径和原选区对象数保持一致', async () => {
  const source = await packet(), native = await readXml(source.zip, 'clipboard/drawings/drawingEx.xml'); descendant(native, 'tc')!.setAttribute('gridSpan', '2');
  source.zip.file('clipboard/drawings/drawingEx.xml', serializeXml(native));
  const result = await parseOfficeDrawing(source, async () => ({ id: 'image' }), async (objects, count) => {
    assert.equal(count, 3); assert.deepEqual(objects.map(o => o.path), [[0]]); assert.match(objects[0].reason, /合并单元格/); return [{ image: png }];
  });
  assert.deepEqual(result.elements.map(e => e.type), ['image', 'text', 'image']); assert.equal(result.fallbacks.length, 1); assert.equal(result.elements[1].text, 'Independent text');
});
