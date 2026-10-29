import JSZip from 'jszip';
import { elementInputSchema, makeElement, plainText, type ElementInput, type RunStyle, type TextParagraph } from '@mappt/document';
import type { ObjectClipboard } from './clipboard.ts';

const children = (node: globalThis.Element | null | undefined, name: string) => Array.from(node?.children ?? []).filter(e => e.localName === name);
const child = (node: globalThis.Element | null | undefined, name: string) => children(node, name)[0];
const descendant = (node: globalThis.Element | Document, name: string) => Array.from(node.getElementsByTagNameNS('*', name))[0];
const number = (node: globalThis.Element | undefined, key: string, fallback = 0) => Number(node?.getAttribute(key) ?? fallback);
const flipped = (node: globalThis.Element) => ['flipH','flipV'].some(key => ['1','true'].includes(node.getAttribute(key) ?? ''));
const unsupported = () => new Error('此 Office 对象包含暂不支持的效果，请作为图片粘贴');

/** Bounded DrawingML clipboard ingestion. Unsupported objects fall back as a whole. */
export async function officeClipboard(base64: string, upload: (file: File) => Promise<{id:string}>): Promise<ObjectClipboard> {
  const zip = await JSZip.loadAsync(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
  const entries = Object.values(zip.files);
  if (entries.length > 200 || entries.reduce((n, f) => n + ((f as any)._data?.uncompressedSize ?? 0), 0) > 20_000_000) throw unsupported();
  async function xml(path: string) {
    const content = await zip.file(path)?.async('string');
    if (!content || content.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(content)) throw unsupported();
    const doc = new DOMParser().parseFromString(content, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw unsupported();
    return doc;
  }
  const drawingPath = entries.find(f => /drawings\/drawing1.xml$/.test(f.name))?.name;
  if (!drawingPath) throw unsupported();
  const drawing = await xml(drawingPath), themePath = entries.find(f => /theme\/theme1.xml$/.test(f.name))?.name;
  const theme = themePath ? await xml(themePath) : undefined;
  const colors = new Map<string,string>();
  const scheme = theme && descendant(theme,'clrScheme');
  for (const item of Array.from(scheme?.children ?? [])) colors.set(item.localName, item.firstElementChild?.getAttribute('lastClr') ?? item.firstElementChild?.getAttribute('val') ?? '000000');
  colors.set('tx1',colors.get('dk1')??'000000'); colors.set('bg1',colors.get('lt1')??'FFFFFF'); colors.set('tx2',colors.get('dk2')??'000000'); colors.set('bg2',colors.get('lt2')??'FFFFFF');
  function color(node: globalThis.Element | undefined, fallback: string): string {
    const c = node && Array.from(node.children).find(e => ['srgbClr','schemeClr','sysClr'].includes(e.localName));
    if (!c) return fallback;
    let hex = c.getAttribute('lastClr') ?? (c.localName === 'schemeClr' ? colors.get(c.getAttribute('val')!) : c.getAttribute('val'));
    if (!hex || !/^[a-f\d]{6}$/i.test(hex)) return fallback;
    let rgb = [0,2,4].map(i=>parseInt(hex!.slice(i,i+2),16));
    for (const effect of Array.from(c.children)) {
      const value = number(effect,'val')/100000;
      if (['lumMod','shade'].includes(effect.localName)) rgb=rgb.map(v=>v*value);
      if (effect.localName==='lumOff') rgb=rgb.map(v=>v+255*value);
      if (effect.localName==='tint') rgb=rgb.map(v=>v+(255-v)*value);
    }
    return '#'+rgb.map(v=>Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join('');
  }
  function font(node: globalThis.Element | undefined): RunStyle {
    if (!node) return {};
    let family = child(node,'ea')?.getAttribute('typeface') || child(node,'latin')?.getAttribute('typeface');
    if (family?.startsWith('+')) family = theme ? child(descendant(theme,family.includes('mj')?'majorFont':'minorFont'),'ea')?.getAttribute('typeface') || 'Arial' : 'Arial';
    return { ...(family?{fontFamily:family}:{}), ...(node.hasAttribute('sz')?{fontSizePt:Math.max(6,Math.min(144,number(node,'sz')/100))}:{}), ...(node.hasAttribute('b')?{bold:node.getAttribute('b')==='1'}:{}), ...(node.hasAttribute('i')?{italic:node.getAttribute('i')==='1'}:{}), ...(node.hasAttribute('u')?{underline:node.getAttribute('u')!=='none'}:{}), ...(child(node,'solidFill')?{color:color(child(node,'solidFill'),'#17213B')}:{}) };
  }
  const result: ObjectClipboard = {elements:[],groups:[]};
  const images: {element:ElementInput;path:string}[]=[];
  let next=0;
  const id=()=>`office_${++next}`;
  function visit(node: globalThis.Element, matrix: DOMMatrix): string[] {
    if (result.elements.length > 100) throw unsupported();
    if (node.localName==='grpSp') {
      const transform=child(child(node,'grpSpPr'),'xfrm');
      if (!transform || flipped(transform)) throw unsupported();
      const off=child(transform,'off'), ext=child(transform,'ext'), chOff=child(transform,'chOff'),chExt=child(transform,'chExt');
      const x=number(off,'x')/9525,y=number(off,'y')/9525,w=number(ext,'cx')/9525,h=number(ext,'cy')/9525;
      const sx=number(ext,'cx')/number(chExt,'cx',1),sy=number(ext,'cy')/number(chExt,'cy',1);
      const m=matrix.translate(x+w/2,y+h/2).rotate(number(transform,'rot')/60000).translate(-w/2,-h/2).scale(sx,sy).translate(-number(chOff,'x')/9525,-number(chOff,'y')/9525);
      const ids=Array.from(node.children).filter(e=>['sp','pic','cxnSp','grpSp','graphicFrame'].includes(e.localName)).flatMap(e=>visit(e,m));
      return ids;
    }
    if (!['sp','pic','cxnSp'].includes(node.localName)) throw unsupported();
    const props=child(node,'spPr'),transform=child(props,'xfrm');
    if (!transform || flipped(transform)) throw unsupported();
    const off=child(transform,'off'),ext=child(transform,'ext');
    const x=number(off,'x')/9525,y=number(off,'y')/9525,w=number(ext,'cx')/9525,h=number(ext,'cy')/9525;
    const m=matrix.translate(x+w/2,y+h/2).rotate(number(transform,'rot')/60000);
    const width=Math.max(4,w*Math.hypot(m.a,m.b)),height=Math.max(4,h*Math.hypot(m.c,m.d));
    if (Math.abs(m.a*m.c+m.b*m.d)>0.001) throw unsupported();
    const geometry={x:m.e-width/2,y:m.f-height/2,width,height,rotation:Math.atan2(m.b,m.a)*180/Math.PI};
    const name=descendant(node,'cNvPr')?.getAttribute('name')?.slice(0,90)||'Office 对象';
    const ids:string[]=[];
    if (node.localName==='pic') {
      const blip=descendant(node,'blip'),embed=blip?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');
      if (!embed) throw unsupported();
      const item=makeElement({id:id(),name,type:'image',assetId:'pending',geometry});
      const crop=descendant(node,'srcRect');
      if (crop) { const l=number(crop,'l')/100000,t=number(crop,'t')/100000; item.image={fit:'stretch',crop:{x:l,y:t,width:1-l-number(crop,'r')/100000,height:1-t-number(crop,'b')/100000}}; }
      images.push({element:item,path:embed}); result.elements.push(item); return [item.id];
    }
    const preset=child(props,'prstGeom')?.getAttribute('prst');
    const textbox=['1','true'].includes(descendant(node,'cNvSpPr')?.getAttribute('txBox')??'');
    const style=child(node,'style'), fillRef=child(style,'fillRef');
    const hasFill=!child(props,'noFill') && Boolean(child(props,'solidFill') || fillRef && number(fillRef,'idx')>0);
    if (child(props,'gradFill') || child(props,'blipFill') || child(props,'pattFill')) throw unsupported();
    if (!textbox || hasFill) {
      const type=({rect:'rect',roundRect:'roundRect',triangle:'triangle',ellipse:'ellipse',line:'line'} as Record<string,ElementInput['type']>)[preset??(textbox?'rect':'')];
      if (!type || child(props,'custGeom')) throw unsupported();
      const item=makeElement({id:id(),name:textbox?`${name} 背景`:name,type,geometry});
      item.style.fill=color(child(props,'solidFill'),color(fillRef,'#4874CB'));
      const ln=child(props,'ln');item.style.stroke=color(child(ln,'solidFill'),color(child(style,'lnRef'),'#365799'));item.style.strokeWidth=child(ln,'noFill')||!ln&&!child(style,'lnRef')?0:Math.min(20,number(ln,'w',12700)/9525);
      const fillColor=child(props,'solidFill')?.firstElementChild;
      if (child(fillColor,'alpha')) item.style.opacity=number(child(fillColor,'alpha'),'val',100000)/100000;
      if (child(props,'noFill') && type!=='line') throw unsupported();
      if (type==='line') { const a=new DOMPoint(-w/2,-h/2).matrixTransform(m),b=new DOMPoint(w/2,h/2).matrixTransform(m);item.connector={start:{x:a.x,y:a.y},end:{x:b.x,y:b.y},endArrow:Boolean(child(ln,'tailEnd')&&child(ln,'tailEnd')?.getAttribute('type')!=='none')}; }
      result.elements.push(item);ids.push(item.id);
    }
    const body=descendant(node,'txBody');
    if (body) {
      const listStyle=child(body,'lstStyle');
      const paragraphs:TextParagraph[]=children(body,'p').flatMap(p=>{
        const pp=child(p,'pPr');
        const defaults=child(listStyle,`lvl${number(pp,'lvl')+1}pPr`);
        const base={...font(child(child(listStyle,'defPPr'),'defRPr')),...font(child(defaults,'defRPr')),...font(child(pp,'defRPr'))};
        const lines:TextParagraph['runs'][]=[[]];
        for (const r of Array.from(p.children)) {
          if (r.localName==='br') lines.push([]);
          else if (['r','fld'].includes(r.localName)) lines.at(-1)!.push({text:child(r,'t')?.textContent??'',style:{...base,...font(child(r,'rPr'))}});
        }
        const align=({l:'left',ctr:'center',r:'right'} as const)[(pp?.getAttribute('algn')??defaults?.getAttribute('algn')??'l') as 'l'];
        return lines.map(runs=>({runs:runs.length?runs:[{text:'',style:base}],align:align??'left',...(child(pp,'buChar')?{list:'bullet' as const}:{}),...(child(pp,'buAutoNum')?{list:'number' as const}:{}),level:Math.min(4,number(pp,'lvl'))}));
      });
      if (paragraphs.some(p=>p.runs.some(r=>r.text))) {
        const bodyPr=child(body,'bodyPr');
        const left=number(bodyPr,'lIns',91440)/9525,right=number(bodyPr,'rIns',91440)/9525,top=number(bodyPr,'tIns',45720)/9525,bottom=number(bodyPr,'bIns',45720)/9525;
        const radians=geometry.rotation*Math.PI/180,dx=(left-right)/2,dy=(top-bottom)/2;
        const tw=Math.max(4,width-left-right),th=Math.max(4,height-top-bottom);
        const text=makeElement({id:id(),name:textbox?name:`${name} 文字`,type:'text',text:plainText(paragraphs),paragraphs,
          geometry:{...geometry,x:m.e+dx*Math.cos(radians)-dy*Math.sin(radians)-tw/2,y:m.f+dx*Math.sin(radians)+dy*Math.cos(radians)-th/2,width:tw,height:th}});
        text.style.valign=({t:'top',ctr:'middle',b:'bottom'} as const)[(bodyPr?.getAttribute('anchor')??'t') as 't']??'top';
        const first=paragraphs.flatMap(p=>p.runs).find(r=>r.text)?.style;
        Object.assign(text.style,{fontSizePt:18,color:color(child(style,'fontRef'),'#000000'),align:paragraphs[0].align},first);
        result.elements.push(text);ids.push(text.id);
      }
    }
    return ids;
  }
  const root=descendant(drawing,'lockedCanvas');
  if (!root) throw unsupported();
  for (const node of Array.from(root.children).filter(e=>!['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName))) {
    const ids=visit(node,new DOMMatrix());
    if (ids.length>1) result.groups.push({id:id(),name:descendant(node,'cNvPr')?.getAttribute('name')?.slice(0,100)||'Office 组合',objectIds:ids});
  }
  if (!result.elements.length || result.elements.length>100) throw unsupported();
  // Keep relative positions and fit a large selection to the current slide.
  const left=Math.min(...result.elements.map(e=>e.geometry.x)),top=Math.min(...result.elements.map(e=>e.geometry.y));
  const width=Math.max(...result.elements.map(e=>e.geometry.x+e.geometry.width))-left,height=Math.max(...result.elements.map(e=>e.geometry.y+e.geometry.height))-top;
  const scale=Math.min(1,1120/width,600/height),dx=(1280-width*scale)/2,dy=(720-height*scale)/2;
  for (const e of result.elements) { const g=e.geometry;e.geometry={...g,x:(g.x-left)*scale+dx,y:(g.y-top)*scale+dy,width:Math.max(4,g.width*scale),height:Math.max(4,g.height*scale)};if(e.connector)for(const point of [e.connector.start,e.connector.end])if('x'in point){point.x=(point.x-left)*scale+dx;point.y=(point.y-top)*scale+dy;}e.style.fontSizePt=Math.max(6,e.style.fontSizePt*scale);e.style.strokeWidth*=scale;if(e.paragraphs)for(const p of e.paragraphs)for(const r of p.runs)if(r.style?.fontSizePt)r.style.fontSizePt=Math.max(6,r.style.fontSizePt*scale);elementInputSchema.parse(e); }
  if (images.length) {
    const rels=await xml(drawingPath.replace(/([^/]+)$/, '_rels/$1.rels'));
    for (const image of images) {
      const rel=Array.from(rels.getElementsByTagNameNS('*','Relationship')).find(r=>r.getAttribute('Id')===image.path);
      const target=rel?.getAttribute('Target');if(!target||rel?.getAttribute('TargetMode')==='External')throw unsupported();
      const path=new URL(target,`https://clipboard.invalid/${drawingPath}`).pathname.slice(1),entry=zip.file(path);
      if (!entry || !/\.(png|jpe?g)$/i.test(path)) throw unsupported();
      const file=new File([await entry.async('arraybuffer')],image.element.name,{type:/\.png$/i.test(path)?'image/png':'image/jpeg'});
      image.element.assetId=(await upload(file)).id;
    }
  }
  return result;
}
