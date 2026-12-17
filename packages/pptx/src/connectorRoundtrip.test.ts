import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, copyConnector, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'native_connector', ops, readSet: dependenciesFor(deck, ops) });
const imported = (bytes: Buffer) => importPptx(bytes, { deckId: 'imported', title: 'Native open arrows', sourceId: 'source', render: async items => items.map(() => ({ image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' })) });
async function fixture() {
  const box = makeElement({ id: 'box', type: 'rect', geometry: { x: 100, y: 200, width: 200, height: 100, rotation: 0 } });
  const line = makeElement({ id: 'open_arrow', type: 'line', connector: { start: { objectId: 'box', anchor: 'right' }, end: { x: 600, y: 250 }, startArrow: true, startArrowStyle: 'open', endArrow: true, endArrowStyle: 'open' } });
  line.style.strokeWidth = 2; line.style.stroke = '#065980';
  const deck = apply(newDeck('source', 'Open arrows', 'slide'), [{ type: 'addElement', slideId: 'slide', element: box }, { type: 'addElement', slideId: 'slide', element: line }]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), doc = await readXml(zip, 'ppt/slides/slide1.xml'), connector = descendant(doc, 'cxnSp')!, id = descendant(connector, 'cNvPr')!.getAttribute('id')!;
  const timing = parseXml(`<p:timing xmlns:p="${ns.p}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst><p:set><p:cBhvr><p:cTn id="2" dur="1"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`);
  doc.documentElement.appendChild(doc.importNode(timing.documentElement, true)); zip.file('ppt/slides/slide1.xml', serializeXml(doc));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' }); return { bytes, zip, doc, ...await imported(bytes) };
}

test('开放式双端箭头原生导入，保留连接关系、样式和复制后的关系重映射', async () => {
  const f = await fixture(), slide = f.deck.slides[0], line = slide.elements.find(e => e.connector)!, box = slide.elements.find(e => e.type === 'rect')!;
  assert.equal(f.assets.length, 0); assert.equal(slide.elements.some(e => e.officeFallback), false);
  assert.equal(line.connector!.startArrowStyle, 'open'); assert.equal(line.connector!.endArrowStyle, 'open');
  assert.deepEqual(line.connector!.start, { objectId: box.id, anchor: 'right' });
  const copied = copyConnector(slide, line, new Map([[box.id, 'new_box']]), 24)!;
  assert.equal(copied.endArrowStyle, 'open'); assert.equal(copied.startArrowStyle, 'open'); assert.deepEqual(copied.start, { objectId: 'new_box', anchor: 'right' });
  assert.equal((await exportPreservedPptx(f.deck, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('端点、箭头样式和线色直接回写，保持动画对象 ID 与原生连接；一次撤销恢复原文件', async () => {
  const f = await fixture(), slide = f.deck.slides[0], line = slide.elements.find(e => e.connector)!;
  const edit = apply(f.deck, [{ type: 'setConnector', slideId: slide.id, objectId: line.id, connector: { ...line.connector!, end: { x: 650, y: 350 }, startArrow: false } }, { type: 'setStyle', slideId: slide.id, objectId: line.id, style: { stroke: '#AA5533', strokeWidth: 4 } }]);
  const bytes = await exportPreservedPptx(edit.deck, new Map(), f.bytes, f.source), doc = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide1.xml'), connector = descendant(doc, 'cxnSp')!;
  assert.equal(descendant(connector, 'cNvPr')!.getAttribute('id'), descendant(descendant(f.doc, 'cxnSp'), 'cNvPr')!.getAttribute('id'));
  assert.equal(serializeXml(descendant(doc, 'timing')!), serializeXml(descendant(f.doc, 'timing')!));
  assert.equal(descendant(connector, 'headEnd')?.getAttribute('type'), 'none'); assert.equal(descendant(connector, 'tailEnd')?.getAttribute('type'), 'arrow');
  assert.ok(descendant(connector, 'stCxn')); assert.equal(descendant(connector, 'ln')?.getAttribute('w'), String(4 * 9525));
  const result = await imported(bytes), actual = result.deck.slides[0].elements.find(e => e.connector)!;
  assert.deepEqual(actual.connector!.end, { x: 650, y: 350 }); assert.equal(actual.style.stroke.toLowerCase(), '#aa5533'); assert.equal(actual.connector!.startArrow, false); assert.equal(actual.connector!.endArrowStyle, 'open');
  const undone = applyBatch(edit.deck, { idempotencyKey: 'undo_arrow', ops: edit.inverse, readSet: edit.undoReadSet }, { restore: true }).deck;
  assert.equal((await exportPreservedPptx(undone, new Map(), f.bytes, f.source)).equals(f.bytes), true);
});

test('移动连接目标更新原生线条外框且保留原始连接点引用', async () => {
  const f = await fixture(), slide = f.deck.slides[0], box = slide.elements.find(e => e.type === 'rect')!;
  const moved = apply(f.deck, [{ type: 'setGeometry', slideId: slide.id, objectId: box.id, geometry: { y: 240 } }]).deck;
  const bytes = await exportPreservedPptx(moved, new Map(), f.bytes, f.source), doc = await readXml(await JSZip.loadAsync(bytes), 'ppt/slides/slide1.xml'), connector = descendant(doc, 'cxnSp')!;
  assert.equal(serializeXml(descendant(connector, 'stCxn')!), serializeXml(descendant(descendant(f.doc, 'cxnSp'), 'stCxn')!));
  assert.equal(child(descendant(connector, 'xfrm'), 'ext')?.getAttribute('cy'), String(40 * 9525));
  const result = await imported(bytes), line = result.deck.slides[0].elements.find(e => e.connector)!; assert.ok('objectId' in line.connector!.start);
});

test('尚不支持的箭头大小或端点类型明确回退单个对象', async () => {
  const f = await fixture();
  for (const [attribute, value] of [['len', 'lg'], ['type', 'diamond']] as const) {
    const zip = await JSZip.loadAsync(f.bytes), doc = await readXml(zip, 'ppt/slides/slide1.xml'); descendant(doc, 'tailEnd')!.setAttribute(attribute, value); zip.file('ppt/slides/slide1.xml', serializeXml(doc));
    const result = await imported(await zip.generateAsync({ type: 'nodebuffer' }));
    assert.equal(result.deck.slides[0].elements.filter(e => e.officeFallback).length, 1); assert.ok(result.deck.slides[0].elements.some(e => e.type === 'rect'));
    assert.match(result.source.warnings.join('\n'), /箭头端点/);
  }
});

test('新增或重建留白图片后，保真连接线仍锚定图框且原生 ID 唯一', async () => {
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==','base64');
  const image = (id:string, assetId:string, fit:'stretch'|'contain') => makeElement({id,type:'image',assetId,
    image:{fit,crop:{x:0,y:0,width:1,height:1}},geometry:{x:100,y:100,width:300,height:100,rotation:0}});
  const line = (id:string, imageId:string) => makeElement({id,type:'line',connector:{start:{objectId:imageId,anchor:'right'},end:{x:550,y:150},endArrow:true}});
  const source = apply(newDeck('image_deck','Image','first'),[
    {type:'addElement',slideId:'first',element:image('photo','pixels','stretch')},
    {type:'addElement',slideId:'first',element:line('from_photo','photo')},
  ]).deck;
  const bytes = await exportPptx(source,new Map([['pixels',{id:'pixels',mime:'image/png',data}]]));
  const result = await imported(bytes), first = result.deck.slides[0], picture = first.elements.find(e => e.type === 'image')!;
  const changed = apply(result.deck,[
    {type:'setImage',slideId:first.id,objectId:picture.id,image:{fit:'contain'}},
    {type:'addSlide',slideId:'copy',name:'New page',elements:[image('new_picture',picture.assetId!,'contain'),line('new_link','new_picture')]},
  ]).deck;
  const saved = await exportPreservedPptx(changed,new Map(result.assets.map(a => [a.id,a])),bytes,result.source);
  const zip = await JSZip.loadAsync(saved);
  for (const part of [result.source.slides[0].part,'ppt/slides/mappt-copy.xml']) {
    const doc = await readXml(zip,part), props = Array.from(doc.getElementsByTagNameNS(ns.p,'cNvPr'));
    const target = props.find(n => n.getAttribute('id') === descendant(doc,'stCxn')!.getAttribute('id'))!;
    assert.equal(target.getAttribute('name'),'Image frame bounds');
    assert.equal(new Set(props.map(n => n.getAttribute('id'))).size,props.length);
  }
});
