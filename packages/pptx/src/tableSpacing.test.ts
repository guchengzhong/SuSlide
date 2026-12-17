import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, newDeck, tableGeometry, tableLayout, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'spacing', ops, readSet: dependenciesFor(deck, ops) });
const imported = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Table line spacing', sourceId: 'source' });
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < .001, `${actual} != ${expected}`);
async function fixture(kind: 'spcPct' | 'spcPts', value: number, automatic = false) {
  let id = 0; const e = createTable('table', 2, 1, () => `part_${++id}`, [['MMMM\nMMMM\nMMMM'], ['Second row']]);
  e.geometry = { x: 100, y: 120, width: 400, height: 300, rotation: 0 }; e.style.fontFamily = 'Arial'; e.style.fontSizePt = 18;
  e.table!.options.padding = 0;
  const deck = apply(newDeck('source', 'Spacing fixture', 'slide'), [{ type: 'addElement', slideId: 'slide', element: e }]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), doc = await readXml(zip, 'ppt/slides/slide1.xml');
  for (const spacing of Array.from(doc.getElementsByTagNameNS(ns.a, 'lnSpc'))) {
    while (spacing.firstChild) spacing.removeChild(spacing.firstChild);
    const node = doc.createElementNS(ns.a, 'a:' + kind); node.setAttribute('val', String(value)); spacing.appendChild(node);
  }
  const rows = children(descendant(doc, 'tbl'), 'tr'); rows[0].setAttribute('h', automatic ? '0' : String(150 * 9525)); rows[1].setAttribute('h', String(48 * 9525));
  zip.file('ppt/slides/slide1.xml', serializeXml(doc)); return zip.generateAsync({ type: 'nodebuffer' });
}

test('百分比与固定磅数行距换算为同一文字行框，导出不再次乘 Office 单倍行距', async () => {
  for (const [kind, value, ratio] of [['spcPct', 100000, 1.2], ['spcPct', 150000, 1.8], ['spcPts', 1800, 1], ['spcPts', 2160, 1.2]] as const) {
    const bytes = await fixture(kind, value), r = await imported(bytes), e = r.deck.slides[0].elements[0];
    assert.equal(r.source.warnings.length, 0); near(e.table!.rows[0].cells[0].style!.lineHeight!, ratio);
    const lines = tableLayout(e)[0].text.fragments; assert.equal(lines.length, 3); near(lines[1].y - lines[0].y, 24 * ratio);
    const output = await exportPptx(r.deck, new Map()), doc = await readXml(await JSZip.loadAsync(output), 'ppt/slides/slide1.xml');
    for (const spacing of Array.from(doc.getElementsByTagNameNS(ns.a, 'lnSpc'))) { assert.equal(child(spacing, 'spcPct'), undefined); near(Number(child(spacing, 'spcPts')!.getAttribute('val')), 1800 * ratio); }
    const round = (await imported(output)).deck.slides[0].elements[0]; near(round.table!.rows[0].cells[0].style!.lineHeight!, ratio);
    near(tableGeometry(round).height, tableGeometry(e).height);
  }
});

test('零行高的 WPS 表格按内容撑开，编辑和撤销保持行距与原始文件', async () => {
  const bytes = await fixture('spcPct', 100000, true), r = await imported(bytes), slide = r.deck.slides[0], e = slide.elements[0];
  near(e.geometry.height, 86.4 + 48); near(e.table!.rows[0].height, 86.4); assert.equal(tableLayout(e)[0].text.overflow, false);
  assert.equal((await exportPreservedPptx(r.deck, new Map(), bytes, r.source)).equals(bytes), true);
  const change = apply(r.deck, [{ type: 'setTableCell', slideId: slide.id, objectId: e.id, cellId: e.table!.rows[0].cells[0].id, text: 'MMMM\nMMMM\nMMMM\nMMMM' }]);
  near(tableGeometry(change.deck.slides[0].elements[0]).height, 115.2 + 48);
  const output = await exportPreservedPptx(change.deck, new Map(), bytes, r.source), round = (await imported(output)).deck.slides[0].elements[0];
  near(round.geometry.height, 115.2 + 48); assert.equal(round.table!.rows[0].cells[0].text.split('\n').length, 4);
  const undo = applyBatch(change.deck, { idempotencyKey: 'undo_spacing', ops: change.inverse, readSet: change.undoReadSet }, { restore: true }).deck;
  assert.equal((await exportPreservedPptx(undo, new Map(), bytes, r.source)).equals(bytes), true);
});

test('零行高表格移动保持原内容 XML，缩放按可见网格回写而不使用陈旧外框', async () => {
  const bytes = await fixture('spcPct', 100000, true), r = await imported(bytes), slide = r.deck.slides[0], e = slide.elements[0];
  const moved = apply(r.deck, [{ type: 'setGeometry', slideId: slide.id, objectId: e.id, geometry: { x: 140, y: 160 } }]).deck;
  const moveBytes = await exportPreservedPptx(moved, new Map(), bytes, r.source), original = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide1.xml'), moveDoc = await readXml(await JSZip.loadAsync(moveBytes), 'ppt/slides/slide1.xml');
  assert.equal(serializeXml(descendant(original, 'tbl')!), serializeXml(descendant(moveDoc, 'tbl')!));
  const resized = apply(moved, [{ type: 'setGeometry', slideId: slide.id, objectId: e.id, geometry: { width: 600, height: e.geometry.height * 1.5 } }]).deck;
  const output = await exportPreservedPptx(resized, new Map(), bytes, r.source), round = (await imported(output)).deck.slides[0].elements[0];
  near(round.geometry.width, 600); near(round.geometry.height, e.geometry.height * 1.5); near(round.geometry.x, 140); near(round.geometry.y, 160);
  near(round.table!.rows[0].height, 129.6); near(round.table!.rows[1].height, 72); assert.deepEqual(round.table!.rows[0].cells[0].style, e.table!.rows[0].cells[0].style);
});
