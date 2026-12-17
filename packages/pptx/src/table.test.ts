import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, makeElement, newDeck, resolvedSlide, tableGrid, themes, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';

test('表格导出为真实 a:tbl，行列/换行/样式/透明度与有效尺寸保留，组合、锁定和连接使用原生节点', async () => {
  let id = 0; const table = createTable('native_table', 3, 2, () => `part_${++id}`, [['项目', '数量'], ['A & <B>', '001\n002'], ['C', '20']]);
  table.style.opacity = .75; table.table!.rows[1].cells[1].style = { bold: true, italic: true, underline: true, fontFamily: 'Arial', fontSizePt: 20, color: '#C5532F', fill: '#FFF0CC', align: 'right', valign: 'bottom' };
  const box = makeElement({ id: 'box', type: 'rect' }), line = makeElement({ id: 'glued', type: 'line', connector: { start: { objectId: table.id, anchor: 'bottom' }, end: { x: 1100, y: 600 }, endArrow: true } });
  const base = newDeck('table_export', 'Native table', 'slide'), ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element: table }, { type: 'addElement', slideId: 'slide', element: box }, { type: 'groupElements', slideId: 'slide', groupId: 'table_group', name: '表格组', objectIds: [table.id, box.id] }, { type: 'addElement', slideId: 'slide', element: line }, { type: 'setObjectState', slideId: 'slide', objectId: table.id, state: { locked: true, hidden: true } }];
  const deck = applyBatch(base, { idempotencyKey: 'native_tables', readSet: dependenciesFor(base, ops), ops }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map())), xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  const frame = /<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/.exec(xml)![0], g = resolvedSlide(deck.slides[0]).elements[0].geometry, grid = tableGrid(deck.slides[0].elements[0]);
  assert.match(frame, /name="native_table" hidden="1"/); assert.match(frame, /<a:graphicFrameLocks\b[^>]*noMove="1" noResize="1"\/>/);
  assert.match(frame, new RegExp(`<a:ext cx="${Math.round(g.width * 9525)}" cy="${Math.round(g.height * 9525)}"/>`));
  assert.deepEqual([...frame.matchAll(/<a:gridCol w="(\d+)"\/>/g)].map(m => Number(m[1])), grid.columnWidths.map(v => Math.round(v * 9525)));
  assert.deepEqual([...frame.matchAll(/<a:tr h="(\d+)"/g)].map(m => Number(m[1])), grid.rowHeights.map(v => Math.round(v * 9525)));
  assert.equal([...frame.matchAll(/<a:tc>/g)].length, 6); assert.match(frame, /A &amp; &lt;B&gt;/); assert.match(frame, />001<\/a:t>/); assert.match(frame, />002<\/a:t>/);
  assert.match(frame, /<a:alpha val="75000"\/>/); assert.match(frame, /val="FFF0CC"/); assert.match(frame, /val="C5532F"/); assert.match(frame, /typeface="Arial"/); assert.match(frame, /anchor="b"/); assert.match(frame, /b="1"/); assert.match(frame, /i="1"/); assert.match(frame, /u="sng"/);
  assert.match(xml, /<p:grpSp>[\s\S]*?<p:graphicFrame>/); assert.match(xml, /<p:cxnSp>/);
  const nativeId = /<p:cNvPr id="(\d+)" name="native_table"/.exec(frame)![1]; assert.match(xml, new RegExp(`<a:stCxn id="${nativeId}" idx="2"/>`));
  assert.equal(zip.file(/^ppt\/media\//).length, 0);
});

test('原生表格使用主题颜色字体引用，单元格覆盖保持字面值；恢复的旧主题外观不被当前主题替换', async () => {
  let id = 0; const table = createTable('theme_table', 3, 2, () => `theme_part_${++id}`, [['主题', '数量'], ['覆盖', '001'], ['条纹', '002']]);
  table.table!.rows[1].cells[0].style = { fill: '#FFCC00', color: '#A80012', fontFamily: 'Arial' };
  const base = newDeck('table_theme', '主题表格', 'slide'), ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element: table }, { type: 'setTheme', theme: themes[2] }];
  const deck = applyBatch(base, { idempotencyKey: 'table_theme', readSet: dependenciesFor(base, ops), ops }).deck;
  const read = async (value: typeof deck) => (await JSZip.loadAsync(await exportPptx(value, new Map()))).file('ppt/slides/slide1.xml')!.async('string');
  const xml = await read(deck), cells = [...xml.matchAll(/<a:tc>[\s\S]*?<\/a:tc>/g)].map(m => m[0]);
  assert.match(cells[0], /<a:schemeClr val="accent1">/); assert.match(cells[0], /<a:schemeClr val="lt1">/); assert.match(cells[0], /typeface="\+mn-lt"/);
  assert.match(cells[2], /<a:srgbClr val="FFCC00"/); assert.match(cells[2], /<a:srgbClr val="A80012"/); assert.match(cells[2], /typeface="Arial"/); assert.match(cells[4], /<a:schemeClr val="accent2">/);
  const changed = applyBatch(deck, { idempotencyKey: 'metadata_only', readSet: dependenciesFor(deck, [{ type: 'setTheme', theme: { ...themes[3], fonts: { heading: 'Arial', body: 'Arial' } }, applyToContent: false }]), ops: [{ type: 'setTheme', theme: { ...themes[3], fonts: { heading: 'Arial', body: 'Arial' } }, applyToContent: false }] }, { restore: true }).deck;
  const literal = await read(changed); assert.doesNotMatch(literal, /<a:schemeClr|typeface="\+m/); assert.match(literal, /<a:srgbClr val="4D9577"/); assert.match(literal, /typeface="Noto Sans SC"/);
});
