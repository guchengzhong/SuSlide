import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { parseOfficeDrawing } from './officeClipboard.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'table_fidelity', ops, readSet: dependenciesFor(deck, ops) }).deck;
const imported = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Table fidelity', sourceId: 'source', render: async requests => requests.map(() => ({ image: png })) });
const table = (deck: Deck) => { const element = deck.slides[0].elements.find(e => e.table); assert.ok(element?.table); return element; };
const near = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) < .001, `${label}: ${actual} != ${expected}`);
function ensure(parent: Element, name: string) {
  const found = child(parent, name); if (found) return found;
  const element = parent.ownerDocument!.createElementNS(ns.a, 'a:' + name); parent.appendChild(element); return element;
}
function remove(parent: Element, name: string) { const element = child(parent, name); if (element) parent.removeChild(element); }
function listLevel(body: Element) {
  const list = ensure(body, 'lstStyle'); body.insertBefore(list, child(body, 'p')!); return ensure(list, 'lvl1pPr');
}
async function fixture(withBox = true) {
  let id = 0; const element = createTable('table', 2, 2, () => `part_${++id}`, [['Item', 'Count'], ['Alpha', '001']]);
  element.geometry = { x: 120, y: 140, width: 480, height: 240, rotation: 0 };
  for (const cell of element.table!.rows.flatMap(row => row.cells)) cell.style = {
    fontFamily: 'Arial', fontSizePt: 18, color: '#224466', padding: { top: 3, right: 12, bottom: 6, left: 9 },
    borders: { top: { color: '#ff0000', width: 1 }, right: { color: '#008800', width: 2 }, bottom: { color: '#0000ff', width: 3 }, left: { color: '#222222', width: 4 } },
  };
  const base = newDeck('fixture', 'Table fidelity fixture', 'slide');
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }];
  if (withBox) ops.push({ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'box', type: 'rect', geometry: { x: 800, y: 100, width: 200, height: 100, rotation: 0 } }) });
  return exportPptx(apply(base, ops), new Map());
}
async function changed(bytes: Buffer, change: (doc: Document) => void) {
  const zip = await JSZip.loadAsync(bytes), doc = await readXml(zip, 'ppt/slides/slide1.xml'); change(doc);
  zip.file('ppt/slides/slide1.xml', serializeXml(doc)); return zip.generateAsync({ type: 'nodebuffer' });
}
function textNodes(doc: Document) {
  const body = child(descendant(doc, 'tc'), 'txBody')!, p = child(body, 'p')!;
  return { body, p, pp: ensure(p, 'pPr'), rp: descendant(p, 'rPr')! };
}
async function parse(bytes: Buffer, fitSelection = false) {
  return parseOfficeDrawing({ zip: await JSZip.loadAsync(bytes), drawingPath: 'ppt/slides/slide1.xml', themePath: 'ppt/theme/theme1.xml', rootName: 'spTree', parseXml, fitSelection },
    async () => ({ id: 'preview_asset' }), async requests => requests.map(() => ({ image: png })));
}
async function assertFallback(bytes: Buffer, reason: RegExp) {
  const parsed = await parse(bytes);
  assert.equal(parsed.fallbacks.length, 1); assert.match(parsed.fallbacks[0].reason, reason);
  assert.equal(parsed.elements.filter(e => e.officeFallback).length, 1);
  assert.equal(parsed.elements.filter(e => e.table).length, 0);
  assert.ok(parsed.elements.some(e => e.type === 'rect'));
  const result = await imported(bytes);
  assert.equal(result.assets.length, 1); assert.match(result.source.warnings.join('\n'), reason);
  assert.equal((await exportPreservedPptx(result.deck, new Map(result.assets.map(asset => [asset.id, asset])), bytes, result.source)).equals(bytes), true);
}

test('非标准物理尺寸的 16:9 表格修改再导入，四边线宽、字号和边距保持一致', async () => {
  const original = await fixture();
  for (const factor of [.75, 2]) {
    const zip = await JSZip.loadAsync(original), presentation = await readXml(zip, 'ppt/presentation.xml'), size = descendant(presentation, 'sldSz')!;
    for (const axis of ['cx', 'cy']) size.setAttribute(axis, String(Number(size.getAttribute(axis)) * factor));
    zip.file('ppt/presentation.xml', serializeXml(presentation)); const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const result = await imported(bytes), before = table(result.deck), cell = before.table!.rows[1].cells[1];
    const edited = apply(result.deck, [{ type: 'setTableCell', slideId: result.deck.slides[0].id, objectId: before.id, cellId: cell.id, text: '002' }]);
    const output = await exportPreservedPptx(edited, new Map(), bytes, result.source), reopened = await imported(output), after = table(reopened.deck);
    assert.deepEqual(reopened.source.warnings, []); assert.equal(after.table!.rows[1].cells[1].text, '002');
    for (const [index, old] of before.table!.rows.flatMap(row => row.cells).entries()) {
      const next = after.table!.rows.flatMap(row => row.cells)[index];
      near(next.style!.fontSizePt!, old.style!.fontSizePt!, `font ${factor}/${index}`);
      assert.equal(next.style!.fontFamily, old.style!.fontFamily);
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        near(next.style!.padding![side], old.style!.padding![side], `padding ${factor}/${index}/${side}`);
        near(next.style!.borders![side]!.width, old.style!.borders![side]!.width, `border ${factor}/${index}/${side}`);
        assert.equal(next.style!.borders![side]!.color, old.style!.borders![side]!.color);
      }
    }
    const resultZip = await JSZip.loadAsync(output);
    assert.equal(await resultZip.file('ppt/presentation.xml')!.async('string'), await zip.file('ppt/presentation.xml')!.async('string'));
    assert.equal((await readXml(resultZip, 'ppt/slides/slide1.xml')).getElementsByTagNameNS(ns.a, 'tbl').length, 1);
  }
});

test('有效继承的删除线、大小写和透明文字不能静默丢失，单表格回退并原样导出', async () => {
  const original = await fixture();
  for (const mode of ['strike', 'caps', 'alpha'] as const) {
    const bytes = await changed(original, doc => {
      const { pp, rp } = textNodes(doc), defaults = ensure(pp, 'defRPr');
      if (mode === 'strike') { defaults.setAttribute('strike', 'sngStrike'); rp.removeAttribute('strike'); }
      if (mode === 'caps') { defaults.setAttribute('cap', 'all'); rp.removeAttribute('cap'); }
      if (mode === 'alpha') {
        remove(rp, 'solidFill'); const color = ensure(ensure(defaults, 'solidFill'), 'srgbClr');
        color.setAttribute('val', '224466'); ensure(color, 'alpha').setAttribute('val', '20000');
      }
    });
    await assertFallback(bytes, mode === 'alpha' ? /透明文字填充/ : /文字效果/);
  }
});

test('列表级别继承的段落缩进和段后间距单对象回退，原始表格结构不被改写', async () => {
  const original = await fixture();
  for (const mode of ['indent', 'spacing'] as const) {
    const bytes = await changed(original, doc => {
      const { body, pp } = textNodes(doc), level = listLevel(body);
      if (mode === 'indent') { level.setAttribute('marL', '914400'); pp.removeAttribute('marL'); }
      else { ensure(ensure(level, 'spcAft'), 'spcPts').setAttribute('val', '2400'); remove(pp, 'spcAft'); }
    });
    await assertFallback(bytes, mode === 'indent' ? /段落缩进/ : /段后间距/);
  }
});

test('局部明确取消继承删除线和段落间距后仍可原生导入，不误报预览回退', async () => {
  const bytes = await changed(await fixture(), doc => {
    const { body, pp, rp } = textNodes(doc), level = listLevel(body);
    level.setAttribute('marL', '914400'); pp.setAttribute('marL', '0');
    ensure(ensure(level, 'spcAft'), 'spcPts').setAttribute('val', '2400');
    ensure(ensure(pp, 'spcAft'), 'spcPts').setAttribute('val', '0');
    ensure(level, 'defRPr').setAttribute('strike', 'sngStrike'); rp.setAttribute('strike', 'noStrike');
  });
  const parsed = await parse(bytes); assert.deepEqual(parsed.fallbacks, []); assert.equal(parsed.elements.filter(e => e.table).length, 1);
  const result = await imported(bytes); assert.deepEqual(result.source.warnings, []); assert.equal(result.assets.length, 0);
  assert.equal(table(result.deck).table!.rows[0].cells[0].text, 'Item');
  assert.equal((await exportPreservedPptx(result.deck, new Map(), bytes, result.source)).equals(bytes), true);
});

test('超大选区适配页面时，表格网格、每格字号、四边边距及线宽同时按比例缩小', async () => {
  const bytes = await changed(await fixture(false), doc => {
    const extent = child(child(descendant(doc, 'graphicFrame'), 'xfrm'), 'ext')!;
    extent.setAttribute('cx', String(1920 * 9525)); extent.setAttribute('cy', String(1080 * 9525));
    const table = descendant(doc, 'tbl')!, columns = children(child(table, 'tblGrid'), 'gridCol'), rows = children(table, 'tr');
    columns.forEach(column => column.setAttribute('w', String(1920 * 9525 / columns.length)));
    rows.forEach(row => row.setAttribute('h', String(1080 * 9525 / rows.length)));
  });
  const full = await parse(bytes), fitted = await parse(bytes, true);
  assert.deepEqual(full.fallbacks, []); assert.deepEqual(fitted.fallbacks, []);
  const before = full.elements[0], after = fitted.elements[0], scale = 2 / 3;
  assert.deepEqual(after.geometry, { x: 0, y: 0, width: 1280, height: 720, rotation: 0 });
  near(after.style.fontSizePt, before.style.fontSizePt * scale, 'element font');
  near(after.table!.options.padding, before.table!.options.padding * scale, 'default padding');
  near(after.table!.options.borderWidth, before.table!.options.borderWidth * scale, 'default border');
  for (const [index, column] of before.table!.columns.entries()) near(after.table!.columns[index].width, column.width * scale, `column ${index}`);
  for (const [r, row] of before.table!.rows.entries()) {
    near(after.table!.rows[r].height, row.height * scale, `row ${r}`);
    for (const [c, cell] of row.cells.entries()) {
      const current = after.table!.rows[r].cells[c]; assert.equal(current.text, cell.text);
      near(current.style!.fontSizePt!, cell.style!.fontSizePt! * scale, `font ${r}/${c}`);
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        near(current.style!.padding![side], cell.style!.padding![side] * scale, `padding ${r}/${c}/${side}`);
        near(current.style!.borders![side]!.width, cell.style!.borders![side]!.width * scale, `border ${r}/${c}/${side}`);
        assert.equal(current.style!.borders![side]!.color, cell.style!.borders![side]!.color);
      }
    }
  }
});
test('原生表格外框高度陈旧时按行列网格导入，后续移动和缩放保持 WPS 的实际尺寸', async () => {
  const bytes = await changed(await fixture(false), doc => {
    const extent = child(child(descendant(doc, 'graphicFrame'), 'xfrm'), 'ext')!;
    extent.setAttribute('cy', String(120 * 9525));
  });
  const result = await imported(bytes), original = table(result.deck), slide = result.deck.slides[0];
  assert.equal(original.geometry.height, 240);
  const edited = apply(result.deck, [{ type: 'setGeometry', slideId: slide.id, objectId: original.id, geometry: { y: 160, height: 360 } }]);
  const output = await exportPreservedPptx(edited, new Map(), bytes, result.source), reread = table((await imported(output)).deck);
  assert.equal(reread.geometry.height, 360); assert.equal(reread.geometry.y, 160);
  assert.deepEqual(reread.table!.rows.map(row => row.height), [180, 180]);
});
