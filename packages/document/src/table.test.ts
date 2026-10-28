import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, copyTable, createTable, dependenciesFor, geometryOperation, layoutWarnings, makeElement, newDeck, parseTableTsv, resolveEndpoint, resolvedSlide, tableEditOperations, tableGeometry, tableGrid, tableLayout, tableMetricOperations, tableSchema, themes, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) { return applyBatch(deck, { idempotencyKey: 'table_test', readSet: dependenciesFor(deck, ops), ops }, { restore }); }
function fixture() { let id = 0; const deck = newDeck('table_deck', '表格', 'slide'); return apply(deck, [{ type: 'addElement', slideId: 'slide', element: createTable('table', 3, 2, () => `part_${++id}`, [['项目', '数量'], ['A', '001'], ['B', '20']]) }]).deck; }
const element = (deck: Deck) => deck.slides[0].elements[0];
const cell = (deck: Deck, row = 1, column = 0) => element(deck).table!.rows[row].cells[column];
test('不同格子及同一格的文字/样式独立并发；同一文字旧版本被拒绝', () => {
  const deck = fixture(), a = cell(deck), b = cell(deck, 1, 1), ops: Operation[] = [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: a.id, text: '新 A' }];
  const old = { idempotencyKey: 'parallel', readSet: dependenciesFor(deck, ops), ops };
  const updated = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: b.id, text: '002' }, { type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: a.id, style: { bold: true, fill: '#FF0000' } }]).deck;
  const result = applyBatch(updated, old).deck; assert.equal(cell(result).text, '新 A'); assert.equal(cell(result, 1, 1).text, '002'); assert.equal(cell(result).style!.fill, '#FF0000');
  assert.throws(() => applyBatch(result, old), /内容已被修改/); assert.equal(element(result).fieldVersions.table, 1);
});
test('插入行不让稳定单元格写入错位，删除/恢复后旧读取不能复用', () => {
  const deck = fixture(), a = cell(deck), ops: Operation[] = [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: a.id, text: '稳定 A' }], old = { idempotencyKey: 'stable_cell', readSet: dependenciesFor(deck, ops), ops };
  const added = apply(deck, [{ type: 'insertTableRow', slideId: 'slide', objectId: 'table', index: 1, row: { id: 'new_row', height: 60, cells: [{ id: 'new_a', text: '' }, { id: 'new_b', text: '' }] } }]);
  const result = applyBatch(added.deck, old).deck; assert.equal(cell(result, 2).id, a.id); assert.equal(cell(result, 2).text, '稳定 A');
  const deleted = apply(deck, [{ type: 'deleteTableRow', slideId: 'slide', objectId: 'table', rowId: element(deck).table!.rows[1].id }]);
  assert.throws(() => applyBatch(deleted.deck, old));
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'restore_row', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.equal(cell(restored).id, a.id); assert.equal(cell(restored).text, a.text); assert.throws(() => applyBatch(restored, old), /内容已被修改/);
});
test('新增行的撤销保护后来填写的内容；结构撤销保留其他格子的文字修改', () => {
  const deck = fixture(), added = apply(deck, [{ type: 'insertTableColumn', slideId: 'slide', objectId: 'table', index: 1, column: { id: 'extra_column', width: 480 }, cells: [{ id: 'extra0', text: '' }, { id: 'extra1', text: '' }, { id: 'extra2', text: '' }] }]);
  const edited = apply(added.deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '后续 A' }]).deck;
  const undone = applyBatch(edited, { idempotencyKey: 'undo_column', readSet: added.undoReadSet, ops: added.inverse }, { restore: true }).deck; assert.equal(cell(undone).text, '后续 A'); assert.equal(element(undone).table!.columns.length, 2);
  const filled = apply(added.deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: 'extra1', text: '不可删除的新内容' }]).deck;
  assert.throws(() => applyBatch(filled, { idempotencyKey: 'bad_undo_column', readSet: added.undoReadSet, ops: added.inverse }, { restore: true }), /内容已被修改/);
});
test('像素列宽调整与整表几何原子变化并可撤销，样式与文本按格子绘制且提示溢出', () => {
  const deck = fixture(), metrics = apply(deck, tableMetricOperations('slide', element(deck), 'column', 0, 360));
  assert.equal(element(metrics.deck).geometry.width, 840); assert.deepEqual(tableGrid(element(metrics.deck)).columnWidths, [360, 480]);
  const restored = applyBatch(metrics.deck, { idempotencyKey: 'undo_metrics', readSet: metrics.undoReadSet, ops: metrics.inverse }, { restore: true }).deck; assert.equal(element(restored).geometry.width, 960);
  const changed = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '宽', style: { color: '#FF0000', fill: '#FFFF00', fontSizePt: 30, bold: true } }, ...tableMetricOperations('slide', element(deck), 'column', 0, 20)]).deck;
  const layout = tableLayout(element(changed)); assert.equal(layout[0].style.fill, '#536FE7'); assert.equal(layout[0].style.color, '#FFFFFF'); assert.equal(layout[2].style.fill, '#FFFF00'); assert.equal(layout[2].style.color, '#FF0000'); assert.ok(layoutWarnings(changed).some(w => w.cellId === cell(deck).id));
});
test('多行文字自动增高，解析幂等；拖动保留最小高度，缩放和连接点使用实际高度', () => {
  const deck = fixture(), changed = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '第一行\n第二行\n第三行' }]).deck;
  const raw = element(changed), source = changed.slides[0], visible = resolvedSlide(source), g = tableGeometry(raw);
  assert.ok(g.height > raw.geometry.height); assert.deepEqual(resolvedSlide(visible), visible);
  assert.equal(resolveEndpoint(source, { objectId: raw.id, anchor: 'bottom' }).y, g.y + g.height);
  const moved = apply(changed, [geometryOperation(source, visible.elements[0], { ...g, x: g.x + 30, y: g.y + 20 })]);
  assert.equal(element(moved.deck).geometry.height, raw.geometry.height); assert.equal(tableGeometry(element(moved.deck)).height, g.height);
  const resized = apply(changed, [geometryOperation(source, raw, { height: g.height + 100 })]).deck;
  assert.ok(Math.abs(tableGeometry(element(resized)).height - g.height - 100) < .001);
  const clamped = apply(changed, [geometryOperation(source, raw, { height: 4 })]).deck;
  assert.ok(tableGeometry(element(clamped)).height >= g.height - 120);
  assert.equal(tableLayout(element(clamped)).some(c => c.text.overflow), false);
  const restored = applyBatch(moved.deck, { idempotencyKey: 'undo_move', readSet: moved.undoReadSet, ops: moved.inverse }, { restore: true }).deck;
  assert.deepEqual(element(restored).geometry, raw.geometry);
  assert.throws(() => apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '超长内容'.repeat(100), style: { fontSizePt: 30 } }]), /表格内容过高/);
});
test('文字增高更新可见几何版本，旧排版/连接提案被拒绝，不增高的另一格文字仍能并发', () => {
  const deck = fixture(), move: Operation[] = [{ type: 'setGeometry', slideId: 'slide', objectId: 'table', geometry: { y: 80 } }], link: Operation[] = [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'glued', type: 'line', connector: { start: { objectId: 'table', anchor: 'bottom' }, end: { x: 1000, y: 600 }, endArrow: true } }) }];
  const beforeMove = { idempotencyKey: 'stale_table_move', readSet: dependenciesFor(deck, move), ops: move }, beforeLink = { idempotencyKey: 'stale_table_link', readSet: dependenciesFor(deck, link), ops: link };
  const short = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '短文字' }]).deck;
  assert.equal(element(short).fieldVersions.geometry, element(deck).fieldVersions.geometry); applyBatch(short, beforeMove);
  const tall = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '一\n二\n三' }]).deck;
  assert.ok(element(tall).fieldVersions.geometry > element(deck).fieldVersions.geometry);
  assert.throws(() => applyBatch(tall, beforeMove), /内容已被修改/); assert.throws(() => applyBatch(tall, beforeLink), /内容已被修改/);
});
test('主题作用于默认表格颜色字体，显式单元格覆盖与锁定表格保留；撤销不改后来的单元格文字', () => {
  const deck = fixture(), custom = apply(deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, style: { color: '#FF0000', fill: '#FFFF00', fontFamily: 'Arial' } }, { type: 'setTableOptions', slideId: 'slide', objectId: 'table', options: { borderColor: '#112233' } }]).deck;
  const themed = apply(custom, [{ type: 'setTheme', theme: themes[2] }]), t = element(themed.deck), layout = tableLayout(t);
  assert.equal(layout[0].style.fill, themes[2].colors.accent); assert.equal(layout[0].style.fontFamily, themes[2].fonts.body); assert.equal(layout[2].style.fill, '#FFFF00'); assert.equal(layout[2].style.color, '#FF0000'); assert.equal(layout[2].style.fontFamily, 'Arial'); assert.equal(t.table!.options.borderColor, '#112233');
  const edited = apply(themed.deck, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '主题后的新文字' }]).deck;
  const undone = applyBatch(edited, { idempotencyKey: 'undo_table_theme', readSet: themed.undoReadSet, ops: themed.inverse }, { restore: true }).deck;
  assert.equal(cell(undone).text, '主题后的新文字'); assert.equal(element(undone).table!.options.headerFill, '#536FE7');
  const locked = apply(custom, [{ type: 'setObjectState', slideId: 'slide', objectId: 'table', state: { locked: true } }]).deck;
  assert.deepEqual(element(apply(locked, [{ type: 'setTheme', theme: themes[3] }]).deck), element(locked));
});
test('编辑器结构差异保留存续 ID，可完整替换所有行列并一次撤销', () => {
  const deck = fixture(); let counter = 0;
  const draft = createTable('table', 2, 3, () => `fresh_${++counter}`, [['新一', '新二', '新三'], ['1', '2', '3']]);
  const result = apply(deck, tableEditOperations('slide', element(deck), draft, () => `temporary_${++counter}`));
  assert.deepEqual(element(result.deck).table!.rows.map(r => r.cells.map(c => c.text)), [['新一', '新二', '新三'], ['1', '2', '3']]);
  const restored = applyBatch(result.deck, { idempotencyKey: 'undo_editor', readSet: result.undoReadSet, ops: result.inverse }, { restore: true }).deck;
  assert.deepEqual(element(restored).table!.rows.map(r => r.cells.map(c => c.text)), element(deck).table!.rows.map(r => r.cells.map(c => c.text)));
});
test('表格复制重建所有子 ID，锁定、重复 ID、极小表格和最后一行列删除受保护', () => {
  const deck = fixture(); let id = 0; const copied = makeElement({ ...element(deck), id: 'copy', table: copyTable(element(deck).table!, () => `copied_${++id}`) });
  const result = apply(deck, [{ type: 'addElement', slideId: 'slide', element: copied }]).deck; assert.notEqual(result.slides[0].elements[1].table!.rows[0].cells[0].id, cell(deck, 0).id);
  assert.throws(() => apply(deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: cell(deck).id, type: 'rect' }) }]));
  assert.throws(() => apply(deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'table', geometry: { width: 8, rotation: 30 } }]));
  const locked = apply(deck, [{ type: 'setObjectState', slideId: 'slide', objectId: 'table', state: { locked: true } }]).deck; assert.throws(() => apply(locked, [{ type: 'setTableCell', slideId: 'slide', objectId: 'table', cellId: cell(deck).id, text: '不能写' }]), /已锁定/);
  const one = createTable('one', 1, 1, () => `one_${++id}`), small = apply(newDeck('one_deck', '单格', 'slide'), [{ type: 'addElement', slideId: 'slide', element: one }]).deck;
  assert.throws(() => apply(small, [{ type: 'deleteTableRow', slideId: 'slide', objectId: 'one', rowId: one.table!.rows[0].id }]), /至少保留一行/); assert.throws(() => apply(small, [{ type: 'deleteTableColumn', slideId: 'slide', objectId: 'one', columnId: one.table!.columns[0].id }]), /至少保留一列/);
});
test('最大表格的整格覆盖与结构替换均一次撤销，批次最终仍执行行列上限', () => {
  let id = 0; const fresh = () => `maximum_${++id}`, base = newDeck('maximum_deck', '最大表格', 'slide'), t = createTable('maximum', 50, 20, fresh);
  t.style.fontSizePt = 6; t.table!.options.padding = 0;
  const deck = apply(base, [{ type: 'addElement', slideId: 'slide', element: t }]).deck;
  const updates = t.table!.rows.flatMap(r => r.cells).map(c => ({ cellId: c.id, text: '新值', style: { bold: true } }));
  const changed = apply(deck, [{ type: 'setTableCells', slideId: 'slide', objectId: t.id, cells: updates }]);
  const undone = applyBatch(changed.deck, { idempotencyKey: 'undo_thousand', readSet: changed.undoReadSet, ops: changed.inverse }, { restore: true }).deck;
  assert.equal(element(undone).table!.rows.flatMap(r => r.cells).every(c => c.text === '' && !Object.keys(c.style ?? {}).length), true);
  const replacement = createTable(t.id, 50, 20, fresh); replacement.style.fontSizePt = 6; replacement.table!.options.padding = 0;
  const replaced = apply(deck, tableEditOperations('slide', element(deck), replacement, fresh));
  assert.equal(element(replaced.deck).table!.rows.length, 50); assert.equal(element(replaced.deck).table!.columns.length, 20);
  const restored = applyBatch(replaced.deck, { idempotencyKey: 'undo_maximum_replace', readSet: replaced.undoReadSet, ops: replaced.inverse }, { restore: true }).deck;
  assert.deepEqual(element(restored).table!.rows.map(r => r.cells.map(c => c.id)), t.table!.rows.map(r => r.cells.map(c => c.id)));
  assert.throws(() => apply(deck, [{ type: 'insertTableRow', slideId: 'slide', objectId: t.id, index: 0, row: { id: fresh(), height: 12, cells: t.table!.columns.map(() => ({ id: fresh(), text: '' })) } }]));
});
test('Excel TSV 引号内换行/Tab、转义引号和前导零原样保留，超范围拒绝而非截断', () => {
  assert.deepEqual(parseTableTsv('项目\t数量\n"多\n行"\t001\n'), [['项目', '数量'], ['多\n行', '001']]);
  assert.deepEqual(parseTableTsv('"a\tb"\t"""引号"""'), [['a\tb', '"引号"']]);
  assert.throws(() => parseTableTsv(Array.from({ length: 51 }, () => 'x').join('\n'))); assert.throws(() => parseTableTsv('"未闭合'));
  const broken = structuredClone(element(fixture()).table!); broken.rows[0].cells.pop(); assert.equal(tableSchema.safeParse(broken).success, false);
});
