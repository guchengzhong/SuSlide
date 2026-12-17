import { apiBase as base, eventsSocketUrl } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import WebSocket from 'ws';
import { createChart, createTable, dependenciesFor, makeElement, planSelection, type Batch, type Deck, type Operation } from '@suslide/document';
import { initializeStore, pool } from '../apps/api/src/store.ts';

const editor = process.env.SUSLIDE_EDITOR_TOKEN!;
const agent = process.env.SUSLIDE_AGENT_TOKEN!;
const created: string[] = [];
const createdAssets: string[] = [];
const mcp = new Client({ name: 'mappt-integration-test', version: '0.1.0' });
async function request(path: string, data?: unknown, expected = 200, token = editor) {
  const response = await fetch(`${base}${path}`, { method: data === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}
async function fixture(): Promise<Deck> {
  const deck = await request('/api/decks', { title: '自动化验证文稿' }) as Deck;
  created.push(deck.id);
  const slideId = deck.slides[0].id;
  const ops: Operation[] = [{ type: 'addElement', slideId,
    element: makeElement({ id: `title_${deck.id}`, type: 'text', text: '保留的原始标题' }) }];
  return (await request(`/api/decks/${deck.id}/operations`, batch(deck, ops))).deck;
}
function batch(deck: Deck, ops: Operation[], idempotencyKey = `test_${crypto.randomUUID()}`): Batch {
  return { idempotencyKey, readSet: dependenciesFor(deck, ops), ops };
}
async function tool(name: string, args: Record<string, unknown>) {
  const result = await mcp.callTool({ name, arguments: args });
  assert.ok(!result.isError, JSON.stringify(result));
  const content = result.content as { type: string; text?: string }[];
  return JSON.parse(content.find(c => c.type === 'text')!.text!);
}
before(async () => {
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${agent}` } } }));
});
after(async () => {
  await mcp.close();
  for (const table of ['events', 'proposals', 'operations']) await pool.query(`DELETE FROM ${table} WHERE deck_id=ANY($1::text[])`, [created]);
  await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])', [created]);
  await pool.query('DELETE FROM assets WHERE id=ANY($1::text[])', [createdAssets]);
  await pool.end();
});
test('目录与正式稿同步，旧目录行可读取并在升级后补齐', async () => {
  const deck = await fixture(), route = `/api/decks/${deck.id}`;
  async function check(expected: Deck) {
    const item = (await request('/api/decks')).decks.find((d: Deck) => d.id === deck.id);
    assert.deepEqual([item.title, item.revision, item.slide_count], [expected.title, expected.revision, expected.slides.length]);
  }
  const saved = await request(route + '/operations', batch(deck, [
    { type: 'renameDeck', title: '目录中的新标题' },
    { type: 'addSlide', slideId: 'extra_' + deck.id, name: '多一页' },
  ]));
  await check(saved.deck);
  const undone = await request(route + '/undo/' + saved.operation.id, { idempotencyKey: 'undo_catalog' });
  await check(undone.deck);
  await pool.query('UPDATE decks SET catalog=NULL WHERE id=$1', [deck.id]);
  await check(undone.deck);
  await initializeStore();
  assert.equal((await pool.query('SELECT catalog FROM decks WHERE id=$1', [deck.id])).rows[0].catalog.revision, undone.deck.revision);
});
test('活动历史保留操作详情并省略文稿快照，原事件接口仍可读取快照', async () => {
  const deck = await fixture();
  const path = `/api/decks/${deck.id}/events`;
  const { events } = await request(path);
  const activity = await request(path + '?view=activity');
  assert.equal(events.find((event: any) => event.kind === 'operation.committed').data.deck.revision, deck.revision);
  assert.deepEqual(activity.events, events.map((event: any) => {
    const { deck: snapshot, ...details } = event.data;
    return { ...event, data: details };
  }));
});
test('真实 MCP 客户端能发现读取、预览和提案工具，Agent 没有批准工具', async () => {
  const names = (await mcp.listTools()).tools.map(t => t.name);
  for (const name of ['presentation_inspect', 'object_get', 'selection_plan', 'slide_preview', 'proposal_create', 'proposal_status']) assert.ok(names.includes(name));
  assert.ok(!names.includes('proposal_apply'));
});
test('Agent 凭证无法通过人工接口直接改稿，未认证请求被拒绝', async () => {
  const deck = await fixture();
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'renameDeck', title: '越权' }]), 403, agent);
  await request(`/api/decks/${deck.id}`, undefined, 401, 'invalid');
});

test('共享选择命令经真实 MCP 规划、人工批准与撤销，保留并发正文并拒绝过期几何', async () => {
  let deck = await fixture(); const slideId = deck.slides[0].id, titleId = deck.slides[0].elements[0].id;
  const shapeId = 'shape_' + deck.id, lineId = 'line_' + deck.id, groupId = 'group_' + deck.id;
  deck = (await request(`/api/decks/${deck.id}/operations`, batch(deck, [
    { type: 'addElement', slideId, element: makeElement({ id: shapeId, type: 'rect', geometry: { x: 650, y: 200, width: 200, height: 100, rotation: 0 } }) },
    { type: 'addElement', slideId, element: makeElement({ id: lineId, type: 'line', connector: { start: { objectId: shapeId, anchor: 'bottom' }, end: { x: 1000, y: 600 }, endArrow: true } }) },
    { type: 'groupElements', slideId, groupId, name: '命令验证组', objectIds: [titleId, shapeId] },
  ]))).deck;
  const path = `/api/decks/${deck.id}`, command = { type: 'move' as const, dx: 30, dy: 20 };
  const planned = await tool('selection_plan', { deckId: deck.id, slideId, objectIds: [groupId], command });
  const local = planSelection(deck, slideId, [groupId], command);
  assert.deepEqual(planned.ops, local.ops); assert.deepEqual(planned.readSet, local.readSet);
  assert.deepEqual(await request(path), deck);
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '共享命令移动整组', ...planned, idempotencyKey: 'plan_' + deck.id });
  const concurrent = (await request(path + '/operations', batch(deck, [{ type: 'setText', slideId, objectId: titleId, text: '保留人工并发正文' }]))).deck;
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_' + deck.id });
  assert.equal(applied.deck.slides[0].elements.find((e: any) => e.id === titleId).text, '保留人工并发正文');
  assert.equal(applied.deck.slides[0].elements.find((e: any) => e.id === shapeId).geometry.x, 680);
  const undone = await request(path + `/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_' + deck.id });
  assert.deepEqual(undone.deck.slides[0].elements.map((e: any) => e.geometry), concurrent.slides[0].elements.map((e: any) => e.geometry));
  const stale = await tool('selection_plan', { deckId: deck.id, slideId, objectIds: [groupId], command });
  const pending = await tool('proposal_create', { ...stale, deckId: deck.id, title: '过期命令', idempotencyKey: 'stale_' + deck.id });
  const latest = (await request(path + '/operations', batch(undone.deck, [{ type: 'setGeometry', slideId, objectId: shapeId, geometry: { x: 700 } }]))).deck;
  const conflict = await request(`/api/proposals/${pending.proposalId}/apply`, { idempotencyKey: 'reject_stale_' + deck.id }, 409);
  assert.equal(conflict.proposal.status, 'conflict'); assert.deepEqual(await request(path), latest);
  const remove = await tool('selection_plan', { deckId: deck.id, slideId, objectIds: [groupId], command: { type: 'delete' } });
  assert.equal(remove.ops[0].type, 'setConnector');
  const deletion = await request(path + '/operations', { idempotencyKey: 'delete_' + deck.id, readSet: remove.readSet, ops: remove.ops });
  assert.equal(deletion.deck.slides[0].elements.length, 1);
  assert.ok(!('objectId' in deletion.deck.slides[0].elements[0].connector.start));
  const restored = await request(path + `/undo/${deletion.operation.id}`, { idempotencyKey: 'restore_' + deck.id });
  assert.equal(restored.deck.slides[0].groups[0].id, groupId);
  assert.equal(restored.deck.slides[0].elements.find((e: any) => e.id === titleId).text, '保留人工并发正文');
});

test('连接线派生几何参与连续撤销，未撤销的目标移动阻止删除历史，撤销后可继续回退', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, targetId = deck.slides[0].elements[0].id, lineId = 'history_line_' + deck.id, path = `/api/decks/${deck.id}`;
  const added = await request(path + '/operations', batch(deck, [{ type: 'addElement', slideId, element: makeElement({ id: lineId, type: 'line', connector: { start: { objectId: targetId, anchor: 'right' }, end: { x: 900, y: 600 }, endArrow: true } }) }]));
  const moved = await request(path + '/operations', batch(added.deck, [{ type: 'setGeometry', slideId, objectId: targetId, geometry: { y: 300 } }]));
  await request(path + '/undo/' + added.operation.id, { idempotencyKey: 'blocked_line_history' }, 409);
  const undoMove = await request(path + '/undo/' + moved.operation.id, { idempotencyKey: 'undo_target' });
  assert.ok(undoMove.deck.slides[0].elements[1].fieldVersions.geometry > added.deck.slides[0].elements[1].fieldVersions.geometry);
  const undoAdd = await request(path + '/undo/' + added.operation.id, { idempotencyKey: 'undo_line_history' });
  assert.equal(undoAdd.deck.slides[0].elements.length, 1);
  const redoAdd = await request(path + '/undo/' + undoAdd.operation.id, { idempotencyKey: 'redo_line_history' });
  assert.equal(redoAdd.deck.slides[0].elements[1].connector.start.objectId, targetId);
});

test('MCP 矢量提案经人工批准后保留原生路径、透明度、预览与撤销', async () => {
  const deck=await fixture(),slideId=deck.slides[0].id;
  const vector=makeElement({id:`vector_${deck.id}`,type:'path',name:'导入矢量图标',path:[{fill:true,stroke:true,commands:[{type:'M',x:0,y:0},{type:'C',x1:.2,y1:0,x2:.8,y2:1,x:1,y:1},{type:'L',x:0,y:1},{type:'Z'}]}]});
  vector.style.fillOpacity=.5;vector.style.strokeWidth=2;
  const ops:Operation[]=[{type:'addElement',slideId,element:vector}],readSet=dependenciesFor(deck,ops);
  const proposal=await tool('proposal_create',{deckId:deck.id,title:'原生矢量',idempotencyKey:'vector_proposal',readSet,ops});
  assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements.length,1);
  const applied=await request(`/api/proposals/${proposal.proposalId}/apply`,{idempotencyKey:'approve_vector'});
  assert.deepEqual(applied.deck.slides[0].elements[1].path,vector.path);
  const preview=await mcp.callTool({name:'slide_preview',arguments:{deckId:deck.id,slideId}});assert.ok(!preview.isError);
  const response=await fetch(`${base}/api/decks/${deck.id}/export.pptx`,{headers:{Authorization:`Bearer ${editor}`}}),zip=await JSZip.loadAsync(await response.arrayBuffer()),xml=await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xml,/<a:custGeom>/);assert.match(xml,/<a:cubicBezTo>/);assert.match(xml,/<a:alpha val="50000"/);
  const undone=await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`,{idempotencyKey:'undo_vector'});
  assert.equal(undone.deck.slides[0].elements.length,1);assert.equal(undone.deck.slides[0].elements[0].text,'保留的原始标题');
});
test('旧版本缺少摘要时按该版本快照统计并保持分页', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`;
  const previous = (await request(path + '/versions?limit=1')).versions[0];
  await pool.query("UPDATE deck_versions SET record=record-'title'-'slideCount'-'objectCount' WHERE id=$1 AND deck_id=$2", [previous.id, deck.id]);
  await request(path + '/operations', batch(deck, [{ type: 'renameDeck', title: '新版标题' }, { type: 'addSlide', slideId: 'more', name: '新增页' }]));
  const legacy = (await request(path + '/versions?limit=1&beforeRevision=' + (deck.revision + 1))).versions[0];
  assert.deepEqual(legacy, previous);
  const detail = await request(path + '/versions/' + legacy.id);
  assert.equal(detail.title, deck.title); assert.equal(detail.slideCount, deck.slides.length);
  assert.deepEqual(detail.deck, deck);
});

test('正式保存和撤销各记录不可变版本，重试/草稿/拒绝/失败不多建版本，版本列表稳定分页', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`, slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const initial = await request(path + '/versions?limit=1'); assert.equal(initial.versions[0].revision, 2); assert.equal(initial.nextBeforeRevision, 2);
  const earlier = await request(path + '/versions?limit=1&beforeRevision=2'); assert.equal(earlier.versions[0].revision, 1); assert.equal(earlier.nextBeforeRevision, null);
  const historical = await request(path + '/versions/' + initial.versions[0].id), write = batch(deck, [{ type: 'setText', slideId, objectId, text: '版本 3 文字' }]), edited = await request(path + '/operations', write);
  await request(path + '/operations', write); assert.equal((await request(path + '/versions')).versions.length, 3);
  assert.deepEqual((await request(path + '/versions/' + initial.versions[0].id)).deck, historical.deck);
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '仅为草稿', ...batch(edited.deck, [{ type: 'setText', slideId, objectId, text: '不应成为版本的草稿' }]) });
  assert.equal((await request(path + '/versions')).versions.length, 3); await request(`/api/proposals/${proposal.proposalId}/reject`, { idempotencyKey: 'reject_version_draft' });
  await request(path + '/operations', batch(edited.deck, [{ type: 'setText', slideId, objectId, text: '回滚候选' }, { type: 'groupElements', slideId, groupId: 'invalid_group', name: '无效组合', objectIds: [objectId, 'missing_object'] }]), 422);
  assert.equal((await request(path + '/versions')).versions.length, 3); assert.equal((await request(path)).slides[0].elements[0].text, '版本 3 文字');
  const undo = await request(path + `/undo/${edited.operation.id}`, { idempotencyKey: 'version_undo' }), latest = (await request(path + '/versions')).versions[0];
  assert.equal(latest.revision, 4); assert.equal(latest.kind, 'undo'); assert.equal(latest.undoOf, edited.operation.id); assert.equal(undo.deck.slides[0].elements[0].text, deck.slides[0].elements[0].text);
  await request(path + '/versions?limit=101', undefined, 422);
});
test('获批 Agent 版本保留创作者与批准者，MCP 可读历史/差异/历史 PNG，Agent 无恢复接口权限', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`, slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id, original = (await request(path + '/versions')).versions[0];
  const p = await tool('proposal_create', { deckId: deck.id, title: 'Codex 来源记录', ...batch(deck, [{ type: 'setText', slideId, objectId, text: '来自 Codex 的正式内容' }]) });
  await request(`/api/proposals/${p.proposalId}/apply`, { idempotencyKey: 'approve_version_origin' });
  const latest = (await tool('presentation_versions', { deckId: deck.id, limit: 1 })).versions[0]; assert.equal(latest.sourceActor.id, 'codex'); assert.equal(latest.actor.id, 'local-editor'); assert.equal(latest.proposalId, p.proposalId);
  const inspect = await tool('version_inspect', { deckId: deck.id, versionId: original.id, slideId, limit: 1 }); assert.equal(inspect.readOnly, true); assert.equal(inspect.objects[0].textPreview, '保留的原始标题');
  const comparison = await tool('version_compare', { deckId: deck.id, versionId: original.id }); assert.equal(comparison.changedObjects, 1); assert.ok(comparison.slides[0].objects[0].fields.includes('text'));
  const preview = await mcp.callTool({ name: 'slide_preview', arguments: { deckId: deck.id, slideId, versionId: original.id } }); assert.ok(!preview.isError, JSON.stringify(preview)); assert.ok((preview.content as { type: string }[]).some(c => c.type === 'image'));
  await request(path + '/versions/' + original.id + '/fork', { title: '越权恢复', idempotencyKey: 'agent_version_fork' }, 403, agent);
  await request(path + '/versions', undefined, 403, agent);
});
test('历史导出和预览固定在所选版本，可查看已从当前稿删除的页面，拒绝跨文稿版本 ID', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`, slideId = deck.slides[0].id, old = (await request(path + '/versions')).versions[0];
  const headers = { Authorization: `Bearer ${editor}` }, previewBefore = await fetch(`${base}${path}/slides/${slideId}/preview?versionId=${old.id}`, { headers }); assert.equal(previewBefore.status, 200); const pixels = Buffer.from(await previewBefore.arrayBuffer());
  await request(path + '/operations', batch(deck, [{ type: 'addSlide', slideId: `new_${deck.id}`, name: '仅存页面' }, { type: 'deleteSlide', slideId }]));
  const historical = await fetch(`${base}${path}/export.pptx?versionId=${old.id}`, { headers }); assert.equal(historical.status, 200); assert.equal(historical.headers.get('x-mappt-revision'), '2'); assert.equal(historical.headers.get('x-mappt-version'), old.id);
  const zip = await JSZip.loadAsync(Buffer.from(await historical.arrayBuffer())), xml = await zip.file('ppt/slides/slide1.xml')!.async('string'); assert.match(xml, /保留的原始标题/);
  const previewAfter = await fetch(`${base}${path}/slides/${slideId}/preview?versionId=${old.id}`, { headers }); assert.equal(previewAfter.status, 200); assert.deepEqual(Buffer.from(await previewAfter.arrayBuffer()), pixels);
  await request(`${path}/slides/${slideId}/preview`, undefined, 410);
  const diff = await request(path + '/versions/' + old.id + '/compare'); assert.ok(diff.comparison.slides.some((s: any) => s.id === slideId && s.status === 'removed'));
  const same = await request(path + '/versions/' + old.id + '/compare?againstVersionId=' + old.id); assert.equal(same.comparison.changedSlides, 0);
  const other = await fixture(); await request(`/api/decks/${other.id}/versions/${old.id}`, undefined, 404); await request(`/api/decks/${other.id}/versions/${old.id}/fork`, { title: '不属于此文稿', idempotencyKey: 'wrong_version' }, 404);
});
test('恢复副本固定来源、幂等并保持原稿，副本重建版本链且可独立编辑/导出', async () => {
  const baseDeck = await fixture(), path = `/api/decks/${baseDeck.id}`, slideId = baseDeck.slides[0].id, objectId = baseDeck.slides[0].elements[0].id; let n = 0;
  const table = createTable(`table_${baseDeck.id}`, 3, 2, () => `part_${baseDeck.id}_${++n}`, [['项目', '数量'], ['A', '001'], ['B', '20']]), chart = createChart(`chart_${baseDeck.id}`, 'line', () => `series_${baseDeck.id}`);
  const seeded = (await request(path + '/operations', batch(baseDeck, [{ type: 'addElement', slideId, element: table }, { type: 'addElement', slideId, element: chart }, { type: 'setText', slideId, objectId, text: '恢复来源文字' }]))).deck as Deck;
  const old = (await request(path + '/versions')).versions[0];
  await request(path + '/operations', batch(seeded, [{ type: 'setText', slideId, objectId, text: '其他成员后来的文字' }]));
  const before = await request(path), body = { title: '历史恢复副本', idempotencyKey: 'fork_version_once' };
  const [first, repeated] = await Promise.all([request(path + '/versions/' + old.id + '/fork', body), request(path + '/versions/' + old.id + '/fork', body)]); created.push(first.deck.id);
  assert.equal(first.deck.id, repeated.deck.id); assert.ok(first.duplicate || repeated.duplicate); assert.deepEqual(await request(path), before); assert.equal(first.deck.revision, 1); assert.equal(first.deck.slides[0].elements[0].text, '恢复来源文字');
  assert.ok(first.deck.slides[0].elements.every((e: any) => e.version === 1 && Object.values(e.fieldVersions).every(v => v === 1)));
  const copyPath = `/api/decks/${first.deck.id}`, origin = (await request(copyPath + '/versions')).versions[0]; assert.equal(origin.kind, 'fork'); assert.equal(origin.source.versionId, old.id); assert.equal(origin.source.deckId, baseDeck.id); assert.equal(origin.source.revision, old.revision);
  await request(path + '/versions/' + old.id + '/fork', { ...body, title: '另一个标题' }, 409);
  const edited = (await request(copyPath + '/operations', batch(first.deck, [{ type: 'setText', slideId, objectId, text: '仅副本中的编辑' }]))).deck; assert.equal(edited.revision, 2); assert.equal((await request(path)).slides[0].elements[0].text, '其他成员后来的文字');
  const response = await fetch(`${base}${copyPath}/export.pptx`, { headers: { Authorization: `Bearer ${editor}` } }); assert.equal(response.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer())), xml = await zip.file('ppt/slides/slide1.xml')!.async('string'); assert.match(xml, /仅副本中的编辑/); assert.match(xml, /<a:tbl>/); assert.match(xml, /<c:chart\b/); assert.equal(zip.file(/^ppt\/embeddings\/.*\.xlsx$/).length, 1);
});
test('旧记录只回填真实事件快照，重复初始化保持版本 ID 与现有用户文稿', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`, welcome = await request('/api/decks/deck_welcome');
  const edited = (await request(path + '/operations', batch(deck, [{ type: 'renameDeck', title: '旧版历史回填验证' }]))).deck;
  // Legacy events carry the trustworthy revision inside the deck snapshot.
  await pool.query("UPDATE events SET snapshot_revision=NULL,data=jsonb_set(data,'{revision}','999') WHERE deck_id=$1 AND kind='operation.committed'", [deck.id]);
  await pool.query(`INSERT INTO events(deck_id,kind,actor,data)
    SELECT deck_id,kind,actor,jsonb_set(data,'{deck,title}','"后续重复事件"') FROM events
    WHERE deck_id=$1 AND kind='operation.committed' ORDER BY id DESC LIMIT 1`, [deck.id]);
  await pool.query(`INSERT INTO events(deck_id,kind,actor,data) VALUES
    ($1,'operation.committed','{}','{"deck":{"id":"another_deck","revision":1}}'),
    ($1,'operation.committed','{}','{"revision":1}')`, [deck.id]);
  await pool.query('DELETE FROM deck_versions WHERE deck_id=$1', [deck.id]);
  await Promise.all([initializeStore(), initializeStore()]); const versions = await request(path + '/versions'); assert.deepEqual(versions.versions.map((v: any) => v.revision), [3, 2]);
  assert.equal((await request(path + '/versions/' + versions.versions[0].id)).deck.title, edited.title);
  await initializeStore(); assert.deepEqual((await request(path + '/versions')).versions.map((v: any) => v.id), versions.versions.map((v: any) => v.id)); assert.deepEqual(await request('/api/decks/deck_welcome'), welcome);
});
test('版本回填与文稿删除并发时等待父行确认，不向已经删除的文稿插入历史版本',async()=>{
  const deck=await fixture(),db=await pool.connect();let migration:Promise<void>|undefined;
  try{await db.query('BEGIN');const pid=(await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;for(const table of ['events','proposals','operations'])await db.query(`DELETE FROM ${table} WHERE deck_id=$1`,[deck.id]);await db.query('DELETE FROM decks WHERE id=$1',[deck.id]);
    migration=initializeStore();let blocked=false;for(let n=0;n<100&&!blocked;n++){blocked=Boolean((await pool.query('SELECT 1 FROM pg_stat_activity a WHERE $1=ANY(pg_blocking_pids(a.pid))',[pid])).rowCount);if(!blocked)await new Promise(r=>setTimeout(r,10))}assert.equal(blocked,true,'Backfill must observe the concurrent parent deletion');await db.query('COMMIT');await migration;assert.equal((await pool.query('SELECT id FROM deck_versions WHERE deck_id=$1',[deck.id])).rowCount,0);
  }finally{await db.query('ROLLBACK');db.release();if(migration)await migration.catch(()=>{})}
});
test('真实 MCP 按格子读写，插行后定位稳定、不同格可并发，同格过期提案被拒绝', async () => {
  const base = await fixture(), slideId = base.slides[0].id; let n = 0;
  const table = createTable(`table_${base.id}`, 3, 2, () => `part_${base.id}_${++n}`, [['项目', '数量'], ['A', '001'], ['B', '20']]);
  const deck = (await request(`/api/decks/${base.id}/operations`, batch(base, [{ type: 'addElement', slideId, element: table }]))).deck as Deck, objectId = table.id;
  const cells = await tool('table_cells_get', { deckId: deck.id, slideId, objectId, rowOffset: 1, rowLimit: 1 }); assert.equal(cells.cells.length, 2);
  const target = cells.cells[0], other = cells.cells[1];
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '稳定单元格更新', idempotencyKey: `table_${crypto.randomUUID()}`, readSet: [target.textDependency], ops: [{ type: 'setTableCell', slideId, objectId, cellId: target.id, text: 'Agent A' }] });
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setTableCell', slideId, objectId, cellId: other.id, text: '002' }, { type: 'insertTableRow', slideId, objectId, index: 1, row: { id: `row_${base.id}`, height: 60, cells: [{ id: `new_a_${base.id}`, text: '' }, { id: `new_b_${base.id}`, text: '' }] } }]));
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'stable_table_apply' });
  let formal = applied.deck.slides[0].elements.find((e: any) => e.id === objectId); assert.equal(formal.table.rows[2].cells[0].id, target.id); assert.equal(formal.table.rows[2].cells[0].text, 'Agent A'); assert.equal(formal.table.rows[2].cells[1].text, '002');
  const stale = await tool('proposal_create', { deckId: deck.id, title: '同格过期', ...batch(applied.deck, [{ type: 'setTableCell', slideId, objectId, cellId: target.id, text: '过期值' }]) });
  await request(`/api/decks/${deck.id}/operations`, batch(applied.deck, [{ type: 'setTableCell', slideId, objectId, cellId: target.id, text: '人工最新值' }]));
  const rejected = await request(`/api/proposals/${stale.proposalId}/apply`, { idempotencyKey: 'stale_table_apply' }, 409); assert.equal(rejected.proposal.status, 'conflict');
  formal = rejected.deck.slides[0].elements.find((e: any) => e.id === objectId); assert.equal(formal.table.rows[2].cells[0].text, '人工最新值');
  const search = await tool('table_cells_get', { deckId: deck.id, slideId, objectId, search: '人工最新值' }); assert.equal(search.cells.length, 1); assert.equal(search.cells[0].id, target.id);
});
test('表格结构连续撤销保留其他格文字，禁止删除后来填入的新格；删除/恢复使旧单元格依赖失效', async () => {
  const base = await fixture(), slideId = base.slides[0].id; let n = 0;
  const t = createTable(`table_${base.id}`, 2, 2, () => `part_${base.id}_${++n}`), objectId = t.id, cellId = t.table!.rows[1].cells[0].id;
  const deck = (await request(`/api/decks/${base.id}/operations`, batch(base, [{ type: 'addElement', slideId, element: t }]))).deck as Deck;
  const added = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'insertTableColumn', slideId, objectId, index: 1, column: { id: `extra_${base.id}`, width: 100 }, cells: [{ id: `extra_a_${base.id}`, text: '' }, { id: `extra_b_${base.id}`, text: '' }] }]));
  await request(`/api/decks/${deck.id}/operations`, batch(added.deck, [{ type: 'setTableCell', slideId, objectId, cellId, text: '保留的文字' }]));
  const undone = await request(`/api/decks/${deck.id}/undo/${added.operation.id}`, { idempotencyKey: 'undo_table_column' });
  let current = undone.deck.slides[0].elements.find((e: any) => e.id === objectId); assert.equal(current.table.columns.length, 2); assert.equal(current.table.rows[1].cells[0].text, '保留的文字');
  const redone = await request(`/api/decks/${deck.id}/undo/${undone.operation.id}`, { idempotencyKey: 'redo_table_column' });
  await request(`/api/decks/${deck.id}/operations`, batch(redone.deck, [{ type: 'setTableCell', slideId, objectId, cellId: `extra_b_${base.id}`, text: '新格内容' }]));
  await request(`/api/decks/${deck.id}/undo/${added.operation.id}`, { idempotencyKey: 'block_table_column_undo' }, 409);
  const fresh = await request(`/api/decks/${deck.id}`) as Deck, old = batch(fresh, [{ type: 'setTableCell', slideId, objectId, cellId, text: '不能覆盖恢复格子' }]);
  const removed = await request(`/api/decks/${deck.id}/operations`, batch(fresh, [{ type: 'deleteElement', slideId, objectId }]));
  const restored = await request(`/api/decks/${deck.id}/undo/${removed.operation.id}`, { idempotencyKey: 'restore_table' });
  await request(`/api/decks/${deck.id}/operations`, old, 409);
  current = restored.deck.slides[0].elements.find((e: any) => e.id === objectId); assert.equal(current.table.rows[1].cells[0].text, '保留的文字'); assert.ok(current.table.rows[1].cells[0].fieldVersions.text > old.readSet[0].version);
});
test('1000 格批量修改通过公共接口，连续撤销/重做保留全部数据和独立版本', async () => {
  const base = await fixture(), slideId = base.slides[0].id; let n = 0;
  const t = createTable(`large_${base.id}`, 50, 20, () => `part_${base.id}_${++n}`); t.style.fontSizePt = 6; t.table!.options.padding = 0;
  const deck = (await request(`/api/decks/${base.id}/operations`, batch(base, [{ type: 'addElement', slideId, element: t }]))).deck as Deck, objectId = t.id;
  const cells = t.table!.rows.flatMap(r => r.cells).map((c, i) => ({ cellId: c.id, text: String(i).padStart(4, '0'), style: { bold: true } }));
  const changed = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setTableCells', slideId, objectId, cells }]));
  const undo = await request(`/api/decks/${deck.id}/undo/${changed.operation.id}`, { idempotencyKey: 'undo_thousand_cells' });
  const read = (d: Deck) => d.slides[0].elements.find(e => e.id === objectId)!.table!.rows.flatMap(r => r.cells);
  assert.equal(read(undo.deck).every(c => c.text === ''), true);
  const redo = await request(`/api/decks/${deck.id}/undo/${undo.operation.id}`, { idempotencyKey: 'redo_thousand_cells' });
  assert.deepEqual(read(redo.deck).map(c => c.text), cells.map(c => c.text)); assert.ok(read(redo.deck).every(c => c.style?.bold));
});
test('MCP 图表按系列并发修改，分类变化与同系列后续修改阻止旧提案', async () => {
  const base = await fixture(), slideId = base.slides[0].id, c = createChart(`chart_${base.id}`, 'bar', () => `s1_${base.id}`), objectId = c.id;
  c.chart!.series.push({ id: `s2_${base.id}`, name: '成本', values: [10, 20, 30, 40] });
  const deck = (await request(`/api/decks/${base.id}/operations`, batch(base, [{ type: 'addElement', slideId, element: c }]))).deck as Deck;
  const read = await tool('chart_data_get', { deckId: deck.id, slideId, objectId }), s1 = read.series[0], s2 = read.series[1];
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '修改收入系列', idempotencyKey: `chart_${crypto.randomUUID()}`, readSet: [read.chartDependency, s1.dataDependency], ops: [{ type: 'setChartSeries', slideId, objectId, seriesId: s1.id, values: [5, 6, 7, 8] }] });
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setChartSeries', slideId, objectId, seriesId: s2.id, values: [1, 2, 3, 4] }]));
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'chart_apply' });
  const find = (d: Deck) => d.slides[0].elements.find(e => e.id === objectId)!.chart!;
  assert.deepEqual(find(applied.deck).series.map(s => s.values), [[5, 6, 7, 8], [1, 2, 3, 4]]);
  const old = await tool('proposal_create', { deckId: deck.id, title: '旧系列读取', ...batch(applied.deck, [{ type: 'setChartSeries', slideId, objectId, seriesId: s1.id, values: [9, 9, 9, 9] }]) });
  const data = find(applied.deck); await request(`/api/decks/${deck.id}/operations`, batch(applied.deck, [{ type: 'setChartData', slideId, objectId, categories: [...data.categories].reverse(), series: data.series }]));
  const rejected = await request(`/api/proposals/${old.proposalId}/apply`, { idempotencyKey: 'chart_stale' }, 409); assert.equal(rejected.proposal.status, 'conflict'); assert.deepEqual(find(rejected.deck).series[0].values, [5, 6, 7, 8]);
});
test('MCP 同批新建原生图表并绑定数据页，保留调用方系列 ID，批准与撤销保持原有内容', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, titleId = deck.slides[0].elements[0].id, objectId = `data_${deck.id}`, seriesId = `series_${deck.id}`, c = createChart(objectId, 'bar', () => seriesId);
  const inspect = await tool('presentation_inspect', { deckId: deck.id, slideId }), ops: Operation[] = [{ type: 'addElement', slideId, element: c }, { type: 'applyLayout', slideId, layout: { type: 'data', slots: { title: titleId, body: `body_${deck.id}`, data: objectId } } }, { type: 'setChartSeries', slideId, objectId, seriesId, values: [1, 4, 9, 16] }];
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '建立数据汇报页', idempotencyKey: `data_layout_${crypto.randomUUID()}`, readSet: inspect.slides[0].layoutDependencies, ops });
  assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements.length, 1);
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'data_layout_apply' });
  const slide = applied.deck.slides[0]; assert.equal(slide.layout.slots.data, objectId); assert.equal(slide.elements.find((e: any) => e.id === objectId).chart.series[0].id, seriesId); assert.deepEqual(slide.elements.find((e: any) => e.id === objectId).chart.series[0].values, [1, 4, 9, 16]);
  const undone = await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'data_layout_undo' }); assert.equal(undone.deck.slides[0].elements.length, 1); assert.equal(undone.deck.slides[0].elements[0].text, deck.slides[0].elements[0].text);
});
test('图表系列可连续撤销/重做并保留后来其他系列，结构撤销不删除后填的系列', async () => {
  const base = await fixture(), slideId = base.slides[0].id, c = createChart(`chart_${base.id}`, 'bar', () => `s1_${base.id}`), objectId = c.id;
  const deck = (await request(`/api/decks/${base.id}/operations`, batch(base, [{ type: 'addElement', slideId, element: c }]))).deck as Deck, find = (d: Deck) => d.slides[0].elements.find(e => e.id === objectId)!.chart!;
  const changed = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setChartSeries', slideId, objectId, seriesId: c.chart!.series[0].id, values: [1, 2, 3, 4] }]));
  const undo = await request(`/api/decks/${deck.id}/undo/${changed.operation.id}`, { idempotencyKey: 'chart_undo' }); assert.deepEqual(find(undo.deck).series[0].values, c.chart!.series[0].values);
  const redo = await request(`/api/decks/${deck.id}/undo/${undo.operation.id}`, { idempotencyKey: 'chart_redo' }); assert.deepEqual(find(redo.deck).series[0].values, [1, 2, 3, 4]);
  const data = find(redo.deck), extra = { id: `extra_${base.id}`, name: '新增系列', values: [0, 0, 0, 0] }, structure = await request(`/api/decks/${deck.id}/operations`, batch(redo.deck, [{ type: 'setChartData', slideId, objectId, categories: data.categories, series: [...data.series, extra] }]));
  await request(`/api/decks/${deck.id}/operations`, batch(structure.deck, [{ type: 'setChartSeries', slideId, objectId, seriesId: extra.id, values: [8, 7, 6, 5] }]));
  await request(`/api/decks/${deck.id}/undo/${structure.operation.id}`, { idempotencyKey: 'protect_new_series' }, 409);
  await request(`/api/decks/${deck.id}/undo/${changed.operation.id}`, { idempotencyKey: 'old_structure_series_undo' }, 409);
  const latest = await request(`/api/decks/${deck.id}`) as Deck, first = await request(`/api/decks/${deck.id}/operations`, batch(latest, [{ type: 'setChartSeries', slideId, objectId, seriesId: c.chart!.series[0].id, values: [10, 20, 30, 40] }]));
  await request(`/api/decks/${deck.id}/operations`, batch(first.deck, [{ type: 'setChartSeries', slideId, objectId, seriesId: extra.id, values: [40, 30, 20, 10] }]));
  const updated = await request(`/api/decks/${deck.id}/undo/${first.operation.id}`, { idempotencyKey: 'series_safe_undo' });
  assert.deepEqual(find(updated.deck).series[0].values, find(latest).series[0].values); assert.deepEqual(find(updated.deck).series[1].values, [40, 30, 20, 10]);
});
test('精简写入响应与默认响应指向同一操作和正式文稿，冲突仍保留候选', async () => {
  const d = await fixture(), path = `/api/decks/${d.id}`, slideId = d.slides[0].id;
  async function summary(route: string, body: unknown, status = 200) {
    const response = await fetch(base + route, { method: 'POST', headers: {
      Authorization: `Bearer ${editor}`, 'Content-Type': 'application/json', 'X-Mappt-Response': 'summary',
    }, body: JSON.stringify(body) });
    const result = await response.json(); assert.equal(response.status, status, result.message); return result;
  }
  const edit = batch(d, [{ type: 'setNotes', slideId, notes: '用户自己的笔记' }]);
  const saved = await summary(path + '/operations', edit);
  const replay = await request(path + '/operations', edit);
  assert.deepEqual(saved.operation, { id: replay.operation.id, revision: replay.operation.revision }); assert.equal(saved.duplicate, false);
  assert.equal(replay.duplicate, true); assert.ok(replay.operation.inverse.length); assert.deepEqual(replay.deck, saved.deck);
  const undoRoute = path + '/undo/' + saved.operation.id, undoKey = { idempotencyKey: 'summary_undo' };
  const undo = await summary(undoRoute, undoKey), fullUndo = await request(undoRoute, undoKey);
  assert.deepEqual(undo.operation, { id: fullUndo.operation.id, revision: fullUndo.operation.revision }); assert.deepEqual(undo.deck, fullUndo.deck);
  const late = await summary(path + '/operations', edit);
  assert.deepEqual(late.operation, saved.operation); assert.ok(late.deck.revision > late.operation.revision);
  const key = 'summary_proposal', proposal = await tool('proposal_create', { deckId: d.id, title: '更新备注',
    ...batch(undo.deck, [{ type: 'setNotes', slideId, notes: '批准后的备注' }], key) });
  const route = `/api/proposals/${proposal.proposalId}/apply`, args = { idempotencyKey: 'summary_approve' };
  const approved = await summary(route, args), full = await request(route, args);
  assert.deepEqual(approved.operation, { id: full.proposal.operationId, revision: full.deck.revision });
  assert.equal(approved.proposal.operationId, full.proposal.operationId); assert.equal(approved.proposal.version, full.proposal.version);
  assert.equal(approved.proposal.status, 'applied'); assert.equal(approved.proposal.operationCount, full.proposal.ops.length);
  assert.deepEqual(approved.proposal.details, full.proposal.details); assert.deepEqual(approved.deck, full.deck);
  assert.ok(!Object.hasOwn(approved.proposal, 'draft')); assert.ok(full.proposal.draft);
  const candidate = await tool('proposal_create', { deckId: d.id, title: '并行备注',
    ...batch(full.deck, [{ type: 'setNotes', slideId, notes: '待审备注' }]) });
  await request(path + '/operations', batch(full.deck, [{ type: 'setNotes', slideId, notes: '新的人工作品' }]));
  const conflict = await summary(`/api/proposals/${candidate.proposalId}/apply`, { idempotencyKey: 'summary_conflict' }, 409);
  assert.equal(conflict.code, 'VERSION_CONFLICT'); assert.equal(conflict.proposal.status, 'conflict');
  assert.equal(conflict.proposal.draft.slides[0].notes, '待审备注'); assert.equal(conflict.deck.slides[0].notes, '新的人工作品');
});

test('幂等重试只生效一次，相同键不同内容被拒绝', async () => {
  const deck = await fixture();
  const input = batch(deck, [{ type: 'setText', slideId: deck.slides[0].id, objectId: deck.slides[0].elements[0].id, text: '幂等后的标题' }]);
  const first = await request(`/api/decks/${deck.id}/operations`, input);
  const second = await request(`/api/decks/${deck.id}/operations`, input);
  assert.equal(first.operation.id, second.operation.id);
  assert.equal(first.deck.revision, second.deck.revision);
  assert.equal(second.duplicate, true);
  await request(`/api/decks/${deck.id}/operations`, { ...input, ops: [{ ...input.ops[0], text: '不同内容' }] }, 409);
});
test('MCP 提案通过真实 WebSocket 推送草稿事件，批准前不改正式稿，批准后写入', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const socket = new WebSocket(eventsSocketUrl);
  const eventPromise = new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('未收到实时草稿事件')), 10000);
    socket.on('open', () => socket.send(JSON.stringify({ token: editor })));
    socket.on('message', data => {
      const event = JSON.parse(data.toString());
      if (event.kind === 'proposal.ready' && event.deckId === deck.id) { clearTimeout(timer); resolve(event); }
    });
  });
  try {
    const object = await tool('object_get', { deckId: deck.id, slideId, objectId });
    const result = await tool('proposal_create', { deckId: deck.id, title: '修改标题验证', idempotencyKey: `agent_${crypto.randomUUID()}`,
      readSet: [object.textDependency], ops: [{ type: 'setText', slideId, objectId, text: '来自 MCP 的新标题' }] });
    const event = await eventPromise;
    assert.equal(event.data.details[0].before, '保留的原始标题');
    assert.equal(event.data.details[0].after, '来自 MCP 的新标题');
    assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements[0].text, '保留的原始标题');
    const applied = await request(`/api/proposals/${result.proposalId}/apply`, { idempotencyKey: 'approve_test' });
    assert.equal(applied.deck.slides[0].elements[0].text, '来自 MCP 的新标题');
    assert.equal((await tool('proposal_status', { proposalId: result.proposalId })).status, 'applied');
    const preview = await mcp.callTool({ name: 'slide_preview', arguments: { deckId: deck.id, slideId } });
    assert.ok(!preview.isError, JSON.stringify(preview));
    assert.equal((preview.content as any[])[0].mimeType, 'image/png');
  } finally { socket.close(); }
});
test('提案预览后人工改同一标题，批准时发生冲突，保留人工内容', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const input = batch(deck, [{ type: 'setText', slideId, objectId, text: '过期的 AI 修改' }]);
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '过期提案', ...input });
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '人工最新内容' }]));
  const result = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'stale_approval' }, 409);
  assert.equal(result.proposal.status, 'conflict');
  assert.equal(result.deck.slides[0].elements[0].text, '人工最新内容');
});
test('拒绝提案不改稿；撤销文字保留后续位置修改', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '拒绝验证', ...batch(deck, [{ type: 'setText', slideId, objectId, text: '不要应用' }]) });
  await request(`/api/proposals/${proposal.proposalId}/reject`, { idempotencyKey: 'reject_test' });
  assert.equal((await request(`/api/decks/${deck.id}`)).revision, deck.revision);
  const first = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '撤销这句' }]));
  await request(`/api/decks/${deck.id}/operations`, batch(first.deck, [{ type: 'setGeometry', slideId, objectId, geometry: { x: 600 } }]));
  const undone = await request(`/api/decks/${deck.id}/undo/${first.operation.id}`, { idempotencyKey: 'undo_test' });
  assert.equal(undone.deck.slides[0].elements[0].text, '保留的原始标题');
  assert.equal(undone.deck.slides[0].elements[0].geometry.x, 600);
});
test('导出 PPTX 含真实文本框和形状，保留中文文字；旧版本导出被拒绝', async () => {
  const deck = await fixture();
  const ops: Operation[] = [{ type: 'addElement', slideId: deck.slides[0].id, element: makeElement({ id: `rect_${deck.id}`, type: 'rect' }) }];
  const current = (await request(`/api/decks/${deck.id}/operations`, batch(deck, ops))).deck;
  const response = await fetch(`${base}/api/decks/${deck.id}/export.pptx?revision=${current.revision}`, { headers: { Authorization: `Bearer ${editor}` } });
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  const check = spawnSync('python3', ['-c', 'import io,sys,zipfile,xml.etree.ElementTree as E;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));r=E.fromstring(z.read("ppt/slides/slide1.xml"));ns={"p":"http://schemas.openxmlformats.org/presentationml/2006/main","a":"http://schemas.openxmlformats.org/drawingml/2006/main"};assert len(r.findall(".//p:sp",ns))>=2;assert "保留的原始标题" in "".join(t.text or "" for t in r.findall(".//a:t",ns));print("native text and shapes verified")'], { input: bytes, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  await request(`/api/decks/${deck.id}/export.pptx?revision=1`, undefined, 409);
});
test('文字斜体、下划线和行距可保存，并导出为原生文本格式', async () => {
  const deck = await fixture();
  const slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const current = (await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setStyle', slideId, objectId, style: { italic: true, underline: true, lineHeight: 1.5 } }]))).deck;
  assert.equal(current.slides[0].elements[0].style.lineHeight, 1.5);
  const response = await fetch(`${base}/api/decks/${deck.id}/export.pptx`, { headers: { Authorization: `Bearer ${editor}` } });
  const bytes = Buffer.from(await response.arrayBuffer());
  const check = spawnSync('python3', ['-c', 'import io,sys,zipfile,xml.etree.ElementTree as E;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));r=E.fromstring(z.read("ppt/slides/slide1.xml"));ns={"a":"http://schemas.openxmlformats.org/drawingml/2006/main"};p=r.find(".//a:rPr",ns);assert p.get("i") in ("1","true");assert p.get("u")=="sng";assert r.find(".//a:lnSpc/a:spcPts",ns).get("val")=="3600"'], { input: bytes, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('服务端在锁定后拒绝旧 Agent 提案，MCP 校验与提案都不能解锁绕过保护', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '锁定前的修改', ...batch(deck, [{ type: 'setText', slideId, objectId, text: '不得覆盖锁定事实' }]) });
  const locked = (await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setObjectState', slideId, objectId, state: { locked: true } }]))).deck as Deck;
  const rejected = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'locked_approval' }, 409);
  assert.equal(rejected.proposal.status, 'conflict');
  assert.equal(rejected.deck.slides[0].elements[0].text, '保留的原始标题');
  const unlock = batch(locked, [{ type: 'setObjectState', slideId, objectId, state: { locked: false } }, { type: 'setText', slideId, objectId, text: 'Agent 不得先解锁' }]);
  for (const name of ['proposal_validate', 'proposal_create']) {
    const result = await mcp.callTool({ name, arguments: { deckId: deck.id, title: '绕过锁定', ...unlock } });
    assert.ok(result.isError);
    const content = result.content as { type: string; text?: string }[];
    assert.equal(JSON.parse(content.find(c => c.type === 'text')!.text!).code, 'AGENT_CANNOT_UNLOCK');
  }
  assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements[0].locked, true);
});

test('同字段可连续撤销和重做，版本持续递增', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const a = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '第一步' }]));
  const b = await request(`/api/decks/${deck.id}/operations`, batch(a.deck, [{ type: 'setText', slideId, objectId, text: '第二步' }]));
  const undoB = await request(`/api/decks/${deck.id}/undo/${b.operation.id}`, { idempotencyKey: 'chain_undo_b' });
  const undoA = await request(`/api/decks/${deck.id}/undo/${a.operation.id}`, { idempotencyKey: 'chain_undo_a' });
  assert.equal(undoA.deck.slides[0].elements[0].text, '保留的原始标题');
  const redoA = await request(`/api/decks/${deck.id}/undo/${undoA.operation.id}`, { idempotencyKey: 'chain_redo_a' });
  assert.equal(redoA.deck.slides[0].elements[0].text, '第一步');
  const redoB = await request(`/api/decks/${deck.id}/undo/${undoB.operation.id}`, { idempotencyKey: 'chain_redo_b' });
  assert.equal(redoB.deck.slides[0].elements[0].text, '第二步');
  assert.ok(redoB.deck.slides[0].elements[0].fieldVersions.text > b.deck.slides[0].elements[0].fieldVersions.text);
  const retried = await request(`/api/decks/${deck.id}/undo/${undoB.operation.id}`, { idempotencyKey: 'chain_redo_b' });
  assert.equal(retried.operation.id, redoB.operation.id); assert.equal(retried.duplicate, true);
  await request(`/api/decks/${deck.id}/undo/${undoA.operation.id}`, { idempotencyKey: 'chain_redo_b' }, 409);
});
test('撤销创建后对象已删除，幂等重试仍返回同一次撤销', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id;
  const created = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'addElement', slideId, element: makeElement({ id: `new_${deck.id}`, type: 'rect' }) }]));
  const first = await request(`/api/decks/${deck.id}/undo/${created.operation.id}`, { idempotencyKey: 'retry_deleted' });
  const second = await request(`/api/decks/${deck.id}/undo/${created.operation.id}`, { idempotencyKey: 'retry_deleted' });
  assert.equal(second.duplicate, true); assert.equal(first.operation.id, second.operation.id);
  assert.equal(second.deck.slides[0].elements.length, 1);
});
test('连续撤销保留未撤销的其他字段修改，但拒绝同字段的后续同值写入', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const a = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '第一步' }]));
  const b = await request(`/api/decks/${deck.id}/operations`, batch(a.deck, [{ type: 'setText', slideId, objectId, text: '第二步' }]));
  const undoB = await request(`/api/decks/${deck.id}/undo/${b.operation.id}`, { idempotencyKey: 'other_undo_b' });
  await request(`/api/decks/${deck.id}/operations`, batch(undoB.deck, [{ type: 'setGeometry', slideId, objectId, geometry: { x: 640 } }]));
  const undone = await request(`/api/decks/${deck.id}/undo/${a.operation.id}`, { idempotencyKey: 'other_undo_a' });
  assert.equal(undone.deck.slides[0].elements[0].text, '保留的原始标题');
  assert.equal(undone.deck.slides[0].elements[0].geometry.x, 640);
  const d2 = await fixture(), sid = d2.slides[0].id, oid = d2.slides[0].elements[0].id;
  const first = await request(`/api/decks/${d2.id}/operations`, batch(d2, [{ type: 'setText', slideId: sid, objectId: oid, text: '相同内容' }]));
  const second = await request(`/api/decks/${d2.id}/operations`, batch(first.deck, [{ type: 'setText', slideId: sid, objectId: oid, text: '之后的内容' }]));
  const back = await request(`/api/decks/${d2.id}/undo/${second.operation.id}`, { idempotencyKey: 'same_undo_second' });
  await request(`/api/decks/${d2.id}/operations`, batch(back.deck, [{ type: 'setText', slideId: sid, objectId: oid, text: '相同内容' }]));
  const conflict = await request(`/api/decks/${d2.id}/undo/${first.operation.id}`, { idempotencyKey: 'same_undo_first' }, 409);
  assert.equal(conflict.code, 'UNDO_CONFLICT');
});

test('同页切换版式后连续撤销独立对象位置，保护已布局的占位符', async () => {
  const deck = await fixture(), path = `/api/decks/${deck.id}`, slide = deck.slides[0], object = slide.elements[0];
  const edit = (state: Deck, ops: Operation[]) => request(path + '/operations', batch(state, ops));
  const undo = (id: string, key: string, status = 200) => request(path + '/undo/' + id, { idempotencyKey: key }, status);
  const move = (x: number): Operation[] => [{ type: 'setGeometry', slideId: slide.id, objectId: object.id, geometry: { x } }];
  const first = await edit(deck, move(78)), second = await edit(first.deck, move(92));
  const back = await undo(second.operation.id, 'layout_undo_two');
  const layout = { type: 'content' as const, slots: { title: 'layout_title', body: 'layout_body' } };
  const laidOut = await edit(back.deck, [{ type: 'applyLayout', slideId: slide.id, layout }]);
  const restored = await undo(first.operation.id, 'layout_undo_one');
  assert.deepEqual(restored.deck.slides[0].elements[0].geometry, object.geometry);
  assert.deepEqual(restored.deck.slides[0].layout, layout);
  assert.deepEqual(restored.deck.slides[0].elements.slice(1), laidOut.deck.slides[0].elements.slice(1));
  const slot = restored.deck.slides[0].elements.find((e: { id: string }) => e.id === 'layout_title');
  const written = await edit(restored.deck, [{ type: 'setGeometry', slideId: slide.id, objectId: slot.id, geometry: slot.geometry }]);
  await edit(written.deck, [{ type: 'applyLayout', slideId: slide.id, layout }]);
  assert.equal((await undo(written.operation.id, 'layout_protect_slot', 409)).code, 'UNDO_CONFLICT');
});

test('对象创建、组合、整组移动可连续撤销与重做，结构与 ID 保持一致', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, titleId = deck.slides[0].elements[0].id;
  const objectId = `group_rect_${deck.id}`, groupId = `history_group_${deck.id}`;
  const created = await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'addElement', slideId, element: makeElement({ id: objectId, type: 'rect' }) }]));
  const grouped = await request(`/api/decks/${deck.id}/operations`, batch(created.deck, [{ type: 'groupElements', slideId, groupId, name: '历史组合', objectIds: [titleId, objectId] }]));
  const moved = await request(`/api/decks/${deck.id}/operations`, batch(grouped.deck, [titleId, objectId].map(id => ({ type: 'setGeometry', slideId, objectId: id, geometry: { x: 400 } }))));
  const undoMove = await request(`/api/decks/${deck.id}/undo/${moved.operation.id}`, { idempotencyKey: 'structure_undo_move' });
  const undoGroup = await request(`/api/decks/${deck.id}/undo/${grouped.operation.id}`, { idempotencyKey: 'structure_undo_group' });
  const undoCreate = await request(`/api/decks/${deck.id}/undo/${created.operation.id}`, { idempotencyKey: 'structure_undo_create' });
  assert.equal(undoCreate.deck.slides[0].elements.length, 1);
  assert.equal(undoCreate.deck.slides[0].groups.length, 0);
  await request(`/api/decks/${deck.id}/undo/${undoCreate.operation.id}`, { idempotencyKey: 'structure_redo_create' });
  const redoGroup = await request(`/api/decks/${deck.id}/undo/${undoGroup.operation.id}`, { idempotencyKey: 'structure_redo_group' });
  assert.equal(redoGroup.deck.slides[0].groups[0].id, groupId);
  const redoMove = await request(`/api/decks/${deck.id}/undo/${undoMove.operation.id}`, { idempotencyKey: 'structure_redo_move' });
  assert.ok(redoMove.deck.slides[0].elements.every((e: any) => e.geometry.x === 400));
  assert.deepEqual(redoMove.deck.slides[0].groups[0].objectIds, [titleId, objectId]);
});

test('MCP 图片元数据与独立版本可用；旧裁剪不覆盖替换，缺失资源被拒绝', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = `picture_${deck.id}`;
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
  const first = await request('/api/assets', { name: 'original.png', mime: 'image/png', data });
  const replacement = await request('/api/assets', { name: 'replacement.png', mime: 'image/png', data });
  createdAssets.push(first.id, replacement.id);
  const seeded = (await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'addElement', slideId, element: makeElement({ id: objectId, type: 'image', assetId: first.id }) }]))).deck as Deck;
  const object = await tool('object_get', { deckId: deck.id, slideId, objectId });
  assert.equal(object.asset.width, 1); assert.equal(object.asset.height, 1); assert.equal(object.imageDependency.field, 'image');
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '替换前的裁剪', idempotencyKey: 'old_image_crop', readSet: [object.imageDependency], ops: [{ type: 'setImage', slideId, objectId, image: { fit: 'cover' } }] });
  const latest = (await request(`/api/decks/${deck.id}/operations`, batch(seeded, [{ type: 'setImage', slideId, objectId, image: { assetId: replacement.id } }]))).deck as Deck;
  const conflict = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_old_image' }, 409);
  assert.equal(conflict.proposal.status, 'conflict');
  assert.equal(conflict.deck.slides[0].elements.find((e: any) => e.id === objectId).assetId, replacement.id);
  await request(`/api/decks/${deck.id}/operations`, batch(latest, [{ type: 'setImage', slideId, objectId, image: { assetId: 'missing_image_asset' } }]), 422);
  assert.equal((await request(`/api/decks/${deck.id}`)).revision, latest.revision);
});

test('MCP 读取 JPEG 尺寸时支持帧头位于大段元数据之后的原图', async () => {
  const image = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAJAAcBAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AIP/2Q==', 'base64');
  const metadata = Buffer.alloc(16 * 1024);
  const segment = Buffer.from([0xff, 0xe2, 0, 0]);
  segment.writeUInt16BE(metadata.length + 2, 2);
  const bytes = Buffer.concat([image.subarray(0, 2), segment, metadata, image.subarray(2)]);
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = 'photograph';
  const asset = await request('/api/assets', { name: 'metadata.jpg', mime: 'image/jpeg', data: bytes.toString('base64'), deckId: deck.id });
  createdAssets.push(asset.id);
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [
    { type: 'addElement', slideId, element: makeElement({ id: objectId, type: 'image', assetId: asset.id }) },
  ]));
  const result = await tool('object_get', { deckId: deck.id, slideId, objectId });
  assert.deepEqual(result.asset, { id: asset.id, name: 'metadata.jpg', mime: 'image/jpeg', width: 7, height: 9 });
});

test('MCP 整稿页脚独立于正文，批准/撤销保留并发文字；后续页脚写入阻止旧撤销', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const snapshot = await tool('presentation_inspect', { deckId: deck.id });
  assert.equal(snapshot.footerDependency.field, 'footer');
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '统一页脚', idempotencyKey: 'footer_proposal', readSet: [snapshot.footerDependency],
    ops: [{ type: 'setFooter', footer: { ...snapshot.footer, text: '并发页脚', showSlideNumber: true, showOnFirstSlide: true } }] });
  const body = (await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '用户在等待期间写入的正文' }]))).deck as Deck;
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'footer_approval' });
  assert.equal(applied.deck.footer.text, '并发页脚'); assert.equal(applied.deck.slides[0].elements[0].text, body.slides[0].elements[0].text);
  const undone = await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_footer' });
  assert.equal(undone.deck.footer.text, ''); assert.equal(undone.deck.slides[0].elements[0].text, body.slides[0].elements[0].text);
  const redone = await request(`/api/decks/${deck.id}/undo/${undone.operation.id}`, { idempotencyKey: 'redo_footer' });
  await request(`/api/decks/${deck.id}/operations`, batch(redone.deck, [{ type: 'setFooter', footer: { ...redone.deck.footer, text: '人工最后一次页脚' } }]));
  await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'stale_footer_undo' }, 409);
});

test('整稿主题超过 200 个对象仍可原子撤销/重做，保留后续正文并保护人工样式', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const additions: Operation[] = Array.from({ length: 3 }, (_, page) => ({ type: 'addSlide', slideId: `large_${page}_${deck.id}`, name: '正文', elements: Array.from({ length: 80 }, (_, i) => makeElement({ id: `large_${page}_${i}_${deck.id}`, type: 'rect' })) }));
  const seeded = (await request(`/api/decks/${deck.id}/operations`, batch(deck, additions))).deck as Deck;
  const snapshot = await tool('presentation_inspect', { deckId: deck.id });
  assert.equal(snapshot.revision, seeded.revision); assert.equal(snapshot.totalObjects, 241);
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '统一整稿主题', idempotencyKey: 'large_theme', readSet: [snapshot.themeDependency],
    ops: [{ type: 'setTheme', theme: { ...snapshot.theme, name: '集成验证主题', colors: { ...snapshot.theme.colors, background: '#19243B', heading: '#F5F7FC', text: '#B6C4DE', accent: '#8AA5FF', softAccent: '#344A71' } } }] });
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_large_theme' });
  assert.equal(applied.deck.slides[1].elements[0].style.fill, '#344A71');
  await request(`/api/decks/${deck.id}/operations`, batch(applied.deck, [{ type: 'setText', slideId, objectId, text: '主题应用之后的人工正文' }]));
  const undone = await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_large_theme' });
  assert.equal(undone.deck.theme, undefined); assert.equal(undone.deck.slides[1].elements[0].style.fill, '#E7EEFF'); assert.equal(undone.deck.slides[0].elements[0].text, '主题应用之后的人工正文');
  const redone = await request(`/api/decks/${deck.id}/undo/${undone.operation.id}`, { idempotencyKey: 'redo_large_theme' });
  assert.equal(redone.deck.theme.name, '集成验证主题');
  await request(`/api/decks/${deck.id}/operations`, batch(redone.deck, [{ type: 'setStyle', slideId, objectId, style: { color: '#FF0000' } }]));
  await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'stale_theme_undo' }, 409);
});

test('MCP 可同批建立版式并填写新占位符，布局连续撤销保留后续既有正文', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, titleId = deck.slides[0].elements[0].id;
  const snapshot = await tool('presentation_inspect', { deckId: deck.id }), page = snapshot.slides[0];
  const bodyId = `layout_body_${deck.id}`, rightId = `layout_right_${deck.id}`;
  const content = { type: 'content' as const, slots: { title: titleId, body: bodyId } };
  const proposal = await tool('proposal_create', { deckId: deck.id, title: '建立可编辑版式', idempotencyKey: 'create_layout_body', readSet: page.layoutDependencies,
    ops: [{ type: 'applyLayout', slideId, layout: content }, { type: 'setRichText', slideId, objectId: bodyId, paragraphs: [{ runs: [{ text: 'Agent 新建正文' }] }] }] });
  assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements.length, 1);
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_layout_body' });
  assert.equal(applied.deck.slides[0].layout.slots.body, bodyId); assert.equal(applied.deck.slides[0].elements[1].text, 'Agent 新建正文');
  const object = await tool('object_get', { deckId: deck.id, slideId, objectId: bodyId });
  assert.equal(object.placeholderRole, 'body'); assert.ok(object.layoutBindingDependencies.some((d: any) => d.field === 'layout'));
  const columns = await request(`/api/decks/${deck.id}/operations`, batch(applied.deck, [{ type: 'applyLayout', slideId, layout: { type: 'columns', slots: { title: titleId, body: bodyId, body2: rightId } } }]));
  const typed = (await request(`/api/decks/${deck.id}/operations`, batch(columns.deck, [{ type: 'setText', slideId, objectId: titleId, text: '布局后手工保留的标题' }]))).deck;
  const undoColumns = await request(`/api/decks/${deck.id}/undo/${columns.operation.id}`, { idempotencyKey: 'undo_layout_columns' });
  assert.deepEqual(undoColumns.deck.slides[0].layout, content); assert.equal(undoColumns.deck.slides[0].elements[0].text, typed.slides[0].elements[0].text);
  const undoContent = await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_layout_content' });
  assert.equal(undoContent.deck.slides[0].layout, undefined); assert.equal(undoContent.deck.slides[0].elements.length, 1); assert.equal(undoContent.deck.slides[0].elements[0].text, '布局后手工保留的标题');
});

test('Agent 可上传资源并同批建立/填入图片占位符，清空后旧填图被拒绝', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, titleId = deck.slides[0].elements[0].id;
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
  const asset = await tool('image_upload', { deckId: deck.id, name: 'agent-original.png', mime: 'image/png', data }); createdAssets.push(asset.id);
  assert.equal(asset.width, 1); assert.equal(asset.height, 1); assert.ok(asset.byteLength > 0); assert.equal((await request(`/api/decks/${deck.id}`)).revision, deck.revision);
  const bad = await mcp.callTool({ name: 'image_upload', arguments: { deckId: deck.id, name: 'bad.png', mime: 'image/png', data: '%%' } }); assert.equal(bad.isError, true);
  const snapshot = await tool('presentation_inspect', { deckId: deck.id }), pictureId = `slot_${deck.id}`, bodyId = `slot_body_${deck.id}`;
  const proposal = await tool('proposal_create', { deckId: deck.id, title: 'Agent 建立图文页', idempotencyKey: 'create_picture_slot', readSet: snapshot.slides[0].layoutDependencies,
    ops: [{ type: 'applyLayout', slideId, layout: { type: 'picture', slots: { title: titleId, body: bodyId, picture: pictureId } } }, { type: 'setImage', slideId, objectId: pictureId, image: { assetId: asset.id } }] });
  assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].elements.length, 1);
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_picture_slot' });
  const object = await tool('object_get', { deckId: deck.id, slideId, objectId: pictureId }); assert.equal(object.placeholderRole, 'picture'); assert.equal(object.asset.id, asset.id);
  const stale = await tool('proposal_create', { deckId: deck.id, title: '过期图片设置', idempotencyKey: 'stale_picture_options', readSet: [object.imageDependency], ops: [{ type: 'setImage', slideId, objectId: pictureId, image: { fit: 'contain' } }] });
  const clear = await request(`/api/decks/${deck.id}/operations`, batch(applied.deck, [{ type: 'setImage', slideId, objectId: pictureId, image: { assetId: null } }]));
  assert.equal(clear.deck.slides[0].elements.find((e: any) => e.id === pictureId).emptyImage, true);
  const conflict = await request(`/api/proposals/${stale.proposalId}/apply`, { idempotencyKey: 'approve_stale_picture' }, 409); assert.equal(conflict.proposal.status, 'conflict');
  const empty = await tool('object_get', { deckId: deck.id, slideId, objectId: pictureId }); assert.equal(empty.object.emptyImage, true); assert.equal(empty.asset, undefined); assert.equal(empty.imageDependency.field, 'image');
  const restored = await request(`/api/decks/${deck.id}/undo/${clear.operation.id}`, { idempotencyKey: 'undo_clear_picture' }); assert.equal(restored.deck.slides[0].elements.find((e: any) => e.id === pictureId).assetId, asset.id);
});

test('MCP 统一 Logo 有独立资源/版本保护，批准与撤销保留其他正文修改', async () => {
  const deck = await fixture(), slideId = deck.slides[0].id, objectId = deck.slides[0].elements[0].id;
  const asset = await tool('image_upload', { deckId: deck.id, name: 'brand.png', mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==' }); createdAssets.push(asset.id);
  const snapshot = await tool('presentation_inspect', { deckId: deck.id }); assert.equal(snapshot.logo, null);
  const logo = { assetId: asset.id, box: { x: 1080, y: 24, width: 120, height: 48 }, opacity: .75, showOnFirstSlide: true };
  const proposal = await tool('proposal_create', { deckId: deck.id, title: 'Agent 更新 Logo', idempotencyKey: 'logo_proposal', readSet: [snapshot.logoDependency], ops: [{ type: 'setLogo', logo }] });
  await request(`/api/decks/${deck.id}/operations`, batch(deck, [{ type: 'setText', slideId, objectId, text: '同时手工更新的正文' }]));
  const applied = await request(`/api/proposals/${proposal.proposalId}/apply`, { idempotencyKey: 'approve_logo' }); assert.equal(applied.deck.logo.assetId, asset.id); assert.equal(applied.deck.slides[0].elements[0].text, '同时手工更新的正文');
  const undone = await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`, { idempotencyKey: 'undo_shared_logo' }); assert.equal(undone.deck.logo, undefined); assert.equal(undone.deck.slides[0].elements[0].text, '同时手工更新的正文');
  const redone = await request(`/api/decks/${deck.id}/undo/${undone.operation.id}`, { idempotencyKey: 'redo_shared_logo' });
  const fresh = await tool('presentation_inspect', { deckId: deck.id }), stale = await tool('proposal_create', { deckId: deck.id, title: '旧 Logo', idempotencyKey: 'stale_shared_logo', readSet: [fresh.logoDependency], ops: [{ type: 'setLogo', logo: { ...logo, opacity: .5 } }] });
  const removed = (await request(`/api/decks/${deck.id}/operations`, batch(redone.deck, [{ type: 'setLogo', logo: null }]))).deck as Deck;
  await request(`/api/proposals/${stale.proposalId}/apply`, { idempotencyKey: 'approve_stale_logo' }, 409);
  await request(`/api/decks/${deck.id}/operations`, batch(removed, [{ type: 'setLogo', logo: { ...logo, assetId: 'missing_logo_asset' } }]), 422);
  assert.equal((await request(`/api/decks/${deck.id}`)).revision, removed.revision);
});

test('MCP 演讲者备注有独立基线，草稿可审阅；批准/撤销保留并发正文，旧备注提案拒绝覆盖', async () => {
  let deck = await fixture(); const page=deck.slides[0],objectId=page.elements[0].id;
  const notes=await tool('slide_notes_get',{deckId:deck.id,slideId:page.id});assert.equal(notes.notes,'');
  const proposed=await tool('proposal_create',{deckId:deck.id,title:'补充演讲者备注',idempotencyKey:'notes_proposal',readSet:[notes.notesDependency],ops:[{type:'setNotes',slideId:page.id,notes:'开场讲稿\n不要投屏的补充说明'}]});
  const draft=(await request(`/api/decks/${deck.id}/proposals`)).proposals.find((p:any)=>p.id===proposed.proposalId);assert.equal(draft.details[0].label,'修改演讲者备注');assert.equal(draft.draft.slides[0].notes,'开场讲稿\n不要投屏的补充说明');assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].notes,undefined);
  deck=(await request(`/api/decks/${deck.id}/operations`,batch(deck,[{type:'setText',slideId:page.id,objectId,text:'人工并发正文'}]))).deck;
  const applied=await request(`/api/proposals/${proposed.proposalId}/apply`,{idempotencyKey:'approve_notes'});deck=applied.deck;assert.equal(deck.slides[0].elements[0].text,'人工并发正文');assert.equal(deck.slides[0].notes,notes.notes+'开场讲稿\n不要投屏的补充说明');
  const newest=await tool('slide_notes_get',{deckId:deck.id,slideId:page.id}),stale=await tool('proposal_create',{deckId:deck.id,title:'旧备注候选',idempotencyKey:'stale_notes_proposal',readSet:[newest.notesDependency],ops:[{type:'setNotes',slideId:page.id,notes:'旧候选'}]});
  const undo=await request(`/api/decks/${deck.id}/undo/${applied.proposal.operationId}`,{idempotencyKey:'undo_notes'});deck=undo.deck;assert.equal(deck.slides[0].notes,'');assert.equal(deck.slides[0].elements[0].text,'人工并发正文');
  await request(`/api/proposals/${stale.proposalId}/apply`,{idempotencyKey:'deny_stale_notes'},409);assert.equal((await request(`/api/decks/${deck.id}`)).slides[0].notes,'');
  const redone=await request(`/api/decks/${deck.id}/undo/${undo.operation.id}`,{idempotencyKey:'redo_notes'});assert.equal(redone.deck.slides[0].notes,'开场讲稿\n不要投屏的补充说明');
});
test('备注进入不可变快照/比较/恢复副本和原生导出，历史导出不会采用后来的备注',async()=>{
  let deck=await fixture();const pageId=deck.slides[0].id;
  deck=(await request(`/api/decks/${deck.id}/operations`,batch(deck,[{type:'setNotes',slideId:pageId,notes:'历史讲稿 & <保留>'}]))).deck;const old=(await request(`/api/decks/${deck.id}/versions`)).versions[0];
  deck=(await request(`/api/decks/${deck.id}/operations`,batch(deck,[{type:'setNotes',slideId:pageId,notes:'当前讲稿'}]))).deck;
  const compared=await tool('version_compare',{deckId:deck.id,versionId:old.id});assert.deepEqual(compared.slides[0].fields,['notes']);assert.equal(compared.changedObjects,0);
  const fork=await request(`/api/decks/${deck.id}/versions/${old.id}/fork`,{idempotencyKey:'fork_notes',title:'讲稿恢复副本'});created.push(fork.deck.id);assert.equal(fork.deck.slides[0].notes,'历史讲稿 & <保留>');assert.equal(fork.deck.slides[0].fieldVersions.notes,1);
  for(const [suffix,text] of [[`?versionId=${old.id}`,'历史讲稿 &amp; &lt;保留&gt;'],['','当前讲稿']]){const r=await fetch(`${base}/api/decks/${deck.id}/export.pptx${suffix}`,{headers:{Authorization:`Bearer ${editor}`}});assert.equal(r.status,200);const zip=await JSZip.loadAsync(await r.arrayBuffer()),notes=await zip.file('ppt/notesSlides/notesSlide1.xml')!.async('string');assert.ok(notes.includes(text));assert.ok(!(await zip.file('ppt/slides/slide1.xml')!.async('string')).includes('讲稿'));}
});
