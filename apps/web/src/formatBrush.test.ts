import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBatch, defaultStyle, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { buildBatchStyleOps, captureFormat, deriveFormatSelection } from './formatBrush.tsx';

function apply(deck: Deck, ops: Operation[]) {
  return applyBatch(deck, { idempotencyKey: 'format', readSet: dependenciesFor(deck, ops), ops });
}

function fixture() {
  const deck = newDeck('deck', '批量样式', 'first');
  const source = makeElement({
    id: 'source', type: 'rect', text: '标题',
    style: { ...defaultStyle, bold: true, fontFamily: 'Arial', fontSizePt: 36,
      color: '#234567', stroke: '#639100', strokeWidth: 3, fill: '#AABBCC', align: 'right', underline: true },
  });
  const result = apply(deck, [
    {type: 'addElement', slideId: 'first', element: source},
    {type: 'addSlide', slideId: 'second', name: '目标', elements: [
      makeElement({id: 'rt', type:'text', text:'文字', paragraphs:[{align:'center',list:'bullet',level:1,
        runs:[{text:'文',style:{color:'#EEEEEE',bold:true,fontSizePt:20,baseline:30000}},{text:'字',style:{italic:true}}]}]}),
      makeElement({id:'box', type:'ellipse', text:'注释'}),
      makeElement({id:'keep', type:'rect', text:'锁定', locked:true}),
      makeElement({id:'hidden1', type:'text', text:'隐藏', hidden:true}),
      makeElement({id:'photo', type:'image', assetId:'asset_1'}),
      makeElement({id:'connector', type:'line', connector:{
        start:{objectId:'box',anchor:'right'}, end:{objectId:'rt',anchor:'left'},endArrow:true,
      }}),
    ]},
  ]);
  const slide = result.deck.slides[1];
  const ids = slide.elements.map(e => e.id);
  return { deck:result.deck, slide, ids, source:result.deck.slides[0].elements[0] };
}

test('多选的共同样式按可编辑类型计算，识别段落内的混合字体和颜色', () => {
  const { slide } = fixture();
  const summary = deriveFormatSelection(slide.elements);
  assert.deepEqual([summary.skipped, summary.textCount, summary.strokeCount, summary.fillCount], [3,2,2,1]);
  assert.equal(summary.style.fontFamily, defaultStyle.fontFamily);
  for (const key of ['bold','italic','fontSizePt','align','color'] as const) {
    assert.ok(summary.mixed.has(key));
    assert.equal(summary.style[key], undefined);
  }
  assert.equal(summary.style.underline, false);
});

test('一个批次统一字号和填充，撤销一次恢复所有对象的样式和富文本', () => {
  const { deck, slide, ids } = fixture();
  const ops = buildBatchStyleOps(slide, ids, {fontSizePt:42, fill:'#AA1099'});
  const result = apply(deck, ops);
  assert.equal(result.deck.revision, deck.revision+1);
  const [text, box, ...rest] = result.deck.slides[1].elements;
  assert.equal(text.style.fontSizePt,42);
  assert.equal(text.style.fill,slide.elements[0].style.fill);
  assert.equal(box.style.fontSizePt,42);
  assert.equal(box.style.fill,'#AA1099');
  assert.deepEqual(rest,slide.elements.slice(2));
  const [para] = text.paragraphs!;
  assert.equal(para.list,'bullet');
  assert.equal(para.align,'center');
  assert.deepEqual(para.runs[0].style,{color:'#EEEEEE',bold:true,baseline:30000});
  assert.equal(para.runs[1].style?.italic,true);
  assert.equal(buildBatchStyleOps(result.deck.slides[1], ids, {fontSizePt:42,fill:'#AA1099'}).length,0);
  const restored = applyBatch(result.deck,{idempotencyKey:'restore',readSet:result.undoReadSet,ops:result.inverse},{restore:true});
  for (const [index, item] of slide.elements.entries()) {
    const back = restored.deck.slides[1].elements[index];
    assert.deepEqual(back.style, item.style);
    assert.deepEqual(back.paragraphs, item.paragraphs);
    assert.equal(back.text,item.text);
  }
});

test('跨页刷样式不复制正文、 geometry、图像或线条端点；锁定与隐藏对象不参与', () => {
  const { deck, slide, ids, source } = fixture();
  const format = captureFormat(source);
  const result = apply(deck, buildBatchStyleOps(slide, ids, format)).deck;
  const targets = result.slides[1].elements;
  assert.deepEqual(result.slides[0],deck.slides[0]);
  for (const [index, target] of targets.entries()) {
    assert.equal(target.text,slide.elements[index].text);
    assert.deepEqual(target.geometry,slide.elements[index].geometry);
    assert.deepEqual(target.connector,slide.elements[index].connector);
  }
  assert.deepEqual(targets.slice(2,5),slide.elements.slice(2,5));
  assert.equal(targets[0].style.color,'#234567');
  assert.equal(targets[0].paragraphs![0].runs[0].style?.baseline,30000);
  assert.equal(targets[0].paragraphs![0].align,undefined);
  assert.equal(targets[1].style.fill,'#AABBCC');
  assert.equal(targets[5].style.strokeWidth,3);
  assert.equal(targets[5].style.color,slide.elements[5].style.color);
  assert.deepEqual(captureFormat(slide.elements[4]),{});
  assert.equal(captureFormat(slide.elements[0]).fontSizePt,undefined, '不应读取含混的字号');
});

test('确认后版本过期的批量写入整体失败', () => {
  const { deck, slide, ids }=fixture();
  const ops=buildBatchStyleOps(slide, ids, {bold:true});
  const stale={idempotencyKey:'stale',readSet:dependenciesFor(deck,ops),ops};
  const edited=apply(deck,[{type:'setStyle',slideId:slide.id,objectId:'box',style:{color:'#1A2150'}}]).deck;
  assert.throws(()=>applyBatch(edited,stale),{code:'VERSION_CONFLICT'});
  assert.deepEqual(edited.slides[1].elements[0],slide.elements[0]);
});
