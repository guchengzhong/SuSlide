import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { applyBatch, dependenciesFor, hasRichFormatting, layoutText, listMarkers, makeElement, newDeck, normalizeParagraphs, plainText, richTextSchema, runStyleSchema, scriptFontScale, textParagraphs, type Operation, type TextParagraph } from './index.ts';
import { html as editorHtml, readParagraphs } from '../../../apps/web/src/TextEditor.tsx';

const paragraphs: TextParagraph[] = [{ runs: [{ text: '保持' }, { text: '重点', style: { bold: true, color: '#C5532F' } }, { text: '可编辑' }], align: 'center' },
  { runs: [{ text: '第一个要点' }], list: 'number' }, { runs: [{ text: '第二个要点' }], list: 'number', level: 1 }];

test('结构化段落保存真实文字和局部样式，旧纯文本操作继续可用', () => {
  const empty = newDeck('text_deck', '文字', 'slide');
  const add: Operation[] = [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', text: '旧文字' }) }];
  const base = applyBatch(empty, { idempotencyKey: 'add', readSet: dependenciesFor(empty, add), ops: add }).deck;
  const ops: Operation[] = [{ type: 'setRichText', slideId: 'slide', objectId: 'text', paragraphs }];
  const result = applyBatch(base, { idempotencyKey: 'rich', readSet: dependenciesFor(base, ops), ops });
  assert.equal(result.deck.slides[0].elements[0].text, '保持重点可编辑\n第一个要点\n第二个要点');
  assert.deepEqual(result.deck.slides[0].elements[0].paragraphs, paragraphs);
  const restored = applyBatch(result.deck, { idempotencyKey: 'undo', readSet: result.undoReadSet, ops: result.inverse }, { restore: true }).deck;
  assert.equal(restored.slides[0].elements[0].text, '旧文字');
  assert.equal(restored.slides[0].elements[0].paragraphs, undefined);
  const replace: Operation[] = [{ type: 'setText', slideId: 'slide', objectId: 'text', text: '新纯文本' }];
  assert.equal(applyBatch(restored, { idempotencyKey: 'plain', readSet: dependenciesFor(restored, replace), ops: replace }).deck.slides[0].elements[0].text, '新纯文本');
  assert.throws(() => applyBatch(result.deck, { idempotencyKey: 'lossy', readSet: dependenciesFor(result.deck, replace), ops: replace }));
});
test('片段/段落限制覆盖合计长度，模型拒绝不一致的纯文本投影', () => {
  assert.equal(plainText(paragraphs), '保持重点可编辑\n第一个要点\n第二个要点');
  assert.throws(() => richTextSchema.parse([{ runs: [{ text: 'a'.repeat(6000) }, { text: 'b'.repeat(6000) }] }]));
  assert.throws(() => richTextSchema.parse([{ runs: [{ text: '第一段\n第二段' }] }]));
  const input = makeElement({ id: 'rich', type: 'text', paragraphs });
  assert.equal(input.text, plainText(paragraphs));
  assert.deepEqual(input.paragraphs?.[0].runs[1].style, { bold: true, color: '#C5532F' });
});
test('混合字号按最大字号换行、垂直对齐并提示溢出，列表缩进进入排版', () => {
  const element = makeElement({ id: 'layout', type: 'text', paragraphs: [{ runs: [{ text: '甲' }, { text: '乙', style: { fontSizePt: 40 } }] }],
    geometry: { x: 0, y: 0, width: 80, height: 300, rotation: 0 } });
  const top = layoutText(element);
  assert.ok(top.height > 60 && top.fragments.length >= 2);
  assert.equal(top.overflow, false);
  element.style.valign = 'bottom';
  const bottom = layoutText(element);
  assert.ok(bottom.fragments[0].y > top.fragments[0].y + 100);
  element.geometry.height = 30;
  assert.equal(layoutText(element).overflow, true);
  const listed = makeElement({ id: 'list', type: 'text', paragraphs: [{ runs: [{ text: '要点' }], list: 'bullet', level: 1 }] });
  const line = layoutText(listed);
  assert.ok(line.fragments[0].marker);
  assert.ok(line.fragments[1].x >= 48);
});
test('编号在同级递增、子级独立计数，普通段落后重新开始', () => {
  assert.deepEqual(listMarkers([{ runs: [{ text: 'a' }], list: 'number' }, { runs: [{ text: 'b' }], list: 'number', level: 1 },
    { runs: [{ text: 'c' }], list: 'number' }, { runs: [{ text: 'd' }] }, { runs: [{ text: 'e' }], list: 'number' }]), ['1.', '1.', '2.', '', '1.']);
});
test('浏览器继承的默认格式不会把普通输入误判为局部格式，真正覆盖仍然保留', () => {
  const element = makeElement({ id: 'plain', type: 'text' });
  const normalized = normalizeParagraphs([{ runs: [{ text: '普通', style: { bold: false, fontSizePt: 24.001, color: '#17213b' } }, { text: '输入' }], align: 'left', lineHeight: 1.2 }], element);
  assert.deepEqual(normalized, [{ runs: [{ text: '普通输入' }] }]);
  assert.equal(hasRichFormatting(normalized), false);
  element.style.bold = true;
  const override = normalizeParagraphs([{ runs: [{ text: '取消粗体', style: { bold: false } }] }], element);
  assert.equal(override[0].runs[0].style?.bold, false);
});
test('英文单词优先整体换行，超长单词才按字形拆分', () => {
  const element = makeElement({ id: 'words', type: 'text', text: 'AAAA BB', geometry: { x: 0, y: 0, width: 60, height: 200, rotation: 0 } });
  const measure = (text: string) => [...text].length * 10;
  assert.deepEqual(layoutText(element, measure).fragments.map(f => f.text), ['AAAA ', 'BB']);
  element.text = 'ABCDEFGH'; element.geometry.width = 40;
  assert.deepEqual(layoutText(element, measure).fragments.map(f => f.text), ['ABCD', 'EFGH']);
});

test('小字段落及空段落使用自身字号，不被文本框的大字号默认值撑高', () => {
  const text=makeElement({id:'mixed',type:'text',paragraphs:[{runs:[{text:'Heading'}]},
    {runs:[{text:'Smaller body',style:{fontSizePt:12}}]}, {runs:[{text:'',style:{fontSizePt:10}}]}]});
  const layout=layoutText(text);
  assert.ok(Math.abs(layout.height-(24+12+10)*4/3*1.2)<.001);
});

function parseEditorDom(markup: string): HTMLElement {
  const doc = new DOMParser().parseFromString(`<div>${markup.replaceAll('<br>', '<br/>')}</div>`, 'application/xml');
  const attach = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as unknown as HTMLElement & { style: Record<string, string> };
      const css: Record<string, string> = {};
      for (const entry of (el.getAttribute('style') ?? '').split(';')) {
        const colon = entry.indexOf(':');
        if (colon < 0) continue;
        const key = entry.slice(0, colon).trim().replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        const value = entry.slice(colon + 1).trim();
        css[key] = value;
        if (key === 'margin') {
          const parts = value.split(/\s+/);
          if (parts.length === 4) css.marginLeft = parts[3];
        }
      }
      Object.defineProperty(el, 'style', { value: css, configurable: true });
    }
    for (const child of Array.from(node.childNodes ?? [])) attach(child);
  };
  attach(doc.documentElement as unknown as Node);
  return doc.documentElement as unknown as HTMLElement;
}

test('上下标基线校验非零千分之一百分比整数，normalize 与 HTML 读写保持基线及标称字号', () => {
  assert.equal(runStyleSchema.parse({ baseline: 30000 }).baseline, 30000);
  assert.equal(runStyleSchema.parse({ baseline: -25000 }).baseline, -25000);
  assert.throws(() => runStyleSchema.parse({ baseline: 0 }));
  assert.throws(() => runStyleSchema.parse({ baseline: 12.5 }));

  const element = makeElement({
    id: 'sci', type: 'text',
    paragraphs: [
      { runs: [
        { text: 'Scale: 10', style: { fontSizePt: 24, color: '#17213b' } },
        { text: '-', style: { fontSizePt: 24, baseline: 35000 } },
        { text: '3', style: { baseline: 35000 } },
        { text: ' mol · H' },
        { text: '2', style: { baseline: -25000, color: '#C5532F' } },
        { text: 'O' },
      ] },
      { runs: [{ text: 'Page ' }, { text: '2', field: 'slideNumber', style: { baseline: 30000 } }] },
    ],
  });

  const normalized = normalizeParagraphs(textParagraphs(element), element);
  assert.equal(hasRichFormatting(normalized), true);
  assert.deepEqual(normalized[0].runs, [
    { text: 'Scale: 10' },
    { text: '-3', style: { baseline: 35000 } },
    { text: ' mol · H' },
    { text: '2', style: { baseline: -25000, color: '#C5532F' } },
    { text: 'O' },
  ]);
  assert.deepEqual(normalizeParagraphs([{ runs: [{ text: 'normal', style: { baseline: 0 as number } }] }], element), [{ runs: [{ text: 'normal' }] }]);

  const scale = .625;
  const rendered = editorHtml(normalized, element, scale);
  assert.match(rendered, /<sup data-baseline="35000"[^>]*font-size:65%/);
  assert.match(rendered, /<sub data-baseline="-25000"[^>]*font-size:65%/);

  const roundtripped = normalizeParagraphs(readParagraphs(parseEditorDom(rendered), scale), element);
  assert.deepEqual(roundtripped, normalized);

  const editedDom = parseEditorDom(rendered.replace('Scale: 10', 'Range: 10'));
  const edited = normalizeParagraphs(readParagraphs(editedDom, scale), element);
  assert.equal(edited[0].runs[0].text, 'Range: 10');
  assert.deepEqual(edited[0].runs.slice(1), normalized[0].runs.slice(1));
  assert.deepEqual(edited[1], normalized[1]);

  const bareTags = parseEditorDom('<div><span>x<sup>2</sup> + y<sub>i</sub></span></div>');
  assert.deepEqual(normalizeParagraphs(readParagraphs(bareTags, 1), element), [
    { runs: [{ text: 'x' }, { text: '2', style: { baseline: 30000 } }, { text: ' + y' }, { text: 'i', style: { baseline: -25000 } }] },
  ]);
});

test('layoutText 按约 65% 字号缩放上下标字号与宽度、偏移实际 y 且保持行高', () => {
  const plain = makeElement({ id: 'plain_line', type: 'text', text: '103 H2O' });
  const scientific = makeElement({
    id: 'sci_line', type: 'text',
    paragraphs: [{ runs: [
      { text: '10' },
      { text: '-3', style: { baseline: 30000 } },
      { text: ' H' },
      { text: '2', style: { baseline: -25000 } },
      { text: 'O' },
    ] }],
  });
  const measure = (value: string, style: { fontSizePt: number }) => [...value].length * style.fontSizePt;
  const plainLayout = layoutText(plain, measure);
  const sciLayout = layoutText(scientific, measure);

  assert.equal(sciLayout.height, plainLayout.height);
  assert.equal(sciLayout.fragments.length, 5);
  const [base, sup, mid, sub, tail] = sciLayout.fragments;
  assert.equal(base.style.fontSizePt, 24);
  assert.ok(Math.abs(sup.style.fontSizePt - 24 * scriptFontScale) < 1e-6);
  assert.ok(Math.abs(sub.style.fontSizePt - 24 * scriptFontScale) < 1e-6);
  assert.ok(Math.abs(sup.width - 2 * 24 * scriptFontScale) < 1e-6);
  assert.ok(Math.abs(sub.width - 1 * 24 * scriptFontScale) < 1e-6);
  assert.ok(Math.abs(mid.x - (base.x + base.width + sup.width)) < 1e-6);
  assert.ok(Math.abs(tail.x - (sub.x + sub.width)) < 1e-6);
  assert.ok(Math.abs(sup.y - (base.y - 24 * 96 / 72 * .3)) < 1e-6);
  assert.ok(Math.abs(sub.y - (base.y + 24 * 96 / 72 * .25)) < 1e-6);
  assert.ok(sup.y < base.y && base.y < sub.y);

  const supOnly = makeElement({ id: 'sup_only', type: 'text', paragraphs: [{ runs: [{ text: '1', style: { baseline: 30000 } }] }] });
  assert.equal(layoutText(supOnly, measure).height, plainLayout.height);
});
