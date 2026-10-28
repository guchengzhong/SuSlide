import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, fullCrop, makeElement, newDeck, type ImageOptions, type Operation } from '@mappt/document';
import { exportPptx } from './index.ts';

test('图片原图字节、原生裁剪、适应留白和图框几何在 PPTX 中保留', async () => {
  const empty = newDeck('crop_export', '图片裁剪', 'slide');
  const options: ImageOptions[] = [{ crop: { x: .25, y: 0, width: .5, height: 1 }, fit: 'stretch' }, { crop: fullCrop, fit: 'contain' }, { crop: fullCrop, fit: 'cover' }];
  const ops: Operation[] = options.map((image, index) => ({ type: 'addElement', slideId: 'slide', element: makeElement({
    id: `picture_${index}`, type: 'image', assetId: 'asset', image, geometry: { x: 100 + index * 250, y: 200, width: 200, height: 100, rotation: 30 },
  }) }));
  const deck = applyBatch(empty, { idempotencyKey: 'crop', readSet: dependenciesFor(empty, ops), ops }).deck;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
  const bytes = await exportPptx(deck, new Map([['asset', { id: 'asset', mime: 'image/png', data: png }]]));
  const result = spawnSync('python3', ['-c', `
import io,sys,zipfile,base64,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));r=E.fromstring(z.read('ppt/slides/slide1.xml'))
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
pictures=r.findall('.//p:pic',ns);assert len(pictures)==3
ids=[e.get('id') for e in r.findall('.//p:cNvPr',ns)];assert len(ids)==len(set(ids))
for i,pic in enumerate(pictures):
 if i==1:
  frame=next(g for g in r.findall('.//p:grpSp',ns) if g.find('p:pic',ns) is not None)
  assert frame.find('p:sp/p:spPr/a:noFill',ns) is not None
  transform=frame.find('p:grpSpPr/a:xfrm',ns)
  child=pic.find('p:spPr/a:xfrm',ns)
  assert int(child.find('a:off',ns).get('x'))==50*9525
  assert int(child.find('a:ext',ns).get('cx'))==100*9525
 else: transform=pic.find('p:spPr/a:xfrm',ns)
 assert transform.get('rot')==str(30*60000)
 assert int(transform.find('a:off',ns).get('x'))==(100+i*250)*9525
 assert int(transform.find('a:ext',ns).get('cx'))==200*9525
 assert int(transform.find('a:ext',ns).get('cy'))==100*9525
crop=pictures[0].find('p:blipFill/a:srcRect',ns);assert crop.get('l')=='25000' and crop.get('r')=='25000'
assert pictures[1].find('p:blipFill/a:stretch/a:fillRect',ns) is not None
cover=pictures[2].find('p:blipFill/a:srcRect',ns);assert cover.get('t')=='25000' and cover.get('b')=='25000'
original=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==')
media=[name for name in z.namelist() if name.startswith('ppt/media/') and not name.endswith('/')]
assert media and all(z.read(name)==original for name in media)
`], { input: bytes, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
