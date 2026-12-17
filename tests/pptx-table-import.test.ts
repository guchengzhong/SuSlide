import { apiBase as base } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { applyBatch, createTable, dependenciesFor, newDeck, type Deck, type Operation, type TableCellStyle } from '@suslide/document';
import { exportPptx } from '@suslide/pptx';
import { importPptx } from '../packages/pptx/src/import.ts';
import { ns, readXml } from '../packages/pptx/src/archive.ts';
import { pool } from '../apps/api/src/store.ts';

const origin = 'http://localhost:5173';
const users: { id: string; workspaceId: string; cookie: string }[] = [], sources: string[] = [];
type User = typeof users[number];
let owner: User, viewer: User, bytes: Buffer;
const uid = () => randomUUID().replaceAll('-', '');
const values = [['项目', '数量', '备注'], ['A & <B>', '001\n002', '原生'], ['C', '003', '可编辑']];
const cellStyle: TableCellStyle = {
  fontFamily: 'Arial', fontSizePt: 16, bold: true, italic: true, underline: true,
  align: 'right', valign: 'bottom', color: '#224466', fill: '#ddeeff', fillOpacity: .5,
  padding: { top: 2, right: 12, bottom: 4, left: 16 },
  borders: { top: { color: '#ff0000', width: 2 }, right: { color: '#000000', width: 0 },
    bottom: { color: '#008800', width: 3 }, left: { color: '#0000ff', width: 1 } },
};
async function request(user: User | null, path: string, body?: unknown, status = 200) {
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, ...(user ? { Cookie: user.cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); assert.equal(response.status, status, `${path}: ${result.message ?? response.status}`);
  return { result, response };
}
async function account() {
  const { result, response } = await request(null, '/api/auth/register', { username: 'table_' + uid().slice(0, 16), name: '表格导入验收', password: 'Test-' + uid() });
  const user = { id: result.user.id, workspaceId: result.user.defaultWorkspaceId, cookie: response.headers.get('set-cookie')!.split(';')[0] };
  users.push(user); return user;
}
const payload = () => ({ name: 'Native table fixture.pptx', workspaceId: owner.workspaceId, idempotencyKey: uid(), data: bytes.toString('base64') });
async function imported() {
  const { result } = await request(owner, '/api/imports/pptx', payload()); sources.push(result.deck.pptxSource.id);
  return result as { deck: Deck; warnings: string[]; placeholderObjects: number };
}
const table = (deck: Deck) => {
  const result = deck.slides[0].elements.find(e => e.type === 'table'); assert.ok(result?.table); return result;
};
const cell = (deck: Deck, row = 1, column = 1) => table(deck).table!.rows[row].cells[column];
const batch = (deck: Deck, ops: Operation[]) => ({ idempotencyKey: uid(), ops, readSet: dependenciesFor(deck, ops) });
const editCell = (deck: Deck, row: number, column: number, update: { text?: string; style?: TableCellStyle }): Operation => ({
  type: 'setTableCell', slideId: deck.slides[0].id, objectId: table(deck).id, cellId: cell(deck, row, column).id, ...update,
});
async function download(deckId: string) {
  const response = await fetch(`${base}/api/decks/${deckId}/export.pptx`, { headers: { Cookie: owner.cookie } });
  assert.equal(response.status, 200); return Buffer.from(await response.arrayBuffer());
}

before(async () => {
  owner = await account(); viewer = await account();
  const invite = (await request(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role: 'viewer' })).result;
  await request(viewer, '/api/invites/accept', { token: invite.token });
  let id = 0; const element = createTable('table', 3, 3, () => `part_${++id}`, values);
  element.geometry = { x: 120, y: 140, width: 520, height: 270, rotation: 0 };
  element.table!.rows[1].cells[1].style = structuredClone(cellStyle);
  const baseDeck = newDeck('fixture', 'Native table source', 'slide');
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }];
  bytes = await exportPptx(applyBatch(baseDeck, batch(baseDeck, ops)).deck, new Map());
});
after(async () => {
  try {
    const workspaces = users.map(u => u.workspaceId);
    const ids = (await pool.query('SELECT id FROM decks WHERE workspace_id=ANY($1::text[])', [workspaces])).rows.map(r => r.id);
    for (const name of ['events', 'proposals', 'operations']) await pool.query(`DELETE FROM ${name} WHERE deck_id=ANY($1::text[])`, [ids]);
    await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM assets WHERE workspace_id=ANY($1::text[])', [workspaces]);
    await pool.query('DELETE FROM pptx_sources WHERE id=ANY($1::text[])', [sources]);
    await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])', [workspaces]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::text[])', [users.map(u => u.id)]);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pptx_sources WHERE id=ANY($1::text[])', [sources])).rows[0].n, 0);
  } finally { await pool.end(); }
});

test('PPTX 表格导入真实原生单元格，文字及四边样式经 API 和数据库持久化', async () => {
  const { deck, warnings, placeholderObjects } = await imported();
  assert.equal(deck.revision, 1); assert.deepEqual(warnings, []); assert.equal(placeholderObjects, 0);
  assert.equal(deck.slides[0].elements.length, 1); assert.equal(table(deck).officeFallback, undefined); assert.equal(table(deck).assetId, undefined);
  const reloaded = (await request(owner, `/api/decks/${deck.id}`)).result as Deck;
  const stored = (await pool.query('SELECT state FROM decks WHERE id=$1', [deck.id])).rows[0].state as Deck;
  for (const current of [deck, reloaded, stored]) {
    assert.deepEqual(table(current).table!.rows.map(r => r.cells.map(c => c.text)), values);
    for (const key of Object.keys(cellStyle) as (keyof TableCellStyle)[]) assert.deepEqual(cell(current).style![key], cellStyle[key], key);
    assert.deepEqual(cell(current).fieldVersions, { text: 1, style: 1 });
  }
  assert.equal((await download(deck.id)).equals(bytes), true);
});

test('导入表格单元格 text/style 独立并发，同格过期文字提交返回冲突且不覆盖最新值', async () => {
  const { deck } = await imported(), path = `/api/decks/${deck.id}/operations`;
  const pending = batch(deck, [editCell(deck, 1, 1, { text: '004\n005' })]);
  assert.deepEqual(pending.readSet, [{ targetId: cell(deck).id, field: 'text', version: 1 }]);
  await request(owner, path, batch(deck, [editCell(deck, 2, 1, { text: '006' }), editCell(deck, 1, 1, { style: { ...cell(deck).style, fill: '#ffeecc' } })]));
  const accepted = (await request(owner, path, pending)).result.deck as Deck;
  assert.equal(cell(accepted).text, '004\n005'); assert.equal(cell(accepted, 2, 1).text, '006'); assert.equal(cell(accepted).style!.fill, '#ffeecc');
  assert.deepEqual(cell(accepted).fieldVersions, { text: 2, style: 2 });
  assert.equal(table(accepted).fieldVersions.table, table(deck).fieldVersions.table);
  const rejected = (await request(owner, path, { ...pending, idempotencyKey: uid() }, 409)).result;
  assert.equal(rejected.code, 'VERSION_CONFLICT');
  const current = (await request(owner, `/api/decks/${deck.id}`)).result as Deck;
  assert.equal(current.revision, accepted.revision); assert.equal(cell(current).text, '004\n005');
});

test('表格文字和边距编辑后导出仍为 a:tbl，重新导入保留修改；API 撤销恢复原文件字节', async () => {
  const { deck } = await imported();
  const changedStyle = { ...cell(deck).style, padding: { top: 3, right: 13, bottom: 5, left: 17 } };
  const edited = (await request(owner, `/api/decks/${deck.id}/operations`, batch(deck, [editCell(deck, 1, 1, { text: '007\n008', style: changedStyle })]))).result;
  const output = await download(deck.id), zip = await JSZip.loadAsync(output), xml = await readXml(zip, 'ppt/slides/slide1.xml');
  assert.equal(xml.getElementsByTagNameNS(ns.a, 'tbl').length, 1);
  assert.equal(xml.getElementsByTagNameNS(ns.p, 'pic').length, 0);
  const reopened = await importPptx(output, { deckId: 'reopened', title: 'Table reopen', sourceId: 'reopened_source',
    render: async () => { assert.fail('原生表格不应依赖图片渲染'); } });
  assert.deepEqual(reopened.source.warnings, []); assert.equal(reopened.assets.length, 0);
  assert.equal(cell(reopened.deck).text, '007\n008'); assert.deepEqual(cell(reopened.deck).style, changedStyle);
  const undone = (await request(owner, `/api/decks/${deck.id}/undo/${edited.operation.id}`, { idempotencyKey: uid() })).result.deck as Deck;
  assert.equal(cell(undone).text, cell(deck).text); assert.deepEqual(cell(undone).style, cell(deck).style);
  assert.equal((await download(deck.id)).equals(bytes), true);
});

test('工作空间 viewer 能读取导入表格，但不能改单元格或创建导入', async () => {
  const { deck } = await imported();
  const visible = (await request(viewer, `/api/decks/${deck.id}`)).result as Deck;
  assert.equal(cell(visible).text, '001\n002');
  await request(viewer, `/api/decks/${deck.id}/operations`, batch(visible, [editCell(visible, 1, 1, { text: '禁止写入' })]), 403);
  await request(viewer, '/api/imports/pptx', payload(), 403);
  const current = (await request(owner, `/api/decks/${deck.id}`)).result as Deck;
  assert.equal(current.revision, deck.revision); assert.equal(cell(current).text, '001\n002');
  assert.equal((await download(deck.id)).equals(bytes), true);
});
