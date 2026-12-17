import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';

test('PPTX 保留隐藏对象的内容和原生标记，组合/形状/图片保留几何锁定', async () => {
  const empty = newDeck('state_export', '隐藏与锁定', 'slide');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const assets = new Map([['asset', { id: 'asset', mime: 'image/png', data: png }]]);
  const ops: Operation[] = [
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'text', type: 'text', text: '隐藏后仍保留的中文' }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'shape', type: 'rect' }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'picture', type: 'image', assetId: 'asset', hidden: true, locked: true }) },
    { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '受保护组合', objectIds: ['text', 'shape'] },
    { type: 'setObjectState', slideId: 'slide', objectId: 'text', state: { hidden: true } },
    { type: 'setObjectState', slideId: 'slide', objectId: 'shape', state: { locked: true } },
  ];
  const deck = applyBatch(empty, { idempotencyKey: 'state_export', readSet: dependenciesFor(empty, ops), ops }).deck;
  const bytes = await exportPptx(deck, assets);
  const check = spawnSync('python3', ['-c', `
import io,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));r=E.fromstring(z.read('ppt/slides/slide1.xml'))
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
group=r.find('.//p:grpSp',ns)
assert group.find('p:nvGrpSpPr/p:cNvGrpSpPr/a:grpSpLocks',ns).get('noMove')=='1'
text=next(e for e in group.findall('p:sp',ns) if e.find('p:nvSpPr/p:cNvPr',ns).get('name')=='text')
assert text.find('p:nvSpPr/p:cNvPr',ns).get('hidden')=='1'
assert '隐藏后仍保留的中文' in ''.join(e.text or '' for e in text.findall('.//a:t',ns))
shape=next(e for e in group.findall('p:sp',ns) if e.find('p:nvSpPr/p:cNvPr',ns).get('name')=='shape')
assert shape.find('p:nvSpPr/p:cNvSpPr/a:spLocks',ns).get('noResize')=='1'
picture=r.find('.//p:pic',ns)
assert picture.find('p:nvPicPr/p:cNvPr',ns).get('hidden')=='1'
assert picture.find('p:nvPicPr/p:cNvPicPr/a:picLocks',ns).get('noRot')=='1'
`], { input: bytes, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const onlyHidden = newDeck('only_hidden', '无组合的隐藏对象', 'slide');
  const add: Operation[] = [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'hidden', type: 'text', text: '仍可恢复显示', hidden: true }) }];
  const plain = applyBatch(onlyHidden, { idempotencyKey: 'plain', readSet: dependenciesFor(onlyHidden, add), ops: add }).deck;
  const result = spawnSync('python3', ['-c', 'import io,sys,zipfile,xml.etree.ElementTree as E;r=E.fromstring(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read("ppt/slides/slide1.xml"));assert any(e.get("hidden")=="1" for e in r.iter());assert "仍可恢复显示" in "".join(r.itertext())'], { input: await exportPptx(plain, new Map()), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
