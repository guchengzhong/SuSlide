import { createHash, randomUUID } from 'node:crypto';
import { imageSize } from 'image-size';
import type JSZip from 'jszip';
import { applyBatch, dependenciesFor, DocumentError, newDeck, validateDeck, type Deck, type Slide } from '@mappt/document';
import { parseOfficeDrawing, type OfficeFallback, type OfficePreview } from './officeClipboard.ts';
import { OfficeMatrix, xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';
import { loadPptx, ns, parseXml, readXml, relationships, resolvePart } from './archive.ts';

export type SourceObject = { shapeId: string; path: number[]; objectIds: string[]; parent: number[]; fallback: boolean; hasLinks?: boolean };
export type SourceSlide = { slideId: string; part: string; objects: SourceObject[]; hasTiming?: boolean };
export type PptxSource = { presentationPart: string; width: number; height: number; slides: SourceSlide[]; baseline: Deck; warnings: string[] };
export type ImportedAsset = { id: string; name: string; mime: string; data: Buffer };
export type FilePreviewRequest = OfficeFallback & { slideIndex: number; shapeId: string };
export type PptxImportOptions = { deckId: string; title: string; sourceId: string; name?: string;
  render?: (objects: FilePreviewRequest[]) => Promise<OfficePreview[]>; cancelled?: () => boolean };
const uid = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20);
const shapes = (node: Element) => xmlElements(node).filter(e => !['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName));
const nativeId = (node: Element) => descendant(node, 'cNvPr')?.getAttribute('id') ?? '';
const ph = (node: Element) => descendant(node, 'ph');

function mergeXml(document: Document, nodes: (Element | undefined)[]): Element | undefined {
  let merged: Element | undefined;
  for (const node of nodes) {
    if (!node) continue;
    if (!merged) { merged = document.importNode(node, true) as Element; continue; }
    for (const attr of Array.from(node.attributes)) merged.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    for (const member of xmlElements(node)) {
      const previous = child(merged, member.localName);
      const value = mergeXml(document, [previous, member])!;
      if (previous) merged.replaceChild(value, previous); else merged.appendChild(value);
    }
  }
  return merged;
}
function replaceChild(parent: Element, value: Element | undefined) {
  if (!value) return;
  const old = child(parent, value.localName);
  if (old) parent.replaceChild(value, old); else parent.appendChild(value);
}
function matchingPlaceholder(root: Document | undefined, placeholder: Element | undefined) {
  if (!root || !placeholder) return undefined;
  const index = placeholder.getAttribute('idx') ?? '0', type = placeholder.getAttribute('type') ?? 'obj';
  const candidates = Array.from(root.getElementsByTagNameNS(ns.p, 'sp'));
  return candidates.find(s => ph(s) && (ph(s)!.getAttribute('idx') ?? '0') === index)
    ?? candidates.find(s => ph(s) && (ph(s)!.getAttribute('type') ?? 'obj') === type);
}
/** Resolve inherited properties only in the parsing copy; original XML remains untouched. */
function inheritSlide(slide: Document, layout: Document | undefined, master: Document | undefined, presentation: Document) {
  const copy = slide.cloneNode(true) as Document;
  for (const shape of Array.from(copy.getElementsByTagNameNS(ns.p, 'sp'))) {
    const placeholder = ph(shape), layoutShape = matchingPlaceholder(layout, placeholder), masterShape = matchingPlaceholder(master, placeholder);
    replaceChild(shape, mergeXml(copy, [child(masterShape,'spPr'),child(layoutShape,'spPr'),child(shape,'spPr')]));
    replaceChild(shape, mergeXml(copy, [child(masterShape,'style'),child(layoutShape,'style'),child(shape,'style')]));
    const body = child(shape, 'txBody');
    if (!body) continue;
    replaceChild(body, mergeXml(copy, [child(child(masterShape,'txBody'),'bodyPr'),child(child(layoutShape,'txBody'),'bodyPr'),child(body,'bodyPr')]));
    const kind = placeholder?.getAttribute('type') ?? 'obj';
    const masterStyle = child(descendant(master,'txStyles'), ['title','ctrTitle'].includes(kind) ? 'titleStyle' : kind === 'body' ? 'bodyStyle' : 'otherStyle');
    const style = copy.createElementNS(ns.a, 'a:lstStyle');
    for (const source of [descendant(presentation,'defaultTextStyle'),masterStyle,child(child(masterShape,'txBody'),'lstStyle'),child(child(layoutShape,'txBody'),'lstStyle'),child(body,'lstStyle')]) {
      for (const level of xmlElements(source)) replaceChild(style, mergeXml(copy, [child(style,level.localName),level]));
    }
    replaceChild(body, style);
  }
  return copy;
}
async function related(zip: JSZip, part: string, kind: string) {
  const rel = (await relationships(zip, part)).find(r => r.type.endsWith('/' + kind) && !r.external);
  if (!rel) return undefined;
  const name = resolvePart(part, rel.target);
  return { part: name, doc: await readXml(zip, name) };
}
function slideBackground(slide: Document, layout: Document | undefined, master: Document | undefined, theme: Document | undefined) {
  const background = child(descendant(slide,'cSld'),'bg') ?? child(descendant(layout,'cSld'),'bg') ?? child(descendant(master,'cSld'),'bg');
  const solid = descendant(background,'srgbClr'); if (solid?.getAttribute('val')?.match(/^[\da-f]{6}$/i)) return '#' + solid.getAttribute('val');
  let role = descendant(background,'schemeClr')?.getAttribute('val') ?? 'bg1';
  const map = descendant(slide,'overrideClrMapping') ?? descendant(layout,'overrideClrMapping') ?? descendant(master,'clrMap');
  role = map?.getAttribute(role) ?? ({bg1:'lt1',bg2:'lt2',tx1:'dk1',tx2:'dk2'} as Record<string,string>)[role] ?? role;
  const value = xmlElements(child(descendant(theme,'clrScheme'),role))[0];
  return '#' + (value?.getAttribute('lastClr') ?? value?.getAttribute('val') ?? 'FFFFFF');
}

export async function importPptx(data: Uint8Array, options: PptxImportOptions) {
  const zip = await loadPptx(data), rel = (await relationships(zip,'')).find(r => r.type.endsWith('/officeDocument') && !r.external);
  if (!rel) throw new DocumentError(422,'INVALID_PPTX','文件中没有演示文稿');
  const presentationPart = resolvePart('',rel.target), presentation = await readXml(zip,presentationPart), size = descendant(presentation,'sldSz');
  const width = Number(size?.getAttribute('cx')), height = Number(size?.getAttribute('cy'));
  if (!(width > 0 && height > 0) || Math.abs(width/height-16/9) > .01) throw new DocumentError(422,'PPTX_PAGE_SIZE','当前直接导入支持 16:9 演示文稿');
  const slideRefs = children(descendant(presentation,'sldIdLst'),'sldId'), rels = await relationships(zip,presentationPart);
  const tableStyles = await related(zip,presentationPart,'tableStyles');
  if (!slideRefs.length || slideRefs.length > 100) throw new DocumentError(422,'PPTX_SLIDE_LIMIT','请选择 1～100 页的演示文稿');
  let deck = newDeck(options.deckId, options.title, uid('slide'));
  const sourceSlides: SourceSlide[] = [], assets: ImportedAsset[] = [], warnings: string[] = [], assetHashes=new Map<string,ImportedAsset>();
  for (const [index, ref] of slideRefs.entries()) {
    if(options.cancelled?.())throw new DocumentError(409,'IMPORT_CANCELLED','导入已取消，文稿未创建');
    const relationship = rels.find(r => r.id === ref.getAttributeNS(ns.r,'id') && r.type.endsWith('/slide') && !r.external);
    if (!relationship) throw new DocumentError(422,'INVALID_PPTX_RELATION','页面关系缺失');
    const part = resolvePart(presentationPart,relationship.target), doc = await readXml(zip,part);
    const layout = await related(zip,part,'slideLayout'), master = layout && await related(zip,layout.part,'slideMaster'), theme = master && await related(zip,master.part,'theme');
    const normalized = inheritSlide(doc,layout?.doc,master?.doc,presentation), objects: SourceObject[] = [];
    const hasTiming=Boolean(child(doc.documentElement,'timing'));
    if(hasTiming)warnings.push(`第 ${index+1} 页的动画保留在原文件中；编辑器显示静态内容`);
    const masterTree=descendant(master?.doc,'spTree');
    if(masterTree&&shapes(masterTree).some(s=>!ph(s))&&doc.documentElement.getAttribute('showMasterSp')!=='0')warnings.push(`第 ${index+1} 页的母版装饰保留在原文件，编辑器暂不显示这些装饰`);
    const backgroundNode=child(descendant(doc,'cSld'),'bg')??child(descendant(layout?.doc,'cSld'),'bg')??child(descendant(master?.doc,'cSld'),'bg');
    if(['gradFill','blipFill','pattFill'].some(kind=>descendant(backgroundNode,kind)))warnings.push(`第 ${index+1} 页使用复杂背景；编辑器显示近似底色，保真导出保留原始背景`);
    const parsed = await parseOfficeDrawing({ zip,drawingPath:part,themePath:theme?.part,drawing:normalized,tableStyles:tableStyles?.doc,tableTextStyle:mergeXml(normalized,[descendant(presentation,'defaultTextStyle'),child(descendant(master?.doc,'txStyles'),'otherStyle')]),parseXml,rootName:'spTree',fitSelection:false,allowEmpty:true,idPrefix:uid('pptx'),
      matrix:new OfficeMatrix().scale(1280*9525/width,720*9525/height),pageScale:1280*9525/width,
      trace:(path,objectIds,node,parent,fallback)=>{ if (node.localName !== 'grpSp'||fallback) objects.push({shapeId:nativeId(node),path,objectIds,parent:parent.values(),fallback,hasLinks:Boolean(descendant(node,'hlinkClick')||descendant(node,'hlinkMouseOver'))}); },
    }, async file => {
      if(options.cancelled?.())throw new DocumentError(409,'IMPORT_CANCELLED','导入已取消，文稿未创建');
      const data=Buffer.from(await file.arrayBuffer()),hash=createHash('sha256').update(data).digest('hex');
      const existing=assetHashes.get(hash);if(existing)return existing;
      try{const size=imageSize(data);if(!size.width||!size.height||size.width*size.height>40_000_000||!['png','jpg'].includes(size.type??''))throw new Error('Invalid image')}catch{throw new DocumentError(422,'INVALID_PPTX_IMAGE','文稿包含损坏或过大的图片')}
      const asset = {id:uid('asset'),name:file.name.slice(0,200),mime:file.type,data};assets.push(asset);assetHashes.set(hash,asset);return asset;
    }, options.render ? async items => {
      const tree=descendant(doc,'spTree')!;
      return options.render!(items.map(item=>{let node=tree;for(const i of item.path)node=shapes(node)[i];return {...item,slideIndex:index,shapeId:nativeId(node)};}));
    } : undefined);
    for (const item of parsed.fallbacks) {
      const object=objects.find(o=>o.path.join('.')===item.path.join('.'));if(object)object.fallback=true;
      warnings.push(`第 ${index+1} 页：${item.name}保留原生结构，编辑器显示预览（${item.reason}）`);
    }
    if(objects.some(o=>o.hasLinks))warnings.push(`第 ${index+1} 页的超链接保留在原文件；修改对应对象的文字或外观时，导出会说明链接保留限制`);
    const slideId = uid('slide');
    const note = await related(zip,part,'notesSlide');
    const notes = note ? Array.from(note.doc.getElementsByTagNameNS(ns.p,'sp')).filter(s=>ph(s)?.getAttribute('type')==='body').flatMap(s=>Array.from(s.getElementsByTagNameNS(ns.a,'p')).map(p=>Array.from(p.getElementsByTagNameNS(ns.a,'t')).map(t=>t.textContent??'').join(''))).join('\n') : '';
    const background = slideBackground(doc,layout?.doc,master?.doc,theme?.doc);
    const ops = [{ type:'addSlide' as const,slideId,name:`第 ${index+1} 页`,background,notes,elements:parsed.elements,groups:parsed.groups },
      ...(!index?[{type:'deleteSlide' as const,slideId:deck.slides[0].id}]:[])];
    deck=applyBatch(deck,{idempotencyKey:'import_page',ops,readSet:dependenciesFor(deck,ops)}).deck;
    const mapped=objects.filter(o=>o.objectIds.every(id=>parsed.elements.some(e=>e.id===id)));
    if(mapped.some(o=>!/^\d+$/.test(o.shapeId))||new Set(mapped.map(o=>o.shapeId)).size!==mapped.length)throw new DocumentError(422,'PPTX_OBJECT_ID','页面包含缺失或重复的原生对象 ID，无法可靠建立编辑映射');
    sourceSlides.push({slideId,part,hasTiming,objects:mapped});
  }
  deck.revision=1;deck.fieldVersions={title:1,slides:1};deck.deletedIds={};
  for(const slide of deck.slides){slide.version=1;for(const key of Object.keys(slide.fieldVersions) as (keyof Slide['fieldVersions'])[])slide.fieldVersions[key]=1;}
  deck.pptxSource={id:options.sourceId,name:options.name??options.title+'.pptx'};
  validateDeck(deck);
  const source: PptxSource = {presentationPart,width,height,slides:sourceSlides,baseline:structuredClone(deck),warnings};
  return {deck,assets,source};
}
