import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  cloneSlideSemanticsWithIdMap,
  compileNativeIllustration,
  createChart,
  createTable,
  defaultStyle,
  dependenciesFor,
  DocumentError,
  extractSelectionSemanticsForClipboard,
  forkDeck,
  layoutAdditions,
  makeElement,
  newDeck,
  parseDeck,
  remapSemanticBlocksWithIdMap,
  resolveDeckSemantics,
  searchDeckSemantics,
  themes,
  type Deck,
  type Operation,
} from './index.ts';
import { exportPptx } from '../../pptx/src/index.ts';
import { importPptx } from '../../pptx/src/import.ts';
import { exportPreservedPptx } from '../../pptx/src/roundtrip.ts';

function runOps(
  deck: Deck,
  ops: Operation[],
  key: string,
  options: { actorRole?: 'editor' | 'agent'; restore?: boolean } = {},
) {
  return applyBatch(
    deck,
    { idempotencyKey: key, readSet: dependenciesFor(deck, ops), ops },
    options,
  );
}

test('native state is single source of truth: stale on text/data/connector change, preserved on move/style/group/ungroup, pruned on delete, and restored on 1-step undo', () => {
  let seq = 0;
  const freshId = () => `sub_${++seq}`;

  let deck = newDeck('sem_doc', '原生语义一致性测试', 's1');
  const titleEl = makeElement({
    id: 'el_title',
    type: 'text',
    name: '标题',
    text: '分布式推理延迟优化方案',
    geometry: { x: 80, y: 54, width: 960, height: 64, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 32, bold: true },
  });
  const nodeA = makeElement({
    id: 'el_node_a',
    type: 'roundRect',
    name: '预填充阶段',
    text: 'Prefill 计算',
    geometry: { x: 80, y: 180, width: 220, height: 80, rotation: 0 },
    style: { ...defaultStyle, fill: '#DBEAFE', stroke: '#2563EB', strokeWidth: 2, fontSizePt: 16, bold: true },
  });
  const nodeB = makeElement({
    id: 'el_node_b',
    type: 'roundRect',
    name: '解码阶段',
    text: 'Decode 采样',
    geometry: { x: 380, y: 180, width: 220, height: 80, rotation: 0 },
    style: { ...defaultStyle, fill: '#CCFBF1', stroke: '#0D9488', strokeWidth: 2, fontSizePt: 16, bold: true },
  });
  const nodeC = makeElement({
    id: 'el_node_c',
    type: 'roundRect',
    name: '缓存落盘',
    text: 'KV 缓存复用',
    geometry: { x: 380, y: 310, width: 220, height: 80, rotation: 0 },
    style: { ...defaultStyle, fill: '#F1F5F9', stroke: '#475569', strokeWidth: 2, fontSizePt: 16, bold: true },
  });
  const connLine = makeElement({
    id: 'el_conn_ab',
    type: 'line',
    name: 'KV 传递',
    text: '',
    connector: {
      start: { objectId: 'el_node_a', anchor: 'right' },
      end: { objectId: 'el_node_b', anchor: 'left' },
      endArrow: true,
    },
    geometry: { x: 300, y: 218, width: 80, height: 4, rotation: 0 },
    style: { ...defaultStyle, stroke: '#2563EB', strokeWidth: 2 },
  });
  const tableEl = createTable('el_table', 2, 2, freshId, [
    ['指标', '延迟'],
    ['P99', '18ms'],
  ]);
  tableEl.geometry = { x: 660, y: 180, width: 520, height: 150, rotation: 0 };
  const chartEl = createChart('el_chart', 'bar', freshId);
  chartEl.geometry = { x: 660, y: 360, width: 520, height: 260, rotation: 0 };

  deck = runOps(
    deck,
    [titleEl, nodeA, nodeB, nodeC, connLine, tableEl, chartEl].map(
      (element): Operation => ({ type: 'addElement', slideId: 's1', element }),
    ),
    'seed_elements',
  ).deck;

  // Attempt to forge source:'agent' from editor role -> applyBatch stamps 'human'; replace:true rejected on public calls
  assert.throws(
    () =>
      runOps(
        deck,
        [{ type: 'setDeckSemantics', semantics: { intent: '测试', replace: true } }],
        'forged_replace',
      ),
    (err: unknown) => err instanceof DocumentError && err.code === 'SEMANTICS_RESTORE_ONLY',
  );

  deck = runOps(
    deck,
    [
      {
        type: 'setDeckSemantics',
        semantics: { intent: '论证推理服务架构吞吐与尾延迟优化路径', audience: '基础架构技术委员会' },
      },
      {
        type: 'setSlideSemantics',
        slideId: 's1',
        semantics: {
          intent: '拆解分离式推理流水线与实测性能收益',
          upsertBlocks: [
            {
              id: 'sem_title_1',
              title: '主标题导引',
              intent: '点明推理延迟优化核心命题',
              kind: 'header',
              objectIds: ['el_title'],
              source: 'agent', // editor actorRole must override this to 'human'!
              roles: [{ objectId: 'el_title', role: 'title' }],
            },
            {
              id: 'sem_flow_1',
              title: 'Prefill-Decode 分离拓扑',
              intent: '说明 Prefill 计算向 Decode 采样传递 KV 的阶段分工',
              kind: 'diagram',
              objectIds: ['el_node_a', 'el_node_b', 'el_conn_ab'],
              roles: [
                { objectId: 'el_node_a', role: 'stage-source' },
                { objectId: 'el_node_b', role: 'stage-target' },
                { objectId: 'el_conn_ab', role: 'connector' },
              ],
              relations: [
                {
                  from: 'el_node_a',
                  to: 'el_node_b',
                  meaning: 'KV 状态流转',
                  connectorId: 'el_conn_ab',
                },
              ],
            },
          ],
        },
      },
      {
        type: 'setSlideSemantics',
        slideId: 's1',
        semantics: {
          upsertBlocks: [
            {
              id: 'sem_table_1',
              title: '尾延迟指标表',
              intent: '给出 P99 实测延迟数据',
              kind: 'table',
              objectIds: ['el_table'],
            },
            {
              id: 'sem_chart_1',
              title: '季度吞吐柱状图',
              intent: '对比四个季度吞吐变化',
              kind: 'chart',
              objectIds: ['el_chart'],
            },
          ],
        },
      },
    ],
    'init_sem',
    { actorRole: 'editor' },
  ).deck;

  let view = resolveDeckSemantics(deck);
  assert.equal(view.deck.intent, '论证推理服务架构吞吐与尾延迟优化路径');
  assert.equal(view.deck.audience, '基础架构技术委员会');
  const titleBlk = view.slides[0].blocks.find(b => b.id === 'sem_title_1')!;
  assert.equal(titleBlk.source, 'human', 'actorRole=editor must stamp source=human regardless of input');
  assert.equal(titleBlk.status, 'valid');

  // 1. Move, resize, style, theme, group & ungroup MUST preserve 'valid'
  deck = runOps(
    deck,
    [
      { type: 'setGeometry', slideId: 's1', objectId: 'el_node_a', geometry: { x: 96, y: 188 } },
      { type: 'setStyle', slideId: 's1', objectId: 'el_title', style: { color: '#1E3A8A' } },
      { type: 'setTheme', theme: themes[1] },
      {
        type: 'groupElements',
        slideId: 's1',
        groupId: 'grp_flow',
        name: '流水线组',
        objectIds: ['el_node_a', 'el_node_b', 'el_conn_ab'],
      },
    ],
    'move_style_group',
  ).deck;
  for (const b of resolveDeckSemantics(deck).slides[0].blocks.filter(b => b.source === 'human')) {
    assert.equal(b.status, 'valid', `block ${b.id} must remain valid after move/style/theme/group`);
  }

  deck = runOps(deck, [{ type: 'ungroupElements', slideId: 's1', groupId: 'grp_flow' }], 'ungroup_flow').deck;
  assert.equal(
    resolveDeckSemantics(deck).slides[0].blocks.find(b => b.id === 'sem_flow_1')!.status,
    'valid',
    'ungrouping must keep element-referenced semantic block valid',
  );

  // 2. Text change marks ONLY the affected block stale, and 1-step undo restores 'valid'!
  const textEditRes = runOps(
    deck,
    [{ type: 'setText', slideId: 's1', objectId: 'el_title', text: '全新架构标题：多机异构调度' }],
    'edit_title_text',
  );
  deck = textEditRes.deck;
  view = resolveDeckSemantics(deck);
  assert.equal(view.slides[0].blocks.find(b => b.id === 'sem_title_1')!.status, 'stale');
  assert.equal(view.slides[0].blocks.find(b => b.id === 'sem_flow_1')!.status, 'valid');

  // Undo text edit -> both text and 'valid' status are restored!
  deck = applyBatch(
    deck,
    { idempotencyKey: 'undo_title_text', readSet: textEditRes.undoReadSet, ops: textEditRes.inverse },
    { restore: true },
  ).deck;
  assert.equal(deck.slides[0].elements.find(e => e.id === 'el_title')!.text, '分布式推理延迟优化方案');
  assert.equal(resolveDeckSemantics(deck).slides[0].blocks.find(b => b.id === 'sem_title_1')!.status, 'valid');

  // 3. Table cell edit, chart series edit, and connector rewiring mark their respective blocks stale
  const targetCellId = deck.slides[0].elements.find(e => e.id === 'el_table')!.table!.rows[1].cells[1].id;
  const targetSeriesId = deck.slides[0].elements.find(e => e.id === 'el_chart')!.chart!.series[0].id;
  deck = runOps(
    deck,
    [
      { type: 'setTableCell', slideId: 's1', objectId: 'el_table', cellId: targetCellId, text: '11ms' },
      { type: 'setChartSeries', slideId: 's1', objectId: 'el_chart', seriesId: targetSeriesId, values: [40, 55, 62, 80] },
      {
        type: 'setConnector',
        slideId: 's1',
        objectId: 'el_conn_ab',
        connector: {
          start: { objectId: 'el_node_a', anchor: 'bottom' },
          end: { objectId: 'el_node_c', anchor: 'left' },
          endArrow: true,
        },
      },
    ],
    'mutate_data_and_conn',
  ).deck;

  view = resolveDeckSemantics(deck);
  assert.equal(view.slides[0].blocks.find(b => b.id === 'sem_table_1')!.status, 'stale');
  assert.equal(view.slides[0].blocks.find(b => b.id === 'sem_chart_1')!.status, 'stale');
  const staleFlow = view.slides[0].blocks.find(b => b.id === 'sem_flow_1')!;
  assert.equal(staleFlow.status, 'stale');
  assert.equal(
    staleFlow.relations?.[0]?.connectorId,
    undefined,
    'rewired connector must detach stale connectorId from old A->B relation',
  );

  // 4. Deleting an element cleans references (and deleting sole element removes block); undo restores everything!
  const delTitleRes = runOps(
    deck,
    [{ type: 'deleteElement', slideId: 's1', objectId: 'el_title' }],
    'del_title',
  );
  assert.equal(
    delTitleRes.deck.slides[0].semantics?.blocks?.some(b => b.id === 'sem_title_1'),
    false,
    'deleting all objects of sem_title_1 must remove the empty block reference cleanly',
  );
  const restoredAfterDel = applyBatch(
    delTitleRes.deck,
    { idempotencyKey: 'undo_del_title', readSet: delTitleRes.undoReadSet, ops: delTitleRes.inverse },
    { restore: true },
  ).deck;
  assert.equal(
    resolveDeckSemantics(restoredAfterDel).slides[0].blocks.find(b => b.id === 'sem_title_1')?.status,
    'valid',
    'undoing deleteElement must restore sem_title_1 and its valid status',
  );
});

test('on-demand local inference covers native illustrations, layout slots, PPTX import/export roundtrip, copy ID remap, and strict object isolation', async () => {
  let deck = newDeck('inf_doc', '2026 处理器微架构年度汇报', 's1');

  // Slide 1: layout placeholders + native 5-stage pipeline research diagram
  const layout = { type: 'title' as const, slots: { title: 'slot_t', subtitle: 'slot_sub' } };
  const slotOps: Operation[] = [
    ...layoutAdditions(deck.slides[0], layout, () => 'unused'),
    { type: 'applyLayout', slideId: 's1', layout },
  ];
  deck = runOps(deck, slotOps, 'apply_title_layout').deck;
  deck = runOps(
    deck,
    [
      { type: 'setText', slideId: 's1', objectId: 'slot_t', text: '超标量五级指令流水线微架构' },
      { type: 'setText', slideId: 's1', objectId: 'slot_sub', text: '级间锁存与旁路转发机制分析' },
    ],
    'fill_layout_text',
  ).deck;

  const pipeline = compileNativeIllustration(
    {
      id: 'diagram-pipeline-5stage',
      x: 120,
      y: 340,
      width: 960,
      height: 310,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
    { idPrefix: 'ill_p5' },
  );
  deck = runOps(
    deck,
    [
      ...pipeline.elements.map((element): Operation => ({ type: 'addElement', slideId: 's1', element })),
      ...pipeline.groups.map(
        (g): Operation => ({
          type: 'groupElements',
          slideId: 's1',
          groupId: g.id,
          name: g.name,
          objectIds: g.objectIds,
        }),
      ),
    ],
    'add_pipeline_ill',
  ).deck;

  // Read-only inference without any stored semantics
  assert.equal(deck.semantics, undefined);
  assert.equal(deck.slides[0].semantics, undefined);
  const inferred = resolveDeckSemantics(deck);
  assert.equal(inferred.slides.length, 1);
  const headerBlk = inferred.slides[0].blocks.find(b => b.id === 'sem_layout_s1_header');
  assert.ok(headerBlk);
  assert.equal(headerBlk!.source, 'native');
  const diagBlk = inferred.slides[0].blocks.find(b => b.kind === 'diagram');
  assert.ok(diagBlk);
  assert.equal(diagBlk!.source, 'native');
  assert.equal(diagBlk!.relations?.length, 7, '5-stage pipeline diagram must infer all 7 bound stage & bypass-bus arrows');

  // Local keyword search finds pipeline stage & header subtitle mentioning '旁路转发'
  const hits = searchDeckSemantics(deck, '旁路转发');
  assert.equal(hits.total, 2);
  assert.ok(hits.matches.some(m => m.block.id === diagBlk!.id));

  // Strict object isolation: selecting ONLY `slot_t` must NEVER leak `slot_sub` or `旁路转发` in slide/deck view or search
  const isolated = resolveDeckSemantics(deck, {
    slideIds: ['s1'],
    objectIds: ['slot_t'],
    strictObjectIsolation: true,
  });
  const serializedIsolated = JSON.stringify(isolated);
  assert.ok(serializedIsolated.includes('超标量五级指令流水线微架构'));
  assert.ok(!serializedIsolated.includes('旁路转发'), 'unselected diagram text must not leak under strictObjectIsolation');
  assert.ok(!serializedIsolated.includes('级间锁存'), 'unselected subtitle text must not leak under strictObjectIsolation');
  assert.equal(
    searchDeckSemantics(deck, '旁路转发', { slideIds: ['s1'], objectIds: ['slot_t'], strictObjectIsolation: true }).total,
    0,
  );

  // Clipboard & slide duplication ID remapping + forkDeck
  deck = runOps(
    deck,
    [
      {
        type: 'setSlideSemantics',
        slideId: 's1',
        semantics: {
          intent: '核心微架构流水线拆解页',
          upsertBlocks: [
            {
              id: 'sem_confirmed_hdr',
              title: '流水线主标题区',
              intent: '统领全页微架构主题',
              kind: 'header',
              objectIds: ['slot_t', 'slot_sub'],
              roles: [
                { objectId: 'slot_t', role: 'title' },
                { objectId: 'slot_sub', role: 'subtitle' },
              ],
            },
          ],
        },
      },
    ],
    'confirm_hdr',
  ).deck;

  const clipSem = extractSelectionSemanticsForClipboard(deck.slides[0], ['slot_t', 'slot_sub']);
  assert.equal(clipSem.length, 1);
  const pasteMap = new Map([
    ['slot_t', 'copy_t'],
    ['slot_sub', 'copy_sub'],
  ]);
  const remapped = remapSemanticBlocksWithIdMap(clipSem, pasteMap, { makeBlockId: () => 'sem_pasted_hdr' });
  assert.equal(remapped.length, 1);
  assert.deepEqual(remapped[0].objectIds, ['copy_t', 'copy_sub']);
  assert.deepEqual(
    remapped[0].roles?.map(r => r.objectId),
    ['copy_t', 'copy_sub'],
  );

  // Duplicate slide s1 -> s2 with remapped IDs and semantics; verify deleteSlide undo restores s2 semantics too
  const slideIdMap = new Map(deck.slides[0].elements.map((e, i) => [e.id, `s2_el_${i}`]));
  const s2Elements = deck.slides[0].elements.map(e => {
    const { version: _v, fieldVersions: _fv, ...raw } = structuredClone(e);
    return {
      ...raw,
      id: slideIdMap.get(e.id)!,
      ...(raw.connector
        ? {
            connector: {
              ...raw.connector,
              start:
                'objectId' in raw.connector.start
                  ? { objectId: slideIdMap.get(raw.connector.start.objectId)!, anchor: raw.connector.start.anchor }
                  : raw.connector.start,
              end:
                'objectId' in raw.connector.end
                  ? { objectId: slideIdMap.get(raw.connector.end.objectId)!, anchor: raw.connector.end.anchor }
                  : raw.connector.end,
            },
          }
        : {}),
    };
  });
  const s2Semantics = cloneSlideSemanticsWithIdMap(deck.slides[0].semantics, slideIdMap, old => `${old}_s2`);
  deck = runOps(
    deck,
    [{ type: 'addSlide', slideId: 's2', name: '第 2 页副本', elements: s2Elements, semantics: s2Semantics }],
    'dup_s2',
  ).deck;
  assert.deepEqual(deck.slides[1].semantics?.blocks?.[0].objectIds, ['s2_el_0', 's2_el_1']);

  const delS2 = runOps(deck, [{ type: 'deleteSlide', slideId: 's2' }], 'del_s2');
  const restoredS2 = applyBatch(
    delS2.deck,
    { idempotencyKey: 'undo_del_s2', readSet: delS2.undoReadSet, ops: delS2.inverse },
    { restore: true },
  ).deck;
  assert.equal(restoredS2.slides[1].semantics?.intent, '核心微架构流水线拆解页');
  assert.equal(restoredS2.slides[1].semantics?.blocks?.[0].id, 'sem_confirmed_hdr_s2');

  const forked = forkDeck(restoredS2, 'forked_sem_deck', '分叉副本');
  parseDeck(forked);
  assert.equal(forked.slides[0].semantics?.blocks?.[0].id, 'sem_confirmed_hdr');

  // Real PPTX export -> import -> preserved export + semantic inference on imported PPTX!
  const pptxBytes = await exportPptx(deck, new Map());
  const imported = await importPptx(pptxBytes, {
    deckId: 'imported_pptx_deck',
    title: '导入的微架构文稿',
    sourceId: 'pptx_src_1',
  });
  const importedSem = resolveDeckSemantics(imported.deck);
  assert.equal(importedSem.slides.length, 2);
  assert.ok(importedSem.slides[0].blocks.length >= 2);
  assert.equal(imported.deck.semantics, undefined, 'read-only inference must not mutate imported formal deck');
  const preservedBytes = await exportPreservedPptx(imported.deck, new Map(), pptxBytes, imported.source);
  assert.ok(preservedBytes.length > 4000);
});

test('dependenciesFor on setSlideSemantics guards content fields, supports same-batch new IDs, preserves unrelated edits, rejects freeform unbound lines, and stamps source by actorRole', () => {
  let seq = 0;
  const freshId = () => `dep_${++seq}`;

  let deck = newDeck('sem_deps_doc', '原生语义依赖与来源防伪测试', 's1');
  const headline = makeElement({
    id: 'headline',
    type: 'text',
    name: '主标题',
    text: '原始推理延迟优化结论',
    geometry: { x: 80, y: 50, width: 880, height: 60, rotation: 0 },
  });
  const unrelated = makeElement({
    id: 'unrelated',
    type: 'text',
    name: '页脚备注',
    text: '初版页脚',
    geometry: { x: 80, y: 640, width: 480, height: 36, rotation: 0 },
  });
  const boxA = makeElement({
    id: 'box_a',
    type: 'roundRect',
    text: '模块 A',
    geometry: { x: 80, y: 160, width: 160, height: 64, rotation: 0 },
  });
  const boxB = makeElement({
    id: 'box_b',
    type: 'roundRect',
    text: '模块 B',
    geometry: { x: 320, y: 160, width: 160, height: 64, rotation: 0 },
  });
  const boundLine = makeElement({
    id: 'bound_ab',
    type: 'line',
    connector: {
      start: { objectId: 'box_a', anchor: 'right' },
      end: { objectId: 'box_b', anchor: 'left' },
      endArrow: true,
    },
    geometry: { x: 240, y: 190, width: 80, height: 4, rotation: 0 },
  });
  const imgEl = makeElement({
    id: 'img_arch',
    type: 'image',
    assetId: 'asset_arch_1',
    geometry: { x: 560, y: 150, width: 200, height: 120, rotation: 0 },
  });
  const tblEl = createTable('tbl_perf', 2, 2, freshId, [
    ['指标', '数值'],
    ['吞吐', '4200 tok/s'],
  ]);
  tblEl.geometry = { x: 80, y: 280, width: 380, height: 130, rotation: 0 };
  const chtEl = createChart('cht_perf', 'bar', freshId);
  chtEl.geometry = { x: 520, y: 290, width: 420, height: 220, rotation: 0 };

  deck = runOps(
    deck,
    [headline, unrelated, boxA, boxB, boundLine, imgEl, tblEl, chtEl].map(
      (element): Operation => ({ type: 'addElement', slideId: 's1', element }),
    ),
    'seed_dep_elements',
  ).deck;

  const fullSemOp: Operation = {
    type: 'setSlideSemantics',
    slideId: 's1',
    semantics: {
      upsertBlocks: [
        {
          id: 'sem_all_types',
          title: '全要素指标块',
          intent: '覆盖文本、表、图、连线与图片的依赖收集',
          kind: 'evidence',
          objectIds: ['headline', 'tbl_perf', 'cht_perf', 'img_arch'],
          relations: [{ from: 'box_a', to: 'box_b', meaning: '调用', connectorId: 'bound_ab' }],
        },
      ],
    },
  };
  const fullDeps = dependenciesFor(deck, [fullSemOp]);
  const depKeys = new Set(fullDeps.map(d => `${d.targetId}:${d.field}`));
  assert.ok(depKeys.has('headline:text'));
  assert.ok(depKeys.has('box_a:text') && depKeys.has('box_b:text'));
  assert.ok(depKeys.has('bound_ab:connector'));
  assert.ok(depKeys.has('img_arch:image'));
  assert.ok(depKeys.has('tbl_perf:table'));
  assert.ok(depKeys.has(`${tblEl.table!.rows[1].cells[1].id}:text`));
  assert.ok(depKeys.has('cht_perf:chart'));
  assert.ok(depKeys.has(`${chtEl.chart!.series[0].id}:data`));

  // Parallel stale proposal on `headline` MUST fail with 409 VERSION_CONFLICT after `headline` text is edited
  const hlSemOp: Operation = {
    type: 'setSlideSemantics',
    slideId: 's1',
    semantics: {
      upsertBlocks: [
        {
          id: 'sem_hl_only',
          title: '旧标题语义',
          intent: '针对旧版标题的过时意图',
          kind: 'header',
          objectIds: ['headline'],
        },
      ],
    },
  };
  const staleHlDeps = dependenciesFor(deck, [hlSemOp]);
  const afterHeadlineEdited = runOps(
    deck,
    [{ type: 'setText', slideId: 's1', objectId: 'headline', text: '同事改成全新负向结论：优化在长上下文失效' }],
    'colleague_edit_headline',
  ).deck;
  assert.throws(
    () =>
      applyBatch(
        afterHeadlineEdited,
        { idempotencyKey: 'stale_sem_apply', readSet: staleHlDeps, ops: [hlSemOp] },
        { actorRole: 'agent' },
      ),
    (err: unknown) => err instanceof DocumentError && err.status === 409 && err.code === 'VERSION_CONFLICT',
  );

  // Editing an unrelated element (`unrelated`) does NOT conflict with `hlSemOp`'s readSet
  const baseBeforeUnrelated = afterHeadlineEdited;
  const freshHlDeps = dependenciesFor(baseBeforeUnrelated, [hlSemOp]);
  const afterUnrelatedEdited = runOps(
    baseBeforeUnrelated,
    [{ type: 'setText', slideId: 's1', objectId: 'unrelated', text: '同事仅改了页脚备注' }],
    'colleague_edit_unrelated',
  ).deck;
  const appliedAfterUnrelated = applyBatch(
    afterUnrelatedEdited,
    { idempotencyKey: 'ok_sem_after_unrelated', readSet: freshHlDeps, ops: [hlSemOp] },
    { actorRole: 'agent' },
  ).deck;
  const landedHl = appliedAfterUnrelated.slides[0].semantics?.blocks?.find(b => b.id === 'sem_hl_only');
  assert.equal(landedHl?.status, 'valid');
  assert.equal(landedHl?.source, 'agent');

  // Same-batch `addElement` + `setSlideSemantics` MUST NOT demand pre-existing version for newly created ID
  const newCard = makeElement({
    id: 'same_batch_card',
    type: 'roundRect',
    text: '同批新建结论卡',
    geometry: { x: 80, y: 540, width: 320, height: 68, rotation: 0 },
  });
  const sameBatchOps: Operation[] = [
    { type: 'addElement', slideId: 's1', element: newCard },
    {
      type: 'setSlideSemantics',
      slideId: 's1',
      semantics: {
        upsertBlocks: [
          {
            id: 'sem_same_batch',
            title: '新建结论卡',
            intent: '同批创建并立即标注',
            kind: 'callout',
            objectIds: ['same_batch_card'],
            source: 'human',
          },
        ],
      },
    },
  ];
  const sameBatchDeps = dependenciesFor(appliedAfterUnrelated, sameBatchOps);
  assert.equal(sameBatchDeps.some(d => d.targetId === 'same_batch_card'), false);
  const afterSameBatch = applyBatch(
    appliedAfterUnrelated,
    { idempotencyKey: 'same_batch_new_sem', readSet: sameBatchDeps, ops: sameBatchOps },
    { actorRole: 'agent' },
  ).deck;
  assert.equal(
    afterSameBatch.slides[0].semantics?.blocks?.find(b => b.id === 'sem_same_batch')?.source,
    'agent',
    'setSlideSemantics must stamp source from server actorRole, ignoring forged client source',
  );

  // `addSlide.semantics` also stamps source strictly from `actorRole`, preventing forged source
  const s2Title = makeElement({
    id: 's2_hdr',
    type: 'text',
    text: '新页标题',
    geometry: { x: 80, y: 60, width: 600, height: 56, rotation: 0 },
  });
  const afterAddSlide = runOps(
    afterSameBatch,
    [
      {
        type: 'addSlide',
        slideId: 's2_forged_test',
        name: '防伪测试页',
        elements: [s2Title],
        semantics: {
          intent: '测试新页语义防伪',
          blocks: [
            {
              id: 'sem_forged_in_addslide',
              title: '标题块',
              intent: '尝试伪造 agent 来源',
              kind: 'header',
              objectIds: ['s2_hdr'],
              source: 'agent',
              status: 'valid',
            },
          ],
        },
      },
    ],
    'add_slide_forged_source',
    { actorRole: 'editor' },
  ).deck;
  assert.equal(afterAddSlide.slides[1].semantics?.blocks?.[0].source, 'human');

  // Unanchored freeform line geometrically touching two shapes in a group must NOT infer a relation (`只取真实连接`)
  const freeA = makeElement({
    id: 'free_a',
    type: 'roundRect',
    text: '左框',
    geometry: { x: 100, y: 240, width: 140, height: 64, rotation: 0 },
  });
  const freeB = makeElement({
    id: 'free_b',
    type: 'roundRect',
    text: '右框',
    geometry: { x: 320, y: 240, width: 140, height: 64, rotation: 0 },
  });
  const freeUnboundArrow = makeElement({
    id: 'free_unbound_arrow',
    type: 'line',
    connector: {
      start: { x: 240, y: 272 },
      end: { x: 320, y: 272 },
      endArrow: true,
    },
    geometry: { x: 240, y: 270, width: 80, height: 4, rotation: 0 },
  });
  const withFreeGroup = runOps(
    afterAddSlide,
    [
      { type: 'addElement', slideId: 's2_forged_test', element: freeA },
      { type: 'addElement', slideId: 's2_forged_test', element: freeB },
      { type: 'addElement', slideId: 's2_forged_test', element: freeUnboundArrow },
      {
        type: 'groupElements',
        slideId: 's2_forged_test',
        groupId: 'grp_freeform',
        name: '自由线段组合',
        objectIds: ['free_a', 'free_b', 'free_unbound_arrow'],
      },
    ],
    'add_freeform_group',
  ).deck;
  const s2Resolved = resolveDeckSemantics(withFreeGroup).slides.find(s => s.slideId === 's2_forged_test')!;
  const freeGrpBlk = s2Resolved.blocks.find(b => b.id === 'sem_group_grp_freeform');
  assert.ok(freeGrpBlk);
  assert.equal(freeGrpBlk!.relations ?? undefined, undefined, 'unanchored freeform lines must not infer semantic relations');
});
