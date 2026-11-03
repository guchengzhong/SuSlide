import JSZip from 'jszip';
import { elementInputSchema, makeElement, anchorPoint, selectionBounds, lineGeometry, maxElementsPerSlide, type Anchor, type ElementInput, type Geometry, type RunStyle, type TextParagraph, type VectorPath, type PathCommand } from '@mappt/document';
import type { GroupInput } from '@mappt/document';
import { readOfficeEntry, xmlElements, xmlChildren as children, xmlChild as child, xmlDescendant as descendant, OfficeMatrix } from './officeXml.ts';
type ObjectClipboard = { elements: ElementInput[]; groups: GroupInput[] };
import { officePaths, officeCurveArrows } from './officeGeometry.ts';
import { officeChart } from './officeChart.ts';
import { officeTable, OfficeTableError } from './officeTable.ts';

export type OfficeFallback = { path: number[]; name: string; reason: string; hideText: boolean };
export type OfficePreview = { image: string; bounds?: Omit<Geometry,'rotation'>; anchor?: Omit<Geometry,'rotation'> };
export type OfficeRender = (objects: OfficeFallback[], count: number) => Promise<OfficePreview[]>;
export type OfficeImport = ObjectClipboard & { fallbacks: OfficeFallback[] };

const number = (node: globalThis.Element | undefined, key: string, fallback = 0) => Number(node?.getAttribute(key) ?? fallback);
const flipped = (node: globalThis.Element) => ['flipH','flipV'].some(key => ['1','true'].includes(node.getAttribute(key) ?? ''));
class OfficeClipboardError extends Error { name = 'OfficeClipboardError'; }
const unsupported = (reason = '包含暂不支持的 Office 效果') => new OfficeClipboardError(reason);

export type OfficeDrawingSource = {
  zip: JSZip; drawingPath: string; themePath?: string; drawing?: Document; tableStyles?: Document; tableStylesXml?: string; tableTextStyle?: globalThis.Element;
  parseXml?: (text: string) => Document; rootName?: 'lockedCanvas' | 'spTree';
  fitSelection?: boolean; matrix?: OfficeMatrix; pageScale?: number; idPrefix?: string; allowEmpty?: boolean;
  trace?: (path: number[], objectIds: string[], node: globalThis.Element, parent: OfficeMatrix, fallback: boolean) => void;
};

/** Preserve native objects independently; render only unsupported members of the selection. */
export async function officeClipboard(base64: string, upload: (file: File) => Promise<{id:string}>, render?: OfficeRender, tableStylesXml?: string): Promise<OfficeImport> {
  const zip = await JSZip.loadAsync(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
  const entries = Object.values(zip.files);
  if (entries.length > 500 || entries.reduce((n, f) => n + ((f as any)._data?.uncompressedSize ?? 0), 0) > 20_000_000) throw unsupported();
  const drawingPath = entries.find(f => /drawings\/drawing1.xml$/.test(f.name))?.name;
  if (!drawingPath) throw unsupported();
  return parseOfficeDrawing({zip,drawingPath,themePath:entries.find(f => /theme\/theme1.xml$/.test(f.name))?.name,tableStylesXml},upload,render);
}

export async function parseOfficeDrawing(source: OfficeDrawingSource, upload: (file: File) => Promise<{id:string}>, render?: OfficeRender): Promise<OfficeImport> {
  const {zip,drawingPath,themePath}=source,pageScale=source.pageScale??1;
  function documentXml(content: string | undefined) {
    if (!content || content.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(content)) throw unsupported();
    const doc = source.parseXml ? source.parseXml(content) : new DOMParser().parseFromString(content, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw unsupported();
    return doc;
  }
  async function xml(path: string) { const entry=zip.file(path);return documentXml(entry?new TextDecoder().decode(await readOfficeEntry(entry,5_000_000)):undefined); }
  let drawing = source.drawing ?? await xml(drawingPath);
  // WPS rasterizes tables in a mixed GVML selection, but keeps their native
  // frames in drawingEx. Restore only matching table slots; all other members
  // continue using the primary drawing and its resource relationships.
  const extendedPath=drawingPath.replace(/drawing1\.xml$/,'drawingEx.xml');
  const rasterTable=Array.from(drawing.getElementsByTagNameNS('*','pic')).some(p=>/^table$/i.test(descendant(p,'cNvPr')?.getAttribute('name')??''));
  if(!source.rootName&&rasterTable&&extendedPath!==drawingPath&&zip.file(extendedPath)){
    const extended=await xml(extendedPath),primary=descendant(drawing,'lockedCanvas'),native=descendant(extended,'spTree');
    const shapes=(node:globalThis.Element)=>xmlElements(node).filter(e=>!['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName));
    const tableSlot=(a:globalThis.Element,b:globalThis.Element)=>a.localName==='pic'&&b.localName==='graphicFrame'&&Boolean(descendant(b,'tbl'))&&/^table$/i.test(descendant(a,'cNvPr')?.getAttribute('name')??'')&&['x','y'].every(key=>child(descendant(a,'xfrm'),'off')?.getAttribute(key)===child(descendant(b,'xfrm'),'off')?.getAttribute(key));
    function restoreTables(a:globalThis.Element,b:globalThis.Element){
      const current=shapes(a),original=shapes(b);
      if(current.length!==original.length||current.some((n,i)=>!tableSlot(n,original[i])&&(n.localName!==original[i].localName||descendant(n,'cNvPr')?.getAttribute('id')!==descendant(original[i],'cNvPr')?.getAttribute('id'))))return;
      current.forEach((n,i)=>{if(tableSlot(n,original[i]))a.replaceChild(drawing.importNode(original[i],true),n);else if(n.localName==='grpSp')restoreTables(n,original[i]);});
    }
    if(primary&&native)restoreTables(primary,native);
  }
  // A single Office table uses Art::Table and a bare graphic, without a lockedCanvas frame.
  if(!source.rootName&&drawing.documentElement.localName==='graphic'&&!descendant(drawing,'lockedCanvas')&&descendant(drawing,'tbl')){
    const table=descendant(drawing,'tbl')!,width=children(child(table,'tblGrid'),'gridCol').reduce((sum,n)=>sum+number(n,'w'),0),height=children(table,'tr').reduce((sum,n)=>sum+number(n,'h'),0);
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<0)throw unsupported('表格行高或列宽无效');
    const wrapped=documentXml(`<a:lockedCanvas xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicFrame><a:nvGraphicFramePr><a:cNvPr id="1" name="Office 表格"/><a:cNvGraphicFramePr/><a:nvPr/></a:nvGraphicFramePr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${Math.max(4*9525,height)}"/></a:xfrm></a:graphicFrame></a:lockedCanvas>`);
    descendant(wrapped,'graphicFrame')!.appendChild(wrapped.importNode(drawing.documentElement,true));drawing=wrapped;
  }
  const theme = themePath ? await xml(themePath) : undefined;
  const tableStylePath = Object.keys(zip.files).find(path => /(?:^|\/)tableStyles\d*\.xml$/.test(path));
  const tableStyles = source.tableStyles ?? (source.tableStylesXml ? documentXml(source.tableStylesXml) : tableStylePath ? await xml(tableStylePath) : undefined);
  const colors = new Map<string,string>();
  const scheme = theme && descendant(theme,'clrScheme');
  for (const item of xmlElements(scheme)) colors.set(item.localName, xmlElements(item)[0]?.getAttribute('lastClr') ?? xmlElements(item)[0]?.getAttribute('val') ?? '000000');
  colors.set('tx1',colors.get('dk1')??'000000'); colors.set('bg1',colors.get('lt1')??'FFFFFF'); colors.set('tx2',colors.get('dk2')??'000000'); colors.set('bg2',colors.get('lt2')??'FFFFFF');
  function color(node: globalThis.Element | undefined, fallback: string): string {
    const c = node && xmlElements(node).find(e => ['srgbClr','schemeClr','sysClr'].includes(e.localName));
    if (!c) return fallback;
    let hex = c.getAttribute('lastClr') ?? (c.localName === 'schemeClr' ? colors.get(c.getAttribute('val')!) : c.getAttribute('val'));
    if (!hex || !/^[a-f\d]{6}$/i.test(hex)) return fallback;
    let rgb = [0,2,4].map(i=>parseInt(hex!.slice(i,i+2),16));
    for (const effect of xmlElements(c)) {
      const value = number(effect,'val')/100000;
      if (effect.localName==='lumMod') rgb=rgb.map(v=>v*value);
      if (effect.localName==='lumOff') rgb=rgb.map(v=>v+255*value);
      if (['tint','shade'].includes(effect.localName)) rgb=rgb.map(v=>{
        const s=v/255,linear=s<=.04045?s/12.92:((s+.055)/1.055)**2.4;
        const next=linear*value+(effect.localName==='tint'?1-value:0);
        return (next<=.0031308?next*12.92:1.055*next**(1/2.4)-.055)*255;
      });
    }
    return '#'+rgb.map(v=>Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join('');
  }
  function font(node: globalThis.Element | undefined, text = ''): RunStyle {
    if (!node) return {};
    const script = /[\u2e80-\u9fff\uf900-\ufaff]/.test(text) ? 'ea' : 'latin';
    const fontRef = child(node,'fontRef')?.getAttribute('idx');
    let family = child(node,script)?.getAttribute('typeface') || child(node,'latin')?.getAttribute('typeface') || (fontRef==='major'?'+mj-lt':fontRef==='minor'?'+mn-lt':undefined);
    if (family?.startsWith('+')) {
      const fonts = theme && descendant(theme,family.includes('mj')?'majorFont':'minorFont');
      family = child(fonts,script)?.getAttribute('typeface') || (script === 'ea' ? children(fonts,'font').find(f=>f.getAttribute('script')==='Hans')?.getAttribute('typeface') : undefined) || child(fonts,'latin')?.getAttribute('typeface') || 'Arial';
    }
    return { ...(family?{fontFamily:family}:{}), ...(node.hasAttribute('sz')?{fontSizePt:Math.max(6,Math.min(144,number(node,'sz')/100*pageScale))}:{}), ...(node.hasAttribute('b')?{bold:['1','true'].includes(node.getAttribute('b')??'')}:{}), ...(node.hasAttribute('i')?{italic:['1','true'].includes(node.getAttribute('i')??'')}:{}), ...(node.hasAttribute('u')?{underline:node.getAttribute('u')!=='none'}:{}), ...(child(node,'solidFill')?{color:color(child(node,'solidFill'),'#17213B')}:{}) };
  }
  const result: OfficeImport = {elements:[],groups:[],fallbacks:[]};
  const images: {element:ElementInput;file:File}[]=[];
  const previews: {element:ElementInput;request:OfficeFallback;reference:Omit<Geometry,'rotation'>}[]=[];
  const links: {element:ElementInput;node:globalThis.Element}[]=[];
  const sourceIds=new Map<string,string>();
  let next=0;
  const id=()=>`${source.idPrefix??'office'}_${++next}`;
  const root=descendant(drawing,source.rootName??'lockedCanvas');
  if(!root)throw unsupported('剪贴板中没有可读取的绘图对象');
  const shapeNodes=(node:globalThis.Element)=>xmlElements(node).filter(e=>!['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName));
  const nodes=shapeNodes(root);
  const relPath=drawingPath.replace(/([^/]+)$/,'_rels/$1.rels');
  const relations=zip.file(relPath)?await xml(relPath):undefined;
  const relationship=(relationshipId:string)=>{
    const rel=relations&&Array.from(relations.getElementsByTagNameNS('*','Relationship')).find(r=>r.getAttribute('Id')===relationshipId);
    const target=rel?.getAttribute('Target');
    if(!target||rel?.getAttribute('TargetMode')==='External')throw unsupported('对象使用外部资源，无法复制');
    const url=new URL(target,`https://clipboard.invalid/${drawingPath}`);
    if(url.origin!=='https://clipboard.invalid')throw unsupported('对象使用外部资源，无法复制');
    try{return decodeURIComponent(url.pathname).slice(1)}catch{throw unsupported('对象资源路径编码无效')}
  };
  const chartDocuments=new Map<string,Document>();
  for(const chart of Array.from(drawing.getElementsByTagNameNS('*','chart'))){
    const rel=chart.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');
    if(rel)try{chartDocuments.set(rel,await xml(relationship(rel)));}catch{ /* This chart alone will use its Office preview. */ }
  }
  const objectName=(node:globalThis.Element)=>descendant(node,'cNvPr')?.getAttribute('name')?.slice(0,80)||'Office 对象';
  const bodyOf=(node:globalThis.Element)=>child(child(node,'txSp'),'txBody')??child(node,'txBody');
  function frame(node:globalThis.Element,matrix:OfficeMatrix){
    const props=child(node,node.localName==='grpSp'?'grpSpPr':'spPr'),transform=child(props,'xfrm')??child(node,'xfrm');
    if(!transform)throw unsupported('对象缺少位置信息');
    const off=child(transform,'off'),ext=child(transform,'ext');
    const x=number(off,'x')/9525,y=number(off,'y')/9525,w=number(ext,'cx')/9525,h=number(ext,'cy')/9525;
    const fx=['1','true'].includes(transform.getAttribute('flipH')??'')?-1:1,fy=['1','true'].includes(transform.getAttribute('flipV')??'')?-1:1;
    const m=matrix.translate(x+w/2,y+h/2).rotate(number(transform,'rot')/60000);
    const sx=Math.hypot(m.a,m.b),sy=Math.hypot(m.c,m.d),width=Math.max(4,w*sx),height=Math.max(4,h*sy);
    return {props,transform,w,h,m,sx,sy,fx,fy,local:m.scale(fx,fy).translate(-w/2,-h/2),geometry:{x:m.e-width/2,y:m.f-height/2,width,height,rotation:Math.atan2(m.b,m.a)*180/Math.PI}};
  }
  type Frame=ReturnType<typeof frame>;
  function textElement(node:globalThis.Element,f:Frame):ElementInput|undefined {
    const body=bodyOf(node);if(!body)return;
    const style=child(node,'style'),listStyle=child(body,'lstStyle');
    const paragraphs:TextParagraph[]=children(body,'p').flatMap(p=>{
      const pp=child(p,'pPr'),defaults=child(listStyle,`lvl${number(pp,'lvl')+1}pPr`);
      const base=(text='')=>({fontFamily:'Arial',fontSizePt:18*pageScale,bold:false,italic:false,underline:false,color:color(child(style,'fontRef'),'#000000'),...font(child(child(listStyle,'defPPr'),'defRPr'),text),...font(child(defaults,'defRPr'),text),...font(child(pp,'defRPr'),text)});
      const lines:TextParagraph['runs'][]=[[]];
      for(const r of xmlElements(p)){
        if(r.localName==='br')lines.push([]);
        else if(['r','fld'].includes(r.localName)){
          const text=child(r,'t')?.textContent??'',format={...base(text),...font(child(r,'rPr'),text)};
          // Some Office producers place literal soft breaks inside text runs.
          text.split(/\r\n?|\n|\v/).forEach((part,i)=>{if(i)lines.push([]);lines.at(-1)!.push({text:part,style:format});});
        }
      }
      const align=({l:'left',ctr:'center',r:'right'} as const)[(pp?.getAttribute('algn')??defaults?.getAttribute('algn')??'l') as 'l']??'left';
      const spacing=child(pp,'lnSpc')??child(defaults,'lnSpc'),runs=lines.flat(),emptyStyle={...base(),...font(child(p,'endParaRPr'))},size=runs.length?Math.max(...runs.map(r=>r.style?.fontSizePt??18*pageScale)):emptyStyle.fontSizePt;
      const lineHeight=child(spacing,'spcPts')?number(child(spacing,'spcPts'),'val')/100*pageScale/size:1.2*number(child(spacing,'spcPct'),'val',100000)/100000;
      const after=child(pp,'spcAft'),spaceAfterPt=child(after,'spcPts')?number(child(after,'spcPts'),'val')/100*pageScale:0;
      return lines.map(runs=>({runs:runs.length?runs:[{text:'',style:emptyStyle}],align,
        lineHeight:Math.max(.8,Math.min(3,lineHeight)),spaceAfterPt:Math.min(72,spaceAfterPt),
        ...(child(pp,'buChar')?{list:'bullet' as const}:{}),...(child(pp,'buAutoNum')?{list:'number' as const}:{}),level:Math.min(4,number(pp,'lvl'))}));
    });
    if(!paragraphs.some(p=>p.runs.some(r=>r.text)))return;
    // Group child coordinates can use arbitrary units; text sizes and insets remain pt/EMU.
    const bodyPr=child(body,'bodyPr'),left=number(bodyPr,'lIns',91440)/9525*pageScale,right=number(bodyPr,'rIns',91440)/9525*pageScale,top=number(bodyPr,'tIns',45720)/9525*pageScale,bottom=number(bodyPr,'bIns',45720)/9525*pageScale;
    const radians=f.geometry.rotation*Math.PI/180,dx=(left-right)/2,dy=(top-bottom)/2,tw=Math.max(4,f.geometry.width-left-right),th=Math.max(4,f.geometry.height-top-bottom);
    const textbox=['1','true'].includes(descendant(node,'cNvSpPr')?.getAttribute('txBox')??'');
    const text=makeElement({id:id(),name:textbox?objectName(node):`${objectName(node)} 文字`,type:'text',paragraphs,
      geometry:{...f.geometry,x:f.m.e+dx*Math.cos(radians)-dy*Math.sin(radians)-tw/2,y:f.m.f+dx*Math.sin(radians)+dy*Math.cos(radians)-th/2,width:tw,height:th}});
    text.style.valign=({t:'top',ctr:'middle',b:'bottom'} as const)[(bodyPr?.getAttribute('anchor')??'t') as 't']??'top';
    text.style.textOverflow=['clip','ellipsis'].includes(bodyPr?.getAttribute('vertOverflow')??'')?'clip':'visible';
    Object.assign(text.style,{fontSizePt:18*pageScale,color:color(child(style,'fontRef'),'#000000'),align:paragraphs[0].align},paragraphs.flatMap(p=>p.runs).find(r=>r.text)?.style);
    return text;
  }
  function shapeStyle(item:ElementInput,node:globalThis.Element,f:Frame,inheritedFill?:globalThis.Element){
    const props=f.props,style=child(node,'style'),fillRef=child(style,'fillRef'),owner=child(props,'grpFill')?inheritedFill:props;
    const fill=child(owner,'solidFill'),ln=child(props,'ln'),stroke=child(ln,'solidFill');
    item.style.fill=color(fill,color(fillRef,'#4874CB'));
    item.style.fillOpacity=child(owner,'noFill')||!fill&&(!fillRef||number(fillRef,'idx')===0)?0:number(child(xmlElements(fill)[0],'alpha'),'val',100000)/100000;
    item.style.stroke=color(stroke,color(child(style,'lnRef'),'#365799'));
    item.style.strokeOpacity=number(child(xmlElements(stroke)[0],'alpha'),'val',100000)/100000;
    const explicitLine=ln&&(ln.attributes.length>0||xmlElements(ln).length>0);
    item.style.strokeWidth=child(ln,'noFill')||!explicitLine&&(!child(style,'lnRef')||number(child(style,'lnRef'),'idx')===0)?0:Math.min(20,number(ln,'w',12700)/9525*pageScale);
    const shadow=child(child(props,'effectLst'),'outerShdw');
    if(shadow){const angle=number(shadow,'dir')/60000*Math.PI/180,distance=number(shadow,'dist')/9525*pageScale,alpha=xmlElements(shadow)[0]?number(child(xmlElements(shadow)[0],'alpha'),'val',100000)/100000:1;
      item.style.shadow={color:color(shadow,'#000000'),opacity:alpha,blur:number(shadow,'blurRad')/9525*pageScale,x:distance*Math.cos(angle),y:distance*Math.sin(angle),rotateWithShape:!['0','false'].includes(shadow.getAttribute('rotWithShape')??'')};
    }
  }
  function vectorElement(node:globalThis.Element,f:Frame,paths:VectorPath):ElementInput {
    const corners=[[0,0],[f.w,0],[f.w,f.h],[0,f.h]].map(([x,y])=>f.local.point(x,y));
    const minX=Math.min(...corners.map(p=>p.x)),maxX=Math.max(...corners.map(p=>p.x)),minY=Math.min(...corners.map(p=>p.y)),maxY=Math.max(...corners.map(p=>p.y));
    const width=Math.max(4,maxX-minX),height=Math.max(4,maxY-minY),x=(minX+maxX-width)/2,y=(minY+maxY-height)/2;
    const map=(px:number,py:number)=>{const p=f.local.point(px*f.w,py*f.h);return {x:(p.x-x)/width,y:(p.y-y)/height};};
    const path=paths.map(p=>({...p,commands:p.commands.map((c):PathCommand=>{
      if(c.type==='Z')return c;const end=map(c.x,c.y);
      if(c.type==='M'||c.type==='L')return {type:c.type,...end};
      const a=map(c.x1,c.y1);if(c.type==='Q')return {type:'Q',x1:a.x,y1:a.y,...end};
      const b=map(c.x2,c.y2);return {type:'C',x1:a.x,y1:a.y,x2:b.x,y2:b.y,...end};
    })}));
    return makeElement({id:id(),name:objectName(node),type:'path',path,geometry:{x,y,width,height,rotation:0}});
  }
  function visitNative(node:globalThis.Element,matrix:OfficeMatrix,path:number[],inheritedFill?:globalThis.Element):string[]{
    if(result.elements.length>=maxElementsPerSlide)throw unsupported(`每次粘贴最多 ${maxElementsPerSlide} 个对象`);
    const f=frame(node,matrix),{props,transform}=f;
    if(node.localName==='grpSp'){
      const ext=child(transform,'ext'),chExt=child(transform,'chExt'),chOff=child(transform,'chOff');
      const sx=number(ext,'cx')/number(chExt,'cx',1),sy=number(ext,'cy')/number(chExt,'cy',1);
      if(!Number.isFinite(sx)||!Number.isFinite(sy)||sx<=0||sy<=0)throw unsupported('组合缩放信息无效');
      const m=f.local.scale(sx,sy).translate(-number(chOff,'x')/9525,-number(chOff,'y')/9525);
      const fill=child(props,'solidFill')||child(props,'noFill')?props:inheritedFill;
      return shapeNodes(node).flatMap((child,i)=>visit(child,m,[...path,i],fill));
    }
    if(Math.abs(f.m.a*f.m.c+f.m.b*f.m.d)>.001&&!child(props,'custGeom'))throw unsupported('此对象包含倾斜变形');
    if(node.localName==='graphicFrame'){
      if(descendant(node,'tbl')){
        if(f.fx<0||f.fy<0||f.m.a*f.m.d-f.m.b*f.m.c<0)throw unsupported('翻转的表格暂不支持编辑');
        try{const table=officeTable(node,id(),objectName(node),f.geometry,id,{color,font,pageScale,scaleX:f.sx,scaleY:f.sy,tableStyles,textStyle:source.tableTextStyle});elementInputSchema.parse(table);result.elements.push(table);return [table.id]}
        catch(error){if(error instanceof OfficeTableError)throw unsupported(error.message);throw error}
      }
      const rel=descendant(node,'chart')?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'),doc=rel?chartDocuments.get(rel):undefined;
      const chart=doc&&officeChart(doc,id(),objectName(node),f.geometry,id,color,pageScale,font);
      if(!chart)throw unsupported('此图表或表格的结构暂不支持编辑');
      elementInputSchema.parse(chart);result.elements.push(chart);return [chart.id];
    }
    if(node.localName==='pic'){
      if(flipped(transform)||f.m.a*f.m.d-f.m.b*f.m.c<0)throw unsupported('图片包含翻转效果');
      const embed=descendant(node,'blip')?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');
      if(!embed)throw unsupported('图片没有内嵌资源');
      const resource=relationship(embed),entry=zip.file(resource);
      if(!entry||!/\.(png|jpe?g)$/i.test(resource))throw unsupported('此图片格式需要转换为 PNG');
      const item=makeElement({id:id(),name:objectName(node),type:'image',assetId:'pending',geometry:f.geometry});
      const crop=descendant(node,'srcRect');
      if(crop){const l=number(crop,'l')/100000,t=number(crop,'t')/100000;item.image={fit:'stretch',crop:{x:l,y:t,width:1-l-number(crop,'r')/100000,height:1-t-number(crop,'b')/100000}};}
      elementInputSchema.parse(item);
      pendingImages.push({item,resource,path,node,matrix,inheritedFill});result.elements.push(item);return [item.id];
    }
    if(!['sp','cxnSp'].includes(node.localName))throw unsupported('这种 Office 对象暂不支持编辑');
    const style=child(node,'style'),fillOwner=child(props,'grpFill')?inheritedFill:props;
    if(['gradFill','blipFill','pattFill'].some(key=>child(fillOwner,key)))throw unsupported('渐变、纹理或图片填充暂不支持编辑');
    const effects=xmlElements(child(props,'effectLst'));
    if(effects.some(e=>e.localName!=='outerShdw'||['sx','sy','kx','ky'].some(key=>e.hasAttribute(key))))throw unsupported('此对象包含特殊视觉效果');
    const preset=child(props,'prstGeom')?.getAttribute('prst'),textbox=['1','true'].includes(descendant(node,'cNvSpPr')?.getAttribute('txBox')??'');
    const text=textElement(node,f),paint=makeElement({id:'paint',type:'rect'});shapeStyle(paint,node,f,inheritedFill);
    const hasPaint=paint.style.fillOpacity!==0||paint.style.strokeWidth>0,ids:string[]=[];
    if((!textbox&&(!text||hasPaint))||textbox&&hasPaint&&Boolean(child(props,'solidFill')||child(props,'ln')||number(child(style,'fillRef'),'idx')>0)){
      let item:ElementInput,strokeFill=false;
      if(['line','straightConnector1'].includes(preset??'')){
        const a=f.local.point(0,0),b=f.local.point(f.w,f.h),ln=child(props,'ln');
        const head=child(ln,'headEnd')?.getAttribute('type'),tail=child(ln,'tailEnd')?.getAttribute('type');
        if([head,tail].some(end=>end&&!['none','triangle','arrow'].includes(end)))throw unsupported('此箭头端点样式暂不支持编辑');
        if(['headEnd','tailEnd'].some(key=>{const node=child(ln,key);return node&&node.getAttribute('type')!=='none'&&['w','len'].some(attribute=>node.hasAttribute(attribute)&&node.getAttribute(attribute)!=='med')}))throw unsupported('此箭头端点尺寸暂不支持编辑');
        item=makeElement({id:id(),name:objectName(node),type:'line',geometry:lineGeometry(a,b),connector:{start:{x:a.x,y:a.y},end:{x:b.x,y:b.y},startArrow:head==='triangle'||head==='arrow',endArrow:tail==='triangle'||tail==='arrow',...(head==='arrow'?{startArrowStyle:'open' as const}:{}),...(tail==='arrow'?{endArrowStyle:'open' as const}:{})}});
        links.push({element:item,node});
      }else if(['rect','roundRect','ellipse','triangle'].includes(preset??(textbox?'rect':''))&&!child(props,'custGeom')&&!(preset==='triangle'&&(flipped(transform)||f.m.a*f.m.d-f.m.b*f.m.c<0))){
        item=makeElement({id:id(),name:textbox?`${objectName(node)} 背景`:objectName(node),type:(preset??'rect') as 'rect',geometry:f.geometry});
      }else{
        let paths=officePaths(props,f.w,f.h);if(!paths)throw unsupported(child(props,'custGeom')?'此自定义路径暂不支持编辑':'这种形状类型暂不支持编辑');
        const ln=child(props,'ln');
        strokeFill=['headEnd','tailEnd'].some(key=>!['none',''].includes(child(ln,key)?.getAttribute('type')??''));
        paths=officeCurveArrows(paths,ln,f.w,f.h,Math.sqrt(f.sx*f.sy)/pageScale);if(!paths)throw unsupported('此曲线箭头暂不支持编辑');
        item=vectorElement(node,f,paths);
      }
      shapeStyle(item,node,f,inheritedFill);if(strokeFill){item.style.fill=item.style.stroke;item.style.fillOpacity=item.style.strokeOpacity;}elementInputSchema.parse(item);result.elements.push(item);ids.push(item.id);
    }
    if(text){elementInputSchema.parse(text);result.elements.push(text);ids.push(text.id);}
    return ids;
  }
  const pendingImages:{item:ElementInput;resource:string;path:number[];node:globalThis.Element;matrix:OfficeMatrix;inheritedFill?:globalThis.Element}[]=[];
  function fallback(node:globalThis.Element,matrix:OfficeMatrix,path:number[],error:unknown):string[]{
    const f=frame(node,matrix),text=node.localName==='grpSp'?undefined:textElement(node,f);
    const reason=error instanceof OfficeClipboardError?error.message:'此对象超出可编辑模型的支持范围';
    const item=makeElement({id:id(),name:`${objectName(node)} · 图片预览`,type:'image',assetId:'pending',geometry:f.geometry,officeFallback:reason,image:{fit:'stretch',crop:{x:0,y:0,width:1,height:1}}});
    const request={path,name:objectName(node),reason,hideText:Boolean(text)};
    result.fallbacks.push(request);previews.push({element:item,request,reference:{x:f.m.e-f.w*f.sx/2,y:f.m.f-f.h*f.sy/2,width:f.w*f.sx,height:f.h*f.sy}});result.elements.push(item);
    if(text){result.elements.push(text);return [item.id,text.id];}return [item.id];
  }
  function visit(node:globalThis.Element,matrix:OfficeMatrix,path:number[],inheritedFill?:globalThis.Element):string[]{
    const mark={elements:result.elements.length,previews:previews.length,fallbacks:result.fallbacks.length,images:pendingImages.length,links:links.length};
    let ids:string[];
    try{ids=visitNative(node,matrix,path,inheritedFill);}
    catch(error){
      result.elements.length=mark.elements;previews.length=mark.previews;result.fallbacks.length=mark.fallbacks;pendingImages.length=mark.images;links.length=mark.links;
      ids=fallback(node,matrix,path,error);
    }
    const sourceId=descendant(node,'cNvPr')?.getAttribute('id');if(sourceId&&ids.length)sourceIds.set(sourceId,ids[0]);
    const hidden=['1','true'].includes(descendant(node,'cNvPr')?.getAttribute('hidden')??'');
    const nonvisual=xmlElements(node).find(e=>e.localName.startsWith('nv'));
    const lock=['spLocks','picLocks','graphicFrameLocks','grpSpLocks','cxnSpLocks'].map(name=>descendant(nonvisual,name)).find(Boolean);
    const locked=Boolean(lock&&['noMove','noResize','noRot'].some(name=>['1','true'].includes(lock.getAttribute(name)??'')));
    for(const item of result.elements)if(ids.includes(item.id)){if(hidden)item.hidden=true;if(locked)item.locked=true}
    source.trace?.(path,ids,node,matrix,result.fallbacks.some(f=>f.path.join('.')===path.join('.')));
    return ids;
  }
  for(const [index,node] of nodes.entries()){
    const ids=visit(node,source.matrix??new OfficeMatrix(),[index]);
    if(ids.length>1)result.groups.push({id:id(),name:objectName(node),objectIds:ids});
  }
  // Load original pixels only after all members have been parsed; keep their bytes intact.
  for(const image of pendingImages){
    const data=await readOfficeEntry(zip.file(image.resource)!,5*1024*1024);
    if(data.byteLength>5*1024*1024)throw unsupported('图片超过 5 MB，请减少所选对象');
    images.push({element:image.item,file:new File([data],image.item.name,{type:/\.png$/i.test(image.resource)?'image/png':'image/jpeg'})});
  }
  for(const {element,node} of links){
    const c=element.connector!,props=descendant(node,'cNvCxnSpPr');
    for(const [which,tag] of [['start','stCxn'],['end','endCxn']] as const){
      const targetId=sourceIds.get(child(props,tag)?.getAttribute('id')??''),target=result.elements.find(e=>e.id===targetId),endpoint=c[which];
      if(!target||target.type==='line'||!('x'in endpoint))continue;
      const matches=(['top','left','bottom','right'] as Anchor[]).map(anchor=>({anchor,point:anchorPoint(target,anchor)})).sort((a,b)=>Math.hypot(a.point.x-endpoint.x,a.point.y-endpoint.y)-Math.hypot(b.point.x-endpoint.x,b.point.y-endpoint.y));
      if(Math.hypot(matches[0].point.x-endpoint.x,matches[0].point.y-endpoint.y)<3)c[which]={objectId:target.id,anchor:matches[0].anchor};
    }
  }
  if(!result.elements.length){if(source.allowEmpty)return result;throw unsupported('选区中没有可见对象');}
  if(result.elements.length>maxElementsPerSlide)throw unsupported(`选区超过 ${maxElementsPerSlide} 个对象，请分批复制`);
  if(previews.length){
    if(!render)throw unsupported(`“${previews[0].request.name}”：${previews[0].request.reason}，需要本机 Office 生成独立预览`);
    const rendered=await render(previews.map(p=>p.request),nodes.length);
    if(rendered.length!==previews.length||rendered.some(p=>!p.image))throw unsupported('复杂对象预览不完整，请重新粘贴');
    for(const [index,preview] of previews.entries()){
      const value=rendered[index],b=value.bounds,a=value.anchor,r=preview.reference;
      if(b&&!a&&source.fitSelection===false) preview.element.geometry={...b,rotation:0};
      if(b&&a){
        const sx=r.width/a.width,sy=r.height/a.height,w=b.width*sx,h=b.height*sy,width=Math.max(4,w),height=Math.max(4,h);
        preview.element.geometry={x:r.x+(b.x-a.x)*sx+(w-width)/2,y:r.y+(b.y-a.y)*sy+(h-height)/2,width,height,rotation:0};
      }
      images.push({element:preview.element,file:new File([Uint8Array.from(atob(value.image),c=>c.charCodeAt(0))],preview.element.name+'.png',{type:'image/png'})});
    }
  }
  if(source.fitSelection!==false){
  const bounds=selectionBounds(result.elements)!,scale=Math.min(1,1280/bounds.width,720/bounds.height),dx=(1280-bounds.width*scale)/2,dy=(720-bounds.height*scale)/2;
  for(const e of result.elements){
    const g=e.geometry;e.geometry={...g,x:(g.x-bounds.x)*scale+dx,y:(g.y-bounds.y)*scale+dy,width:Math.max(4,g.width*scale),height:Math.max(4,g.height*scale)};
    if(e.connector)for(const point of [e.connector.start,e.connector.end])if('x'in point){point.x=(point.x-bounds.x)*scale+dx;point.y=(point.y-bounds.y)*scale+dy;}
    e.style.fontSizePt=Math.max(6,e.style.fontSizePt*scale);e.style.strokeWidth*=scale;
    if(e.style.shadow){e.style.shadow.blur*=scale;e.style.shadow.x*=scale;e.style.shadow.y*=scale;}
    if(e.paragraphs)for(const p of e.paragraphs){if(p.spaceAfterPt)p.spaceAfterPt*=scale;for(const r of p.runs)if(r.style?.fontSizePt)r.style.fontSizePt=Math.max(6,r.style.fontSizePt*scale);}
    if(e.table){
      e.table.options.padding*=scale;e.table.options.borderWidth*=scale;
      for(const column of e.table.columns)column.width*=scale;
      for(const row of e.table.rows){row.height*=scale;for(const cell of row.cells){
        const style=cell.style;if(!style)continue;
        if(style.fontSizePt!==undefined)style.fontSizePt=Math.max(6,style.fontSizePt*scale);
        if(style.padding)for(const side of ['top','right','bottom','left'] as const)style.padding[side]*=scale;
        for(const border of Object.values(style.borders??{}))if(border)border.width*=scale;
      }}
    }
    if(e.chart)for(const key of ['categoryFontSizePt','valueFontSizePt','dataLabelFontSizePt'] as const){const size=e.chart.options[key];if(size!==undefined)e.chart.options[key]=Math.max(6,size*scale);}
    if(e.chart)for(const key of ['categoryTitleStyle','valueTitleStyle'] as const){const style=e.chart.options[key];if(style?.fontSizePt!==undefined)style.fontSizePt=Math.max(6,style.fontSizePt*scale);}
    elementInputSchema.parse(e);
  }
  }
  for(const e of result.elements)elementInputSchema.parse(e);
  for(const {element,file} of images)element.assetId=(await upload(file)).id;
  return result;
}
