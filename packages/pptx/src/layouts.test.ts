import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, layoutAdditions, layoutSlots, makeElement, newDeck, type LayoutName, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
test('PPTX 版式有完整母版/版式/页面关系，真正占位符角色与索引对应，提示不进入页面文字', async () => {
  const deck = newDeck('native_layouts', '占位符', 'blank');
  const names = Object.keys(layoutSlots) as LayoutName[];
  const ops: Operation[] = [{ type: 'setLayout', slideId: 'blank', layout: { type: 'blank', slots: {} } }];
  for (const type of names.slice(1)) {
    const slots = Object.fromEntries(layoutSlots[type].map(s => [s.role, `${type}_${s.role}`]));
    ops.push({ type: 'addSlide', slideId: type, name: type }, ...layoutAdditions({ id: type, elements: [] }, { type, slots }, () => `${type}_series`), { type: 'applyLayout', slideId: type, layout: { type, slots } });
  }
  ops.push({ type: 'setText', slideId: 'content', objectId: 'content_title', text: '可编辑的真实标题' });
  const result = applyBatch(deck, { idempotencyKey: 'layouts_export', readSet: dependenciesFor(deck, ops), ops }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(result, new Map()));
  const master = await zip.file('ppt/slideMasters/slideMaster1.xml')!.async('string'), rels = await zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels')!.async('string');
  const types = await zip.file('[Content_Types].xml')!.async('string');
  assert.equal([...master.matchAll(/<p:sldLayoutId\b/g)].length, names.length);
  const ids = [...rels.matchAll(/\bId="([^"]*)"/g)].map(m => m[1]); assert.equal(new Set(ids).size, ids.length);
  for (let i = 0; i < names.length; i++) {
    const xml = await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async('string');
    const relationships = await zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`)!.async('string');
    const layout = await zip.file(`ppt/slideLayouts/slideLayout${i + 1}.xml`)!.async('string');
    assert.match(relationships, new RegExp(`Target="../slideLayouts/slideLayout${i + 1}.xml"`));
    assert.match(types, new RegExp(`PartName="/ppt/slideLayouts/slideLayout${i + 1}.xml"`));
    assert.equal([...xml.matchAll(/<p:ph\b/g)].length, layoutSlots[names[i]].length);
    assert.equal([...layout.matchAll(/<p:ph\b/g)].length, layoutSlots[names[i]].length);
    assert.match(layout, new RegExp(`name="SuSlide_${names[i]}"`));
    assert.doesNotMatch(xml, /双击添加|单击添加/);
  }
  const columns = await zip.file('ppt/slides/slide4.xml')!.async('string');
  assert.match(columns, /<p:ph type="title" idx="0"\/>/); assert.match(columns, /<p:ph type="body" idx="2"\/>/); assert.match(columns, /<p:ph type="body" idx="3"\/>/);
  assert.match(await zip.file('ppt/slides/slide3.xml')!.async('string'), /可编辑的真实标题/);
});

test('图片占位符保持原图和原生裁剪；适应留白使用原生几何，连线仍连接外框', async () => {
  const deck = newDeck('picture_native', '图片占位符', 'slide');
  const ops: Operation[] = [{ type: 'applyLayout', slideId: 'slide', layout: { type: 'picture', slots: { title: 'title', body: 'body', picture: 'picture' } } },
    { type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'asset', fit: 'contain', crop: { x: 0, y: 0, width: 1, height: 1 } } },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'connector', type: 'line', connector: { start: { objectId: 'picture', anchor: 'right' }, end: { x: 1200, y: 600 }, endArrow: true } }) }];
  const result = applyBatch(deck, { idempotencyKey: 'picture_export', readSet: dependenciesFor(deck, ops), ops }).deck;
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const zip = await JSZip.loadAsync(await exportPptx(result, new Map([['asset', { id: 'asset', mime: 'image/png', data }]])));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xml, /<p:pic>[\s\S]*?<p:ph type="pic" idx="4"\/>/); assert.match(xml, /<a:custGeom>/); assert.equal([...xml.matchAll(/<a:cxn ang=/g)].length, 4);
  assert.doesNotMatch(xml, /<p:grpSp>/);
  const pictureId = /<p:pic>[\s\S]*?<p:cNvPr id="(\d+)"/.exec(xml)![1];
  assert.match(xml, new RegExp(`<a:stCxn id="${pictureId}" idx="3"/>`));
  const media = await Promise.all(zip.file(/^ppt\/media\/[^/]+$/).map(entry => entry.async('nodebuffer'))); assert.ok(media.some(bytes => bytes.equals(data)));
});
