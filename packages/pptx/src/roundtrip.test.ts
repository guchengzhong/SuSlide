import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { applyBatch, createChart, dependenciesFor, layoutText, makeElement, newDeck, normalizeParagraphs, planSelection, scriptFontScale, textParagraphs, type Deck, type Operation } from '@suslide/document';
import { html as editorHtml, readParagraphs } from '../../../apps/web/src/TextEditor.tsx';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx, preservationIssues } from './roundtrip.ts';
import { ns, parseXml, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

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
  const untouched = await exportPreservedPptx(f.deck, async () => assert.fail('未修改的源文件无需读取图片'), f.bytes, f.source);
  assert.deepEqual(untouched, f.bytes);
});

test('保真导出仅生成变更页，并将新备注关联到其实际源页', async () => {
  const fixture = newDeck('partial', 'Partial export', 'photo_page');
  const assets = new Map([['photo', { id:'photo', mime:'image/png', data:png }]]);
  const built = apply(fixture, [
    { type:'addElement', slideId:'photo_page', element:makeElement({ id:'photo_object', type:'image', assetId:'photo' }) },
    { type:'addSlide', slideId:'second', name:'Second', elements:[makeElement({ id:'text_object', type:'text', text:'Before' })] },
    { type:'addSlide', slideId:'third', name:'Third' },
  ]).deck;
  const original = await exportPptx(built, assets);
  const options = { deckId:'imported', title:'Partial export', sourceId:'source' };
  const { deck, source } = await importPptx(original, options);
  const [photo, text, notes] = deck.slides;
  const edited = apply(deck, [
    { type:'setRichText', slideId:text.id, objectId:text.elements[0].id, paragraphs:[{ runs:[{ text:'After' }] }] },
    { type:'setNotes', slideId:notes.id, notes:'New notes' },
    { type:'reorderSlides', slideIds:[notes.id, photo.id, text.id] },
  ]).deck;

  // The unchanged image is already stored in the source ZIP.
  const saved = await exportPreservedPptx(edited, async subset => {
    // The third page already has an editable native notes body.
    assert.deepEqual(subset.slides.map(s => s.id), [text.id]);
    return new Map();
  }, original, source);
  const before = await JSZip.loadAsync(original), after = await JSZip.loadAsync(saved);
  for (const part of ['ppt/slides/slide1.xml','ppt/slides/_rels/slide1.xml.rels','ppt/slides/_rels/slide2.xml.rels']) {
    assert.deepEqual(await after.file(part)!.async('nodebuffer'), await before.file(part)!.async('nodebuffer'), part);
  }
  const roundtrip = await importPptx(saved, options);
  assert.equal(roundtrip.deck.slides[0].notes, 'New notes');
  assert.equal(roundtrip.deck.slides[1].elements[0].type, 'image');
  assert.equal(roundtrip.deck.slides[2].elements[0].text, 'After');
  const note = (await relationships(after, source.slides[2].part)).find(r => r.type.endsWith('/notesSlide'))!;
  const notePart = resolvePart(source.slides[2].part, note.target);
  const slide = (await relationships(after, notePart)).find(r => r.type.endsWith('/slide'))!;
  assert.equal(resolvePart(notePart, slide.target), source.slides[2].part);
});

test('字段顺序和版本计数变化后，内容相同的导入稿仍可按源文件字节导出', async () => {
  const { deck, assets, bytes, source } = await fixture();
  const copy = structuredClone(deck);
  copy.revision++;
  for (const slide of copy.slides) {
    slide.version++;
    for (const element of slide.elements) {
      element.version++;
      element.style = Object.fromEntries(Object.entries(element.style).reverse()) as typeof element.style;
    }
  }
  assert.deepEqual(await exportPreservedPptx(copy, assets, bytes, source), bytes);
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

test('保真导出新页面的组合和连接点保留在非默认物理尺寸的源稿中', async () => {
  const original = await JSZip.loadAsync(await exportPptx(newDeck('base','Wide','blank'),new Map()));
  const pres = await readXml(original,'ppt/presentation.xml');
  const size = descendant(pres,'sldSz')!;
  for (const extent of ['cx','cy']) size.setAttribute(extent,String(Number(size.getAttribute(extent))*1.5));
  original.file('ppt/presentation.xml',serializeXml(pres));
  const bytes = await original.generateAsync({type:'nodebuffer'});
  const options = {deckId:'imported',title:'Copy',sourceId:'source'};
  const imported = await importPptx(bytes,options);
  const left = makeElement({id:'left',type:'ellipse',geometry:{x:40,y:70,width:160,height:80,rotation:15}});
  const right = makeElement({id:'right',type:'rect',geometry:{x:620,y:200,width:110,height:85,rotation:0}});
  const line = makeElement({id:'link',type:'line',connector:{start:{objectId:'left',anchor:'right'},end:{objectId:'right',anchor:'left'},endArrow:true}});
  const changed = apply(imported.deck,[{type:'addSlide',slideId:'copy',index:0,name:'Grouped page',elements:[left,right,line],
    groups:[{id:'pair',name:'Pair',objectIds:['left','right']}]}]).deck;
  const reopened = await importPptx(await exportPreservedPptx(changed,new Map(),bytes,imported.source),options);
  const page = reopened.deck.slides[0], [a,b,c] = page.elements;
  assert.deepEqual(page.groups?.map(group => group.objectIds),[[a.id,b.id]]);
  for (const [expected,actual] of [[left,a],[right,b]] as const) {
    for (const field of ['x','y','width','height','rotation'] as const) assert.ok(Math.abs(expected.geometry[field]-actual.geometry[field]) < .001);
  }
  assert.deepEqual(c.connector?.start,{objectId:a.id,anchor:'right'});
  assert.deepEqual(c.connector?.end,{objectId:b.id,anchor:'left'});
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

test('只改备注可以保留原生图片、组合及连接端点并跳过原图读取', async () => {
  const id = 'native_slide', seed = newDeck('notes_only', 'Notes only source', id);
  const make = (objectId: string, kind: 'rect' | 'image', x: number) => makeElement({
    id: objectId, type: kind, ...(kind === 'image' ? { assetId: 'photo' } : {}),
    geometry: { x, y: 140, width: 160, height: 100, rotation: 0 },
  });
  const start = apply(seed, [
    { type:'addElement', slideId:id, element:make('picture','image',100) },
    { type:'addElement', slideId:id, element:make('frame','rect',280) },
    { type:'groupElements', slideId:id, groupId:'group', name:'原生组', objectIds:['picture','frame'] },
    { type:'addElement', slideId:id, element:makeElement({ id:'line', type:'line', connector:{
      start:{objectId:'picture',anchor:'right'}, end:{objectId:'frame',anchor:'left'}, endArrow:true } }) },
    { type:'setNotes', slideId:id, notes:'原文' },
  ]).deck;
  const original = await exportPptx(start, new Map([['photo',{id:'photo',mime:'image/png',data:png}]]));
  const options = { deckId:'notes_import', title:'Notes only source', sourceId:'notes_src' };
  const { deck, source } = await importPptx(original, options);
  const edited = apply(deck, [{ type:'setNotes', slideId:deck.slides[0].id, notes:'新讲稿\n第二段' }]).deck;
  const saved = await exportPreservedPptx(edited, new Map(), original, source);
  const a = await JSZip.loadAsync(original), b = await JSZip.loadAsync(saved);
  for (const name of Object.keys(a.files).filter(n => n.startsWith('ppt/media/') && !a.files[n].dir)) {
    assert.deepEqual(await b.file(name)!.async('nodebuffer'), await a.file(name)!.async('nodebuffer'));
  }
  const reread = (await importPptx(saved, options)).deck.slides[0];
  assert.equal(reread.notes, '新讲稿\n第二段');
  assert.equal(reread.groups?.length, deck.slides[0].groups?.length);
  assert.ok(reread.elements.some(e => e.type === 'image' && e.assetId));
  const line = reread.elements.find(e => e.connector)!.connector!;
  assert.ok('objectId' in line.start && 'objectId' in line.end);
});

test('只改原生标签文字时只生成其映射成员，保留组合、连接目标和同页图片', async () => {
  const seed = newDeck('text_only', 'Text-only export', 'one');
  const label = makeElement({ id:'label', type:'roundRect', text:'Original', geometry:{ x:40,y:80,width:200,height:80,rotation:0 } });
  const picture = makeElement({ id:'picture', type:'image', assetId:'photo', geometry:{ x:580,y:90,width:160,height:120,rotation:0 } });
  const link = makeElement({ id:'link', type:'line', connector:{ start:{objectId:'label',anchor:'right'},end:{objectId:'picture',anchor:'left'},endArrow:true } });
  const built = apply(seed, [
    {type:'addElement',slideId:'one',element:label}, {type:'addElement',slideId:'one',element:picture},
    {type:'groupElements',slideId:'one',groupId:'group',name:'Pair',objectIds:['label','picture']},
    {type:'addElement',slideId:'one',element:link},
  ]).deck;
  const original = await exportPptx(built, new Map([['photo',{id:'photo',mime:'image/png',data:png}]]));
  const options = {deckId:'imported',title:'Imported',sourceId:'source'};
  const { deck, source, assets } = await importPptx(original,options);
  const slide = deck.slides[0], text = slide.elements.find(e => e.text === 'Original')!;
  const object = source.slides[0].objects.find(o => o.objectIds.includes(text.id))!;
  assert.equal(object.objectIds.length,2);
  const edit: Operation = {type:'setRichText',slideId:slide.id,objectId:text.id,paragraphs:[{runs:[{text:'Changed',style:{bold:true}}]}]};
  const edited = apply(deck,[edit]).deck;
  const saved = await exportPreservedPptx(edited,async generated => {
    assert.deepEqual(generated.slides[0].elements.map(e=>e.id),object.objectIds);
    return new Map();
  },original,source);
  const previous = await readXml(await JSZip.loadAsync(original),source.slides[0].part);
  const next = await readXml(await JSZip.loadAsync(saved),source.slides[0].part);
  for (const name of ['stCxn','endCxn']) assert.equal(serializeXml(descendant(previous,name)!),serializeXml(descendant(next,name)!));
  assert.equal(next.getElementsByTagNameNS(ns.p,'grpSp').length,previous.getElementsByTagNameNS(ns.p,'grpSp').length);
  const reopened = await importPptx(saved,options);
  assert.ok(reopened.deck.slides[0].elements.some(e => e.text === 'Changed' && e.paragraphs?.[0].runs[0].style?.bold));
  assert.ok(reopened.assets[0].data.equals(png));
  const standard = await exportPptx(edited,async full => {
    assert.equal(full.slides[0].elements.length,slide.elements.length);
    return new Map(assets.map(a=>[a.id,a]));
  });
  const editable = (await importPptx(standard,options)).deck.slides[0];
  assert.ok(editable.elements.some(e => e.text === 'Changed'));
  assert.ok(editable.elements.some(e => e.type === 'image' && e.assetId));
  const withMove = apply(edited,[{type:'setGeometry',slideId:slide.id,objectId:text.id,geometry:{x:text.geometry.x+10}}]).deck;
  await exportPreservedPptx(withMove,async generated => {
    assert.equal(generated.slides[0].elements.length,slide.elements.length);
    return new Map(assets.map(a=>[a.id,a]));
  },original,source);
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
    for (const member of Array.from(node.childNodes ?? [])) attach(member);
  };
  attach(doc.documentElement as unknown as Node);
  return doc.documentElement as unknown as HTMLElement;
}

test('科研同框只改 Scale 为 Range 时后三个地区不受影响且原生上下标保留，标准导出再导入与渲染正确，样式变更仍能应用', async () => {
  const seed = newDeck('scientific', 'Scientific roundtrip', 'slide');
  const built = apply(seed, [
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'panel', name: 'Regional panel', type: 'text', text: 'Placeholder', geometry: { x: 80, y: 80, width: 760, height: 320, rotation: 0 } }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'inline_regions', name: 'Inline regions', type: 'text', text: 'Inline', geometry: { x: 80, y: 430, width: 760, height: 100, rotation: 0 } }) },
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'after_box', name: 'Trailing box', type: 'rect', geometry: { x: 900, y: 80, width: 220, height: 120, rotation: 0 } }) },
  ]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
  const tree = descendant(slideDoc, 'spTree')!;
  const shapes = Array.from(slideDoc.getElementsByTagNameNS(ns.p, 'sp'));
  const panelShape = shapes.find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'panel')!;
  const inlineShape = shapes.find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'inline_regions')!;
  const trailingShape = shapes.find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'after_box')!;

  const emptyDecorative = parseXml(`<p:sp xmlns:p="${ns.p}" xmlns:a="${ns.a}">
    <p:nvSpPr><p:cNvPr id="99" name="Decorative slot"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="95250" cy="95250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
    <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>
  </p:sp>`).documentElement;
  tree.insertBefore(slideDoc.importNode(emptyDecorative, true), trailingShape);

  const panelBody = parseXml(`<p:txBody xmlns:p="${ns.p}" xmlns:a="${ns.a}">
    <a:bodyPr lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t"/>
    <a:lstStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="Microsoft YaHei"/></a:defRPr></a:lvl1pPr></a:lstStyle>
    <a:p>
      <a:pPr algn="l"><a:lnSpc><a:spcPct val="115000"/></a:lnSpc></a:pPr>
      <a:r><a:rPr lang="en-US" sz="2000" baseline="0"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>Scale</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="2000"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t> (10</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="2000" baseline="30000"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr><a:t>-3</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="2000" baseline="0"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr><a:t> mol · CO</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="2000" baseline="-25000"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr><a:t>2</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="2000"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr><a:t>)</a:t></a:r>
    </a:p>
    <a:p>
      <a:pPr lvl="0"><a:lnSpc><a:spcPct val="118000"/></a:lnSpc></a:pPr>
      <a:r><a:rPr lang="zh-CN" sz="1800"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="80000"/></a:schemeClr></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="SimSun"/></a:rPr><a:t>华东地区</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="80000"/></a:schemeClr></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="SimSun"/></a:rPr><a:t>: H</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="1800" baseline="-25000"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="80000"/></a:schemeClr></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>2</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="80000"/></a:schemeClr></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>O</a:t></a:r>
    </a:p>
    <a:p>
      <a:pPr lvl="0"><a:lnSpc><a:spcPct val="118000"/></a:lnSpc></a:pPr>
      <a:r><a:rPr lang="de-DE" sz="1800"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>Europe: 25 km</a:t></a:r>
      <a:r><a:rPr lang="de-DE" sz="1800" baseline="30000"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>2</a:t></a:r>
    </a:p>
    <a:p>
      <a:pPr lvl="0"><a:lnSpc><a:spcPct val="118000"/></a:lnSpc></a:pPr>
      <a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="dk2"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>North America · </a:t></a:r>
      <a:fld id="{11111111-2222-3333-4444-555555555555}" type="datetime1"><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="dk2"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>2026-12-16</a:t></a:fld>
    </a:p>
  </p:txBody>`).documentElement;
  panelShape.replaceChild(slideDoc.importNode(panelBody, true), child(panelShape, 'txBody')!);

  const inlineBody = parseXml(`<p:txBody xmlns:p="${ns.p}" xmlns:a="${ns.a}">
    <a:bodyPr/><a:lstStyle/>
    <a:p>
      <a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>Scale</a:t></a:r>
      <a:r><a:rPr lang="en-GB" sz="1800"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="SimHei"/></a:rPr><a:t> | APAC</a:t></a:r>
      <a:r><a:rPr lang="de-DE" sz="1800"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t> | EMEA</a:t></a:r>
      <a:r><a:rPr lang="fr-FR" sz="1800"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t> | AMER</a:t></a:r>
    </a:p>
  </p:txBody>`).documentElement;
  inlineShape.replaceChild(slideDoc.importNode(inlineBody, true), child(inlineShape, 'txBody')!);

  zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
  const sourceBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const options = { deckId: 'sci_imported', title: 'Scientific', sourceId: 'sci_source' };
  const imported = await importPptx(sourceBytes, options);
  const slide = imported.deck.slides[0];
  const panel = slide.elements.find(e => e.name.startsWith('panel'))!;
  const inline = slide.elements.find(e => e.name.startsWith('inline_regions'))!;

  // baseline="0" does not enter RunStyle; non-zero thousandth-percent integers do.
  assert.equal('baseline' in (panel.style as Record<string, unknown>), false);
  assert.equal(panel.paragraphs![0].runs[0].style?.baseline, undefined);
  assert.equal(panel.paragraphs![0].runs[2].style?.baseline, 30000);
  assert.equal(panel.paragraphs![0].runs[3].style?.baseline, undefined);
  assert.equal(panel.paragraphs![0].runs[4].style?.baseline, -25000);

  // Simulate browser TextEditor HTML read/write + normalizeParagraphs (which strips inherited styles & merges same-style runs).
  const browserEdit = (element: typeof panel) => {
    const markup = editorHtml(textParagraphs(element), element, .75).replace('Scale', 'Range');
    return normalizeParagraphs(readParagraphs(parseEditorDom(markup), .75), element);
  };
  const editedPanelParagraphs = browserEdit(panel);
  const editedInlineParagraphs = browserEdit(inline);
  assert.equal(editedInlineParagraphs[0].runs.length, 1);
  assert.equal(editedInlineParagraphs[0].runs[0].text, 'Range | APAC | EMEA | AMER');

  const editedDeck = apply(imported.deck, [
    { type: 'setRichText', slideId: slide.id, objectId: panel.id, paragraphs: editedPanelParagraphs },
    { type: 'setRichText', slideId: slide.id, objectId: inline.id, paragraphs: editedInlineParagraphs },
  ]).deck;

  const preservedBytes = await exportPreservedPptx(editedDeck, new Map(), sourceBytes, imported.source);
  const beforeSlide = await readXml(await JSZip.loadAsync(sourceBytes), 'ppt/slides/slide1.xml');
  const afterSlide = await readXml(await JSZip.loadAsync(preservedBytes), 'ppt/slides/slide1.xml');

  const shapeOrder = (doc: Document) => xmlElements(descendant(doc, 'spTree')).filter(n => n.localName === 'sp').map(s => descendant(s, 'cNvPr')?.getAttribute('id'));
  assert.deepEqual(shapeOrder(afterSlide), shapeOrder(beforeSlide));

  const beforePanelPs = children(child(Array.from(beforeSlide.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'panel'), 'txBody'), 'p');
  const afterPanelPs = children(child(Array.from(afterSlide.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'panel'), 'txBody'), 'p');
  assert.equal(afterPanelPs.length, 4);
  // The trailing three regional paragraphs are untouched in XML (native theme colors, EA fonts, lang, spcPct, datetime field, baselines).
  for (const idx of [1, 2, 3]) {
    assert.equal(serializeXml(afterPanelPs[idx]), serializeXml(beforePanelPs[idx]), `region paragraph ${idx}`);
  }
  const afterP0Runs = children(afterPanelPs[0], 'r'), beforeP0Runs = children(beforePanelPs[0], 'r');
  assert.equal(afterP0Runs.length, beforeP0Runs.length);
  assert.equal(child(afterP0Runs[0], 't')?.textContent, 'Range');
  assert.equal(serializeXml(child(afterP0Runs[0], 'rPr')!), serializeXml(child(beforeP0Runs[0], 'rPr')!));
  for (let r = 1; r < beforeP0Runs.length; r++) {
    assert.equal(serializeXml(afterP0Runs[r]), serializeXml(beforeP0Runs[r]), `paragraph 0 untouched run ${r}`);
  }

  // Same-paragraph inline regions also preserve the trailing three regional runs untouched.
  const beforeInlineRuns = children(descendant(Array.from(beforeSlide.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'inline_regions'), 'p'), 'r');
  const afterInlineRuns = children(descendant(Array.from(afterSlide.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'inline_regions'), 'p'), 'r');
  assert.equal(afterInlineRuns.length, 4);
  assert.equal(child(afterInlineRuns[0], 't')?.textContent, 'Range');
  for (const idx of [1, 2, 3]) {
    assert.equal(serializeXml(afterInlineRuns[idx]), serializeXml(beforeInlineRuns[idx]), `inline region run ${idx}`);
  }

  // Standard export aligns PptxGenJS *50 baseline multiplier and re-imports & lays out accurately.
  const standardBytes = await exportPptx(editedDeck, new Map());
  const standardXml = await (await JSZip.loadAsync(standardBytes)).file('ppt/slides/slide1.xml')!.async('string');
  assert.match(standardXml, /\bbaseline="30000"/);
  assert.match(standardXml, /\bbaseline="-25000"/);
  assert.doesNotMatch(standardXml, /\bbaseline="1500000"/);

  const reopened = await importPptx(standardBytes, options);
  const reopenedPanel = reopened.deck.slides[0].elements.find(e => e.text.startsWith('Range (10-3'))!;
  assert.equal(reopenedPanel.paragraphs![0].runs.find(r => r.text === '-3')?.style?.baseline, 30000);
  assert.equal(reopenedPanel.paragraphs![0].runs.find(r => r.text === '2')?.style?.baseline, -25000);
  assert.equal(reopenedPanel.paragraphs![1].runs.find(r => r.text === '2')?.style?.baseline, -25000);
  assert.equal(reopenedPanel.paragraphs![2].runs.find(r => r.text === '2')?.style?.baseline, 30000);

  const renderedLayout = layoutText(reopenedPanel);
  const firstBase = renderedLayout.fragments.find(f => f.text.startsWith('Range'))!;
  const firstSup = renderedLayout.fragments.find(f => f.text === '-3')!;
  const firstSub = renderedLayout.fragments.find(f => f.text === '2' && f.y > firstBase.y)!;
  assert.ok(Math.abs(firstSup.style.fontSizePt - 20 * scriptFontScale) < .01);
  assert.ok(Math.abs(firstSub.style.fontSizePt - 20 * scriptFontScale) < .01);
  assert.ok(firstSup.y < firstBase.y && firstBase.y < firstSub.y);

  // Real style changes must NOT be ignored during preserved export.
  const styledParagraphs = structuredClone(editedPanelParagraphs);
  styledParagraphs[0].align = 'center';
  styledParagraphs[0].runs[0].style = { ...styledParagraphs[0].runs[0].style, bold: true, color: '#C5532F' };
  const styledDeck = apply(imported.deck, [
    { type: 'setRichText', slideId: slide.id, objectId: panel.id, paragraphs: styledParagraphs },
  ]).deck;
  const styledBytes = await exportPreservedPptx(styledDeck, new Map(), sourceBytes, imported.source);
  const styledReopened = (await importPptx(styledBytes, options)).deck.slides[0].elements.find(e => e.text.startsWith('Range (10-3'))!;
  assert.equal(styledReopened.paragraphs![0].align, 'center');
  assert.equal(styledReopened.paragraphs![0].runs[0].style?.bold, true);
  assert.equal(styledReopened.paragraphs![0].runs[0].style?.color?.toUpperCase(), '#C5532F');

  // Modifying a non-slidenum dynamic field's text must not blindly leave a stale dynamic <a:fld> wrapping literal user text.
  const fieldEdited = structuredClone(editedPanelParagraphs);
  fieldEdited[3].runs = [{ ...editedPanelParagraphs[3].runs[0], text: 'North America · Manual override' }];
  const fieldEditedDeck = apply(imported.deck, [
    { type: 'setRichText', slideId: slide.id, objectId: panel.id, paragraphs: fieldEdited },
  ]).deck;
  const fieldEditedSlide = await readXml(await JSZip.loadAsync(await exportPreservedPptx(fieldEditedDeck, new Map(), sourceBytes, imported.source)), 'ppt/slides/slide1.xml');
  const editedPanelNode = Array.from(fieldEditedSlide.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('name') === 'panel')!;
  assert.equal(editedPanelNode.getElementsByTagNameNS(ns.a, 'fld').length, 0);
  assert.match(editedPanelNode.textContent ?? '', /Manual override/);
});

test('officeClipboard 接受 outerShdw 的 sx/sy=100000 与 kx/ky=0 默认值及基线归零覆盖，拒绝真实倾斜缩放阴影', async () => {
  const seed = newDeck('shadow_defaults', 'Shadow defaults', 'slide');
  const built = apply(seed, [
    { type: 'addElement', slideId: 'slide', element: makeElement({ id: 'card', type: 'roundRect', text: 'Normal baseline', geometry: { x: 120, y: 120, width: 320, height: 140, rotation: 0 } }) },
  ]).deck;
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const doc = await readXml(zip, 'ppt/slides/slide1.xml');
  const shape = doc.getElementsByTagNameNS(ns.p, 'sp')[0];
  const spPr = child(shape, 'spPr')!;
  const effect = parseXml(`<a:effectLst xmlns:a="${ns.a}"><a:outerShdw blurRad="38100" dist="19050" dir="5400000" sx="100000" sy="100000" kx="0" ky="0" algn="tl" rotWithShape="0"><a:srgbClr val="112233"><a:alpha val="50000"/></a:srgbClr></a:outerShdw></a:effectLst>`).documentElement;
  spPr.appendChild(doc.importNode(effect, true));

  const txBody = child(shape, 'txBody')!;
  const p = child(txBody, 'p')!;
  const pPr = child(p, 'pPr') ?? doc.createElementNS(ns.a, 'a:pPr');
  if (!pPr.parentNode) p.insertBefore(pPr, p.firstChild);
  const defRPr = doc.createElementNS(ns.a, 'a:defRPr');
  defRPr.setAttribute('baseline', '30000');
  pPr.appendChild(defRPr);
  descendant(p, 'rPr')!.setAttribute('baseline', '0');

  zip.file('ppt/slides/slide1.xml', serializeXml(doc));
  const defaultShadowBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const nativeResult = await importPptx(defaultShadowBytes, { deckId: 'native_shadow', title: 'Shadow', sourceId: 'src' });
  assert.equal(nativeResult.source.warnings.length, 0);
  assert.equal(nativeResult.deck.slides[0].elements.some(e => e.officeFallback), false);
  const card = nativeResult.deck.slides[0].elements.find(e => e.type === 'roundRect')!;
  assert.equal(card.style.shadow?.color.toLowerCase(), '#112233');
  assert.equal(card.style.shadow?.opacity, .5);
  assert.equal(card.style.shadow?.blur, 4);
  assert.equal(card.style.shadow?.rotateWithShape, false);
  const label = nativeResult.deck.slides[0].elements.find(e => e.type === 'text')!;
  assert.equal(label.paragraphs![0].runs[0].style?.baseline, undefined);

  for (const [attr, val] of [['sx', '120000'], ['kx', '60000']] as const) {
    const mutatedZip = await JSZip.loadAsync(defaultShadowBytes);
    const mutatedDoc = await readXml(mutatedZip, 'ppt/slides/slide1.xml');
    descendant(mutatedDoc, 'outerShdw')!.setAttribute(attr, val);
    mutatedZip.file('ppt/slides/slide1.xml', serializeXml(mutatedDoc));
    const fallbackResult = await importPptx(await mutatedZip.generateAsync({ type: 'nodebuffer' }), {
      deckId: 'skew_shadow', title: 'Skew', sourceId: 'src',
      render: async items => items.map(() => ({ image: png.toString('base64') })),
    });
    assert.ok(fallbackResult.deck.slides[0].elements.some(e => e.officeFallback));
    assert.match(fallbackResult.source.warnings.join('\n'), /特殊视觉效果/);
  }
});
