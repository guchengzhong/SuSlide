import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, createTable, dependenciesFor, DocumentError, makeElement, newDeck, parseDeck, validateDeck, type Deck, type Operation } from './index.ts';

function fixture() {
  const base = newDeck('deck', '结构校验', 'slide'); let next = 0;
  const ops: Operation[] = [
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', text: '内容' }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'text', anchor: 'right' }, end: { x: 900, y: 600 }, endArrow: true } }) },
    { type: 'addElement', slideId: 'slide', element: createTable('table', 2, 2, () => `part_${++next}`) },
  ];
  return applyBatch(base, { idempotencyKey: 'fixture', readSet: dependenciesFor(base, ops), ops }).deck;
}

test('历史缺省字段文稿可解析，JSON 往返与校验不修改原稿，保留全部合法删除 ID', () => {
  const deck = fixture();
  delete deck.slides[0].elements[0].fieldVersions.state;
  delete deck.slides[0].elements[0].style.italic;
  deck.deletedIds = JSON.parse('{"__proto__":4,"constructor":8}');
  const original = structuredClone(deck), parsed = parseDeck(JSON.parse(JSON.stringify(deck)));
  validateDeck(deck); assert.deepEqual(deck, original);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), JSON.parse(JSON.stringify(deck)));
  parsed.deletedIds['constructor'] = 12;
  assert.equal(deck.deletedIds['constructor'], 8);
});

test('不支持的文档版本、未知文档字段和无效计数不能被静默丢弃或当成有效快照', () => {
  for (const change of [
    (deck: any) => { deck.schemaVersion = 2; },
    (deck: any) => { deck.animations = [{ id: 'future' }]; },
    (deck: any) => { deck.slides[0].elements[0].version = 0; },
    (deck: any) => { deck.slides[0].elements[0].geometry.x = NaN; },
    (deck: any) => { deck.slides = []; },
  ]) {
    const deck = fixture(); change(deck);
    assert.throws(() => parseDeck(deck), (e: unknown) => e instanceof DocumentError && e.code === 'INVALID_DOCUMENT');
  }
});

test('快照校验覆盖全局 ID、已删除 ID 与跨对象引用，不能只通过单对象校验', () => {
  const invalid: [string, (deck: Deck) => void][] = [
    ['DUPLICATE_ID', d => { d.slides[0].elements[2].table!.rows[0].cells[0].id = 'text'; }],
    ['LIVE_RETIRED_ID', d => { d.deletedIds.text = 10; }],
    ['INVALID_CONNECTOR_TARGET', d => { d.slides[0].elements[1].connector!.start = { objectId: 'missing', anchor: 'top' }; }],
    ['INVALID_GROUP_ORDER', d => { d.slides[0].groups = [{ id: 'group', name: '不连续', objectIds: ['text', 'table'], version: 1 }]; }],
    ['INVALID_PLACEHOLDER', d => { d.slides[0].layout = { type: 'title', slots: { title: 'table' } }; }],
  ];
  for (const [code, change] of invalid) {
    const deck = fixture(); change(deck);
    assert.throws(() => parseDeck(deck), (e: unknown) => e instanceof DocumentError && e.code === code, code);
  }
});

test('事务不能将存在跨对象 ID 冲突的来源写成新的有效版本，失败保持源稿不变', () => {
  const deck = fixture(); deck.slides[0].elements[2].table!.rows[0].cells[0].id = 'text';
  const before = structuredClone(deck), ops: Operation[] = [{ type: 'renameDeck', title: '不得提交' }];
  assert.throws(() => applyBatch(deck, { idempotencyKey: 'invalid', readSet: dependenciesFor(deck, ops), ops }), /ID 不能重复/);
  assert.deepEqual(deck, before);
});
