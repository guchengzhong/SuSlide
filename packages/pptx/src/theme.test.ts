import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultStyle, dependenciesFor, makeElement, newDeck, themes, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';
test('原生主题保留调色板/中西文字体与对象继承，手工覆盖/锁定及局部文字仍为原值', async () => {
  const base = newDeck('theme_export', '主题 & 导出', 'slide');
  const elements = [makeElement({ id: 'heading', type: 'text', text: '主题标题', style: { ...defaultStyle, bold: true } }),
    makeElement({ id: 'body', type: 'text', paragraphs: [{ runs: [{ text: '正文继承' }, { text: '红色强调', style: { color: '#FF0000', fontFamily: 'Arial' } }] }] }),
    makeElement({ id: 'shape', type: 'rect' }), makeElement({ id: 'locked', type: 'rect', locked: true }),
    makeElement({ id: 'custom', type: 'rect', style: { ...defaultStyle, fill: '#A80012' } })];
  const theme = { ...themes[3], name: 'Mappt & 深色', fonts: { heading: 'Arial', body: 'Noto Sans CJK SC' } };
  const ops: Operation[] = [...elements.map(element => ({ type: 'addElement' as const, slideId: 'slide', element })), { type: 'setTheme', theme }];
  const deck = applyBatch(base, { idempotencyKey: 'theme', readSet: dependenciesFor(base, ops), ops }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map()));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string'), native = await zip.file('ppt/theme/theme1.xml')!.async('string');
  assert.match(native, /<a:clrScheme name="Mappt &amp; 深色">/); assert.match(native, /<a:accent1><a:srgbClr val="8AA5FF"\/>/);
  assert.match(native, /<a:majorFont><a:latin typeface="Arial"\/>/); assert.match(native, /<a:minorFont><a:latin typeface="Noto Sans SC"\/>/);
  assert.match(native, /<a:ea typeface="Noto Sans SC"\/>/);
  const shapes = [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map(m => m[0]);
  const shape = (id: string) => shapes.find(s => s.includes(`name="${id}"`))!;
  assert.match(shape('heading'), /<a:schemeClr val="dk1">/); assert.match(shape('heading'), /typeface="\+mj-lt"/);
  assert.match(shape('shape'), /<a:schemeClr val="accent2">/);
  assert.match(shape('locked'), /<a:srgbClr val="E7EEFF"/); assert.doesNotMatch(shape('locked'), /<a:schemeClr/);
  assert.match(shape('custom'), /<a:srgbClr val="A80012"/);
  const runs = [...shape('body').matchAll(/<a:r>[\s\S]*?<\/a:r>/g)].map(m => m[0]);
  assert.match(runs[0], /<a:schemeClr val="dk2">/); assert.match(runs[0], /typeface="\+mn-lt"/);
  assert.match(runs[1], /<a:srgbClr val="FF0000"/); assert.match(runs[1], /typeface="Arial"/);
  assert.match(xml, /<p:bg>[\s\S]*?<a:schemeClr val="lt1">/);
});
