import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, compareDecks, createChart, createTable, defaultFooter, defaultLogoBox, dependenciesFor, forkDeck, makeElement, newDeck, themes, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[]) { return applyBatch(deck, { idempotencyKey: 'version_test', readSet: dependenciesFor(deck, ops), ops }).deck; }
function fixture() {
  const base = newDeck('version_deck', '版本测试', 'slide'); let n = 0;
  return apply(base, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', text: '原始标题' }) },
    { type: 'addElement', slideId: 'slide', element: createTable('table', 2, 2, () => `part_${++n}`, [['项目', '数量'], ['A', '001']]) },
    { type: 'addElement', slideId: 'slide', element: createChart('chart', 'bar', () => 'series') }]);
}
test('版本比较忽略整稿/页面/对象/单元格/系列计数，JSON 属性顺序与缺省样式不产生变化', () => {
  const deck = fixture(), counters = structuredClone(deck); counters.revision += 30; counters.slides[0].version += 20;
  for (const e of counters.slides[0].elements) { e.version++; e.fieldVersions.geometry++; e.style = { ...e.style, italic: false, underline: false, lineHeight: 1.2, valign: e.table ? 'middle' : 'top' }; e.style = Object.fromEntries(Object.entries(e.style).reverse()) as typeof e.style; for (const row of e.table?.rows ?? []) for (const c of row.cells) { c.version!++; c.fieldVersions!.text++; } for (const s of e.chart?.series ?? []) s.version!++; }
  const diff = compareDecks(deck, counters); assert.equal(diff.changedSlides, 0); assert.equal(diff.changedObjects, 0); assert.equal(diff.fields.length, 0);
  assert.deepEqual(deck.slides[0].elements[0].text, counters.slides[0].elements[0].text);
});
test('文字/富文本、单元格、系列、几何及新增/删除页面和对象均有准确内容比较', () => {
  const deck = fixture(), cellId = deck.slides[0].elements[1].table!.rows[1].cells[1].id;
  const changed = apply(deck, [{ type: 'setRichText', slideId: 'slide', objectId: 'text', paragraphs: [{ runs: [{ text: '新标题', style: { bold: true } }] }] },
    { type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId, text: '002' }, { type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series', values: [10, 20, 30, 40] },
    { type: 'addSlide', slideId: 'added', name: '新增页面', elements: [makeElement({ id: 'new_shape', type: 'rect' })] }]);
  const diff = compareDecks(deck, changed); assert.equal(diff.changedSlides, 2); assert.equal(diff.changedObjects, 3); assert.equal(diff.addedObjects, 1);
  assert.ok(diff.slides[0].objects.find(c => c.id === 'text')!.fields.includes('text')); assert.ok(diff.slides[0].objects.find(c => c.id === 'table')!.fields.includes('table')); assert.ok(diff.slides[0].objects.find(c => c.id === 'chart')!.fields.includes('chart'));
  const removed = apply(changed, [{ type: 'deleteSlide', slideId: 'slide' }]), deletion = compareDecks(changed, removed); assert.equal(deletion.slides[0].status, 'removed'); assert.equal(deletion.removedObjects, 3);
});
test('图片原图/裁剪、组合、保护、文稿名称与页序可比较', () => {
  const base = fixture(), deck = apply(base, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'picture', type: 'image', assetId: 'image1' }) }, { type: 'addSlide', slideId: 'second', name: '第二页' }]);
  const changed = apply(deck, [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { assetId: 'image2', fit: 'cover', crop: { x: .2, y: .1, width: .5, height: .5 } } },
    { type: 'setObjectState', slideId: 'slide', objectId: 'table', state: { hidden: true } }, { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['text', 'table'] }, { type: 'reorderSlides', slideIds: ['second', 'slide'] }, { type: 'renameDeck', title: '新稿名' }]);
  const diff = compareDecks(deck, changed); assert.deepEqual(diff.fields, ['title']); assert.equal(diff.slides.find(s => s.id === 'second')!.status, 'moved');
  const page = diff.slides.find(s => s.id === 'slide')!; assert.ok(page.fields.includes('groups')); assert.ok(page.objects.find(o => o.id === 'picture')!.fields.includes('image')); assert.ok(page.objects.find(o => o.id === 'table')!.fields.includes('state'));
});
test('恢复副本保存可编辑数据、组合/连接/版式、资源与装饰，重置完整版本计数且不改来源', () => {
  const deck = fixture(), changed = apply(deck, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series', values: [1, 4, 9, 16] }, { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['text', 'table'] },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'picture', type: 'image', assetId: 'asset', image: { fit: 'contain', crop: { x: .2, y: .1, width: .5, height: .7 } } }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'picture', anchor: 'right' }, end: { objectId: 'chart', anchor: 'left' }, endArrow: true } }) },
    { type: 'setFooter', footer: { ...defaultFooter, text: '保留页脚', showSlideNumber: true } }, { type: 'setLogo', logo: { assetId: 'asset', box: defaultLogoBox, opacity: .7, showOnFirstSlide: true } }, { type: 'setTheme', theme: themes[2] },
    { type: 'applyLayout', slideId: 'slide', layout: { type: 'data', slots: { title: 'snapshot_title', body: 'snapshot_body', data: 'chart' } } },
    { type: 'setRichText', slideId: 'slide', objectId: 'snapshot_body', paragraphs: [{ runs: [{ text: '局部红色', style: { color: '#FF0000' } }] }] }]);
  changed.deletedIds.retired = 30; const original = structuredClone(changed), copy = forkDeck(changed, 'copy_deck', '恢复副本');
  assert.deepEqual(changed, original); assert.equal(copy.revision, 1); assert.equal(copy.id, 'copy_deck'); assert.deepEqual(copy.deletedIds, {}); assert.equal(copy.slides[0].groups![0].version, 1);
  assert.ok(copy.slides[0].elements.every(e => e.version === 1 && Object.values(e.fieldVersions).every(v => v === 1))); assert.ok(copy.slides[0].elements.find(e => e.table)!.table!.rows.flatMap(r => r.cells).every(c => c.version === 1 && c.fieldVersions!.text === 1)); assert.equal(copy.slides[0].elements.find(e => e.chart)!.chart!.series[0].version, 1);
  const content = compareDecks(changed, { ...copy, title: changed.title }); assert.equal(content.changedSlides, 0); assert.equal(content.fields.length, 0);
  const edited = apply(copy, [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: 'series', values: [2, 3, 4, 5] }]); assert.deepEqual(edited.slides[0].elements.find(e => e.chart)!.chart!.series[0].values, [2, 3, 4, 5]); assert.deepEqual(changed.slides[0].elements.find(e => e.chart)!.chart!.series[0].values, [1, 4, 9, 16]);
});
