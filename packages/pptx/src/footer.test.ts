import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultFooter, dependenciesFor, makeElement, newDeck, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';
test('页脚原生可编辑，页码使用 slidenum 字段且不与 30 个用户对象重复 ID；首页隐藏', async () => {
  const base = newDeck('footer_export', '页脚导出', 'first');
  const ops: Operation[] = [{ type: 'setFooter', footer: { ...defaultFooter, text: '内部 & <讨论>', showSlideNumber: true } },
    { type: 'addSlide', slideId: 'body', name: '正文', elements: Array.from({ length: 30 }, (_, i) => makeElement({ id: `object_${i}`, type: 'rect' })) }];
  const deck = applyBatch(base, { idempotencyKey: 'native_footer', readSet: dependenciesFor(base, ops), ops }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map()));
  const first = await zip.file('ppt/slides/slide1.xml')!.async('string'), body = await zip.file('ppt/slides/slide2.xml')!.async('string');
  assert.doesNotMatch(first, /slidenum|内部/); assert.match(body, /内部 &amp; &lt;讨论&gt;/);
  assert.match(body, /<a:fld id="\{[^}]+\}" type="slidenum">[\s\S]*?<a:t>2<\/a:t><\/a:fld>/);
  const ids = [...body.matchAll(/<p:cNvPr[^>]*\bid="(\d+)"/g)].map(m => m[1]); assert.equal(new Set(ids).size, ids.length);
  assert.equal([...body.matchAll(/<p:sp>/g)].length, 32);
});
