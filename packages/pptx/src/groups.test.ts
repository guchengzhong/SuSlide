import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';

test('原生组合包含文字、旋转形状和图片，保留关系、层级、子对象坐标及唯一 ID', async () => {
  const empty = newDeck('export_groups', '组合导出', 'slide');
  const elements = [makeElement({ id: 'before', type: 'rect' }),
    makeElement({ id: 'text', type: 'text', text: '组内中文 & <可编辑>' }),
    makeElement({ id: 'shape', type: 'ellipse', geometry: { x: 300, y: 200, width: 160, height: 100, rotation: 37 } }),
    makeElement({ id: 'picture', type: 'image', assetId: 'asset', geometry: { x: 600, y: 200, width: 100, height: 100, rotation: 0 } }),
    makeElement({ id: 'after', type: 'rect' })];
  const ops: Operation[] = [...elements.map(element => ({ type: 'addElement' as const, slideId: 'slide', element })),
    { type: 'groupElements', slideId: 'slide', groupId: 'group', name: '组合 & 图文', objectIds: ['text', 'shape', 'picture'] }];
  const deck = applyBatch(empty, { idempotencyKey: 'export', readSet: dependenciesFor(empty, ops), ops }).deck;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const bytes = await exportPptx(deck, new Map([['asset', { id: 'asset', mime: 'image/png', data: png }]]));
  const check = spawnSync('python3', ['-c', `
import io,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
r=E.fromstring(z.read('ppt/slides/slide1.xml'))
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
tree=r.find('.//p:spTree',ns)
assert [node.tag.rsplit('}',1)[-1] for node in list(tree)[2:]] == ['sp','grpSp','sp']
group=tree.find('p:grpSp',ns)
assert group.find('p:nvGrpSpPr/p:cNvPr',ns).get('name') == 'group'
assert group.find('p:nvGrpSpPr/p:cNvPr',ns).get('descr') == '组合 & 图文'
assert len(group.findall('p:sp',ns)) == 2 and len(group.findall('p:pic',ns)) == 1
assert '组内中文 & <可编辑>' in ''.join(node.text or '' for node in group.findall('.//a:t',ns))
shape=next(node for node in group.findall('p:sp',ns) if node.find('p:nvSpPr/p:cNvPr',ns).get('name')=='shape')
transform=shape.find('p:spPr/a:xfrm',ns)
assert transform.get('rot') == str(37*60000)
assert int(transform.find('a:off',ns).get('x')) == 300*9525
gt=group.find('p:grpSpPr/a:xfrm',ns)
assert gt.find('a:off',ns).attrib == gt.find('a:chOff',ns).attrib
assert gt.find('a:ext',ns).attrib == gt.find('a:chExt',ns).attrib
ids=[node.get('id') for node in r.findall('.//p:cNvPr',ns)]
assert len(ids)==len(set(ids))
embed=group.find('.//a:blip',ns).get('{'+ns['r']+'}embed')
rels=E.fromstring(z.read('ppt/slides/_rels/slide1.xml.rels'))
assert any(node.get('Id')==embed and '/image' in node.get('Type','') for node in rels)
assert any(name.startswith('ppt/media/') for name in z.namelist())
`], { input: bytes, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});
