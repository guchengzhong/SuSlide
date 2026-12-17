import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultFooter, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, readXml, serializeXml } from './archive.ts';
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

test('含前后缀的页码字段支持非默认起始号，重排保留字段 ID、超链接和空缓存', async () => {
  const seed = newDeck('offset','Numbered slides','cover');
  seed.firstSlideNumber = 7;
  const ops: Operation[] = [{type:'addSlide',slideId:'body',name:'正文',elements:[
    makeElement({id:'counter',type:'text',paragraphs:[{runs:[{text:'第 '},{text:'8',field:'slideNumber'},{text:' 页',style:{bold:true}}]}]}),
  ]}];
  const base = applyBatch(seed,{idempotencyKey:'initial',ops,readSet:dependenciesFor(seed,ops)}).deck;
  const zip = await JSZip.loadAsync(await exportPptx(base,new Map()));
  const sourceXml = await readXml(zip,'ppt/slides/slide2.xml'), field = sourceXml.getElementsByTagNameNS(ns.a,'fld')[0];
  assert.equal(field.getAttribute('type'),'slidenum');
  field.removeChild(field.getElementsByTagNameNS(ns.a,'t')[0]); // WPS stores an empty cache.
  const link = sourceXml.createElementNS(ns.a,'a:hlinkClick');link.setAttribute('action','ppaction://hlinkshowjump?jump=firstslide');
  field.getElementsByTagNameNS(ns.a,'rPr')[0].appendChild(link);
  zip.file('ppt/slides/slide2.xml',serializeXml(sourceXml));
  const bytes = await zip.generateAsync({type:'nodebuffer'}), options = {deckId:'imported',sourceId:'source',title:'Numbered'};
  const {deck,source} = await importPptx(bytes,options), body = deck.slides[1];
  assert.equal(body.elements[0].text,'第 8 页');
  assert.equal(deck.firstSlideNumber,7);
  assert.ok((await exportPreservedPptx(deck,new Map(),bytes,source)).equals(bytes));
  const reorder: Operation[] = [{type:'reorderSlides',slideIds:[body.id,deck.slides[0].id]}];
  const moved = applyBatch(deck,{idempotencyKey:'move',ops:reorder,readSet:dependenciesFor(deck,reorder)}).deck;
  const result = await exportPreservedPptx(moved,new Map(),bytes,source);
  const saved = await readXml(await JSZip.loadAsync(result),'ppt/slides/slide2.xml'), actual = saved.getElementsByTagNameNS(ns.a,'fld')[0];
  assert.equal(actual.getAttribute('id'),field.getAttribute('id'));
  assert.equal(actual.getElementsByTagNameNS(ns.a,'hlinkClick').length,1);
  assert.equal(actual.getElementsByTagNameNS(ns.a,'t')[0].textContent,'7');
  assert.equal((await importPptx(result,options)).deck.slides[0].elements[0].text,'第 7 页');
});
