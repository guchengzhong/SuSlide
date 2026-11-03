import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, compareDecks, createChart, createTable, defaultFooter, dependenciesFor, dependencyValue, fieldVersion, makeElement, newDeck, parseDeck, planSelection, resolveGeometry, themes, type Deck, type Operation } from './index.ts';

const apply = (deck: Deck, ops: Operation[], restore = false) => applyBatch(deck,
  { idempotencyKey: 'kernel', readSet: dependenciesFor(deck, ops), ops }, { restore });

test('合法 ID 与 JavaScript 原型属性同名时仍可创建、删除、撤销并拒绝旧版本', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    const base = apply(newDeck('deck', 'ID 回归', 'slide'), [{ type: 'addElement', slideId: 'slide', element: makeElement({ id, type: 'text', text: '原文' }) }]).deck;
    const ops: Operation[] = [{ type: 'setText', slideId: 'slide', objectId: id, text: '过期文字' }];
    const stale = { idempotencyKey: 'stale', readSet: dependenciesFor(base, ops), ops };
    const removed = apply(base, [{ type: 'deleteElement', slideId: 'slide', objectId: id }]);
    const persisted = JSON.parse(JSON.stringify(removed.deck)) as Deck;
    assert.equal(Object.hasOwn(persisted.deletedIds, id), true);
    assert.equal(typeof persisted.deletedIds[id], 'number');
    const restored = applyBatch(persisted, { idempotencyKey: 'restore', readSet: removed.undoReadSet, ops: removed.inverse }, { restore: true }).deck;
    assert.equal(restored.slides[0].elements[0].text, '原文');
    assert.throws(() => applyBatch(restored, stale), /内容已被修改/);
    assert.throws(() => apply(persisted, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id, type: 'text' }) }]), /不可重复使用/);
  }
});

test('连接线端点及附着对象移动更新可见几何版本，旧几何读取失效且撤销可还原', () => {
  const base = apply(newDeck('deck', '连接线依赖', 'slide'), [
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'box', type: 'rect' }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'box', anchor: 'right' }, end: { x: 900, y: 300 }, endArrow: true } }) },
  ]).deck;
  const before = resolveGeometry(base.slides[0], base.slides[0].elements[1]);
  assert.deepEqual(dependencyValue(base, { targetId: 'line', field: 'geometry' }), before);
  const moved = apply(base, [{ type: 'setGeometry', slideId: 'slide', objectId: 'box', geometry: { y: 300 } }]);
  assert.ok(fieldVersion(moved.deck, 'line', 'geometry') > fieldVersion(base, 'line', 'geometry'));
  assert.ok(fieldVersion(moved.deck, 'line', 'all') > fieldVersion(base, 'line', 'all'));
  assert.throws(() => applyBatch(moved.deck, { idempotencyKey: 'stale',
    readSet: [{ targetId: 'line', field: 'geometry', version: fieldVersion(base, 'line', 'geometry') }, { targetId: 'deck', field: 'title', version: 1 }],
    ops: [{ type: 'renameDeck', title: '基于旧线条排版' }] }), /内容已被修改/);
  const restored = applyBatch(moved.deck, { idempotencyKey: 'undo', readSet: moved.undoReadSet, ops: moved.inverse }, { restore: true }).deck;
  assert.deepEqual(resolveGeometry(restored.slides[0], restored.slides[0].elements[1]), before);
  assert.ok(fieldVersion(restored, 'line', 'geometry') > fieldVersion(moved.deck, 'line', 'geometry'));
  const changed = apply(restored, [{ type: 'setConnector', slideId: 'slide', objectId: 'line', connector: { ...restored.slides[0].elements[1].connector!, end: { x: 1100, y: 500 } } }]).deck;
  assert.ok(fieldVersion(changed, 'line', 'geometry') > fieldVersion(restored, 'line', 'geometry'));
});

test('固定种子的混合编辑序列经保存、撤销、重做后内容一致，失败批次始终原子', () => {
  let id = 0, seed = 20261029;
  const random = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  let deck = apply(newDeck('deck', '混合事务', 'slide'), [
    ...['a', 'b'].map((id, i): Operation => ({ type: 'addElement', slideId: 'slide', element: makeElement({ id, type: i ? 'text' : 'rect', text: i ? '原文' : '', geometry: { x: 100 + i * 240, y: 100, width: 200, height: 100, rotation: 0 } }) })),
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'line', type: 'line', connector: { start: { objectId: 'a', anchor: 'bottom' }, end: { x: 900, y: 600 }, endArrow: true } }) },
    { type: 'addElement', slideId: 'slide', element: createTable('table', 2, 2, () => `part_${++id}`) },
    { type: 'addElement', slideId: 'slide', element: createChart('chart', 'bar', () => `part_${++id}`) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'picture', type: 'image', assetId: 'asset' }) },
    { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合', objectIds: ['a', 'b'] },
  ]).deck;
  for (let step = 0; step < 96; step++) {
    const before = structuredClone(deck), table = deck.slides[0].elements.find(e => e.table)!.table!, chart = deck.slides[0].elements.find(e => e.chart)!.chart!;
    const kind = step % 12;
    const ops: Operation[] = kind === 0 ? planSelection(deck, 'slide', ['group'], { type: 'move', dx: random(41) - 20, dy: random(41) - 20 }).ops
      : kind === 1 ? [{ type: 'setStyle', slideId: 'slide', objectId: 'a', style: { fill: ['#123456', '#ABCDEF', '#334455'][random(3)], fillOpacity: random(11) / 10 } }]
      : kind === 2 ? [{ type: 'setRichText', slideId: 'slide', objectId: 'b', paragraphs: [{ runs: [{ text: `中英文 ${step} ` }, { text: 'editable', style: { bold: Boolean(random(2)), color: '#334455' } }] }] }]
      : kind === 3 ? [{ type: 'setNotes', slideId: 'slide', notes: `备注 ${step}\n第二行` }]
      : kind === 4 ? [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: table.rows[random(2)].cells[random(2)].id, text: `单元格 ${step}`, style: { bold: Boolean(random(2)) } }]
      : kind === 5 ? [{ type: 'setChartSeries', slideId: 'slide', objectId: 'chart', seriesId: chart.series[0].id, values: chart.categories.map(() => random(100) - 20) }]
      : kind === 6 ? planSelection(deck, 'slide', ['group'], { type: 'rotate', angle: 15 }).ops
      : kind === 7 ? [{ type: 'setImage', slideId: 'slide', objectId: 'picture', image: { crop: { x: random(3) / 10, y: random(3) / 10, width: .6, height: .6 }, fit: 'cover' } }]
      : kind === 8 ? [{ type: 'setTheme', theme: themes[random(themes.length)] }]
      : kind === 9 ? planSelection(deck, 'slide', ['group'], { type: 'delete' }).ops
      : kind === 10 ? [{ type: 'setFooter', footer: { ...defaultFooter, text: `页脚 ${step}`, showSlideNumber: true } }]
      : planSelection(deck, 'slide', ['group'], { type: 'layer', direction: random(2) ? 'front' : 'back' }).ops;
    if (!ops.length) continue;
    const result = apply(deck, ops), persisted = parseDeck(JSON.parse(JSON.stringify(result.deck)));
    assert.deepEqual(deck, before, `来源未改变 ${step}`);
    const undo = applyBatch(persisted, { idempotencyKey: 'undo', ops: result.inverse, readSet: result.undoReadSet }, { restore: true });
    const diff = compareDecks(before, undo.deck);
    assert.equal(diff.changedSlides, 0, `撤销内容 ${step}: ${JSON.stringify(diff)}`); assert.deepEqual(diff.fields, [], `撤销设置 ${step}`);
    const redo = applyBatch(parseDeck(JSON.parse(JSON.stringify(undo.deck))), { idempotencyKey: 'redo', ops: undo.inverse, readSet: undo.undoReadSet }, { restore: true });
    const rediff = compareDecks(persisted, redo.deck);
    assert.equal(rediff.changedSlides, 0, `重做内容 ${step}`); assert.deepEqual(rediff.fields, [], `重做设置 ${step}`);
    const invalid: Operation[] = [{ type: 'renameDeck', title: '不能部分生效' }, { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'table', type: 'rect' }) }];
    assert.throws(() => apply(redo.deck, invalid)); assert.equal(redo.deck.title, persisted.title);
    deck = kind === 9 ? undo.deck : redo.deck;
  }
});

test('版本计数不能越过安全整数范围，派生表格几何的计数也受保护', () => {
  let id = 0;
  const deck = apply(newDeck('deck', '计数边界', 'slide'), [{ type: 'addElement', slideId: 'slide', element: createTable('table', 2, 2, () => `part_${++id}`) }]).deck;
  deck.slides[0].elements[0].fieldVersions.geometry = Number.MAX_SAFE_INTEGER;
  const source = structuredClone(deck), cellId = deck.slides[0].elements[0].table!.rows[1].cells[0].id;
  assert.throws(() => apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId, text: '一\n二\n三\n四' }]), /版本计数超出范围/);
  assert.deepEqual(deck, source);
  deck.revision = Number.MAX_SAFE_INTEGER;
  assert.throws(() => apply(deck, [{ type: 'renameDeck', title: '不可提交' }]), /文稿结构或版本无效/);
  assert.equal(deck.title, '计数边界');
});
