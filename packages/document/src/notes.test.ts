import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, compareDecks, dependenciesFor, dependencyValue, fieldVersion, forkDeck, makeElement, newDeck, operationAffectsDependency, type Deck, type Operation } from './index.ts';
const apply = (d: Deck, ops: Operation[], restore = false) => applyBatch(d,{idempotencyKey:'notes_test',readSet:dependenciesFor(d,ops),ops},{restore});
test('备注独立于正文/布局/对象锁定，旧备注写入拒绝，撤销备注不覆盖后来正文', () => {
  const base = apply(newDeck('notes','备注','page'),[{type:'addElement',slideId:'page',element:makeElement({id:'title',type:'text',text:'正式正文',locked:true})}]).deck;
  assert.equal(fieldVersion(base,'page','notes'),1); assert.equal(dependencyValue(base,{targetId:'page',field:'notes'}),'');
  const ops: Operation[] = [{type:'setNotes',slideId:'page',notes:'开场\n重点 & <示例>'}], readSet = dependenciesFor(base,ops);
  assert.deepEqual(readSet,[{targetId:'page',field:'notes',version:1}]);
  const changed = apply(base,ops), renamed = apply(changed.deck,[{type:'renameSlide',slideId:'page',name:'后来页面名称'}]).deck;
  assert.throws(() => applyBatch(renamed,{idempotencyKey:'stale_notes',readSet,ops}), /内容已被修改/);
  const undo = apply(renamed,changed.inverse,true); assert.equal(undo.deck.slides[0].notes,''); assert.equal(undo.deck.slides[0].name,'后来页面名称'); assert.equal(undo.deck.slides[0].elements[0].text,'正式正文');
  assert.equal(apply(undo.deck,undo.inverse,true).deck.slides[0].notes,'开场\n重点 & <示例>');
  assert.equal(operationAffectsDependency(renamed,ops[0],readSet[0]),true); assert.equal(operationAffectsDependency(renamed,{type:'renameSlide',slideId:'page',name:'新名'},readSet[0]),false);
  assert.deepEqual(compareDecks(base,changed.deck).slides[0].fields,['notes']); assert.equal(compareDecks(base,changed.deck).changedObjects,0);
  assert.equal(Object.hasOwn(dependencyValue(base,{targetId:'page',field:'all'}) as object,'notes'),false);
});
test('新建/删页恢复和历史副本保留备注，恢复后旧备注基线不可重用；长度/控制字符受校验', () => {
  const base = apply(newDeck('note_restore','备注恢复','first'),[{type:'addSlide',slideId:'second',name:'第二页',notes:'第二页讲稿\n保留空行\n\n最后'}]).deck;
  const stale: Operation[]=[{type:'setNotes',slideId:'second',notes:'不得覆盖'}],readSet=dependenciesFor(base,stale),removed=apply(base,[{type:'deleteSlide',slideId:'second'}]),restored=apply(removed.deck,removed.inverse,true).deck;
  assert.equal(restored.slides[1].notes,base.slides[1].notes); assert.throws(() => applyBatch(restored,{idempotencyKey:'restore_stale',readSet,ops:stale}), /内容已被修改/);
  const copy=forkDeck(restored,'copy','副本'); assert.equal(copy.slides[1].notes,base.slides[1].notes); assert.equal(fieldVersion(copy,'second','notes'),1); assert.equal(compareDecks(base,restored).changedSlides,0);
  for(const notes of ['x'.repeat(20001),'invalid\u0001text'])assert.throws(()=>apply(base,[{type:'setNotes',slideId:'first',notes}]));
});
