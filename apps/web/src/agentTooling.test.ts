import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeck } from '@suslide/document';
import { buildExternalTaskPayload, buildSelectionExternalTaskPayload, createEmptyThreadComposerDraft, evaluateThreadComposerScope } from './agentHubModel.ts';
import { ChatImageDrafts } from './chatImages.ts';

test('自动预算由服务端选择，显式预算和设计模式不变', () => {
  const common = { idempotencyKey: 'test', scope: { kind:'pages' as const, slideIds:['p1','p3'] }, rawPrompt:'做两页', designMode:'fine' as const, deckSlideCount:3 };
  const auto = buildExternalTaskPayload(common);
  assert.equal('budgetMinutes' in auto, false);
  assert.equal(auto.designMode, 'fine');
  assert.equal(buildExternalTaskPayload({...common, budgetMinutes:60}).budgetMinutes,60);
  assert.equal('budgetMinutes' in buildSelectionExternalTaskPayload({...common,prompt:'对齐'}),false);
});

test('选中页缺失时禁止自动缩小范围或替换为当前页', () => {
  const deck = newDeck('deck','样例','p1');
  const draft = { ...createEmptyThreadComposerDraft('p1'), scopeChoice:'pages' as const };
  const live = {deck, slide:deck.slides[0], slideId:'p1', rawSelectedIds:[]};
  for (const pages of [[], ['p3'], ['p1','p3']]) {
    assert.equal(evaluateThreadComposerScope({...draft, pages}, live).scopeValid,false);
  }
  assert.equal(evaluateThreadComposerScope({...draft,pages:['p1']},live).scopeValid,true);
});

test('素材出处和图片作为一个附件，随受限任务草稿迁移和移除', async () => {
  const store = new ChatImageDrafts(async file => ({name:file.name,mime:'image/png',data:'QQ=='}),()=>{});
  const file = new File(['A'],'图一.png',{type:'image/png'});
  await store.add('A',[file],'作者与许可');
  assert.equal(store.get('B').images.length,0);
  store.move('A','C');
  assert.equal(store.get('C').images[0].sourceNote,'作者与许可');
  store.clear('C', store.get('C').images);
  assert.equal(store.get('C').images.length,0);
});
