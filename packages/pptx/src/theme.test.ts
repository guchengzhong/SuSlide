import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, defaultStyle, dependenciesFor, makeElement, newDeck, themes, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { importPptx } from './import.ts';
import { parseOfficeDrawing, type OfficeDrawingSource } from './officeClipboard.ts';
test('原生主题保留调色板/中西文字体与对象继承，手工覆盖/锁定及局部文字仍为原值', async () => {
  const base = newDeck('theme_export', '主题 & 导出', 'slide');
  const elements = [makeElement({ id: 'heading', type: 'text', text: '主题标题', style: { ...defaultStyle, bold: true } }),
    makeElement({ id: 'body', type: 'text', paragraphs: [{ runs: [{ text: '正文继承' }, { text: '红色强调', style: { color: '#FF0000', fontFamily: 'Arial' } }] }] }),
    makeElement({ id: 'shape', type: 'rect' }), makeElement({ id: 'locked', type: 'rect', locked: true }),
    makeElement({ id: 'custom', type: 'rect', style: { ...defaultStyle, fill: '#A80012' } })];
  const theme = { ...themes[3], name: 'SuSlide & 深色', fonts: { heading: 'Arial', body: 'Noto Sans CJK SC' } };
  const ops: Operation[] = [...elements.map(element => ({ type: 'addElement' as const, slideId: 'slide', element })), { type: 'setTheme', theme }];
  const deck = applyBatch(base, { idempotencyKey: 'theme', readSet: dependenciesFor(base, ops), ops }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map()));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string'), native = await zip.file('ppt/theme/theme1.xml')!.async('string');
  assert.match(native, /<a:clrScheme name="SuSlide &amp; 深色">/); assert.match(native, /<a:accent1><a:srgbClr val="8AA5FF"\/>/);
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

test('连续读取不同主题的页面时按当前部件解析颜色', async () => {
  const base = newDeck('change_theme','Colors','page');
  const ops: Operation[] = [
    {type:'addElement',slideId:'page',element:makeElement({id:'box',type:'rect'})},
    {type:'setTheme',theme:themes[3]},
  ];
  const deck = applyBatch(base,{idempotencyKey:'theme',ops,readSet:dependenciesFor(base,ops)}).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck,new Map()));
  const original = await zip.file('ppt/theme/theme1.xml')!.async('string');
  const drawingPath = 'ppt/slides/slide1.xml', drawing = await readXml(zip,drawingPath);
  const source: OfficeDrawingSource = {zip,drawingPath,drawing,parseXml,rootName:'spTree',fitSelection:false,sharedParts:{imageAssets:new Map()}};
  const colors = ['123456','AA3300'];
  for (const [index, color] of colors.entries()) {
    zip.file(`ppt/theme/sample${index}.xml`, original.replace(/(<a:accent2><a:srgbClr val=")[A-Fa-f\d]{6}/, (_value, prefix:string) => prefix + color));
  }
  for (const index of [0,0,1,0]) {
    const result = await parseOfficeDrawing({...source,themePath:`ppt/theme/sample${index}.xml`}, async () => { throw new Error('Unexpected image'); });
    assert.equal(result.elements.find(e => e.type === 'rect')?.style.fill, '#' + colors[index].toLowerCase());
  }
});

test('未覆盖与局部覆盖的文本框独立继承段落级别，并记录未使用级别的源链接', async () => {
  const base = newDeck('inherit','Inherited levels','first');
  const ops: Operation[] = [0,1,2].map(index => ({type:'addElement',slideId:'first',
    element:makeElement({id:'shape_'+index,type:'text',text:'sample'})}));
  const deck = applyBatch(base,{idempotencyKey:'levels',ops,readSet:dependenciesFor(base,ops)}).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck,new Map()));
  const slide = await readXml(zip,'ppt/slides/slide1.xml');
  for (const [i,shape] of Array.from(slide.getElementsByTagNameNS(ns.p,'sp')).entries()) {
    const body = shape.getElementsByTagNameNS(ns.p,'txBody')[0];
    const override = i === 1 ? '<a:lvl3pPr><a:defRPr sz="1600" i="0"/></a:lvl3pPr>' : '';
    const replacement = parseXml(`<p:txBody xmlns:p="${ns.p}" xmlns:a="${ns.a}"><a:bodyPr/><a:lstStyle>${override}</a:lstStyle><a:p><a:pPr lvl="2"/><a:r><a:t>shape ${i}</a:t></a:r></a:p></p:txBody>`);
    shape.replaceChild(slide.importNode(replacement.documentElement,true),body);
  }
  zip.file('ppt/slides/slide1.xml',serializeXml(slide));
  const master = await readXml(zip,'ppt/slideMasters/slideMaster1.xml');
  const old = master.getElementsByTagNameNS(ns.p,'otherStyle')[0];
  const style = parseXml(`<p:otherStyle xmlns:p="${ns.p}" xmlns:a="${ns.a}"><a:lvl3pPr><a:defRPr sz="2100" i="1"/></a:lvl3pPr></p:otherStyle>`);
  const inherited = master.importNode(style.documentElement,true);
  old.parentNode!.replaceChild(inherited,old);
  for (const linked of [false,true]) {
    if (linked) {
      const extra = parseXml(`<a:lvl9pPr xmlns:a="${ns.a}"><a:defRPr><a:hlinkClick action="ppaction://hlinkshowjump?jump=nextslide"/></a:defRPr></a:lvl9pPr>`);
      inherited.appendChild(master.importNode(extra.documentElement,true));
    }
    zip.file('ppt/slideMasters/slideMaster1.xml',serializeXml(master));
    const imported = await importPptx(await zip.generateAsync({type:'nodebuffer'}),{deckId:'test',sourceId:'source',title:'Levels'});
    assert.deepEqual(imported.deck.slides[0].elements.map(e => {
      const p = e.paragraphs![0], run = p.runs[0];
      return [p.level,run.style?.fontSizePt,run.style?.italic];
    }),[[2,21,true],[2,16,false],[2,21,true]]);
    assert.ok(imported.source.slides[0].objects.every(o => o.hasLinks === linked));
  }
});
