import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { chartSeriesKind, chartSeriesMarkers, compareDecks, DocumentError, resolveGeometry, selectionBounds, tableGeometry, tableGrid, transformGeometry, validateDeck, type Deck, type Element as DeckElement, type Geometry } from '@mappt/document';
import { exportPptx, type ImageAsset } from './index.ts';
import { patchNativeChartData } from './chartRoundtrip.ts';
import { patchNativeConnector } from './connectorRoundtrip.ts';
import type { PptxSource } from './import.ts';
import { OfficeMatrix, xmlChild as child, xmlDescendant as descendant, xmlElements } from './officeXml.ts';
import { ns, parseXml, readXml, relationshipPath, relationships, resolvePart, serializeXml, type Relationship } from './archive.ts';

export type PreservationIssue = { slideId?: string; objectId?: string; message: string };
const same=(a:unknown,b:unknown):boolean=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key,v])=>v!==undefined&&!['version','fieldVersions'].includes(key)).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
const shapeNodes=(node:Element)=>xmlElements(node).filter(e=>!['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName));
const nativeId=(node:Element)=>descendant(node,'cNvPr')?.getAttribute('id')??'';
const all=(node:Element|Document)=>[...(node.nodeType===1?[node as Element]:[]),...Array.from(node.getElementsByTagNameNS('*','*'))];
function scaleAbsoluteUnits(node:Element|Document,factor:number){
  if(Math.abs(factor-1)<1e-10)return;
  const attributes:Record<string,string[]>={rPr:['sz','kern'],defRPr:['sz','kern'],endParaRPr:['sz','kern'],ln:['w'],lnT:['w'],lnR:['w'],lnB:['w'],lnL:['w'],bodyPr:['lIns','rIns','tIns','bIns'],pPr:['marL','marR','indent','defTabSz'],spcPts:['val'],outerShdw:['blurRad','dist'],tcPr:['marL','marR','marT','marB'],gridCol:['w'],tr:['h']};
  for(const e of all(node))if(e.namespaceURI===ns.a)for(const key of attributes[e.localName]??[])if(e.hasAttribute(key))e.setAttribute(key,String(Math.round(Number(e.getAttribute(key))*factor)));
}
const matrix=(values:number[])=>new OfficeMatrix(...values as [number,number,number,number,number,number]);
const close=(a:number,b:number)=>Math.abs(a-b)<.001;
function frameTransform(before:Geometry,after:Geometry){
  return new OfficeMatrix().translate(after.x+after.width/2,after.y+after.height/2).rotate(after.rotation)
    .scale(after.width/before.width,after.height/before.height).rotate(-before.rotation).translate(-before.x-before.width/2,-before.y-before.height/2);
}
function geometryOnly(before:DeckElement,after:DeckElement){const {geometry:a,...old}=before,{geometry:b,...next}=after;return same(old,next)}
function readFrame(node:Element):Geometry {
  const properties=child(node,node.localName==='grpSp'?'grpSpPr':'spPr'),xfrm=child(properties,'xfrm')??child(node,'xfrm');
  if(!xfrm)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','此原生对象没有可回写的位置');
  const off=child(xfrm,'off'),ext=child(xfrm,'ext');
  const table=node.localName==='graphicFrame'?descendant(node,'tbl'):undefined;
  const total=(nodes:Element[],attribute:string,fallback:number)=>nodes.length&&nodes.every(n=>Number(n.getAttribute(attribute))>0)?nodes.reduce((sum,n)=>sum+Number(n.getAttribute(attribute)),0):fallback;
  return {x:Number(off?.getAttribute('x')??0)/9525,y:Number(off?.getAttribute('y')??0)/9525,width:total(xmlElements(child(table,'tblGrid')),'w',Number(ext?.getAttribute('cx')??0))/9525,height:total(xmlElements(table).filter(n=>n.localName==='tr'),'h',Number(ext?.getAttribute('cy')??0))/9525,rotation:Number(xfrm.getAttribute('rot')??0)/60000};
}
function setFrame(node:Element,g:Geometry,grid?:ReturnType<typeof tableGrid>){
  const xfrm=child(child(node,node.localName==='grpSp'?'grpSpPr':'spPr'),'xfrm')??child(node,'xfrm');
  if(!xfrm)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','此原生对象没有可回写的位置');
  const off=child(xfrm,'off')!,ext=child(xfrm,'ext')!;
  const table=node.localName==='graphicFrame'?descendant(node,'tbl'):undefined;
  if(table){
    for(const [nodes,attribute,extent,target] of [[xmlElements(child(table,'tblGrid')),'w','cx',g.width],[xmlElements(table).filter(n=>n.localName==='tr'),'h','cy',g.height]] as const){
      const size=Math.round(target*9525);
      if(!grid&&size===Number(ext.getAttribute(extent)))continue;
      const values=grid?(attribute==='w'?grid.columnWidths:grid.rowHeights):nodes.map(n=>Number(n.getAttribute(attribute)));
      const total=values.reduce((sum,value)=>sum+value,0);
      if(!nodes.length||!Number.isFinite(total)||total<=0)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','表格行高或列宽无法回写');
      if(values.length!==nodes.length)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','表格网格结构与源文件不一致');
      let used=0;
      nodes.forEach((n,i)=>{const value=i===nodes.length-1?size-used:Math.round(values[i]/total*size);n.setAttribute(attribute,String(value));used+=value});
    }
  }
  off.setAttribute('x',String(Math.round(g.x*9525)));off.setAttribute('y',String(Math.round(g.y*9525)));
  ext.setAttribute('cx',String(Math.round(g.width*9525)));ext.setAttribute('cy',String(Math.round(g.height*9525)));
  const angle=((g.rotation%360)+360)%360;
  if(angle>.00001)xfrm.setAttribute('rot',String(Math.round(angle*60000)));else xfrm.removeAttribute('rot');
}
function scaleTextInsets(node:Element,before:Geometry,after:Geometry){
  const body=child(node,'txBody');if(!body)return;
  const sx=before.width?after.width/before.width:1,sy=before.height?after.height/before.height:1;
  if(close(sx,1)&&close(sy,1))return;
  let props=child(body,'bodyPr');if(!props){props=node.ownerDocument.createElementNS(ns.a,'a:bodyPr');body.insertBefore(props,body.firstChild)}
  for(const [key,fallback,scale]of [['lIns',91440,sx],['rIns',91440,sx],['tIns',45720,sy],['bIns',45720,sy]] as const){
    props.setAttribute(key,String(Math.round(Number(props.getAttribute(key)??fallback)*scale)));
  }
}
function replaceNamed(parent:Element,node:Element|undefined,name:string){
  const old=child(parent,name);
  if(!node){if(old)parent.removeChild(old);return}
  const copy=parent.ownerDocument.importNode(node,true);
  if(old)parent.replaceChild(copy,old);else if(name==='bg')parent.insertBefore(copy,parent.firstChild);else parent.appendChild(copy);
}
function relationDocument(rels:Relationship[]):Document {
  const doc=parseXml(`<Relationships xmlns="${ns.rel}"/>`);
  for(const r of rels){const e=doc.createElementNS(ns.rel,'Relationship');e.setAttribute('Id',r.id);e.setAttribute('Type',r.type);e.setAttribute('Target',r.target);if(r.external)e.setAttribute('TargetMode','External');doc.documentElement.appendChild(e)}
  return doc;
}
function referencedRelations(doc:Document|Element){return new Set(all(doc).flatMap(e=>Array.from(e.attributes).filter(a=>a.namespaceURI===ns.r).map(a=>a.value)))}
const explicitRelation=(r:Relationship)=>/\/(?:image|chart|hyperlink|oleObject|audio|video|media|package|diagramData|diagramLayout|diagramQuickStyle|diagramColors)$/.test(r.type);
async function reachableParts(zip:JSZip){
  const reachable=new Set<string>(['[Content_Types].xml']);
  async function walk(part:string){if(part&&reachable.has(part))return;if(part)reachable.add(part);const relPath=relationshipPath(part);if(zip.file(relPath))reachable.add(relPath);for(const r of await relationships(zip,part))if(!r.external){const target=resolvePart(part,r.target);if(zip.file(target))await walk(target);else throw new DocumentError(422,'PPTX_PART_MISSING','导出后的资源关系不完整',{part:target})}}
  await walk('');return reachable;
}

export function preservationIssues(deck:Deck,source:PptxSource):PreservationIssue[]{
  const issues:PreservationIssue[]=[];
  for(const field of ['theme','footer','logo'] as const)if(!same(deck[field],source.baseline[field]))issues.push({message:'整稿主题、页脚或 Logo 的更改暂不支持保真回写'});
  for(const slide of deck.slides){
    const old=source.baseline.slides.find(s=>s.id===slide.id),mapping=source.slides.find(s=>s.slideId===slide.id);
    if(old){
      if(!same(slide.groups??[],old.groups??[]))issues.push({slideId:slide.id,message:'此页的组合/解组更改需要使用 Mappt 标准导出'});
      if(!same(slide.layout,old.layout))issues.push({slideId:slide.id,message:'此页的版式切换暂不支持保真回写'});
      if(mapping?.hasTiming&&old.elements.some(e=>!slide.elements.some(n=>n.id===e.id)))issues.push({slideId:slide.id,message:'此页包含动画，删除原生对象后尚不能完整重建动画目标，请使用标准导出'});
    }
    for(const e of slide.elements){
      const object=mapping?.objects.find(o=>o.objectIds.includes(e.id)),before=old?.elements.find(b=>b.id===e.id);
      if(object?.hasLinks&&before&&!same(before,e)&&!geometryOnly(before,e))issues.push({slideId:slide.id,objectId:e.id,message:'此对象包含超链接，内容或外观修改暂不能保留链接；标准导出会移除这些链接'});
      if(e.officeFallback&&!object)issues.push({slideId:slide.id,objectId:e.id,message:'复制的原生预览对象缺少本页源结构，标准导出会使用图片'});
      if(object?.fallback&&e.type!=='text'&&before&&!same(before,e)){
        const moved=geometryOnly(before,e)&&close(before.geometry.width,e.geometry.width)&&close(before.geometry.height,e.geometry.height)&&close(before.geometry.rotation,e.geometry.rotation);
        if(!moved)issues.push({slideId:slide.id,objectId:e.id,message:'复杂原生对象目前只支持移动的保真回写；内容、裁剪、缩放或外观修改需要标准导出'});
      }
    }
  }
  return issues;
}

/** Patch the source package. Unmodified objects and their native dependent parts remain intact. */
export async function exportPreservedPptx(deck:Deck,assets:Map<string,ImageAsset>,original:Buffer,source:PptxSource):Promise<Buffer>{
  validateDeck(deck);
  const issues=preservationIssues(deck,source);
  if(issues.length)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','部分修改暂不支持保真导出，请查看导出说明或选择 Mappt 标准导出',issues);
  const diff=compareDecks(source.baseline,deck);
  if(!diff.fields.length&&!diff.changedSlides)return Buffer.from(original);
  const zip=await JSZip.loadAsync(original),generated=await JSZip.loadAsync(await exportPptx(deck,assets));
  const originalNames=new Set(Object.keys(zip.files)),originalReachable=await reachableParts(zip);
  const types=await readXml(zip,'[Content_Types].xml'),genTypes=await readXml(generated,'[Content_Types].xml');
  const prefix='mappt_'+randomUUID().replaceAll('-','').slice(0,12)+'/',copied=new Map<string,string>();
  const physicalScale=source.width/(1280*9525);
  const redirects=new Map(deck.slides.map((s,i)=>[`ppt/slides/slide${i+1}.xml`,source.slides.find(old=>old.slideId===s.id)?.part??`ppt/slides/mappt-${s.id}.xml`]));
  let typesChanged=false;
  async function copyPart(part:string):Promise<string>{
    if(redirects.has(part))return redirects.get(part)!;
    if(copied.has(part))return copied.get(part)!;
    const entry=generated.file(part);if(!entry)throw new DocumentError(422,'PPTX_PART_MISSING','新对象的导出资源不完整');
    const target=prefix+part;copied.set(part,target);zip.file(target,await entry.async('nodebuffer'));
    if(/^ppt\/charts\/.*\.xml$/.test(part)&&Math.abs(physicalScale-1)>1e-10){const doc=await readXml(generated,part);scaleAbsoluteUnits(doc,physicalScale);zip.file(target,serializeXml(doc))}
    const override=xmlElements(genTypes.documentElement).find(e=>e.localName==='Override'&&e.getAttribute('PartName')==='/'+part);
    if(override){const e=types.importNode(override,true) as Element;e.setAttribute('PartName','/'+target);types.documentElement.appendChild(e);typesChanged=true}
    else {const extension=part.split('.').at(-1);const entry=xmlElements(genTypes.documentElement).find(e=>e.localName==='Default'&&e.getAttribute('Extension')===extension);if(entry&&!xmlElements(types.documentElement).some(e=>e.localName==='Default'&&e.getAttribute('Extension')===extension)){types.documentElement.appendChild(types.importNode(entry,true));typesChanged=true}}
    const relations=await relationships(generated,part);
    if(relations.length){const next:Relationship[]=[];for(const r of relations)next.push(r.external?r:{...r,target:path.posix.relative(path.posix.dirname(target),await copyPart(resolvePart(part,r.target)))});zip.file(relationshipPath(target),serializeXml(relationDocument(next)))}
    return target;
  }
  const presentation=await readXml(zip,source.presentationPart),presentationRelations=await relationships(zip,source.presentationPart),list=descendant(presentation,'sldIdLst')!;
  const oldRefs=xmlElements(list),pageRefs=new Map(source.slides.map((s,i)=>[s.slideId,oldRefs[i]]));
  const freshRelId=(rels:Relationship[])=>{let i=1;while(rels.some(r=>r.id==='rIdMappt'+i))i++;return 'rIdMappt'+i};
  let slideNumber=Math.max(255,...oldRefs.map(e=>Number(e.getAttribute('id'))));
  const pages:Element[]=[];
  for(const [index,slide] of deck.slides.entries()){
    const mapping=source.slides.find(s=>s.slideId===slide.id),before=source.baseline.slides.find(s=>s.id===slide.id);
    if(before&&same(before,slide)){pages.push(pageRefs.get(slide.id)!);continue}
    const part=mapping?.part??`ppt/slides/mappt-${slide.id}.xml`,genPart=`ppt/slides/slide${index+1}.xml`,genDoc=await readXml(generated,genPart),genRels=await relationships(generated,genPart);
    let doc:Document,rels:Relationship[];
    if(mapping){doc=await readXml(zip,part);rels=await relationships(zip,part)}
    else {
      doc=await readXml(zip,source.slides[0].part);rels=(await relationships(zip,source.slides[0].part)).filter(r=>r.type.endsWith('/slideLayout')).map(r=>({...r,target:path.posix.relative(path.posix.dirname(part),resolvePart(source.slides[0].part,r.target))}));
      const tree=descendant(doc,'spTree')!;for(const n of shapeNodes(tree))tree.removeChild(n);
      for(const name of ['timing','transition','extLst'])replaceNamed(doc.documentElement,undefined,name);
      doc.documentElement.setAttribute('showMasterSp','0');
      const override=types.createElementNS(ns.ct,'Override');override.setAttribute('PartName','/'+part);override.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.presentationml.slide+xml');types.documentElement.appendChild(override);typesChanged=true;
    }
    const tree=descendant(doc,'spTree')!,genTree=descendant(genDoc,'spTree')!,originalNodes=new Map(all(tree).filter(e=>['sp','pic','cxnSp','graphicFrame','grpSp'].includes(e.localName)).map(e=>[nativeId(e),e]));
    const genByName=new Map(all(genTree).filter(e=>['sp','pic','cxnSp','graphicFrame','grpSp'].includes(e.localName)).map(e=>[descendant(e,'cNvPr')?.getAttribute('name')??'',e]));
    let nextId=Math.max(1,...all(tree).filter(e=>e.localName==='cNvPr').map(e=>Number(e.getAttribute('id'))));
    const nativeIds=new Map<string,string>();
    for(const e of all(genTree).filter(e=>e.localName==='cNvPr')){
      const name=e.getAttribute('name')??'',object=mapping?.objects.find(o=>o.objectIds[0]===name&&slide.elements.some(item=>item.id===name));
      nativeIds.set(e.getAttribute('id')!,object?.shapeId??String(++nextId));
    }
    const generatedNode=(id:string)=>{let node=genByName.get(id);if(node?.parentNode?.nodeType===1&&descendant(node.parentNode as Element,'cNvPr')?.getAttribute('name')===id+' frame')node=node.parentNode as Element;return node};
    const modelNativeIds=new Map<string,string>();
    for(const object of mapping?.objects??[])for(const id of object.objectIds)if(slide.elements.some(e=>e.id===id))modelNativeIds.set(id,object.shapeId);
    for(const e of slide.elements)if(!modelNativeIds.has(e.id)){const node=generatedNode(e.id);if(node)modelNativeIds.set(e.id,nativeIds.get(nativeId(node))!)}
    const relationsMap=new Map<string,string>(),objectNodes=new Map<string,Element>(),dirtyGroups=new Set<Element>();
    const markGroups=(node:Element)=>{for(let parent=node.parentNode;parent&&parent!==tree;parent=parent.parentNode)if(parent.nodeType===1&&(parent as Element).localName==='grpSp')dirtyGroups.add(parent as Element)};
    async function cloneGenerated(node:Element,parent:OfficeMatrix,element?:DeckElement){
      const copy=doc.importNode(node,true) as Element;
      const geometry=readFrame(copy);
      scaleAbsoluteUnits(copy,physicalScale);
      for(const e of all(copy)){
        if(e.localName==='cNvPr')e.setAttribute('id',nativeIds.get(e.getAttribute('id')!)!);
        if(['stCxn','endCxn'].includes(e.localName)&&e.hasAttribute('id')){const endpoint=element?.connector?.[e.localName==='stCxn'?'start':'end'];const id=endpoint&&'objectId'in endpoint?modelNativeIds.get(endpoint.objectId):nativeIds.get(e.getAttribute('id')!);if(id)e.setAttribute('id',id)}
        for(const attr of Array.from(e.attributes).filter(a=>a.namespaceURI===ns.r)){
          let id=relationsMap.get(attr.value);
          if(!id){const r=genRels.find(r=>r.id===attr.value);if(!r)throw new DocumentError(422,'PPTX_PART_MISSING','新对象资源关系缺失');id=freshRelId(rels);relationsMap.set(attr.value,id);rels.push({...r,id,target:r.external?r.target:path.posix.relative(path.posix.dirname(part),await copyPart(resolvePart(genPart,r.target)))})}
          e.setAttributeNS(ns.r,attr.name,id);
        }
      }
      setFrame(copy,transformGeometry(geometry,parent.inverse().values()));
      return copy;
    }
    const rootMatrix=new OfficeMatrix().scale(1280*9525/source.width,720*9525/source.height);
    const handled=new Set<string>();
    for(const object of mapping?.objects??[]){
      if(!object.objectIds.length)continue;
      const node=originalNodes.get(object.shapeId);if(!node)throw new DocumentError(422,'PPTX_SOURCE_MISMATCH','源对象映射已失效');
      const old=object.objectIds.map(id=>before!.elements.find(e=>e.id===id)!).filter(Boolean),current=object.objectIds.map(id=>slide.elements.find(e=>e.id===id)).filter((e):e is DeckElement=>Boolean(e));
      object.objectIds.forEach(id=>handled.add(id));
      if(!current.length){markGroups(node);node.parentNode!.removeChild(node);continue}
      const derivedLineMoved=current.some(e=>e.connector&&old.some(o=>o.id===e.id&&!same(resolveGeometry(before!,o),resolveGeometry(slide,e))));
      if(same(old,current)&&!derivedLineMoved){current.forEach(e=>objectNodes.set(e.id,node));continue}
      const parent=matrix(object.parent),anchor=old[0],next=current.find(e=>e.id===anchor?.id);
      let transformed=false;
      if(!derivedLineMoved&&next&&old.length===current.length&&old.every(e=>geometryOnly(e,current.find(n=>n.id===e.id)!))){
        const delta=frameTransform(anchor.geometry,next.geometry);
        const consistent=old.every(e=>{const projected=transformGeometry(e.geometry,delta.values()),actual=current.find(n=>n.id===e.id)!.geometry;return (Object.keys(projected) as (keyof Geometry)[]).every(k=>close(projected[k],actual[k]))});
        if(consistent)try{
          const oldFrame=readFrame(node),resizedTable=old.length===1&&next.table&&(!close(anchor.geometry.width,next.geometry.width)||!close(anchor.geometry.height,next.geometry.height));
          // Content-sized native rows may have h=0 or a stale frame extent.
          // A resize must use the resolved editable grid, not scale those zeros.
          const nextFrame=resizedTable?transformGeometry(tableGeometry(next),parent.inverse().values()):transformGeometry(oldFrame,parent.inverse().multiply(delta).multiply(parent).values());
          setFrame(node,nextFrame,resizedTable?tableGrid(next):undefined);if(old.some(e=>e.type==='text'))scaleTextInsets(node,oldFrame,nextFrame);transformed=true;
        }catch(error){if(object.fallback)throw error}
      }
      if(transformed){markGroups(node);current.forEach(e=>objectNodes.set(e.id,node));continue}
      if(old.length===1&&current.length===1&&anchor.connector&&next?.connector&&same({...anchor,geometry:next.geometry,connector:next.connector,style:next.style},next)&&same(anchor.style.shadow??null,next.style.shadow??null)&&patchNativeConnector(node,anchor,next,slide,parent,modelNativeIds,physicalScale)){
        markGroups(node);objectNodes.set(next.id,node);continue;
      }
      if(old.length===1&&current.length===1&&anchor.chart&&next?.chart&&same({...anchor,chart:next.chart},next)&&same(anchor.chart.options,next.chart.options)&&same(anchor.chart.categories,next.chart.categories)&&same(anchor.chart.series.map((s,i)=>[s.id,chartSeriesKind(anchor.chart!,i),chartSeriesMarkers(anchor.chart!,i)]),next.chart.series.map((s,i)=>[s.id,chartSeriesKind(next.chart!,i),chartSeriesMarkers(next.chart!,i)]))){
        if(!await patchNativeChartData(zip,part,node,anchor.chart,next.chart))throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此图表的数据来源暂不支持保真回写',[{slideId:slide.id,objectId:next.id,message:'共享或特殊工作簿引用暂不能安全回写；请返回调整或选择标准导出'}]);
        objectNodes.set(next.id,node);continue;
      }
      if(object.hasLinks||descendant(node,'hlinkClick')||descendant(node,'hlinkMouseOver'))throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此对象的修改暂不能保留超链接',[{slideId:slide.id,objectId:current[0].id,message:'此修改需要重建含超链接的原生对象；标准导出会移除这些链接'}]);
      const changed=current.filter(e=>!same(e,old.find(o=>o.id===e.id))||derivedLineMoved&&e.connector);
      // Editing text should not replace a shape's fill, effects, native geometry or object identity.
      if(changed.length&&old.length===current.length&&changed.every(e=>{const previous=old.find(o=>o.id===e.id)!;return e.type==='text'&&same(e.geometry,previous.geometry)&&Boolean(e.hidden)===Boolean(previous.hidden)&&Boolean(e.locked)===Boolean(previous.locked)})&&child(node,'txBody')){
        const text=changed[0],generatedText=generatedNode(text.id),body=generatedText&&child(generatedText,'txBody')?.cloneNode(true) as Element|undefined;
        if(body)scaleAbsoluteUnits(body,physicalScale);
        if(body){const target=child(node,'txBody')!;for(const p of [...xmlElements(target)])if(p.localName==='p')target.removeChild(p);for(const p of xmlElements(body))if(p.localName==='p')target.appendChild(doc.importNode(p,true));const props=child(target,'bodyPr'),generatedProps=child(body,'bodyPr');for(const key of ['anchor','vertOverflow']){const value=generatedProps?.getAttribute(key);if(value&&props)props.setAttribute(key,value)}current.forEach(e=>objectNodes.set(e.id,node));continue}
      }
      // Independent edits to split text/background become native sibling objects, preserving surrounding source objects.
      if(object.fallback)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此修改需要重建复杂原生对象',[{slideId:slide.id,objectId:current[0].id,message:'复杂背景与文字不能以此次方式拆分回写；请返回调整或选择标准导出'}]);
      if(mapping?.hasTiming)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','带动画对象的这类修改暂不支持保真回写',[{slideId:slide.id,objectId:current[0].id,message:'此修改需要重建原生对象，可能改变动画目标；请返回调整或选择标准导出'}]);
      markGroups(node);
      for(const e of current){const generated=generatedNode(e.id);if(!generated)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','无法生成修改后的原生对象');const copy=await cloneGenerated(generated!,parent,e);node.parentNode!.insertBefore(copy,node);objectNodes.set(e.id,copy)}
      node.parentNode!.removeChild(node);
    }
    for(const e of slide.elements)if(!handled.has(e.id)){const generated=generatedNode(e.id);if(!generated)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','新增对象缺少导出表示');const copy=await cloneGenerated(generated!,rootMatrix,e);tree.appendChild(copy);objectNodes.set(e.id,copy)}
    // Remove empty source groups after deleting their children.
    for(const group of all(tree).filter(e=>e.localName==='grpSp').reverse())if(!shapeNodes(group).length)group.parentNode?.removeChild(group);
    // Keep the native selection frame around the edited children without moving their rendered positions again.
    for(const group of all(tree).filter(e=>dirtyGroups.has(e)).reverse()){
      const g=readFrame(group),xfrm=child(child(group,'grpSpPr'),'xfrm')!,chOff=child(xfrm,'chOff')!,chExt=child(xfrm,'chExt')!;
      const fx=['1','true'].includes(xfrm.getAttribute('flipH')??'')?-1:1,fy=['1','true'].includes(xfrm.getAttribute('flipV')??'')?-1:1;
      const transform=new OfficeMatrix().translate(g.x+g.width/2,g.y+g.height/2).rotate(g.rotation).scale(fx,fy).translate(-g.width/2,-g.height/2)
        .scale(g.width/(Number(chExt.getAttribute('cx'))/9525),g.height/(Number(chExt.getAttribute('cy'))/9525)).translate(-Number(chOff.getAttribute('x'))/9525,-Number(chOff.getAttribute('y'))/9525);
      const bounds=selectionBounds(shapeNodes(group).map((node,i)=>({id:String(i),geometry:readFrame(node)})))!;
      setFrame(group,transformGeometry({...bounds,rotation:0},transform.values()));
      chOff.setAttribute('x',String(Math.round(bounds.x*9525)));chOff.setAttribute('y',String(Math.round(bounds.y*9525)));
      chExt.setAttribute('cx',String(Math.round(bounds.width*9525)));chExt.setAttribute('cy',String(Math.round(bounds.height*9525)));
    }
    const top=(node:Element)=>{while(node.parentNode&&node.parentNode!==tree)node=node.parentNode as Element;return node};
    const order=[...new Set(slide.elements.flatMap(e=>objectNodes.has(e.id)?[top(objectNodes.get(e.id)!)]:[]))];
    for(const node of order)tree.appendChild(node);
    const ids=new Set(all(tree).filter(e=>e.localName==='cNvPr').map(e=>e.getAttribute('id')));
    for(const connection of all(tree).filter(e=>['stCxn','endCxn'].includes(e.localName)))if(!ids.has(connection.getAttribute('id')))connection.parentNode?.removeChild(connection);
    if(!before||slide.background!==before.background){const bg=descendant(genDoc,'bg');replaceNamed(descendant(doc,'cSld')!,bg,'bg')}
    if(!before||(slide.notes??'')!==(before.notes??'')){
      rels=rels.filter(r=>!r.type.endsWith('/notesSlide'));
      if(slide.notes){const note=genRels.find(r=>r.type.endsWith('/notesSlide'));if(note)rels.push({...note,id:freshRelId(rels),target:path.posix.relative(path.posix.dirname(part),await copyPart(resolvePart(genPart,note.target)))})}
    }
    const used=referencedRelations(doc);rels=rels.filter(r=>!explicitRelation(r)||used.has(r.id));
    zip.file(part,serializeXml(doc));zip.file(relationshipPath(part),serializeXml(relationDocument(rels)));
    let page=pageRefs.get(slide.id);
    if(!page){const id=freshRelId(presentationRelations);presentationRelations.push({id,type:ns.r+'/slide',target:path.posix.relative(path.posix.dirname(source.presentationPart),part),external:false});page=presentation.createElementNS(ns.p,'p:sldId');page.setAttribute('id',String(++slideNumber));page.setAttributeNS(ns.r,'r:id',id)}
    pages.push(page);
  }
  for(const node of [...xmlElements(list)])list.removeChild(node);for(const page of pages)list.appendChild(page);
  const active=new Set(pages.map(e=>e.getAttributeNS(ns.r,'id')));
  if(!same(deck.slides.map(s=>s.id),source.baseline.slides.map(s=>s.id))){zip.file(source.presentationPart,serializeXml(presentation));zip.file(relationshipPath(source.presentationPart),serializeXml(relationDocument(presentationRelations.filter(r=>!r.type.endsWith('/slide')||active.has(r.id)))));}
  if(deck.title!==source.baseline.title&&zip.file('docProps/core.xml')){const core=await readXml(zip,'docProps/core.xml'),title=descendant(core,'title');if(title){title.textContent=deck.title;zip.file('docProps/core.xml',serializeXml(core))}}
  if(typesChanged)zip.file('[Content_Types].xml',serializeXml(types));
  // Remove resources orphaned by these edits, while retaining unknown source parts that were already unreferenced.
  const reachable=await reachableParts(zip);
  for(const file of Object.keys(zip.files))if(!zip.files[file].dir&&!reachable.has(file)&&(!originalNames.has(file)||originalReachable.has(file)))zip.remove(file);
  for(const entry of [...xmlElements(types.documentElement)])if(entry.localName==='Override'&&!zip.file((entry.getAttribute('PartName')??'').replace(/^\//,''))){types.documentElement.removeChild(entry);typesChanged=true}
  if(typesChanged)zip.file('[Content_Types].xml',serializeXml(types));
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
