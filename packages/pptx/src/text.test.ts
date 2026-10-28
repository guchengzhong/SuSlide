import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';

test('原生 PPTX 保留混合字体/字号/颜色、段落对齐、列表编号/缩进和垂直对齐', async () => {
  const empty = newDeck('rich_export', '富文本', 'slide');
  const element = makeElement({ id: 'rich', type: 'text', paragraphs: [
    { runs: [{ text: '普通', style: { bold: false } }, { text: '重点', style: { bold: true, italic: true, underline: true, color: '#C5532F', fontSizePt: 36 } }], align: 'center', lineHeight: 1.5 },
    { runs: [{ text: '项目要点' }], list: 'bullet', level: 1 },
    { runs: [{ text: '编号一' }], list: 'number' }, { runs: [{ text: '编号二' }], list: 'number' },
    { runs: [{ text: '缩进正文' }], indentPt: 24, spaceAfterPt: 6 },
  ] });
  element.style.valign = 'middle';
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }];
  const deck = applyBatch(empty, { idempotencyKey: 'rich', readSet: dependenciesFor(empty, ops), ops }).deck;
  const bytes = await exportPptx(deck, new Map());
  const result = spawnSync('python3', ['-c', `
import io,sys,zipfile,xml.etree.ElementTree as E
r=E.fromstring(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('ppt/slides/slide1.xml'))
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
paragraphs=r.findall('.//p:txBody/a:p',ns)
assert len(paragraphs)==5,len(paragraphs)
assert r.find('.//a:bodyPr',ns).get('anchor')=='ctr'
assert paragraphs[0].find('a:pPr',ns).get('algn')=='ctr'
assert paragraphs[0].find('a:pPr/a:lnSpc/a:spcPct',ns).get('val')=='150000'
run=next(n for n in paragraphs[0].findall('a:r',ns) if n.find('a:t',ns).text=='重点')
rp=run.find('a:rPr',ns)
assert rp.get('b')=='1' and rp.get('i')=='1' and rp.get('u')=='sng' and rp.get('sz')=='3600'
assert rp.find('a:solidFill/a:srgbClr',ns).get('val')=='C5532F'
assert paragraphs[1].find('a:pPr/a:buChar',ns) is not None
assert paragraphs[1].find('a:pPr',ns).get('lvl')=='1'
assert int(paragraphs[1].find('a:pPr',ns).get('marL'))==36*12700
assert paragraphs[2].find('a:pPr/a:buAutoNum',ns).get('startAt')=='1'
assert paragraphs[3].find('a:pPr/a:buAutoNum',ns).get('startAt')=='2'
assert int(paragraphs[4].find('a:pPr',ns).get('marL'))==24*12700
`], { input: bytes, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('原生文本导出保留空段落', async () => {
  const empty = newDeck('empty_paragraph', '空段落', 'slide');
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', paragraphs: [
    { runs: [{ text: '第一段' }] }, { runs: [{ text: '' }] }, { runs: [{ text: '第三段' }] },
  ] }) }];
  const deck = applyBatch(empty, { idempotencyKey: 'empty', readSet: dependenciesFor(empty, ops), ops }).deck;
  const result = spawnSync('python3', ['-c', 'import io,sys,zipfile,xml.etree.ElementTree as E;r=E.fromstring(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read("ppt/slides/slide1.xml"));ns={"a":"http://schemas.openxmlformats.org/drawingml/2006/main"};assert len(r.findall(".//a:p",ns))==3'], { input: await exportPptx(deck, new Map()), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
