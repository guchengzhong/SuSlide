import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';

test('PPTX 原生圆角/三角、自由箭头和连接线使用正确的对象 ID/连接点及旋转坐标', async () => {
  const empty = newDeck('native_lines', '连接线', 'slide');
  const elements = [makeElement({ id: 'round', type: 'roundRect', geometry: { x: 100, y: 100, width: 200, height: 100, rotation: 0 } }),
    makeElement({ id: 'triangle', type: 'triangle', geometry: { x: 600, y: 300, width: 200, height: 100, rotation: 0 } }),
    makeElement({ id: 'ellipse', type: 'ellipse' }), makeElement({ id: 'image', type: 'image', assetId: 'asset', image: { crop: { x: 0, y: 0, width: 1, height: 1 }, fit: 'contain' }, geometry: { x: 800, y: 100, width: 100, height: 200, rotation: 0 } }),
    makeElement({ id: 'line', type: 'line', locked: true, connector: { start: { objectId: 'round', anchor: 'right' }, end: { objectId: 'triangle', anchor: 'left' }, endArrow: true } }),
    makeElement({ id: 'image_line', type: 'line', connector: { start: { objectId: 'ellipse', anchor: 'left' }, end: { objectId: 'image', anchor: 'bottom' }, endArrow: false } }),
    makeElement({ id: 'free', type: 'line', hidden: true, connector: { start: { x: 600, y: 200 }, end: { x: 100, y: 100 }, endArrow: true } })];
  const ops: Operation[] = elements.map(element => ({ type: 'addElement', slideId: 'slide', element }));
  const deck = applyBatch(empty, { idempotencyKey: 'native', readSet: dependenciesFor(empty, ops), ops }).deck;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map([['asset', { id: 'asset', mime: 'image/png', data: png }]])));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xml, /prst="roundRect"/); assert.match(xml, /prst="triangle"/);
  assert.equal([...xml.matchAll(/<p:cxnSp>/g)].length, 3);
  const objectId = (name: string) => new RegExp(`<p:cNvPr id="(\\d+)" name="${name}"`).exec(xml)![1];
  const line = [...xml.matchAll(/<p:cxnSp>[\s\S]*?<\/p:cxnSp>/g)].map(m => m[0]);
  assert.match(line[0], new RegExp(`<a:stCxn id="${objectId('round')}" idx="3"/>`));
  assert.match(line[0], new RegExp(`<a:endCxn id="${objectId('triangle')}" idx="1"/>`));
  assert.match(line[0], /<a:cxnSpLocks noMove="1" noResize="1" noRot="1"\/>/);
  assert.match(line[0], /<a:tailEnd type="triangle"/);
  assert.match(line[1], new RegExp(`<a:stCxn id="${objectId('ellipse')}" idx="2"/>`));
  assert.match(line[1], new RegExp(`<a:endCxn id="${objectId('Image frame bounds')}" idx="2"/>`));
  assert.match(line[2], /hidden="1"/); assert.match(line[2], /flipH="1" flipV="1"/);
  assert.equal(new Set([...xml.matchAll(/<p:cNvPr[^>]*\bid="(\d+)"/g)].map(m => m[1])).size, [...xml.matchAll(/<p:cNvPr\b/g)].length);
});
