import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { batchLayoutOps, choosePageLayout, initialLayoutBindings } from './layoutSelection.ts';

function apply(deck: Deck, ops: Operation[]) {
  return applyBatch(deck, {idempotencyKey:'qa_layout',readSet:dependenciesFor(deck,ops),ops});
}
function fixture() {
  let n=0;
  const uid=(prefix: string)=>prefix+'_'+(++n);
  const deck = apply(newDeck('original','多页版式测试','cover'), ['s2','s3','s4'].map(slideId=>({
    type:'addSlide', slideId, name:slideId, notes:'不能丢失'+slideId, elements:[
      makeElement({id:'title_'+slideId,type:'text',name:'标题',text:'标题'+slideId}),
      makeElement({id:'body_'+slideId,type:'text',name:'正文',text:'正文'+slideId}),
      makeElement({id:'third_'+slideId,type:'text',name:'额外内容',text:'单独绑定'+slideId}),
      makeElement({id:'lock_'+slideId,type:'text',name:'锁定',text:'锁定'+slideId,locked:true}),
    ],
  }))).deck;
  const slides=[deck.slides[1],deck.slides[3]];
  return {deck,slides,pages:slides.map(s=>initialLayoutBindings(s,uid))};
}

test('不连续页独立绑定，在同一提交中应用版式，撤销一次恢复所有目标页',()=>{
  const {deck,pages}=fixture();
  pages[1].mapping.title='third_s4';
  const ops=batchLayoutOps(deck,pages,'content');
  const result=apply(deck,ops);
  assert.equal(result.deck.revision,deck.revision+1);
  assert.deepEqual(result.deck.slides[0],deck.slides[0]);
  assert.deepEqual(result.deck.slides[2],deck.slides[2]);
  assert.equal(result.deck.slides[1].layout?.slots.title,'title_s2');
  assert.equal(result.deck.slides[3].layout?.slots.title,'third_s4');
  const restored=applyBatch(result.deck,{idempotencyKey:'undo_layout',readSet:result.undoReadSet,ops:result.inverse},{restore:true});
  for (const [i, original] of deck.slides.entries()) {
    const after=restored.deck.slides[i];
    assert.equal(original.notes,after.notes);
    assert.deepEqual(original.layout,after.layout);
    for (const [index, a] of original.elements.entries()) {
      const b=after.elements[index];
      assert.equal(a.text,b.text);
      assert.deepEqual(a.style,b.style);
      assert.deepEqual(a.geometry,b.geometry);
    }
  }
});

test('不同页面图表、系列、文本与图片占位符编号唯一，预览与提交一致',()=>{
  const {deck,pages}=fixture();
  const ids:string[]=[];
  for(const type of ['data','picture'] as const) {
    const ops=batchLayoutOps(deck,pages,type);
    assert.deepEqual(ops,batchLayoutOps(deck,pages,type));
    const changed=apply(deck,ops).deck;
    for(const index of [1,3]){
      const page=changed.slides[index];
      const id=page.layout?.slots[type];
      assert.ok(id);
      const item=page.elements.find(x=>x.id===id);
      assert.ok(item);
      ids.push(id);
      if(type==='data') {
        assert.ok(item.chart);
        ids.push(item.chart.series[0].id);
      } else assert.equal(item.emptyImage,true);
    }
  }
  assert.equal(ids.length,new Set(ids).size);
});

test('逐页绑定排除锁定和跨页目标，单页应用不影响其它选择',()=>{
  const {deck,pages}=fixture();
  const title=choosePageLayout(pages[0],'title');
  assert.equal(title.mapping.subtitle,'body_s2');
  for(const bad of ['lock_s4','title_s2','body_s4']) {
    pages[1].mapping.title=bad;
    assert.throws(()=>batchLayoutOps(deck,pages,'content'),/第 4 页/);
  }
  assert.throws(()=>batchLayoutOps(deck,[pages[0],pages[0]],'content'),/目标页面/);
  const result=apply(deck,batchLayoutOps(deck,[title],'title'));
  assert.deepEqual(result.deck.slides[3],deck.slides[3]);
});

test('协作中任意目标页变化时，整个版式批次拒绝写入',()=>{
  const {deck,pages}=fixture();
  const ops=batchLayoutOps(deck,pages,'content');
  const readSet=dependenciesFor(deck,ops);
  const newer=apply(deck,[{type:'setText',slideId:'s4',objectId:'title_s4',text:'协作者更新'}]).deck;
  assert.throws(()=>applyBatch(newer,{idempotencyKey:'stale',readSet,ops}),{code:'VERSION_CONFLICT'});
  assert.deepEqual(newer.slides[1],deck.slides[1]);
});
