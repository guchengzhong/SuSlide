import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import { addPresentationComments, type PresentationComment } from './comments.ts';
const comment = (values: Partial<PresentationComment> = {}): PresentationComment => ({ slideId: 'first', threadId: 'discussion', text: '中文 & <建议>\n第二行', authorId: 'a', authorName: '甲 & "成员"', createdAt: '2026-10-29T06:03:27.357Z', resolved: false, reply: false, rootText: '原始建议', ...values });
test('评论使用原生作者和评论部件，中文/换行/特殊字符与跨页作者序号保留，不添加正文形状', async () => {
  const base = newDeck('comment_export', '原生评论', 'first');
  const ops: Operation[] = [{ type: 'addElement', slideId: 'first', element: makeElement({ id: 'title', type: 'text', text: '正式正文' }) }, { type: 'addSlide', slideId: 'second', name: '第二页', elements: [] }];
  const deck = applyBatch(base, { idempotencyKey: 'seed_comments', readSet: dependenciesFor(base, ops), ops }).deck;
  const plain = await JSZip.loadAsync(await exportPptx(deck, new Map()));
  assert.equal(plain.file('ppt/commentAuthors.xml'), null);
  const zip = await JSZip.loadAsync(await exportPptx(deck, new Map(), [comment(), comment({ authorId: 'b', authorName: '乙', text: '回复\n第二行', reply: true, resolved: true }), comment({ slideId: 'second', text: '另一页', threadId: 'other' }), comment({ slideId: 'removed', text: '不应导出' })]));
  const authors = await zip.file('ppt/commentAuthors.xml')!.async('string'), first = await zip.file('ppt/comments/comment1.xml')!.async('string'), second = await zip.file('ppt/comments/comment2.xml')!.async('string');
  assert.match(authors, /name="甲 &amp; &quot;成员&quot;"[^>]*lastIdx="2"/);
  assert.match(authors, /name="乙"[^>]*lastIdx="1"/); assert.equal([...authors.matchAll(/<p:cmAuthor /g)].length, 2);
  assert.match(first, /中文 &amp; &lt;建议&gt;&#10;第二行/); assert.match(first, /【已解决】回复讨论 1：原始建议&#10;回复&#10;第二行/);
  assert.match(first, /authorId="1" dt="2026-10-29T06:03:27.357Z" idx="1"/); assert.match(second, /authorId="1"[^>]*idx="2"/);
  assert.equal([...first.matchAll(/<p:cm /g)].length, 2); assert.doesNotMatch(first + second, /不应导出/);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  for (const [path, part] of [['ppt/_rels/presentation.xml.rels', 'commentAuthors.xml'], ['ppt/slides/_rels/slide1.xml.rels', '../comments/comment1.xml'], ['ppt/slides/_rels/slide2.xml.rels', '../comments/comment2.xml']]) {
    const rels = await zip.file(path)!.async('string'), ids = [...rels.matchAll(/\bId="([^"]+)"/g)].map(m => m[1]); assert.equal(ids.length, new Set(ids).size); assert.ok(rels.includes(`Target="${part}"`));
  }
  assert.match(types, /PartName="\/ppt\/commentAuthors.xml" ContentType="application\/vnd.openxmlformats-officedocument.presentationml.commentAuthors\+xml"/);
  assert.match(types, /PartName="\/ppt\/comments\/comment1.xml" ContentType="application\/vnd.openxmlformats-officedocument.presentationml.comments\+xml"/);
  for (const n of [1, 2]) assert.equal(await zip.file(`ppt/slides/slide${n}.xml`)!.async('string'), await plain.file(`ppt/slides/slide${n}.xml`)!.async('string'));
});

test('独立评论写入入口保留原包，且与标准导出的评论部件一致', async () => {
  const deck = newDeck('comment_adapter', '批注', 'first');
  const original = await exportPptx(deck, new Map());
  assert.strictEqual(await addPresentationComments(original, deck, []), original);
  assert.strictEqual(await addPresentationComments(original, deck, [comment({ slideId: 'removed' })]), original);

  const posts = [comment(), comment({ authorId: 'b', authorName: '乙', reply: true, text: '回复' })];
  const separate = await JSZip.loadAsync(await addPresentationComments(original, deck, posts));
  const combined = await JSZip.loadAsync(await exportPptx(deck, new Map(), posts));
  for (const name of ['ppt/commentAuthors.xml', 'ppt/comments/comment1.xml', '[Content_Types].xml',
    'ppt/_rels/presentation.xml.rels', 'ppt/slides/_rels/slide1.xml.rels']) {
    assert.deepEqual(await separate.file(name)!.async('nodebuffer'), await combined.file(name)!.async('nodebuffer'), name);
  }
});
