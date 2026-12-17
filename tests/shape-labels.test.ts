import assert from 'node:assert/strict';
import test from 'node:test';
import { applyBatch, defaultStyle, dependenciesFor, DocumentError, hasTextBody, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { renderSlide } from '../apps/api/src/preview.ts';

const shapes = ['rect', 'roundRect', 'ellipse', 'triangle'] as const;
function apply(deck: Deck, ops: Operation[]) {
  return applyBatch(deck, { idempotencyKey: 'test', readSet: dependenciesFor(deck, ops), ops });
}

test('shape labels support plain and rich editing, undo, and visible styled glyphs in native preview', async () => {
  const initial = apply(newDeck('deck', 'Labels', 'page'), shapes.map((type, index) => ({
    type: 'addElement', slideId: 'page', element: makeElement({
      type, id: type, text: 'old', style: { ...defaultStyle, fill: '#CCEECC', color: '#000000', align: 'center', valign: 'middle' },
      geometry: { x: 20 + index * 310, y: 60, width: 260, height: 150, rotation: 0 },
    }),
  }))).deck;
  const plain = apply(initial, shapes.map(id => ({ type: 'setText', slideId: 'page', objectId: id, text: 'plain' }))).deck;
  const paragraphs = [{ runs: [{ text: 'Rich ', style: { color: '#B000DD', bold: true } }, { text: 'label' }] }];
  const rich = apply(plain, shapes.map(id => ({ type: 'setRichText', slideId: 'page', objectId: id, paragraphs })));
  for (const element of rich.deck.slides[0].elements) {
    assert.equal(element.text, 'Rich label');
    assert.deepEqual(element.paragraphs, paragraphs);
  }
  const { pixels, width } = await renderSlide(rich.deck, rich.deck.slides[0], 1280);
  for (const element of rich.deck.slides[0].elements) {
    const g = element.geometry;
    let ink = 0;
    for (let y = g.y; y < g.y + g.height; y++) {
      for (let x = g.x; x < g.x + g.width; x++) {
        const i = 4 * (width * y + x);
        if (pixels[i] > 100 && pixels[i + 1] < 90 && pixels[i + 2] > 150) ink++;
      }
    }
    assert.ok(ink > 20, element.type + ' must draw the purple text run');
  }
  const restored = applyBatch(rich.deck, { idempotencyKey: 'undo', ops: rich.inverse, readSet: rich.undoReadSet }, { restore: true }).deck;
  assert.ok(restored.slides[0].elements.every(element => element.text === 'plain' && !element.paragraphs));
});

test('a connector still rejects text operations and non-text objects keep their specialized editors', () => {
  for (const type of ['line', 'image', 'path', 'chart', 'table']) assert.equal(hasTextBody(type), false);
  const deck = apply(newDeck('deck', 'Line', 'page'), [{ type: 'addElement', slideId: 'page', element: makeElement({ id: 'edge', type: 'line' }) }]).deck;
  for (const op of [
    { type: 'setText', slideId: 'page', objectId: 'edge', text: 'label' },
    { type: 'setRichText', slideId: 'page', objectId: 'edge', paragraphs: [{ runs: [{ text: 'label' }] }] },
  ] satisfies Operation[]) {
    assert.throws(() => apply(deck, [op]), e => e instanceof DocumentError && e.code === 'NOT_TEXT');
  }
});
