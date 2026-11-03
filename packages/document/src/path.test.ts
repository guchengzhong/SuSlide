import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, batchSchema, dependenciesFor, elementInputSchema, makeElement, maxElementsPerSlide, maxOperationsPerBatch, newDeck, paintColor, pathData, type Deck, type Operation } from './index.ts';

const apply=(deck:Deck,ops:Operation[])=>applyBatch(deck,{idempotencyKey:'vector_test',readSet:dependenciesFor(deck,ops),ops});
const outline=()=>makeElement({id:'outline',type:'path',path:[{fill:false,stroke:true,commands:[{type:'M',x:0,y:0},{type:'C',x1:.2,y1:0,x2:.8,y2:1,x:1,y:1}]}]});

test('矢量图形可缩放、改色、分组及撤销，原始曲线数据保持不变',()=>{
  let deck=newDeck('vector','矢量','slide');
  const vector=outline();deck=apply(deck,[{type:'addElement',slideId:'slide',element:vector},{type:'addElement',slideId:'slide',element:makeElement({id:'label',type:'text',text:'可编辑说明'})}]).deck;
  deck=apply(deck,[{type:'groupElements',slideId:'slide',groupId:'group',name:'图形和文字',objectIds:['outline','label']}]).deck;
  const changed=apply(deck,[{type:'setGeometry',slideId:'slide',objectId:'outline',geometry:{width:600,height:300}},{type:'setStyle',slideId:'slide',objectId:'outline',style:{stroke:'#FF0000'}}]);
  assert.deepEqual(changed.deck.slides[0].elements[0].path,vector.path);
  assert.equal(pathData(vector.path![0].commands,600,300),'M 0 0 C 120 0 480 300 600 300');
  const restored=applyBatch(changed.deck,{idempotencyKey:'undo',readSet:changed.undoReadSet,ops:changed.inverse},{restore:true}).deck;
  assert.deepEqual(restored.slides[0].elements[0].geometry,vector.geometry);
  assert.deepEqual(restored.slides[0].groups!.map(g=>g.objectIds),[['outline','label']]);
});

test('旧文稿的透明填充和描边修改可撤销为默认不透明，端点两侧箭头独立保存',()=>{
  const empty=newDeck('paint','外观','slide');let deck=apply(empty,[{type:'addElement',slideId:'slide',element:makeElement({id:'shape',type:'rect'})},{type:'addElement',slideId:'slide',element:makeElement({id:'line',type:'line',connector:{start:{x:0,y:0},end:{x:100,y:100},startArrow:true,endArrow:true}})}]).deck;
  const original=structuredClone(deck.slides[0].elements[0].style);
  const changed=apply(deck,[{type:'setStyle',slideId:'slide',objectId:'shape',style:{fillOpacity:0,strokeOpacity:.5}}]);
  assert.equal(changed.deck.slides[0].elements[0].style.fillOpacity,0);
  deck=applyBatch(changed.deck,{idempotencyKey:'undo_paint',readSet:changed.undoReadSet,ops:changed.inverse},{restore:true}).deck;
  const restored=deck.slides[0].elements[0].style;assert.deepEqual(restored,original);assert.equal(paintColor(restored.fill,restored.fillOpacity),restored.fill);assert.equal(paintColor(restored.stroke,restored.strokeOpacity),restored.stroke);
  assert.deepEqual(deck.slides[0].elements[1].connector,{start:{x:0,y:0},end:{x:100,y:100},startArrow:true,endArrow:true});
});

test('超过旧 100 对象上限的真实页面可原子插入/撤销，新上限仍阻止超量请求',()=>{
  const deck=newDeck('large_page','大页面','slide'),ops:Operation[]=Array.from({length:120},(_,i)=>({type:'addElement',slideId:'slide',element:makeElement({id:`item_${i}`,type:'rect'})}));
  const pasted=apply(deck,ops);assert.equal(pasted.deck.slides[0].elements.length,120);
  assert.equal(applyBatch(pasted.deck,{idempotencyKey:'undo_large',readSet:pasted.undoReadSet,ops:pasted.inverse},{restore:true}).deck.slides[0].elements.length,0);
  assert.equal(batchSchema.safeParse({idempotencyKey:'too_many',readSet:[],ops:Array.from({length:maxOperationsPerBatch+1},()=>ops[0])}).success,false);
  assert.throws(()=>apply(deck,[{type:'addSlide',slideId:'overflow',name:'超量',elements:Array.from({length:maxElementsPerSlide+1},(_,i)=>makeElement({id:`large_${i}`,type:'rect'}))}]));
});

test('路径只接受有限数值与受限命令，不接受可执行 SVG 或错误对象类型',()=>{
  const vector=outline();assert.equal(elementInputSchema.safeParse(vector).success,true);
  for(const path of [[{fill:true,stroke:true,commands:[{type:'M',x:Infinity,y:0}]}],[{fill:true,stroke:true,commands:[{type:'script',text:'invalid'}]}]])assert.equal(elementInputSchema.safeParse({...vector,path}).success,false);
  assert.equal(elementInputSchema.safeParse({...vector,type:'rect'}).success,false);
  assert.equal(elementInputSchema.safeParse({...vector,path:undefined}).success,false);
});
