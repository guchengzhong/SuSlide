import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, dependenciesFor, hasRichFormatting, layoutText, listMarkers, makeElement, newDeck, normalizeParagraphs, plainText, richTextSchema, type Operation, type TextParagraph } from './index.ts';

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
