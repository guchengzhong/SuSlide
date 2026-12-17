import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';
import JSZip from 'jszip';
import { ns, readXml } from './archive.ts';

test('常用几何图形将中英文多行标签保存在同一原生对象内', async () => {
  const seed = newDeck('labels','Labels','first');
  const shapes = ['rect','roundRect','ellipse','triangle'] as const;
  const ops: Operation[] = shapes.map(type => ({
    type:'addElement',slideId:'first',element:makeElement({id:'label_'+type,type,paragraphs:[
      {runs:[{text:'原生标签', style:{bold:true,color:'#8C1717'}}]},
      {runs:[{text:'Office', style:{italic:true,fontSizePt:16}}]},
    ]}),
  }));
  const deck = applyBatch(seed,{idempotencyKey:'labels',ops,readSet:dependenciesFor(seed,ops)}).deck;
  const xml = await readXml(await JSZip.loadAsync(await exportPptx(deck,new Map())),'ppt/slides/slide1.xml');
  const objects = Array.from(xml.getElementsByTagNameNS(ns.p,'sp'));
  assert.equal(objects.length,shapes.length);
  for (const [index, shape] of objects.entries()) {
    assert.equal(shape.getElementsByTagNameNS(ns.a,'prstGeom')[0].getAttribute('prst'),shapes[index]);
    assert.deepEqual(Array.from(shape.getElementsByTagNameNS(ns.a,'t'), node => node.textContent),['原生标签','Office']);
    const runs = Array.from(shape.getElementsByTagNameNS(ns.a, 'rPr'));
    assert.equal(runs[0].getAttribute('b'),'1');
    assert.equal(runs[0].getElementsByTagNameNS(ns.a,'srgbClr')[0].getAttribute('val'),'8C1717');
    assert.equal(runs[1].getAttribute('i'),'1');
    assert.equal(runs[1].getAttribute('sz'),'1600');
  }
});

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
assert paragraphs[0].find('a:pPr/a:lnSpc/a:spcPts',ns).get('val')=='5400'
assert paragraphs[0].find('a:pPr/a:lnSpc/a:spcPct',ns) is None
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

test('富文本可显式取消整框粗体、斜体和下划线，其他片段仍继承原样式', async () => {
  const empty = newDeck('run_overrides', '代码高亮', 'slide');
  const element = makeElement({ id: 'code', type: 'text', paragraphs: [{ runs: [
    { text: 'import' },
    { text: ' plain', style: { bold: false, italic: false, underline: false, color: '#000000' } },
    { text: ' keyword' },
  ] }] });
  Object.assign(element.style, { bold: true, italic: true, underline: true, color: '#7855A0' });
  const ops: Operation[] = [{ type: 'addElement', slideId: 'slide', element }];
  const deck = applyBatch(empty, { idempotencyKey: 'runs', readSet: dependenciesFor(empty, ops), ops }).deck;
  const result = spawnSync('python3', ['-c', `
import io,sys,zipfile,xml.etree.ElementTree as E
r=E.fromstring(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('ppt/slides/slide1.xml'))
ns={'a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
runs=r.findall('.//a:r',ns)
assert [run.find('a:t',ns).text for run in runs]==['import',' plain',' keyword']
for index in [0,2]:
    p=runs[index].find('a:rPr',ns)
    assert p.get('b')=='1' and p.get('i')=='1' and p.get('u')=='sng',p.attrib
p=runs[1].find('a:rPr',ns)
assert p.get('b','0')=='0' and p.get('i','0')=='0' and p.get('u','none')=='none',p.attrib
assert p.find('a:solidFill/a:srgbClr',ns).get('val')=='000000'
`], { input: await exportPptx(deck, new Map()), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
