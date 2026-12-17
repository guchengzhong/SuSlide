import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, makeElement, newDeck, transformGeometry, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

async function fixture(filled: boolean, explicitInsets = true) {
  const base = newDeck('source', 'Text frame geometry', 'slide'), element = makeElement({ id: 'label', type: 'text', text: 'Editable text with insets', geometry: { x: 100, y: 100, width: 400, height: 100, rotation: 0 } });
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }], deck = applyBatch(base, { idempotencyKey: 'seed', ops, readSet: dependenciesFor(base, ops) }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), doc = await readXml(zip, 'ppt/slides/slide1.xml'), body = descendant(doc, 'bodyPr')!;
  for (const [key, value] of Object.entries({ lIns: 91440, rIns: 182880, tIns: 45720, bIns: 91440 })) { if (explicitInsets) body.setAttribute(key, String(value)); else body.removeAttribute(key); }
  if (filled) {
    const props = child(descendant(doc, 'sp'), 'spPr')!, fill = doc.createElementNS(ns.a, 'a:solidFill'), color = doc.createElementNS(ns.a, 'a:srgbClr'); color.setAttribute('val', 'DDEEFF'); fill.appendChild(color); props.replaceChild(fill, child(props, 'noFill')!);
  }
  zip.file('ppt/slides/slide1.xml', serializeXml(doc)); const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  return { bytes, doc, ...await importPptx(bytes, { deckId: 'imported', title: 'Imported insets', sourceId: 'source' }) };
}

test('普通文本框和彩色标签缩放/旋转后保留可见文字框架与相对内边距，字号不跟随放大', async () => {
  for (const filled of [false, true]) for (const explicitInsets of [false, true]) {
    const f = await fixture(filled, explicitInsets), slide = f.deck.slides[0], angle = Math.PI / 6;
    const matrix = [Math.cos(angle) * 1.5, Math.sin(angle) * 1.5, -Math.sin(angle) * 1.2, Math.cos(angle) * 1.2, 30, 20];
    const ops: Operation[] = slide.elements.map(e => ({ type: 'setGeometry', slideId: slide.id, objectId: e.id, geometry: transformGeometry(e.geometry, matrix) }));
    const edit = applyBatch(f.deck, { idempotencyKey: 'resize', ops, readSet: dependenciesFor(f.deck, ops) }), bytes = await exportPreservedPptx(edit.deck, new Map(), f.bytes, f.source);
    const result = await importPptx(bytes, { deckId: 'restored', title: 'Restored', sourceId: 'restored_source' });
    assert.equal(result.deck.slides[0].elements.length, edit.deck.slides[0].elements.length);
    for (const [index, expected] of edit.deck.slides[0].elements.entries()) {
      const actual = result.deck.slides[0].elements[index]; assert.equal(actual.type, expected.type); assert.equal(actual.text, expected.text); assert.equal(actual.style.fontSizePt, expected.style.fontSizePt);
      for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) assert.ok(Math.abs(actual.geometry[key] - expected.geometry[key]) < .001, `${filled}/${explicitInsets}/${actual.type}/${key}`);
    }
    const undone = applyBatch(edit.deck, { idempotencyKey: 'undo_resize', ops: edit.inverse, readSet: edit.undoReadSet }, { restore: true }).deck;
    assert.equal((await exportPreservedPptx(undone, new Map(), f.bytes, f.source)).equals(f.bytes), true);
  }
});

test('只移动文本框不会改写其原始文字与内边距 XML', async () => {
  const f = await fixture(false, false), slide = f.deck.slides[0], e = slide.elements[0], ops: Operation[] = [{ type: 'setGeometry', slideId: slide.id, objectId: e.id, geometry: { x: e.geometry.x + 20, y: e.geometry.y + 10 } }];
  const moved = applyBatch(f.deck, { idempotencyKey: 'move', ops, readSet: dependenciesFor(f.deck, ops) }).deck, bytes = await exportPreservedPptx(moved, new Map(), f.bytes, f.source), doc = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide1.xml');
  assert.equal(serializeXml(descendant(doc, 'txBody')!), serializeXml(descendant(f.doc, 'txBody')!));
});
