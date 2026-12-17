import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { applyBatch, dependenciesFor, makeElement, newDeck, type Operation } from '@suslide/document';
import { exportPptx } from './index.ts';

test('矢量路径、透明描边框和双端箭头导出为原生 Office 几何，文字不栅格化',async()=>{
  const empty=newDeck('vector_export','矢量导出','slide'),vector=makeElement({id:'icon',type:'path',path:[{fill:true,stroke:true,commands:[{type:'M',x:0,y:0},{type:'C',x1:.25,y1:0,x2:.75,y2:1,x:1,y:1},{type:'L',x:0,y:1},{type:'Z'}]}]}),border=makeElement({id:'border',type:'rect'});
  border.style.fillOpacity=0;border.style.strokeWidth=2;vector.style.fill='#FF0000';
  const ops:Operation[]=[{type:'addElement',slideId:'slide',element:vector},{type:'addElement',slideId:'slide',element:border},{type:'addElement',slideId:'slide',element:makeElement({id:'arrow',type:'line',connector:{start:{x:20,y:50},end:{x:200,y:100},startArrow:true,endArrow:true}})},{type:'addElement',slideId:'slide',element:makeElement({id:'text',type:'text',text:'独立文字'})},{type:'groupElements',slideId:'slide',groupId:'group',name:'图标与背景',objectIds:['icon','border']}];
  const deck=applyBatch(empty,{idempotencyKey:'setup',readSet:dependenciesFor(empty,ops),ops}).deck;
  const checked=spawnSync('python3',['-c',`
import io,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));r=E.fromstring(z.read('ppt/slides/slide1.xml'))
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
objects={n.find('p:nvSpPr/p:cNvPr',ns).get('name'):n for n in r.findall('.//p:sp',ns)}
path=objects['icon'].find('p:spPr/a:custGeom/a:pathLst/a:path',ns)
assert path is not None and path.get('fill')=='norm'
curve=path.find('a:cubicBezTo',ns);assert len(curve)==3 and curve[0].get('x')=='25000'
assert objects['icon'].find('p:spPr/a:solidFill/a:srgbClr',ns).get('val')=='FF0000'
assert objects['border'].find('p:spPr/a:solidFill/a:srgbClr/a:alpha',ns).get('val')=='0'
assert r.find('.//p:cxnSp/p:spPr/a:ln/a:headEnd',ns).get('type')=='triangle'
assert r.find('.//p:cxnSp/p:spPr/a:ln/a:tailEnd',ns).get('type')=='triangle'
assert '独立文字' in ''.join(r.itertext()) and not r.findall('.//p:pic',ns)
assert len(r.findall('.//p:grpSp',ns))==1
`],{input:await exportPptx(deck,new Map()),encoding:'utf8'});
  assert.equal(checked.status,0,checked.stderr);
});
