import { apiBase as base } from './api-base.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, type Deck, type Operation } from '@suslide/document';
import { exportPptx } from '@suslide/pptx';
import { importPptx } from '../packages/pptx/src/import.ts';
import { countOfficePreviews, isMissingOfficePreview, markMissingOfficePreview, missingPreviewIssues, sourcePlaceholderAssetIds } from '../packages/pptx/src/officePreview.ts';
import { deckMissingPreviews } from '../apps/api/src/export-preflight.ts';
import { placeholderPreview } from '../apps/api/src/pptx-preview.ts';
import { exportPdf } from '../apps/api/src/pdf.ts';
import { pool } from '../apps/api/src/store.ts';
import { exportChoiceDialog, exportDownloadUrl, resolveExportFailure } from '../apps/web/src/exportPreflight.ts';

const origin = 'http://localhost:5173';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
type User = { id: string; workspaceId: string; cookie: string };
const users: User[] = [];
const sources: string[] = [];
let owner: User;
let viewer: User;
let twoSlideBytes: Buffer;

const uid = () => randomUUID().replaceAll('-', '');

async function call(user: User | null, path: string, body?: unknown, status = 200) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: origin,
      ...(user ? { Cookie: user.cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  return { result, response };
}

async function account(name: string): Promise<User> {
  const { result, response } = await call(null, '/api/auth/register', {
    username: 'preflight_' + uid().slice(0, 16),
    name,
    password: 'Test-' + uid(),
  });
  const user = {
    id: result.user.id,
    workspaceId: result.user.defaultWorkspaceId,
    cookie: response.headers.get('set-cookie')!.split(';')[0],
  };
  users.push(user);
  return user;
}

async function edit(deck: Deck, ops: Operation[], user = owner): Promise<{ deck: Deck; operation: { id: string } }> {
  return (await call(user, `/api/decks/${deck.id}/operations`, {
    idempotencyKey: uid(),
    ops,
    readSet: dependenciesFor(deck, ops),
  })).result;
}

async function fetchBinary(user: User | null, path: string, expected = 200): Promise<Buffer> {
  const response = await fetch(base + path, {
    headers: user ? { Cookie: user.cookie } : {},
  });
  assert.equal(response.status, expected, `${path}: expected ${expected}, got ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

before(async () => {
  owner = await account('导出预检所有者');
  viewer = await account('导出预检读者');
  const invite = (await call(owner, `/api/workspaces/${owner.workspaceId}/invites`, { role: 'viewer' })).result;
  await call(viewer, '/api/invites/accept', { token: invite.token });

  const seed = newDeck('preflight_fixture', '导出预检测试源稿', 'slide_cover');
  const chart = createChart('Q4StackedChart', 'bar', () => 'series_q4');
  const ops: Operation[] = [
    { type: 'addElement', slideId: 'slide_cover', element: makeElement({ id: 'cover_title', type: 'text', text: '季度汇报封面' }) },
    {
      type: 'addSlide',
      slideId: 'slide_chart',
      name: '第二页数据',
      elements: [
        makeElement({ id: 'page2_heading', type: 'text', text: '营收构成' }),
        chart,
      ],
    },
  ];
  const built = applyBatch(seed, { idempotencyKey: 'seed', ops, readSet: dependenciesFor(seed, ops) }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  for (const name of Object.keys(zip.files).filter(n => /^ppt\/charts\/chart\d+\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name)!.async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/, '$1stacked"'));
  }
  twoSlideBytes = await zip.generateAsync({ type: 'nodebuffer' });
});

after(async () => {
  const workspaces = users.map(u => u.workspaceId);
  const ids = (await pool.query('SELECT id FROM decks WHERE workspace_id=ANY($1::text[])', [workspaces])).rows.map(r => r.id);
  for (const table of ['events', 'proposals', 'operations']) {
    await pool.query(`DELETE FROM ${table} WHERE deck_id=ANY($1::text[])`, [ids]);
  }
  await pool.query('DELETE FROM decks WHERE id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM assets WHERE workspace_id=ANY($1::text[])', [workspaces]);
  await pool.query('DELETE FROM pptx_sources WHERE id=ANY($1::text[])', [sources]);
  await pool.query('DELETE FROM workspaces WHERE id=ANY($1::text[])', [workspaces]);
  await pool.query('DELETE FROM users WHERE id=ANY($1::text[])', [users.map(u => u.id)]);
  await pool.end();
});

test('区分真实 WPS 渲染预览与无原生预览占位图，仅缺图对象触发导出预检', async () => {
  const baseDeck = newDeck('mixed_source', '混合预览源稿', 'page_1');
  const chartA = createChart('NativeRenderedChart', 'bar', () => 's_a');
  const chartB = createChart('MissingPreviewChart', 'bar', () => 's_b');
  const ops: Operation[] = [
    { type: 'addElement', slideId: 'page_1', element: chartA },
    { type: 'addSlide', slideId: 'page_2', name: '第 2 页', elements: [chartB] },
  ];
  const seeded = applyBatch(baseDeck, { idempotencyKey: 'mixed_seed', ops, readSet: dependenciesFor(baseDeck, ops) }).deck;
  const zip = await JSZip.loadAsync(await exportPptx(seeded, new Map()));
  for (const name of Object.keys(zip.files).filter(n => /^ppt\/charts\/chart\d+\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name)!.async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/, '$1stacked"'));
  }
  const raw = await zip.generateAsync({ type: 'nodebuffer' });

  const mixed = await importPptx(raw, {
    deckId: 'mixed_imported',
    title: '混合导入稿',
    sourceId: 'mixed_src',
    render: async requests => requests.map(req =>
      req.slideIndex === 0 ? { image: pngBase64 } : placeholderPreview(req.name)),
  });

  const firstFallback = mixed.deck.slides[0].elements.find(e => e.officeFallback)!;
  const secondFallback = mixed.deck.slides[1].elements.find(e => e.officeFallback)!;
  assert.equal(isMissingOfficePreview(firstFallback.officeFallback), false);
  assert.equal(isMissingOfficePreview(secondFallback.officeFallback), true);
  assert.deepEqual(countOfficePreviews(mixed.deck), { previewObjects: 1, placeholderObjects: 1 });

  const issues = missingPreviewIssues(mixed.deck);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].slideNumber, 2);
  assert.equal(issues[0].slideId, mixed.deck.slides[1].id);
  assert.equal(issues[0].objectId, secondFallback.id);
  assert.match(issues[0].objectName, /MissingPreviewChart/);

  await assert.rejects(
    () => exportPdf(mixed.deck),
    (err: any) => err.status === 422 && err.code === 'EXPORT_MISSING_PREVIEW' && /第 2 页/.test(err.message) && !/第 1 页/.test(err.message),
  );

  const allRendered = await importPptx(raw, {
    deckId: 'rendered_imported',
    title: '完整预览导入稿',
    sourceId: 'rendered_src',
    render: async requests => requests.map(() => ({ image: pngBase64 })),
  });
  assert.deepEqual(countOfficePreviews(allRendered.deck), { previewObjects: 2, placeholderObjects: 0 });
  assert.deepEqual(missingPreviewIssues(allRendered.deck), []);
});

test('正常文稿及含真实 WPS 预览图片的文稿不受预检影响，PDF 和标准 PPTX 直接可导出', async () => {
  let deck = (await call(owner, '/api/decks', { title: '正常交付文稿' })).result as Deck;
  const asset = (await call(owner, '/api/assets', {
    deckId: deck.id,
    name: 'wps-rendered.png',
    mime: 'image/png',
    data: pngBase64,
  })).result;
  deck = (await edit(deck, [
    { type: 'addElement', slideId: deck.slides[0].id, element: makeElement({ id: 'normal_text', type: 'text', text: '正常正文' }) },
    {
      type: 'addElement',
      slideId: deck.slides[0].id,
      element: makeElement({
        id: 'wps_preview',
        name: 'SmartArt · 图片预览',
        type: 'image',
        assetId: asset.id,
        officeFallback: '此图表或表格的结构暂不支持编辑',
      }),
    },
  ])).deck;

  const check = (await call(owner, `/api/decks/${deck.id}/export-check`)).result;
  assert.deepEqual(check.missingPreviews, []);

  const pptxBytes = await fetchBinary(owner, `/api/decks/${deck.id}/export.pptx?mode=standard`);
  assert.ok((await JSZip.loadAsync(pptxBytes)).file('ppt/slides/slide1.xml'));

  const pdfBytes = await fetchBinary(owner, `/api/decks/${deck.id}/export.pdf`);
  assert.equal((await PDFDocument.load(pdfBytes)).getPageCount(), 1);

  const version = (await call(owner, `/api/decks/${deck.id}/versions`)).result.versions[0];
  const share = (await call(owner, `/api/decks/${deck.id}/shares`, {
    versionId: version.id,
    idempotencyKey: uid(),
    allowDownload: true,
  })).result;
  const sharedPdf = await fetchBinary(null, `/api/public/shares/${share.token}/export.pdf`);
  assert.equal((await PDFDocument.load(sharedPdf)).getPageCount(), 1);
});

test('普通账号缺失预览文稿：保真导出可用，PDF 与标准 PPTX 默认 422 定位页与对象，确认后下载且共享缓存不跳过校验', async () => {
  const imported = (await call(owner, '/api/imports/pptx', {
    name: 'Quarterly report.pptx',
    workspaceId: owner.workspaceId,
    idempotencyKey: uid(),
    data: twoSlideBytes.toString('base64'),
  })).result;
  const deck = imported.deck as Deck;
  sources.push(deck.pptxSource!.id);
  assert.equal(imported.placeholderObjects, 1);
  assert.equal(imported.previewObjects, 0);

  const chartElement = deck.slides[1].elements.find(e => e.officeFallback)!;
  assert.equal(isMissingOfficePreview(chartElement.officeFallback), true);

  // 保真原包导出无需二次确认，直接可用
  const preserved = await fetchBinary(owner, `/api/decks/${deck.id}/export.pptx`);
  assert.equal(preserved.equals(twoSlideBytes), true);

  // PDF 与标准 PPTX 默认 422，明确列出第 2 页与对应对象，false/0 参数不能绕过
  for (const route of [
    `/api/decks/${deck.id}/export.pdf`,
    `/api/decks/${deck.id}/export.pdf?confirmMissingPreview=false`,
    `/api/decks/${deck.id}/export.pdf?confirmMissingPreview=0`,
    `/api/decks/${deck.id}/export.pptx?mode=standard`,
    `/api/decks/${deck.id}/export.pptx?mode=standard&confirmMissingPreview=false`,
  ]) {
    const rejected = (await call(owner, route, undefined, 422)).result;
    assert.equal(rejected.code, 'EXPORT_MISSING_PREVIEW');
    assert.match(rejected.message, /第 2 页/);
    assert.match(rejected.message, /Q4StackedChart/);
    assert.equal(rejected.details.length, 1);
    assert.equal(rejected.details[0].slideNumber, 2);
    assert.equal(rejected.details[0].slideId, deck.slides[1].id);
    assert.equal(rejected.details[0].objectId, chartElement.id);
    assert.match(rejected.details[0].objectName, /Q4StackedChart/);
  }

  // 用户明确二次确认后可下载 PDF 和标准 PPTX
  const confirmedPdf = await fetchBinary(owner, `/api/decks/${deck.id}/export.pdf?confirmMissingPreview=true`);
  assert.equal((await PDFDocument.load(confirmedPdf)).getPageCount(), 2);
  const confirmedPptx = await fetchBinary(owner, `/api/decks/${deck.id}/export.pptx?mode=standard&confirmMissingPreview=true`);
  assert.equal(Object.keys((await JSZip.loadAsync(confirmedPptx)).files).filter(n => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length, 0);

  // 历史版本与固定分享：即使编辑者已确认并写入版本渲染缓存，未确认请求与公开分享下载仍须 422
  const v1 = (await call(owner, `/api/decks/${deck.id}/versions`)).result.versions[0];
  const shareV1 = (await call(owner, `/api/decks/${deck.id}/shares`, {
    versionId: v1.id,
    idempotencyKey: uid(),
    allowDownload: true,
  })).result;
  const shareNoDownload = (await call(owner, `/api/decks/${deck.id}/shares`, {
    versionId: v1.id,
    idempotencyKey: uid(),
    allowDownload: false,
  })).result;

  const cachedV1Pdf = await fetchBinary(owner, `/api/decks/${deck.id}/export.pdf?versionId=${v1.id}&confirmMissingPreview=true`);
  assert.equal((await PDFDocument.load(cachedV1Pdf)).getPageCount(), 2);
  const cachedV1Pptx = await fetchBinary(owner, `/api/decks/${deck.id}/export.pptx?versionId=${v1.id}&mode=standard&confirmMissingPreview=true`);
  assert.ok(cachedV1Pptx.length > 0);

  for (const [actor, route] of [
    [owner, `/api/decks/${deck.id}/export.pdf?versionId=${v1.id}`],
    [viewer, `/api/decks/${deck.id}/export.pdf?versionId=${v1.id}`],
    [viewer, `/api/decks/${deck.id}/export.pptx?versionId=${v1.id}&mode=standard`],
    [null, `/api/public/shares/${shareV1.token}/export.pdf`],
  ] as const) {
    const blocked = (await call(actor, route, undefined, 422)).result;
    assert.equal(blocked.code, 'EXPORT_MISSING_PREVIEW');
    assert.equal(blocked.details[0].slideNumber, 2);
    assert.equal(blocked.details[0].objectId, chartElement.id);
  }

  // 在线查看分享页面仍可用；禁止下载的分享即使带确认参数仍为 403；允许下载的分享明确确认后可下载
  assert.equal((await fetchBinary(null, `/api/public/shares/${shareV1.token}/pages/1.png`)).length > 0, true);
  await call(null, `/api/public/shares/${shareNoDownload.token}/export.pdf?confirmMissingPreview=true`, undefined, 403);
  const sharedConfirmedPdf = await fetchBinary(null, `/api/public/shares/${shareV1.token}/export.pdf?confirmMissingPreview=true`);
  assert.equal((await PDFDocument.load(sharedConfirmedPdf)).getPageCount(), 2);

  // 从含缺图的历史版本恢复副本：保留缺图定位标志，保真导出可用，PDF/标准 PPTX 仍需确认
  const forked = (await call(owner, `/api/decks/${deck.id}/versions/${v1.id}/fork`, {
    title: '含缺图的恢复副本',
    idempotencyKey: uid(),
  })).result.deck as Deck;
  const [origZip, forkedZip] = await Promise.all([
    JSZip.loadAsync(twoSlideBytes),
    JSZip.loadAsync(await fetchBinary(owner, `/api/decks/${forked.id}/export.pptx`)),
  ]);
  assert.match(await forkedZip.file('docProps/core.xml')!.async('string'), /含缺图的恢复副本/);
  const chartFiles = Object.keys(origZip.files).filter(n => !origZip.files[n].dir && /^ppt\/charts\/[^/]+\.xml$/.test(n)).sort();
  const workbookFiles = Object.keys(origZip.files).filter(n => !origZip.files[n].dir && (/^ppt\/embeddings\//.test(n) || /\.xlsx$/i.test(n))).sort();
  const chartRelFiles = Object.keys(origZip.files).filter(n => !origZip.files[n].dir && /^ppt\/charts\/_rels\/[^/]+\.rels$/.test(n)).sort();
  assert.ok(chartFiles.length > 0);
  assert.ok(workbookFiles.length > 0);
  assert.deepEqual(
    Object.keys(forkedZip.files).filter(n => !forkedZip.files[n].dir && /^ppt\/charts\/[^/]+\.xml$/.test(n)).sort(),
    chartFiles,
  );
  assert.deepEqual(
    Object.keys(forkedZip.files).filter(n => !forkedZip.files[n].dir && (/^ppt\/embeddings\//.test(n) || /\.xlsx$/i.test(n))).sort(),
    workbookFiles,
  );
  for (const name of chartFiles) {
    const [origChart, forkedChart] = await Promise.all([
      origZip.file(name)!.async('nodebuffer'),
      forkedZip.file(name)!.async('nodebuffer'),
    ]);
    assert.equal(forkedChart.equals(origChart), true, `${name} bytes changed`);
    assert.match(forkedChart.toString('utf8'), /<c:grouping\b[^>]*val="stacked"/);
  }
  for (const name of [...workbookFiles, ...chartRelFiles]) {
    const [origEntry, forkedEntry] = await Promise.all([
      origZip.file(name)!.async('nodebuffer'),
      forkedZip.file(name)!.async('nodebuffer'),
    ]);
    assert.equal(forkedEntry.equals(origEntry), true, `${name} bytes changed`);
  }
  assert.ok(forkedZip.file('ppt/slides/slide1.xml') && forkedZip.file('ppt/slides/slide2.xml'));
  assert.match(await forkedZip.file('ppt/slides/_rels/slide2.xml.rels')!.async('string'), /relationships\/chart/);
  await call(owner, `/api/decks/${forked.id}/export.pdf`, undefined, 422);
  await call(owner, `/api/decks/${forked.id}/export.pptx?mode=standard`, undefined, 422);
  assert.equal((await PDFDocument.load(await fetchBinary(owner, `/api/decks/${forked.id}/export.pdf?confirmMissingPreview=true`))).getPageCount(), 2);

  // 删除缺图对象生成新版本后：当前版本与新固定分享无需确认即可导出，旧版本与旧固定分享仍拦截缺图
  const cleaned = (await edit(deck, [{ type: 'deleteElement', slideId: deck.slides[1].id, objectId: chartElement.id }])).deck;
  assert.equal((await PDFDocument.load(await fetchBinary(owner, `/api/decks/${cleaned.id}/export.pdf`))).getPageCount(), 2);
  assert.ok((await fetchBinary(owner, `/api/decks/${cleaned.id}/export.pptx?mode=standard`)).length > 0);
  const v2 = (await call(owner, `/api/decks/${cleaned.id}/versions`)).result.versions[0];
  const shareV2 = (await call(owner, `/api/decks/${cleaned.id}/shares`, {
    versionId: v2.id,
    idempotencyKey: uid(),
    allowDownload: true,
  })).result;
  assert.equal((await PDFDocument.load(await fetchBinary(null, `/api/public/shares/${shareV2.token}/export.pdf`))).getPageCount(), 2);
  await call(owner, `/api/decks/${cleaned.id}/export.pdf?versionId=${v1.id}`, undefined, 422);
  await call(null, `/api/public/shares/${shareV1.token}/export.pdf`, undefined, 422);
});

test('Web 编辑器导出状态流：展示缺图风险详情并支持按导出动作单独二次确认', async () => {
  const imported = (await call(owner, '/api/imports/pptx', {
    name: 'Web confirm flow.pptx',
    workspaceId: owner.workspaceId,
    idempotencyKey: uid(),
    data: twoSlideBytes.toString('base64'),
  })).result;
  let deck = imported.deck as Deck;
  sources.push(deck.pptxSource!.id);
  const chartElement = deck.slides[1].elements.find(e => e.officeFallback)!;

  // 1. Web 导出 PDF：首次请求 422 -> 弹窗展示第 2 页与对象风险 -> 单独确认后下载成功
  const pdfFirst = await fetch(base + exportDownloadUrl(deck, 'pdf'), { headers: { Cookie: owner.cookie } });
  assert.equal(pdfFirst.status, 422);
  const pdfFailure = resolveExportFailure(deck, 'pdf', 'preserve', false, pdfFirst.status, await pdfFirst.json());
  assert.ok(pdfFailure.choice);
  assert.equal(pdfFailure.choice.kind, 'missingPreview');
  assert.match(pdfFailure.choice.issues[0], /第 2 页/);
  assert.match(pdfFailure.choice.issues[0], /Q4StackedChart/);
  const pdfDialog = exportChoiceDialog(pdfFailure.choice);
  assert.equal(pdfDialog.confirmMissingPreview, true);
  assert.equal(pdfDialog.confirmLabel, '确认导出 PDF');
  const pdfConfirmed = await fetch(
    base + exportDownloadUrl(pdfFailure.choice.deck, pdfDialog.nextFormat, pdfDialog.nextMode, pdfDialog.confirmMissingPreview),
    { headers: { Cookie: owner.cookie } },
  );
  assert.equal(pdfConfirmed.status, 200);

  // 2. Web 导出含不兼容修改的 PPTX：先展示“按当前效果标准导出”，点击后再单独展示缺图风险并二次确认
  deck = (await edit(deck, [{
    type: 'setImage',
    slideId: deck.slides[1].id,
    objectId: chartElement.id,
    image: { crop: { x: 0.05, y: 0, width: 0.95, height: 1 } },
  }])).deck;

  const step1 = await fetch(base + exportDownloadUrl(deck, 'pptx', 'preserve'), { headers: { Cookie: owner.cookie } });
  assert.equal(step1.status, 422);
  const choice1 = resolveExportFailure(deck, 'pptx', 'preserve', false, step1.status, await step1.json()).choice!;
  assert.equal(choice1.kind, 'preservation');
  const dialog1 = exportChoiceDialog(choice1);
  assert.equal(dialog1.confirmLabel, '按当前效果标准导出');
  assert.equal(dialog1.confirmMissingPreview, false);

  const step2 = await fetch(
    base + exportDownloadUrl(choice1.deck, dialog1.nextFormat, dialog1.nextMode, dialog1.confirmMissingPreview),
    { headers: { Cookie: owner.cookie } },
  );
  assert.equal(step2.status, 422);
  const choice2 = resolveExportFailure(choice1.deck, dialog1.nextFormat, dialog1.nextMode, dialog1.confirmMissingPreview, step2.status, await step2.json()).choice!;
  assert.equal(choice2.kind, 'missingPreview');
  assert.match(choice2.issues[0], /第 2 页/);
  assert.match(choice2.issues[0], /Q4StackedChart/);
  const dialog2 = exportChoiceDialog(choice2);
  assert.equal(dialog2.confirmMissingPreview, true);

  const step3 = await fetch(
    base + exportDownloadUrl(choice2.deck, dialog2.nextFormat, dialog2.nextMode, dialog2.confirmMissingPreview),
    { headers: { Cookie: owner.cookie } },
  );
  assert.equal(step3.status, 200);
});

test('旧版无标志占位图识别：按 warnings 与 baseline 匹配占位资源，替换真图与真实预览不误报，无源带标志仍识别', async () => {
  const sampleSource = (await importPptx(twoSlideBytes, {
    deckId: 'probe_deck',
    title: '源结构样本',
    sourceId: 'legacy_source_id',
    render: async requests => requests.map(() => ({ image: pngBase64 })),
  })).deck.pptxSource!;

  const seed = newDeck('legacy_deck', '旧版导入文稿', 'page_1');
  const ops: Operation[] = [
    {
      type: 'addElement',
      slideId: 'page_1',
      element: makeElement({
        id: 'legacy_real_1',
        name: 'SmartArt · 图片预览',
        type: 'image',
        assetId: 'asset_real_wps_1',
        officeFallback: '此图表或表格的结构暂不支持编辑',
      }),
    },
  ];
  for (let page = 2; page <= 23; page++) {
    ops.push({ type: 'addSlide', slideId: `page_${page}`, name: `第 ${page} 页`, elements: [] });
  }
  ops.push({
    type: 'addSlide',
    slideId: 'page_24',
    name: '第 24 页',
    elements: [
      makeElement({
        id: 'legacy_ph_11',
        name: '图片 11 · 图片预览',
        type: 'image',
        assetId: 'asset_legacy_ph_11',
        officeFallback: '此对象的结构暂不支持编辑',
      }),
      makeElement({
        id: 'legacy_real_12',
        name: '图片 12 · 图片预览',
        type: 'image',
        assetId: 'asset_real_wps_12',
        officeFallback: '此对象的结构暂不支持编辑',
      }),
    ],
  });
  const legacyBaseline: Deck = {
    ...applyBatch(seed, { idempotencyKey: 'legacy_seed', ops, readSet: dependenciesFor(seed, ops) }).deck,
    pptxSource: sampleSource,
  };
  const legacyWarnings = ['第 24 页：图片 11的预览暂不可用，已显示占位符；原生内容保留'];

  assert.deepEqual([...sourcePlaceholderAssetIds(legacyBaseline, legacyWarnings)], ['asset_legacy_ph_11']);

  // 仅当存在可见/待检 officeFallback 时才查源资料
  let sourceQueries = 0;
  const loadSource = async () => {
    sourceQueries++;
    return { baseline: legacyBaseline, warnings: legacyWarnings };
  };
  const plainSeed = newDeck('plain_deck', '无回退对象稿', 'plain_1');
  const plainOps: Operation[] = [{
    type: 'addElement',
    slideId: 'plain_1',
    element: makeElement({ id: 'normal_img', name: '普通图片', type: 'image', assetId: 'asset_legacy_ph_11' }),
  }];
  const plainDeck: Deck = {
    ...applyBatch(plainSeed, { idempotencyKey: 'plain_seed', ops: plainOps, readSet: dependenciesFor(plainSeed, plainOps) }).deck,
    pptxSource: sampleSource,
  };
  assert.deepEqual(await deckMissingPreviews(plainDeck, true, loadSource), []);
  const hiddenOnlyDeck: Deck = {
    ...plainDeck,
    slides: [{
      ...plainDeck.slides[0],
      elements: [{ ...legacyBaseline.slides[23].elements[0], hidden: true }],
    }],
  };
  assert.deepEqual(await deckMissingPreviews(hiddenOnlyDeck, false, loadSource), []);
  assert.equal(sourceQueries, 0);

  // 旧版未带 prefix 的源：准确命中第 24 页占位图，同稿真实 Office 预览不误报
  const legacyIssues = await deckMissingPreviews(legacyBaseline, true, loadSource);
  assert.equal(sourceQueries, 1);
  assert.equal(legacyIssues.length, 1);
  assert.equal(legacyIssues[0].slideNumber, 24);
  assert.equal(legacyIssues[0].objectId, 'legacy_ph_11');
  assert.equal(legacyIssues[0].objectName, '图片 11 · 图片预览');

  // 老数据全部为真实 Office 预览（无缺图 warning）时不得误报
  assert.deepEqual(
    await deckMissingPreviews(legacyBaseline, true, async () => ({ baseline: legacyBaseline, warnings: [] })),
    [],
  );

  // 元素已替换成真实图片资源时不要误报（兼容旧版无标志与新版带标志回退对象）
  const replacedDeck: Deck = {
    ...legacyBaseline,
    slides: legacyBaseline.slides.map(slide => slide.id !== 'page_24'
      ? slide
      : {
          ...slide,
          elements: slide.elements.map(el => el.id === 'legacy_ph_11' ? { ...el, assetId: 'asset_user_real_png' } : el),
        }),
  };
  assert.deepEqual(await deckMissingPreviews(replacedDeck, true, loadSource), []);

  const markedBaseline: Deck = {
    ...legacyBaseline,
    slides: legacyBaseline.slides.map(slide => slide.id !== 'page_24'
      ? slide
      : {
          ...slide,
          elements: slide.elements.map(el => el.id === 'legacy_ph_11'
            ? { ...el, officeFallback: markMissingOfficePreview(el.officeFallback!) }
            : el),
        }),
  };
  const replacedMarkedDeck: Deck = {
    ...markedBaseline,
    slides: markedBaseline.slides.map(slide => slide.id !== 'page_24'
      ? slide
      : {
          ...slide,
          elements: slide.elements.map(el => el.id === 'legacy_ph_11' ? { ...el, assetId: 'asset_user_real_png' } : el),
        }),
  };
  assert.deepEqual(
    await deckMissingPreviews(replacedMarkedDeck, true, async () => ({ baseline: markedBaseline, warnings: legacyWarnings })),
    [],
  );

  // 无原生源（或源记录不存在）时，若含缺图 marker 仍正常识别，无 marker 的真实回退预览不误报
  const noSourceSeed = newDeck('no_src_deck', '无源稿', 'no_src_1');
  const noSourceOps: Operation[] = [
    {
      type: 'addElement',
      slideId: 'no_src_1',
      element: makeElement({
        id: 'marked_without_source',
        name: '图表 3 · 图片预览',
        type: 'image',
        assetId: 'asset_marked_ph',
        officeFallback: markMissingOfficePreview('渲染超时'),
      }),
    },
    {
      type: 'addElement',
      slideId: 'no_src_1',
      element: makeElement({
        id: 'unmarked_without_source',
        name: '图表 4 · 图片预览',
        type: 'image',
        assetId: 'asset_unmarked_real',
        officeFallback: '此图表或表格的结构暂不支持编辑',
      }),
    },
  ];
  const noSourceDeck = applyBatch(noSourceSeed, {
    idempotencyKey: 'no_src_seed',
    ops: noSourceOps,
    readSet: dependenciesFor(noSourceSeed, noSourceOps),
  }).deck;
  const noSourceIssues = await deckMissingPreviews(noSourceDeck);
  assert.equal(noSourceIssues.length, 1);
  assert.equal(noSourceIssues[0].objectId, 'marked_without_source');
  const missingRecordIssues = await deckMissingPreviews(
    { ...noSourceDeck, pptxSource: sampleSource },
    true,
    async () => { throw new Error('source missing'); },
  );
  assert.equal(missingRecordIssues.length, 1);
  assert.equal(missingRecordIssues[0].objectId, 'marked_without_source');
});
