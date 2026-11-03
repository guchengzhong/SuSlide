import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, makeElement, newDeck, planSelection, type Deck, type Operation } from '@mappt/document';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx, preservationIssues } from './roundtrip.ts';
import { ns, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==','base64');
const apply=(deck:Deck,ops:Operation[])=>applyBatch(deck,{idempotencyKey:'roundtrip',ops,readSet:dependenciesFor(deck,ops)});
async function fixture(){
  const empty=newDeck('fixture','Native source','slide');
  const chart=createChart('chart','bar',()=> 'series');chart.name='Complex chart';
  const original=apply(empty,[
    {type:'addElement',slideId:'slide',element:makeElement({id:'text',name:'Editable text',type:'text',text:'Original text',geometry:{x:100,y:100,width:400,height:100,rotation:0}})},
    {type:'addElement',slideId:'slide',element:makeElement({id:'box',name:'Editable box',type:'rect',geometry:{x:600,y:100,width:200,height:100,rotation:0}})},
    {type:'addElement',slideId:'slide',element:makeElement({id:'line',name:'Connected line',type:'line',connector:{start:{objectId:'box',anchor:'bottom'},end:{x:950,y:500},endArrow:true}})},
    {type:'addElement',slideId:'slide',element:chart},
    {type:'setNotes',slideId:'slide',notes:'Original notes'},
  ]).deck;
  const zip=await JSZip.loadAsync(await exportPptx(original,new Map()));
  const charts=Object.keys(zip.files).filter(p=>/^ppt\/charts\/chart\d+\.xml$/.test(p));
  for(const part of charts)zip.file(part,(await zip.file(part)!.async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/,'$1stacked"'));
  const bytes=await zip.generateAsync({type:'nodebuffer'});
  const result=await importPptx(bytes,{deckId:'imported',title:'Imported source',sourceId:'source',render:async requests=>requests.map(()=>({image:png.toString('base64')}))});
  return {bytes,...result,assets:new Map(result.assets.map(a=>[a.id,a as ImageAsset]))};
}
const named=(deck:Deck,name:string)=>deck.slides[0].elements.find(e=>e.name===name||e.name===name+' 文字')!;

test('PPTX 直接导入文字、形状和连接线，复杂图表映射保留；无修改导出字节一致',async()=>{
  const f=await fixture();assert.equal(f.deck.slides.length,1);assert.equal(named(f.deck,'text').text,'Original text');
  assert.equal(f.deck.slides[0].notes,'Original notes');assert.equal(f.source.warnings.length,1);
  assert.ok(f.source.slides[0].objects.some(o=>o.fallback&&o.objectIds.length===1));
  assert.equal((await exportPreservedPptx(f.deck,f.assets,f.bytes,f.source)).equals(f.bytes),true);
});

test('文字和图形移动回写保留原生图表与 XLSX，连接线可见位置同时更新',async()=>{
  const f=await fixture(),slideId=f.deck.slides[0].id,text=named(f.deck,'text'),box=named(f.deck,'box');
  const edited=apply(f.deck,[{type:'setRichText',slideId,objectId:text.id,paragraphs:[{runs:[{text:'Changed text',style:{bold:true,color:'#123456'}}]}]}]).deck;
  const moved=applyBatch(edited,{idempotencyKey:'move',...planSelection(edited,slideId,[box.id],{type:'move',dx:30,dy:20})}).deck;
  const bytes=await exportPreservedPptx(moved,f.assets,f.bytes,f.source),before=await JSZip.loadAsync(f.bytes),after=await JSZip.loadAsync(bytes);
  for(const name of Object.keys(before.files).filter(n=>!before.files[n].dir&&(/^ppt\/(charts|embeddings)\//.test(n)||n==='ppt/presentation.xml'))){assert.ok(after.file(name),name);assert.equal((await before.file(name)!.async('nodebuffer')).equals(await after.file(name)!.async('nodebuffer')),true,name)}
  const doc=await readXml(after,f.source.slides[0].part);
  assert.ok(doc.getElementsByTagNameNS(ns.a,'t').length);assert.match(doc.documentElement.textContent??'',/Changed text/);
  assert.equal(doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/chart','chart').length,1);
  const connection=doc.getElementsByTagNameNS(ns.p,'cxnSp')[0];assert.ok(connection);
  const off=child(child(child(connection,'spPr'),'xfrm'),'off')!;
  assert.equal(Number(off.getAttribute('x')),730*9525);assert.equal(Number(off.getAttribute('y')),220*9525);
  assert.ok(descendant(connection,'stCxn'));
});

test('新增图片资源和页面可导出，删除复杂图表清除不再引用的工作簿与图表部件',async()=>{
  const f=await fixture(),slideId=f.deck.slides[0].id,preview=f.deck.slides[0].elements.find(e=>e.officeFallback)!;
  f.assets.set('new_image',{id:'new_image',mime:'image/png',data:png});
  const edited=apply(f.deck,[{type:'deleteElement',slideId,objectId:preview.id},
    {type:'addElement',slideId,element:makeElement({id:'new_picture',type:'image',assetId:'new_image',image:{fit:'contain',crop:{x:0,y:0,width:1,height:1}}})},
    {type:'addSlide',slideId:'new_slide',name:'New slide',notes:'New notes',elements:[makeElement({id:'new_text',type:'text',text:'New page'})]},
  ]).deck;
  const zip=await JSZip.loadAsync(await exportPreservedPptx(edited,f.assets,f.bytes,f.source));
  assert.equal(Object.keys(zip.files).filter(n=>!zip.files[n].dir&&/^ppt\/(charts|embeddings)\//.test(n)).length,0);
  const presentation=await readXml(zip,f.source.presentationPart);assert.equal(presentation.getElementsByTagNameNS(ns.p,'sldId').length,2);
  for(const name of Object.keys(zip.files).filter(n=>!zip.files[n].dir&&n.endsWith('.xml'))){
    await readXml(zip,name);
    for(const r of await relationships(zip,name))if(!r.external)assert.ok(zip.file(resolvePart(name,r.target)),`${name} → ${r.target}`);
  }
  const page=await readXml(zip,'ppt/slides/mappt-new_slide.xml');assert.match(page.documentElement.textContent??'',/New page/);
  assert.equal(Array.from(descendant(page,'cSld')!.childNodes).find(n=>n.nodeType===1)?.nodeName,'p:bg');
});

test('复杂原生对象允许移动；裁剪/缩放与组合变更有明确限制，不静默丢弃源内容',async()=>{
  const f=await fixture(),slideId=f.deck.slides[0].id,preview=f.deck.slides[0].elements.find(e=>e.officeFallback)!;
  const moved=apply(f.deck,[{type:'setGeometry',slideId,objectId:preview.id,geometry:{x:preview.geometry.x+20}}]).deck;
  assert.deepEqual(preservationIssues(moved,f.source),[]);
  const bytes=await exportPreservedPptx(moved,f.assets,f.bytes,f.source);assert.ok(bytes.length);
  const resized=apply(f.deck,[{type:'setGeometry',slideId,objectId:preview.id,geometry:{width:preview.geometry.width*.9}}]).deck;
  assert.ok(preservationIssues(resized,f.source).length);
  await assert.rejects(()=>exportPreservedPptx(resized,f.assets,f.bytes,f.source),/部分修改暂不支持保真导出/);
});

test('移动导入组合时同步原生组合外框，WPS 的选择框与成员位置一致',async()=>{
  const base=newDeck('group_fixture','Group source','slide');
  const built=apply(base,[...['a','b'].map((id,i):Operation=>({type:'addElement',slideId:'slide',element:makeElement({id,type:'rect',geometry:{x:100+i*200,y:120,width:100,height:80,rotation:0}})})),{type:'groupElements',slideId:'slide',groupId:'group',name:'Native group',objectIds:['a','b']}]).deck;
  const original=await exportPptx(built,new Map()),imported=await importPptx(original,{deckId:'imported',title:'Imported group',sourceId:'source'}),slide=imported.deck.slides[0];
  const moved=applyBatch(imported.deck,{idempotencyKey:'group_move',...planSelection(imported.deck,slide.id,[slide.groups![0].id],{type:'move',dx:30,dy:20})}).deck;
  const before=await readXml(await JSZip.loadAsync(original),'ppt/slides/slide1.xml'),after=await readXml(await JSZip.loadAsync(await exportPreservedPptx(moved,new Map(),original,imported.source)),'ppt/slides/slide1.xml');
  const offset=(doc:Document)=>child(child(child(doc.getElementsByTagNameNS(ns.p,'grpSp')[0],'grpSpPr'),'xfrm'),'off')!;
  assert.equal(Number(offset(after).getAttribute('x'))-Number(offset(before).getAttribute('x')),30*9525);
  assert.equal(Number(offset(after).getAttribute('y'))-Number(offset(before).getAttribute('y')),20*9525);
});

test('原生锁定和隐藏状态进入模型，首张页面的已锁定组合无需先解锁导入',async()=>{
  const base=newDeck('protected','Protected source','slide');
  const built=apply(base,[...['a','b'].map((id):Operation=>({type:'addElement',slideId:'slide',element:makeElement({id,type:'rect'})})),
    {type:'groupElements',slideId:'slide',groupId:'g',name:'Protected group',objectIds:['a','b']},
    {type:'setObjectState',slideId:'slide',objectId:'a',state:{locked:true,hidden:true}},
  ]).deck;
  const bytes=await exportPptx(built,new Map()),result=await importPptx(bytes,{deckId:'imported',title:'Protected import',sourceId:'source'});
  assert.equal(result.deck.slides[0].groups?.length,1);
  assert.equal(result.deck.slides[0].elements.find(e=>e.name==='a')?.hidden,true);
  assert.equal(result.deck.slides[0].elements.find(e=>e.name==='a')?.locked,true);
  assert.equal((await exportPreservedPptx(result.deck,new Map(),bytes,result.source)).equals(bytes),true);
});

test('伪造 ZIP 解压长度不能绕过读取上限或产生半份导入',async()=>{
  const f=await fixture(),forged=Buffer.from(f.bytes),end=forged.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  let position=forged.readUInt32LE(end+16),changed=false;
  while(forged.readUInt32LE(position)===0x02014b50){const length=forged.readUInt16LE(position+28),extra=forged.readUInt16LE(position+30),comment=forged.readUInt16LE(position+32),name=forged.subarray(position+46,position+46+length).toString();if(name==='ppt/slides/slide1.xml'){forged.writeUInt32LE(1,position+24);changed=true;break}position+=46+length+extra+comment}
  assert.equal(changed,true);
  await assert.rejects(()=>importPptx(forged,{deckId:'bad',title:'Bad ZIP',sourceId:'bad_source'}),/解压后超出支持范围|长度或校验和无效/);
});

test('导入文本的隐藏与锁定写入原生状态，不能被当成单纯文字变化忽略',async()=>{
  const f=await fixture(),slide=f.deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  const changed=apply(f.deck,[{type:'setObjectState',slideId:slide.id,objectId:text.id,state:{hidden:true,locked:true}}]).deck;
  const zip=await JSZip.loadAsync(await exportPreservedPptx(changed,f.assets,f.bytes,f.source)),doc=await readXml(zip,f.source.slides[0].part);
  const shape=Array.from(doc.getElementsByTagNameNS(ns.p,'sp')).find(e=>e.textContent?.includes('Original text'))!;
  assert.equal(descendant(shape,'cNvPr')?.getAttribute('hidden'),'1');assert.equal(descendant(shape,'spLocks')?.getAttribute('noMove'),'1');
});

test('不同物理尺寸的宽屏文稿统一到画布后，字号、行距、描边及回写尺寸保持一致',async()=>{
  const base=newDeck('physical','Physical dimensions','slide'),element=makeElement({id:'text',type:'text',text:'Physical size',geometry:{x:100,y:100,width:400,height:100,rotation:0}});
  element.style.fontSizePt=18;
  const zip=await JSZip.loadAsync(await exportPptx(apply(base,[{type:'addElement',slideId:'slide',element}]).deck,new Map()));
  for(const name of Object.keys(zip.files).filter(n=>n.endsWith('.xml'))){let xml=await zip.file(name)!.async('string');
    xml=xml.replace(/\bsz="(\d+)"/g,(_,n)=>`sz="${Number(n)*.75}"`).replace(/(<a:spcPts\b[^>]*val=")(\d+)"/g,(_,prefix,n)=>prefix+Number(n)*.75+'"');
    if(name==='ppt/presentation.xml')xml=xml.replace(/(<p:sldSz\b[^>]*cx=")(\d+)" cy="(\d+)"/,(_,prefix,w,h)=>prefix+Number(w)*.75+'" cy="'+Number(h)*.75+'"');
    if(name==='ppt/slides/slide1.xml')xml=xml.replace(/(<a:(?:off|ext)\b[^>]*)(?:\/>|>)/g,tag=>tag.replace(/\b(x|y|cx|cy)="(\d+)"/g,(_,key,n)=>`${key}="${Number(n)*.75}"`));
    zip.file(name,xml);
  }
  const bytes=await zip.generateAsync({type:'nodebuffer'}),result=await importPptx(bytes,{deckId:'imported',title:'Smaller physical page',sourceId:'source'}),slide=result.deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  assert.ok(Math.abs(text.style.fontSizePt-18)<.001);assert.ok(Math.abs(text.geometry.x-100)<.001);assert.ok(Math.abs(text.paragraphs![0].lineHeight!-1.2)<.001);
  const rect=makeElement({id:'new_rect',type:'rect'});rect.style.strokeWidth=2;
  const edited=apply(result.deck,[{type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Edited physical size'}],lineHeight:1.2}]},{type:'addElement',slideId:slide.id,element:rect}]).deck;
  const output=await readXml(await JSZip.loadAsync(await exportPreservedPptx(edited,new Map(),bytes,result.source)),'ppt/slides/slide1.xml');
  const shape=Array.from(output.getElementsByTagNameNS(ns.p,'sp')).find(n=>n.textContent?.includes('Edited physical size'))!;
  assert.equal(Number(descendant(shape,'rPr')?.getAttribute('sz')),1350);assert.equal(Number(descendant(shape,'spcPts')?.getAttribute('val')),1620);
  const added=Array.from(output.getElementsByTagNameNS(ns.p,'sp')).find(n=>descendant(n,'cNvPr')?.getAttribute('name')==='new_rect')!;
  assert.ok(Math.abs(Number(descendant(added,'ln')?.getAttribute('w'))-2*9525*.75)<=1);
});

test('编辑文字时保留源包中未识别、原本未挂到关系图上的附加部件',async()=>{
  const f=await fixture(),zip=await JSZip.loadAsync(f.bytes),extra=Buffer.from('Owned extension data');zip.file('custom/unreferenced.bin',extra);
  const types=await readXml(zip,'[Content_Types].xml'),type=types.createElementNS(ns.ct,'Override');type.setAttribute('PartName','/custom/unreferenced.bin');type.setAttribute('ContentType','application/octet-stream');types.documentElement.appendChild(type);zip.file('[Content_Types].xml',serializeXml(types));
  const original=await zip.generateAsync({type:'nodebuffer'}),slide=f.deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  const changed=apply(f.deck,[{type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Keep source extensions'}]}]}]).deck;
  const output=await JSZip.loadAsync(await exportPreservedPptx(changed,f.assets,original,f.source));
  assert.ok(output.file('custom/unreferenced.bin'));assert.equal((await output.file('custom/unreferenced.bin')!.async('nodebuffer')).equals(extra),true);
});

test('超链接随未修改对象和几何移动保留，文字改写会明确报告无法保留链接',async()=>{
  const f=await fixture(),zip=await JSZip.loadAsync(f.bytes),doc=await readXml(zip,'ppt/slides/slide1.xml'),rels=await readXml(zip,'ppt/slides/_rels/slide1.xml.rels');
  const link=doc.createElementNS(ns.a,'a:hlinkClick');link.setAttributeNS(ns.r,'r:id','link1');descendant(doc,'rPr')!.appendChild(link);
  const relationship=rels.createElementNS(ns.rel,'Relationship');relationship.setAttribute('Id','link1');relationship.setAttribute('Type',ns.r+'/hyperlink');relationship.setAttribute('Target','https://example.invalid/owned');relationship.setAttribute('TargetMode','External');rels.documentElement.appendChild(relationship);
  zip.file('ppt/slides/slide1.xml',serializeXml(doc));zip.file('ppt/slides/_rels/slide1.xml.rels',serializeXml(rels));const bytes=await zip.generateAsync({type:'nodebuffer'});
  const imported=await importPptx(bytes,{deckId:'linked',title:'Linked source',sourceId:'linked_source',render:async items=>items.map(()=>({image:png.toString('base64')}))}),assets=new Map(imported.assets.map(a=>[a.id,a])),slide=imported.deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  const moved=apply(imported.deck,[{type:'setGeometry',slideId:slide.id,objectId:text.id,geometry:{x:text.geometry.x+20}}]).deck;
  const output=await JSZip.loadAsync(await exportPreservedPptx(moved,assets,bytes,imported.source));assert.match(await output.file('ppt/slides/slide1.xml')!.async('string'),/hlinkClick/);
  assert.equal((await relationships(output,'ppt/slides/slide1.xml')).find(r=>r.id==='link1')?.target,'https://example.invalid/owned');
  const edited=apply(imported.deck,[{type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Changed linked text'}]}]}]).deck;
  assert.ok(preservationIssues(edited,imported.source).some(i=>i.message.includes('超链接')));
  await assert.rejects(()=>exportPreservedPptx(edited,assets,bytes,imported.source),/部分修改暂不支持保真导出/);
});

test('小字段落导出和再次导入时保持自身字号与行距',async()=>{
  const base=newDeck('paragraphs','Paragraph sizing','slide'),element=makeElement({id:'text',type:'text',paragraphs:[{runs:[{text:'Heading'}]},{runs:[{text:'Smaller body',style:{fontSizePt:12}}]}]});
  const bytes=await exportPptx(apply(base,[{type:'addElement',slideId:'slide',element}]).deck,new Map()),doc=await readXml(await JSZip.loadAsync(bytes),'ppt/slides/slide1.xml');
  const paragraphs=Array.from(doc.getElementsByTagNameNS(ns.a,'p'));assert.equal(descendant(paragraphs[1],'spcPts')?.getAttribute('val'),'1440');
  const result=await importPptx(bytes,{deckId:'imported',title:'Paragraph import',sourceId:'source'}),text=result.deck.slides[0].elements.find(e=>e.type==='text')!;
  assert.equal(text.paragraphs![1].runs[0].style?.fontSizePt,12);assert.equal(text.paragraphs![1].lineHeight,1.2);
});

test('Office 布尔属性的 true 写法同样保留粗体和斜体',async()=>{
  const base=newDeck('boolean','Boolean formatting','slide'),element=makeElement({id:'text',type:'text',text:'Boolean formatting'});element.style.bold=true;element.style.italic=true;
  const zip=await JSZip.loadAsync(await exportPptx(apply(base,[{type:'addElement',slideId:'slide',element}]).deck,new Map()));
  zip.file('ppt/slides/slide1.xml',(await zip.file('ppt/slides/slide1.xml')!.async('string')).replace(/\bb="1"/g,'b="true"').replace(/\bi="1"/g,'i="true"'));
  const imported=await importPptx(await zip.generateAsync({type:'nodebuffer'}),{deckId:'imported',title:'Boolean import',sourceId:'source'}),text=imported.deck.slides[0].elements.find(e=>e.type==='text')!;
  assert.equal(text.paragraphs![0].runs[0].style?.bold,true);assert.equal(text.paragraphs![0].runs[0].style?.italic,true);
});

test('修改复杂背景中的独立文字时保留原生渐变，不能因文字位移静默把背景栅格化',async()=>{
  const base=newDeck('gradient','Gradient label','slide'),bytes=await exportPptx(apply(base,[{type:'addElement',slideId:'slide',element:makeElement({id:'label',type:'text',text:'Editable label'})}]).deck,new Map()),zip=await JSZip.loadAsync(bytes);
  zip.file('ppt/slides/slide1.xml',(await zip.file('ppt/slides/slide1.xml')!.async('string')).replace('<a:noFill/>','<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:srgbClr val="225588"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill>'));
  const original=await zip.generateAsync({type:'nodebuffer'}),imported=await importPptx(original,{deckId:'imported',title:'Gradient import',sourceId:'source',render:async requests=>requests.map(()=>({image:png.toString('base64')}))}),assets=new Map(imported.assets.map(a=>[a.id,a])),slide=imported.deck.slides[0],text=slide.elements.find(e=>e.type==='text')!;
  assert.ok(slide.elements.some(e=>e.officeFallback));
  const edited=apply(imported.deck,[{type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Changed label'}]}]}]).deck;
  const output=await readXml(await JSZip.loadAsync(await exportPreservedPptx(edited,assets,original,imported.source)),'ppt/slides/slide1.xml');
  assert.ok(descendant(output,'gradFill'));assert.equal(output.getElementsByTagNameNS(ns.p,'pic').length,0);assert.match(output.documentElement.textContent??'',/Changed label/);
  const moved=apply(imported.deck,[{type:'setGeometry',slideId:slide.id,objectId:text.id,geometry:{x:text.geometry.x+40}}]).deck;
  await assert.rejects(()=>exportPreservedPptx(moved,assets,original,imported.source),/复杂原生对象/);
});

test('原生对象 ID 冲突时拒绝建立可能写错对象的映射',async()=>{
  const f=await fixture(),zip=await JSZip.loadAsync(f.bytes),doc=await readXml(zip,'ppt/slides/slide1.xml');
  const shapes=Array.from(doc.getElementsByTagNameNS(ns.p,'sp'));descendant(shapes[1],'cNvPr')!.setAttribute('id',descendant(shapes[0],'cNvPr')!.getAttribute('id')!);
  zip.file('ppt/slides/slide1.xml',serializeXml(doc));
  await assert.rejects(()=>zip.generateAsync({type:'nodebuffer'}).then(data=>importPptx(data,{deckId:'invalid',title:'Invalid mapping',sourceId:'source',render:async items=>items.map(()=>({image:png.toString('base64')}))})),/原生对象 ID/);
});
