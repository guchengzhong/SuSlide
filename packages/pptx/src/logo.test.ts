import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultLogoBox, dependenciesFor, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
test('整稿 Logo 导出为原生图片，首页隐藏、透明度、适应留白与原图字节保留', async () => {
  const empty = newDeck('logo_export', 'Logo', 'first');
  const ops: Operation[] = [{ type: 'setLogo', logo: { assetId: 'brand', box: defaultLogoBox, opacity: .5, showOnFirstSlide: false } }, { type: 'addSlide', slideId: 'second', name: '正文' }];
  const deck = applyBatch(empty, { idempotencyKey: 'logo', readSet: dependenciesFor(empty, ops), ops }).deck;
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map([['brand', { id: 'brand', mime: 'image/png', data }]])));
  const first = await zip.file('ppt/slides/slide1.xml')!.async('string'), second = await zip.file('ppt/slides/slide2.xml')!.async('string');
  assert.doesNotMatch(first, /<p:pic>/); assert.match(second, /<p:pic>/); assert.match(second, /mappt_logo_second frame/); assert.match(second, /<a:alphaModFix amt="50000"\/>/);
  assert.ok((await Promise.all(zip.file(/^ppt\/media\/[^/]+$/).map(e => e.async('nodebuffer')))).some(bytes => bytes.equals(data)));
});
