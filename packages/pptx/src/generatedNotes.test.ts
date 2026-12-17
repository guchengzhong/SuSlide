import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, newDeck, type Deck, type Operation } from '@suslide/document';
import { ns, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';

const lines = ['', '  第一段 <内容> & “示例”  ', '', ' 第二段 🙂 ', ''];
const notes = lines.join('\n');
function edit(deck: Deck, ops: Operation[]) {
  return applyBatch(deck, { idempotencyKey: 'notes', readSet: dependenciesFor(deck, ops), ops }).deck;
}
async function verify(bytes: Buffer, expected = lines) {
  const zip = await JSZip.loadAsync(bytes);
  const slide = 'ppt/slides/slide1.xml';
  const rel = (await relationships(zip, slide)).find(r => r.type.endsWith('/notesSlide'))!;
  const doc = await readXml(zip, resolvePart(slide, rel.target));
  const body = Array.from(doc.getElementsByTagNameNS(ns.p, 'sp')).find(shape =>
    shape.getElementsByTagNameNS(ns.p, 'ph')[0]?.getAttribute('type') === 'body')!;
  const paragraphs = Array.from(body.getElementsByTagNameNS(ns.a, 'p'));
  assert.deepEqual(paragraphs.map(p => p.textContent ?? ''), expected);
  for (const p of paragraphs) {
    for (const t of Array.from(p.getElementsByTagNameNS(ns.a, 't'))) {
      assert.doesNotMatch(t.textContent ?? '', /[\r\n]/);
      if (/^\s|\s$/u.test(t.textContent ?? '')) assert.equal(t.getAttribute('xml:space'), 'preserve');
    }
  }
  assert.equal((await importPptx(bytes, { deckId: 'reimport', title: 'Notes', sourceId: 'new' })).deck.slides[0].notes, expected.join('\n'));
}

test('standard image-free notes preserve individual native paragraphs, blank lines and surrounding spaces', async () => {
  const deck = edit(newDeck('fixture', 'Notes', 'page'), [{ type: 'setNotes', slideId: 'page', notes }]);
  await verify(await exportPptx(deck, new Map()));
  const single = ['  only line  '];
  await verify(await exportPptx(edit(deck, [{ type: 'setNotes', slideId: 'page', notes: single[0] }]), new Map()), single);
});

test('adding notes to an imported slide without a notes part uses the same native paragraphs', async () => {
  const raw = await exportPptx(newDeck('fixture', 'Notes', 'page'), new Map());
  const zip = await JSZip.loadAsync(raw);
  const relFile = 'ppt/slides/_rels/slide1.xml.rels';
  const rels = await readXml(zip, relFile);
  const link = Array.from(rels.documentElement.childNodes).find(n => n.nodeType === 1 && (n as Element).getAttribute('Type')?.endsWith('/notesSlide')) as Element;
  rels.documentElement.removeChild(link);
  zip.file(relFile, serializeXml(rels));
  zip.remove('ppt/notesSlides/');
  const types = await readXml(zip, '[Content_Types].xml');
  for (const entry of Array.from(types.documentElement.childNodes)) {
    if (entry.nodeType === 1 && (entry as Element).getAttribute('PartName')?.startsWith('/ppt/notesSlides/')) types.documentElement.removeChild(entry);
  }
  zip.file('[Content_Types].xml', serializeXml(types));
  const original = await zip.generateAsync({ type: 'nodebuffer' });
  const { deck, source } = await importPptx(original, { deckId: 'import', title: 'Notes', sourceId: 'src' });
  const updated = edit(deck, [{ type: 'setNotes', slideId: deck.slides[0].id, notes }]);
  await verify(await exportPreservedPptx(updated, new Map(), original, source));
});

test('回写现有讲稿时，Windows 换行符对应一个原生分段', async () => {
  const original = await exportPptx(edit(newDeck('old_notes', 'Notes', 'page'), [
    { type:'setNotes',slideId:'page',notes:'Original speaker notes' },
  ]), new Map());
  const { deck,source } = await importPptx(original, { deckId:'reopened',title:'Notes',sourceId:'archive' });
  for (const notes of ['第一段\r\n\r\n第三段', '第一段\r\r第三段', '第一段\r\n\n第三段']) {
    const updated = edit(deck, [{ type:'setNotes',slideId:deck.slides[0].id,notes }]);
    await verify(await exportPreservedPptx(updated,new Map(),original,source), ['第一段','','第三段']);
  }
});
