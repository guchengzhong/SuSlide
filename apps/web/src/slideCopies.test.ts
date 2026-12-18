import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBatch, createChart, createTable, dependenciesFor, makeElement, newDeck,
  type Deck, type Operation, type Slide,
} from '@suslide/document';
import { slideMarker, slideMime, snapshotSlides, writeSlideClipboard } from './slideClipboard.ts';
import { buildSlideCopyOperations } from './slideCopies.ts';

function apply(deck: Deck, ops: Operation[]) {
  return applyBatch(deck, { idempotencyKey: 'paste_test', readSet: dependenciesFor(deck, ops), ops });
}

function fixture() {
  let n = 0;
  const uid = (prefix: string) => prefix + '_' + (++n);
  const deck = apply(newDeck('deck', '整页粘贴', 'first'), [
    {
      type: 'addSlide', slideId: 'diagram', name: '流程', notes: '备注原文', background: '#F8F8F8', themeBackground: false,
      elements: [
        makeElement({ id: 'flow', type: 'line', connector: {
          start: { objectId: 'a', anchor: 'right' }, end: { objectId: 'b', anchor: 'left' }, endArrow: true,
        } }),
        makeElement({ id: 'a', type: 'rect', text: '输入' }),
        makeElement({ id: 'b', type: 'ellipse', text: '输出' }),
        makeElement({ id: 'title', type: 'text', text: '流程图', paragraphs: [{ runs: [{ text: '流程图', style: { bold: true } }] }] }),
        makeElement({ id: 'photo', type: 'image', assetId: 'asset_demo', locked: true, hidden: true }),
      ],
      groups: [{ id: 'group_nodes', name: '节点', objectIds: ['a', 'b'] }],
      layout: { type: 'content', slots: { title: 'title' } },
      semantics: {
        intent: '说明推导关系',
        blocks: [{
          id: 'sem_flow', kind: 'diagram', title: '过程', intent: '输入输出', source: 'human', status: 'valid',
          objectIds: ['a', 'b'], roles: [{ objectId: 'a', role: 'node' }],
          relations: [{ from: 'a', to: 'b', connectorId: 'flow', meaning: '推导' }],
        }],
      },
    },
    {
      type: 'addSlide', slideId: 'data', name: '数据', themeBackground: true,
      elements: [createTable('table', 2, 2, () => uid('part')), createChart('chart', 'combo', () => uid('series'))],
    },
  ]).deck;
  return { deck, uid };
}

function allIds(slide: Slide) {
  return [
    slide.id, ...(slide.groups ?? []).map(g => g.id), ...(slide.semantics?.blocks ?? []).map(b => b.id),
    ...slide.elements.flatMap(e => [
      e.id, ...(e.table?.rows ?? []).flatMap(r => [r.id, ...r.cells.map(c => c.id)]),
      ...(e.table?.columns ?? []).map(c => c.id), ...(e.chart?.series ?? []).map(s => s.id),
    ]),
  ];
}

test('整页粘贴按顺序插入，重连本页引用，连续粘贴生成独立 ID，并可按批撤销', () => {
  const { deck, uid } = fixture();
  const snapshots = structuredClone(deck.slides);
  const ops = buildSlideCopyOperations(deck, snapshots, 'first', uid);
  const pasted = apply(deck, ops);
  assert.deepEqual(pasted.deck.slides.map(s => s.id), ['first', ...ops.map(op => op.slideId), 'diagram', 'data']);
  const [, blank, diagram, data] = pasted.deck.slides;
  assert.equal(blank.elements.length, 0);
  assert.equal(diagram.notes, '备注原文');
  assert.equal(diagram.background, '#F8F8F8');
  assert.equal(diagram.themeBackground, false);
  assert.equal(data.themeBackground, true);
  const [line, a, b, title, photo] = diagram.elements;
  assert.deepEqual(line.connector?.start, { objectId: a.id, anchor: 'right' });
  assert.deepEqual(line.connector?.end, { objectId: b.id, anchor: 'left' });
  assert.deepEqual(diagram.groups?.[0].objectIds, [a.id, b.id]);
  assert.equal(diagram.layout?.slots.title, title.id);
  assert.equal(title.paragraphs?.[0].runs[0].style?.bold, true);
  assert.equal(photo.assetId, 'asset_demo');
  assert.equal(photo.hidden && photo.locked, true);
  assert.equal(diagram.semantics?.intent, '说明推导关系');
  const sem = diagram.semantics?.blocks?.[0];
  assert.deepEqual(sem?.objectIds, [a.id, b.id]);
  assert.equal(sem?.roles?.[0].objectId, a.id);
  assert.deepEqual(sem?.relations, [{ from: a.id, to: b.id, connectorId: line.id, meaning: '推导' }]);
  assert.equal(data.elements[0].table?.rows[0].cells.length, 2);
  assert.equal(data.elements[1].chart?.series.length, 2);
  const next = apply(pasted.deck, buildSlideCopyOperations(pasted.deck, snapshots, data.id, uid));
  const ids = next.deck.slides.flatMap(allIds);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(snapshots, deck.slides);
  const undo = applyBatch(next.deck, { idempotencyKey: 'undo_paste', readSet: next.undoReadSet, ops: next.inverse }, { restore: true });
  assert.deepEqual(undo.deck.slides, pasted.deck.slides);
});

test('源页删除后仍可粘贴原快照，避免超长页名和目标失效造成意外插入', () => {
  const { deck, uid } = fixture();
  const source = structuredClone(deck.slides[2]);
  source.name = '长'.repeat(96) + '📈';
  const withoutSource = apply(deck, [{ type: 'deleteSlide', slideId: source.id }]).deck;
  const ops = buildSlideCopyOperations(withoutSource, [source], 'first', uid);
  const copy = apply(withoutSource, ops).deck.slides[1];
  assert.equal(copy.name, '长'.repeat(96) + ' 副本');
  assert.deepEqual(copy.elements[1].chart?.categories, source.elements[1].chart?.categories);
  assert.throws(() => buildSlideCopyOperations(withoutSource, [source], source.id, uid), /目标页面/);
});

test('整页复制保留编辑器内快照，系统剪贴板仅传递转义后的标题和匹配标记', async () => {
  const { deck } = fixture();
  const source = deck.slides[1];
  source.name = '<img src=x> & 方案';
  const copy = snapshotSlides([source]);
  source.notes = '新备注';
  assert.equal(copy.slides[0].notes, '备注原文');
  const sent = new Map<string, string>();
  await writeSlideClipboard(copy, { setData: (k: string, v: string) => sent.set(k, v) } as Pick<DataTransfer, 'setData'>);
  assert.equal(sent.get('text/plain'), source.name);
  assert.equal(sent.get(slideMime), copy.key);
  assert.equal(slideMarker(sent.get('text/html')!), copy.key);
  assert.notEqual(snapshotSlides([source]).key, copy.key);
  assert.equal(slideMarker('<div>普通剪贴板</div>'), undefined);
  assert.doesNotMatch(sent.get('text/html')!, /<img|备注原文|asset_demo/);
});
