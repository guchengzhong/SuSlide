import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip, { type JSZipObject } from 'jszip';
import { footerElements, logoElements, chartSeriesKind, chartSeriesMarkers, DocumentError, plainText, resolveGeometry, resolveRunStyle, selectionBounds, tableGeometry, tableGrid, textParagraphs, transformGeometry, validateDeck, type Deck, type Slide, type Element as DeckElement, type Geometry, type ResolvedRunStyle, type TextParagraph } from '@suslide/document';
import { exportPptx, type PptxAssets } from './index.ts';
import { patchMasterThemes } from './nativeTheme.ts';
import { patchNotesBody } from './notesRoundtrip.ts';
import { patchNativeChartData } from './chartRoundtrip.ts';
import { patchNativeConnector } from './connectorRoundtrip.ts';
import { onlyTableCellTextChanged, patchNativeTableText } from './tableRoundtrip.ts';
import { refreshSourceTiming, type PptxSource } from './import.ts';
import { alternateContentTransformTargets, containsOfficeMath, hasNodeTransform, isAlternateContent, resolveAlternateContent } from './officeMath.ts';
import { OfficeMatrix, xmlChild as child, xmlDescendant as descendant, xmlElements } from './officeXml.ts';
import { ns, parseXml, readXml, referenceCount, relationshipPath, relationships, resolvePart, serializeXml, type Relationship } from './archive.ts';
import { pptxPageLayout, sourceBoundsIssue } from './pageAspect.ts';

export type PreservationIssue = { slideId?: string; objectId?: string; message: string };
// Compare JSON model content directly. Property order and version counters do not
// affect the OOXML; array order does. Missing optional object properties are omitted.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i] ?? null, b[i] ?? null)) return false;
    return true;
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = (value: Record<string, unknown>) => Object.keys(value).filter(
    key => key !== 'version' && key !== 'fieldVersions' && value[key] !== undefined);
  const leftKeys = keys(left);
  return leftKeys.length === keys(right).length
    && leftKeys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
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
// setTheme can bind the default stroke of an imported chart even when its
// frame has no stroke. This editor-only change must never regenerate the
// underlying OOXML chart or replace its embedded workbook.
function keepNativeChartFrames(deck: Deck, source: PptxSource): Deck {
  if (!deck.theme || same(deck.theme, source.baseline.theme)) return deck;
  const baseline = new Map(source.baseline.slides.flatMap(s => s.elements.filter(e => e.chart).map(e => [e.id,e] as const)));
  return { ...deck, slides: deck.slides.map(s => ({ ...s, elements: s.elements.map(e => {
    const before = baseline.get(e.id);
    if (!before || !e.chart || e.style.strokeWidth !== 0 || e.style.theme?.stroke !== 'accent') return e;
    const style = { ...e.style, stroke: before.style.stroke, theme: before.style.theme };
    const defaults = { fillOpacity: 1, strokeOpacity: 1, shadow: null, textOverflow: 'clip', valign: 'top' };
    return same({ ...defaults, ...style }, { ...defaults, ...before.style }) ? { ...e, style: before.style } : e;
  }) })) };
}

function onlySlideNumbersChanged(before: DeckElement, after: DeckElement) {
  if (!before.paragraphs || !after.paragraphs || !before.paragraphs.some(p => p.runs.some(r => r.field === 'slideNumber'))) return false;
  const paragraphs = before.paragraphs.map((p,i) => ({...p,runs:p.runs.map((r,j) => r.field === 'slideNumber'
    ? {...r,text:after.paragraphs![i]?.runs[j]?.text ?? r.text} : r)}));
  return same({...before,paragraphs,text:plainText(paragraphs)},after);
}

function patchSlideNumberFields(node: Element, elements: DeckElement[]) {
  const values = elements.flatMap(e => e.paragraphs?.flatMap(p => p.runs.filter(r => r.field === 'slideNumber').map(r => r.text)) ?? []);
  const fields = Array.from(node.getElementsByTagNameNS(ns.a,'fld')).filter(f => {
    const cached = child(f,'t')?.textContent ?? '';
    return f.getAttribute('type')?.toLowerCase() === 'slidenum' && (!cached || /^-?(0|[1-9]\d*)$/.test(cached));
  });
  if (!values.length || fields.length !== values.length) return false;
  fields.forEach((field,i) => {
    const original = child(field,'t'), value = original ?? node.ownerDocument.createElementNS(ns.a,'a:t');
    value.textContent = values[i];
    if (!original) field.appendChild(value);
  });
  return true;
}

const bodyOf = (node: Element) => child(child(node, 'txSp'), 'txBody') ?? child(node, 'txBody');
type ResolvedSpan = { text: string; style: ResolvedRunStyle; field?: 'slideNumber' };
type XmlToken = { node: Element; parent: Element; kind: 'r' | 'fld'; isSlideNum: boolean; text: string; splitRun?: boolean };

function sameResolvedRunStyle(a: ResolvedRunStyle, b: ResolvedRunStyle): boolean {
  return a.fontFamily === b.fontFamily
    && Math.abs(a.fontSizePt - b.fontSizePt) < .02
    && a.bold === b.bold
    && a.italic === b.italic
    && a.underline === b.underline
    && a.color.toUpperCase() === b.color.toUpperCase()
    && (a.baseline ?? 0) === (b.baseline ?? 0);
}
function sameParagraphSemantics(oldP: TextParagraph, newP: TextParagraph, before: DeckElement, after: DeckElement): boolean {
  if ((oldP.align ?? before.style.align) !== (newP.align ?? after.style.align)) return false;
  if ((oldP.list ?? undefined) !== (newP.list ?? undefined)) return false;
  if (oldP.list ? (oldP.level ?? 0) !== (newP.level ?? 0) : (newP.level !== undefined && newP.level !== (oldP.level ?? 0))) return false;
  if (Math.abs((oldP.indentPt ?? 0) - (newP.indentPt ?? 0)) >= .02) return false;
  if (Math.abs((oldP.spaceAfterPt ?? 0) - (newP.spaceAfterPt ?? 0)) >= .02) return false;
  if (Math.abs((oldP.lineHeight ?? before.style.lineHeight ?? 1.2) - (newP.lineHeight ?? after.style.lineHeight ?? 1.2)) >= .005) return false;
  return true;
}
function semanticSpans(paragraph: TextParagraph, element: DeckElement): ResolvedSpan[] {
  const hasContent = paragraph.runs.some(run => run.text || run.field);
  const spans: ResolvedSpan[] = [];
  for (const run of paragraph.runs) {
    if (!run.text && !run.field && hasContent) continue;
    const style = resolveRunStyle(element, run.style);
    const previous = spans.at(-1);
    if (previous && !previous.field && !run.field && sameResolvedRunStyle(previous.style, style)) previous.text += run.text;
    else spans.push({ text: run.text, style, ...(run.field ? { field: run.field } : {}) });
  }
  return spans.length ? spans : [{ text: '', style: resolveRunStyle(element, paragraph.runs[0]?.style) }];
}
function writeRunText(runNode: Element, value: string) {
  let t = child(runNode, 't');
  if (!t) {
    t = runNode.ownerDocument.createElementNS(ns.a, 'a:t');
    runNode.appendChild(t);
  }
  if (/^\s|\s$|\s{2}/u.test(value)) t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  else {
    t.removeAttributeNS('http://www.w3.org/XML/1998/namespace', 'space');
    t.removeAttribute('xml:space');
  }
  t.textContent = value;
}
function planRunSlicePatch(tokens: XmlToken[], replacement: string, keepSingleWhenEmpty: boolean,
  adjacentBefore?: XmlToken, adjacentAfter?: XmlToken): (() => void)[] | null {
  if (tokens.some(t => t.kind !== 'r' || t.splitRun)) return null;
  if (!tokens.length) {
    if (!replacement.length) return [];
    if (adjacentBefore && adjacentBefore.kind === 'r' && !adjacentBefore.splitRun) {
      const nextValue = adjacentBefore.text + replacement;
      return [() => writeRunText(adjacentBefore.node, nextValue)];
    }
    if (adjacentAfter && adjacentAfter.kind === 'r' && !adjacentAfter.splitRun) {
      const nextValue = replacement + adjacentAfter.text;
      return [() => writeRunText(adjacentAfter.node, nextValue)];
    }
    return null;
  }
  if (replacement.length > 0 || keepSingleWhenEmpty) {
    return [() => {
      writeRunText(tokens[0].node, replacement);
      for (const extra of tokens.slice(1)) extra.parent.removeChild(extra.node);
    }];
  }
  return [() => { for (const removed of tokens) removed.parent.removeChild(removed.node); }];
}
function planGroupPatch(tokens: XmlToken[], replacement: string, keepSingleWhenEmpty: boolean, field?: 'slideNumber'): (() => void)[] | null {
  if (!tokens.length) return replacement.length ? null : [];
  if (field === 'slideNumber') {
    if (tokens.length !== 1 || !tokens[0].isSlideNum || tokens[0].splitRun || !/^-?(0|[1-9]\d*)$/.test(replacement)) return null;
    return [() => writeRunText(tokens[0].node, replacement)];
  }
  let first = 0, last = tokens.length, from = 0, to = replacement.length;
  while (first < last && tokens[first].text.length > 0 && replacement.startsWith(tokens[first].text, from)) {
    from += tokens[first].text.length;
    first++;
  }
  while (last > first && tokens[last - 1].text.length > 0 && to - from >= tokens[last - 1].text.length && replacement.endsWith(tokens[last - 1].text, to)) {
    to -= tokens[last - 1].text.length;
    last--;
  }
  const middle = tokens.slice(first, last), slice = replacement.slice(from, to);
  const fieldIndex = middle.findIndex(t => t.kind === 'fld');
  if (fieldIndex >= 0) {
    const fld = middle[fieldIndex];
    if (!fld.text.length) return null;
    const pos = slice.indexOf(fld.text);
    if (pos < 0 || slice.indexOf(fld.text, pos + 1) >= 0) return null;
    const left = planGroupPatch(middle.slice(0, fieldIndex), slice.slice(0, pos), false);
    const right = left && planGroupPatch(middle.slice(fieldIndex + 1), slice.slice(pos + fld.text.length), false);
    return left && right ? [...left, ...right] : null;
  }
  return planRunSlicePatch(middle, slice, keepSingleWhenEmpty && first === 0 && last === tokens.length, tokens[first - 1], tokens[last]);
}
function patchNativeTextBody(node: Element, before: DeckElement, after: DeckElement): boolean {
  if (before.type !== 'text' || after.type !== 'text') return false;
  if (!same({ ...before, text: after.text, paragraphs: after.paragraphs }, after)) return false;
  const body = bodyOf(node);
  if (!body) return false;
  const oldParagraphs = textParagraphs(before), newParagraphs = textParagraphs(after);
  if (oldParagraphs.length !== newParagraphs.length) return false;

  const lines: { tokens: XmlToken[]; hasUnknownChild: boolean }[] = [];
  for (const p of xmlElements(body).filter(n => n.namespaceURI === ns.a && n.localName === 'p')) {
    let hasUnknownChild = false;
    const pLines: XmlToken[][] = [[]];
    for (const member of xmlElements(p)) {
      if (member.localName === 'pPr' || member.localName === 'endParaRPr') continue;
      if (member.localName === 'br') { pLines.push([]); continue; }
      if (member.localName === 'r' || member.localName === 'fld') {
        const cached = child(member, 't')?.textContent ?? '';
        const parts = cached.split(/\r\n?|\n|\v/);
        parts.forEach((part, index) => {
          if (index) pLines.push([]);
          pLines.at(-1)!.push({ node: member, parent: p, kind: member.localName as 'r' | 'fld', isSlideNum: false, text: part, ...(parts.length > 1 ? { splitRun: true } : {}) });
        });
      } else hasUnknownChild = true;
    }
    for (const tokens of pLines) lines.push({ tokens, hasUnknownChild });
  }
  if (lines.length !== oldParagraphs.length) return false;

  const mutations: (() => void)[] = [];
  for (let i = 0; i < oldParagraphs.length; i++) {
    const oldP = oldParagraphs[i], newP = newParagraphs[i], line = lines[i];
    if (!sameParagraphSemantics(oldP, newP, before, after)) return false;
    const oldSpans = semanticSpans(oldP, before), newSpans = semanticSpans(newP, after);
    if (oldSpans.length !== newSpans.length) return false;
    for (let k = 0; k < oldSpans.length; k++) {
      if (oldSpans[k].field !== newSpans[k].field || !sameResolvedRunStyle(oldSpans[k].style, newSpans[k].style)) return false;
    }
    if (oldSpans.every((span, k) => span.text === newSpans[k].text)) continue;
    if (line.hasUnknownChild || !line.tokens.length || line.tokens.length !== oldP.runs.length) return false;

    const tokens = line.tokens.map((token, j) => oldP.runs[j].field === 'slideNumber'
      ? { ...token, isSlideNum: true, text: oldP.runs[j].text } : token);
    if (tokens.some(t => t.kind === 'fld' && !t.isSlideNum && !t.text)) return false;

    const hasContent = oldP.runs.some(run => run.text || run.field);
    const groups: { span: ResolvedSpan; tokens: XmlToken[] }[] = [];
    for (let j = 0; j < oldP.runs.length; j++) {
      const run = oldP.runs[j], token = tokens[j];
      if (!run.text && !run.field && hasContent) continue;
      const style = resolveRunStyle(before, run.style);
      const previous = groups.at(-1);
      if (previous && !previous.span.field && !run.field && sameResolvedRunStyle(previous.span.style, style)) {
        previous.span.text += run.text;
        previous.tokens.push(token);
      } else groups.push({ span: { text: run.text, style, ...(run.field ? { field: run.field } : {}) }, tokens: [token] });
    }
    if (groups.length !== newSpans.length) return false;
    for (let k = 0; k < groups.length; k++) {
      if (groups[k].span.text === newSpans[k].text) continue;
      const patched = planGroupPatch(groups[k].tokens, newSpans[k].text, groups.length === 1, newSpans[k].field);
      if (!patched) return false;
      mutations.push(...patched);
    }
  }
  for (const apply of mutations) apply();
  return true;
}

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

function collectOriginalShapeNodes(root: Element) {
  const originalNodes = new Map<string, Element>();
  const alternateWrappers = new WeakMap<Element, Element>();
  const wrapperMemberCounts = new WeakMap<Element, number>();
  function walk(container: Element, enclosingAc?: Element) {
    for (const member of shapeNodes(container)) {
      if (isAlternateContent(member)) {
        const topAc = enclosingAc ?? member;
        const resolved = resolveAlternateContent(member);
        for (const active of resolved.nodes) {
          alternateWrappers.set(active, topAc);
          if (['sp', 'pic', 'cxnSp', 'graphicFrame', 'grpSp'].includes(active.localName)) {
            const id = nativeId(active);
            if (id && !originalNodes.has(id)) {
              originalNodes.set(id, active);
              if (active.localName !== 'grpSp') wrapperMemberCounts.set(topAc, (wrapperMemberCounts.get(topAc) ?? 0) + 1);
            }
          }
          if (active.localName === 'grpSp') walk(active, topAc);
        }
      } else {
        if (enclosingAc) alternateWrappers.set(member, enclosingAc);
        if (['sp', 'pic', 'cxnSp', 'graphicFrame', 'grpSp'].includes(member.localName)) {
          const id = nativeId(member);
          if (id && !originalNodes.has(id)) {
            originalNodes.set(id, member);
            if (enclosingAc && member.localName !== 'grpSp') {
              wrapperMemberCounts.set(enclosingAc, (wrapperMemberCounts.get(enclosingAc) ?? 0) + 1);
            }
          }
        }
        if (member.localName === 'grpSp') walk(member, enclosingAc);
      }
    }
  }
  walk(root);
  return { originalNodes, alternateWrappers, wrapperMemberCounts };
}

export function preservationIssues(deck:Deck,source:PptxSource):PreservationIssue[]{
  deck = keepNativeChartFrames(deck,source);
  const issues:PreservationIssue[]=[],pageLayout=pptxPageLayout(source.width,source.height);
  if (!same(deck.theme,source.baseline.theme)) {
    if (!deck.theme || source.themeIssue) issues.push({message:source.themeIssue ?? '移除母版主题需要使用标准导出'});
  }
  for (const field of ['footer','logo'] as const) {
    if (source.baseline[field] && !same(deck[field],source.baseline[field])) {
      issues.push({message:'原有页脚或 Logo 缺少可替换的原生对象映射，请使用标准导出'});
    }
  }
  for(const slide of deck.slides){
    const old=source.baseline.slides.find(s=>s.id===slide.id),mapping=source.slides.find(s=>s.slideId===slide.id);
    for (const {kind,element} of footerElements(deck,slide)) {
      const bounds = sourceBoundsIssue(pageLayout,slide,element,undefined,undefined);
      if (bounds) issues.push(bounds);
      const exists = kind === 'slideNumber' ? mapping?.hasSlideNumber : mapping?.hasFooter;
      if (exists) issues.push({slideId:slide.id,message:`原稿已有原生${kind === 'slideNumber' ? '页码' : '页脚'}，请先处理重复内容或使用标准导出`});
    }
    for (const element of logoElements(deck,slide)) {
      const bounds = sourceBoundsIssue(pageLayout,slide,element,undefined,undefined);
      if (bounds) issues.push(bounds);
      if (mapping?.hasLogo) issues.push({slideId:slide.id,message:'原稿已有 SuSlide Logo，请先处理重复内容或使用标准导出'});
    }
    if(old){
      if(!same(slide.groups??[],old.groups??[]))issues.push({slideId:slide.id,message:'此页的组合/解组更改需要使用 SuSlide 标准导出'});
      if(!same(slide.layout,old.layout))issues.push({slideId:slide.id,message:'此页的版式切换暂不支持保真回写'});
      if (mapping?.hasTiming) {
        const kept = new Set(slide.elements.map(e => e.id));
        const risky = old.elements.find(e => {
          if (kept.has(e.id)) return false;
          const obj = mapping.objects.find(o => o.objectIds.includes(e.id));
          return !mapping.timingTargetShapeId || !obj || obj.shapeId === mapping.timingTargetShapeId ||
            obj.path.length !== 1 || obj.objectIds.length !== 1 || obj.alternateContent || obj.hasFormula || obj.fallback;
        });
        if (risky) issues.push({ slideId: slide.id, objectId: risky.id, message:'此页包含动画，已删除的对象是动画目标或无法确认与动画无关，请还原删除或使用标准导出' });
      }
      for(const object of mapping?.objects??[]){
        if(!object.hasFormula&&!object.alternateContent)continue;
        const present=object.objectIds.filter(id=>slide.elements.some(n=>n.id===id));
        if(present.length>0&&present.length<object.objectIds.length){
          issues.push({slideId:slide.id,objectId:present[0],message:'此对象包含原生公式或多分支兼容结构，不能拆分删除部分成员；请整体保留、整体删除或选择标准导出'});
        }
      }
    }
    for(const e of slide.elements){
      const object=mapping?.objects.find(o=>o.objectIds.includes(e.id)),before=old?.elements.find(b=>b.id===e.id);
      if(object?.hasLinks&&before&&!same(before,e)&&!geometryOnly(before,e)&&!onlySlideNumbersChanged(before,e))issues.push({slideId:slide.id,objectId:e.id,message:'此对象包含超链接，内容或外观修改暂不能保留链接；标准导出会移除这些链接'});
      if(e.officeFallback&&!object)issues.push({slideId:slide.id,objectId:e.id,message:'复制的原生预览对象缺少本页源结构，标准导出会使用图片'});
      if(object?.hasFormula&&before&&!same(before,e)){
        const moved=!object.unreliableAlternateTransform&&geometryOnly(before,e)&&close(before.geometry.width,e.geometry.width)&&close(before.geometry.height,e.geometry.height)&&close(before.geometry.rotation,e.geometry.rotation);
        if(!moved)issues.push({slideId:slide.id,objectId:e.id,message:object.unreliableAlternateTransform?'此公式位于多成员或嵌套兼容分支（AlternateContent）中，移动或修改会导致分支错位；请还原修改或选择 SuSlide 标准导出':'此对象包含原生数学公式（默认锁定的只读公式预览），修改公式文字、样式、状态或尺寸会破坏原生公式与回退分支；请还原修改或选择 SuSlide 标准导出'});
      }else if(object?.unreliableAlternateTransform&&before&&!same(before,e)){
        issues.push({slideId:slide.id,objectId:e.id,message:'此兼容对象（AlternateContent）包含多个成员或嵌套组合变换，移动或改写会导致分支错位；请还原修改或选择 SuSlide 标准导出'});
      }else if(object?.alternateContent&&before&&!same(before,e)){
        const moved=geometryOnly(before,e)&&close(before.geometry.width,e.geometry.width)&&close(before.geometry.height,e.geometry.height)&&close(before.geometry.rotation,e.geometry.rotation);
        if(!moved)issues.push({slideId:slide.id,objectId:e.id,message:'此对象包含多版本兼容分支（AlternateContent），直接改写内容、样式或尺寸会破坏分支一致性；请还原修改或选择 SuSlide 标准导出'});
      }else if(object?.fallback&&e.type!=='text'&&before&&!same(before,e)){
        const moved=geometryOnly(before,e)&&close(before.geometry.width,e.geometry.width)&&close(before.geometry.height,e.geometry.height)&&close(before.geometry.rotation,e.geometry.rotation);
        if(!moved)issues.push({slideId:slide.id,objectId:e.id,message:'复杂原生对象目前只支持移动的保真回写；内容、裁剪、缩放或外观修改需要标准导出'});
      }
      const boundsIssue=sourceBoundsIssue(pageLayout,slide,e,old,before);
      if(boundsIssue)issues.push(boundsIssue);
    }
  }
  return issues;
}

/** Patch the source package. Unmodified objects and their native dependent parts remain intact. */
export async function exportPreservedPptx(deck:Deck,assets:PptxAssets,original:Buffer,source:PptxSource):Promise<Buffer>{
  validateDeck(deck);
  source = await refreshSourceTiming(source, original);
  const issues=preservationIssues(deck,source);
  if(issues.length)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','部分修改暂不支持保真导出，请查看导出说明或选择 SuSlide 标准导出',issues);
  deck = keepNativeChartFrames(deck,source);
  const baseline = new Map(source.baseline.slides.map(slide => [slide.id, slide]));
  const changedTheme = !same(deck.theme,source.baseline.theme);
  const changedNumbering = (deck.firstSlideNumber ?? 1) !== (source.baseline.firstSlideNumber ?? 1);
  const decorate = Boolean(deck.logo || deck.footer?.text || deck.footer?.showSlideNumber);
  // Decoration visibility and slide number caches use actual presentation order.
  const changedSlides = decorate ? deck.slides : deck.slides.filter(slide => !same(baseline.get(slide.id), slide));
  const orderChanged = deck.slides.length !== baseline.size || deck.slides.some((slide, i) => slide.id !== source.baseline.slides[i]?.id);
  const packageOnly = changedTheme || changedNumbering || orderChanged || deck.title !== source.baseline.title;
  if (!changedSlides.length && !packageOnly) return Buffer.from(original);
  const zip = await JSZip.loadAsync(original);
  if (changedTheme && deck.theme) await patchMasterThemes(zip,source.presentationPart,deck.theme);
  // Replacing an OPC relationships part replaces its JSZip object as well.
  const referenceTargets = new WeakMap<JSZipObject,string[]>();
  async function updateOriginalNotes(part: string, rels: Relationship[], notes: string) {
    const rel = rels.find(r => !r.external && r.type.endsWith('/notesSlide'));
    if (!rel) return false;
    const target = resolvePart(part,rel.target);
    return await referenceCount(zip,target,referenceTargets) === 1 && patchNotesBody(zip,target,notes);
  }
  async function intermediateSlide(slide: Slide): Promise<Slide | undefined> {
    const before = baseline.get(slide.id);
    const mapping = source.slides.find(s => s.slideId === slide.id);
    if (!before || !mapping) return slide;

    const mappedIds = new Set(mapping.objects.flatMap(object => object.objectIds));
    if (slide.elements.some(element => !mappedIds.has(element.id))) return slide;
    if (before.notes !== slide.notes) {
      if (!same({ ...before, notes: slide.notes }, slide)) return slide;
      if (await updateOriginalNotes(mapping.part, await relationships(zip,mapping.part), slide.notes ?? '')) return;
      return { ...slide, elements: [], groups: [], layout: undefined };
    }
    if (before.elements.length !== slide.elements.length || !same({ ...before, elements: slide.elements }, slide)) return slide;

    const changedText = new Set<string>();
    for (const [index, element] of slide.elements.entries()) {
      const old = before.elements[index];
      if (old.id !== element.id) return slide;
      if (same(old, element)) continue;
      const isTextOnly = element.type === 'text' && old.type === 'text' && same({ ...old, text: element.text, paragraphs: element.paragraphs }, element);
      const isTableTextOnly = onlyTableCellTextChanged(old, element, same);
      if (!isTextOnly && !isTableTextOnly) return slide;
      changedText.add(element.id);
    }
    // A native shape can map to several editor elements, such as its background
    // and text. Keep that source object's complete representation for writeback.
    const needed = new Set(mapping.objects.filter(object => object.objectIds.some(id => changedText.has(id)))
      .flatMap(object => object.objectIds));
    const elements = slide.elements.filter(element => needed.has(element.id));
    if (elements.some(element => element.connector)) return slide;
    return { ...slide, elements, groups: [], layout: undefined };
  }
  const writeSlides: Slide[] = [];
  const generationSlides: Slide[] = [];
  for (const slide of changedSlides) {
    const emptySlide = { ...slide, elements: [], groups: [], layout: undefined, semantics: undefined };
    const intermediate = same(baseline.get(slide.id),slide)
      ? emptySlide
      : (await intermediateSlide(slide)) ?? (decorate ? emptySlide : undefined);
    if (intermediate) {
      writeSlides.push(slide);
      generationSlides.push(intermediate);
    }
  }
  if (!writeSlides.length && !packageOnly) {
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  const generated = generationSlides.length
    ? await JSZip.loadAsync(await exportPptx({ ...deck, slides: generationSlides }, assets))
    : new JSZip();
  const originalNames=new Set(Object.keys(zip.files)),originalReachable=await reachableParts(zip);
  const types = await readXml(zip, '[Content_Types].xml');
  const generatedTypes = writeSlides.length ? xmlElements((await readXml(generated, '[Content_Types].xml')).documentElement) : [];
  const prefix='mappt_'+randomUUID().replaceAll('-','').slice(0,12)+'/',copied=new Map<string,string>();
  const pageLayout=pptxPageLayout(source.width,source.height),physicalScale=pageLayout.physicalScale;
  const generatedParts = new Map(writeSlides.map((slide, i) => [slide.id, `ppt/slides/slide${i+1}.xml`]));
  const redirects = new Map(writeSlides.map(slide => [generatedParts.get(slide.id)!, source.slides.find(old => old.slideId === slide.id)?.part ?? `ppt/slides/mappt-${slide.id}.xml`]));
  let typesChanged=false;
  async function copyPart(part:string):Promise<string>{
    if(redirects.has(part))return redirects.get(part)!;
    if(copied.has(part))return copied.get(part)!;
    const entry=generated.file(part);if(!entry)throw new DocumentError(422,'PPTX_PART_MISSING','新对象的导出资源不完整');
    const target=prefix+part;copied.set(part,target);zip.file(target,await entry.async('nodebuffer'));
    if(/^ppt\/charts\/.*\.xml$/.test(part)&&Math.abs(physicalScale-1)>1e-10){const doc=await readXml(generated,part);scaleAbsoluteUnits(doc,physicalScale);zip.file(target,serializeXml(doc))}
    const override=generatedTypes.find(e=>e.localName==='Override'&&e.getAttribute('PartName')==='/'+part);
    if(override){const e=types.importNode(override,true) as Element;e.setAttribute('PartName','/'+target);types.documentElement.appendChild(e);typesChanged=true}
    else {const extension=part.split('.').at(-1);const entry=generatedTypes.find(e=>e.localName==='Default'&&e.getAttribute('Extension')===extension);if(entry&&!xmlElements(types.documentElement).some(e=>e.localName==='Default'&&e.getAttribute('Extension')===extension)){types.documentElement.appendChild(types.importNode(entry,true));typesChanged=true}}
    const relations=await relationships(generated,part);
    if(relations.length){const next:Relationship[]=[];for(const r of relations)next.push(r.external?r:{...r,target:path.posix.relative(path.posix.dirname(target),await copyPart(resolvePart(part,r.target)))});zip.file(relationshipPath(target),serializeXml(relationDocument(next)))}
    return target;
  }
  const presentation=await readXml(zip,source.presentationPart),presentationRelations=await relationships(zip,source.presentationPart),list=descendant(presentation,'sldIdLst')!;
  const oldRefs=xmlElements(list),pageRefs=new Map(source.slides.map((s,i)=>[s.slideId,oldRefs[i]]));
  const freshRelId=(rels:Relationship[])=>{let i=1;while(rels.some(r=>r.id==='rIdSuSlide'+i))i++;return 'rIdSuSlide'+i};
  let slideNumber=Math.max(255,...oldRefs.map(e=>Number(e.getAttribute('id'))));
  const pages:Element[]=[];
  for(const slide of deck.slides){
    const genPart = generatedParts.get(slide.id);
    const decorations = [...footerElements(deck,slide).map(d => d.element), ...logoElements(deck,slide)];
    if (decorate && !decorations.length && same(baseline.get(slide.id),slide)) {
      pages.push(pageRefs.get(slide.id)!);
      continue;
    }
    if(!genPart){pages.push(pageRefs.get(slide.id)!);continue}
    const mapping=source.slides.find(s=>s.slideId===slide.id),before=baseline.get(slide.id);
    const part=mapping?.part??`ppt/slides/mappt-${slide.id}.xml`,genDoc=await readXml(generated,genPart),genRels=await relationships(generated,genPart);
    let doc:Document,rels:Relationship[];
    const originalRelations = mapping ? await relationships(zip, part) : undefined;
    if(originalRelations){doc=await readXml(zip,part);rels=[...originalRelations]}
    else {
      doc=await readXml(zip,source.slides[0].part);rels=(await relationships(zip,source.slides[0].part)).filter(r=>r.type.endsWith('/slideLayout')).map(r=>({...r,target:path.posix.relative(path.posix.dirname(part),resolvePart(source.slides[0].part,r.target))}));
      const tree=descendant(doc,'spTree')!;for(const n of shapeNodes(tree))tree.removeChild(n);
      for(const name of ['timing','transition','extLst'])replaceNamed(doc.documentElement,undefined,name);
      for(const n of [...xmlElements(doc.documentElement)])if(isAlternateContent(n))doc.documentElement.removeChild(n);
      doc.documentElement.setAttribute('showMasterSp','0');
      const override=types.createElementNS(ns.ct,'Override');override.setAttribute('PartName','/'+part);override.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.presentationml.slide+xml');types.documentElement.appendChild(override);typesChanged=true;
    }
    const tree=descendant(doc,'spTree')!,genTree=descendant(genDoc,'spTree')!,{originalNodes,alternateWrappers,wrapperMemberCounts}=collectOriginalShapeNodes(tree);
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
    for (const element of slide.elements) {
      const node = generatedNode(element.id);
      if (!node) continue;
      let targetId = nativeId(node);
      if (element.type === 'image' && node.localName === 'grpSp') {
        const bounds = Array.from(node.getElementsByTagNameNS(ns.p,'cNvPr')).find(p => p.getAttribute('name') === 'Image frame bounds');
        if (bounds) {
          targetId = bounds.getAttribute('id')!;
          const originalId = modelNativeIds.get(element.id);
          if (originalId) {
            // Existing connectors refer to the source object's ID. When a
            // letterboxed picture is rebuilt, that ID belongs on the outer bounds.
            const pictureId = nativeId(genByName.get(element.id)!);
            nativeIds.set(pictureId,nativeIds.get(targetId)!);
            nativeIds.set(targetId,originalId);
          }
        }
      }
      if (!modelNativeIds.has(element.id)) modelNativeIds.set(element.id,nativeIds.get(targetId)!);
    }
    const relationsMap=new Map<string,string>(),objectNodes=new Map<string,Element>(),dirtyGroups=new Set<Element>();
    const markGroups=(node:Element)=>{for(let parent=node.parentNode;parent&&parent!==tree;parent=parent.parentNode)if(parent.nodeType===1&&(parent as Element).localName==='grpSp')dirtyGroups.add(parent as Element)};
    const cloneGenerated = async (node:Element,parent:OfficeMatrix,element?:DeckElement) => {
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
    const rootMatrix=pageLayout.matrix;
    const handled=new Set<string>();
    const wrapperObjects=new Map<Element,NonNullable<typeof mapping>['objects']>();
    for(const object of mapping?.objects??[]){
      if(!object.objectIds.length)continue;
      const mappedNode=originalNodes.get(object.shapeId);
      const ac=mappedNode&&alternateWrappers.get(mappedNode);
      if(ac){let list=wrapperObjects.get(ac);if(!list){list=[];wrapperObjects.set(ac,list)}list.push(object)}
    }
    for(const object of mapping?.objects??[]){
      if(!object.objectIds.length)continue;
      const node=originalNodes.get(object.shapeId);if(!node)throw new DocumentError(422,'PPTX_SOURCE_MISMATCH','源对象映射已失效');
      const acWrapper=alternateWrappers.get(node),treeSlot=acWrapper??node;
      const isFormulaObject=Boolean(object.hasFormula||containsOfficeMath(treeSlot));
      const isMultiOrNestedAc=Boolean(acWrapper&&(object.unreliableAlternateTransform||(wrapperMemberCounts.get(acWrapper)??0)>1||(wrapperObjects.get(acWrapper)?.length??0)>1));
      const old=object.objectIds.map(id=>before!.elements.find(e=>e.id===id)!).filter(Boolean),current=object.objectIds.map(id=>slide.elements.find(e=>e.id===id)).filter((e):e is DeckElement=>Boolean(e));
      object.objectIds.forEach(id=>handled.add(id));
      if(!current.length){
        if(acWrapper&&(wrapperMemberCounts.get(acWrapper)??1)>1){
          const siblings=wrapperObjects.get(acWrapper)??[];
          if(siblings.some(sib=>sib.objectIds.some(id=>slide.elements.some(e=>e.id===id)))){
            throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','多分支兼容对象不支持部分删除',[{slideId:slide.id,message:'不能仅删除兼容结构中的部分子对象；请整体删除或选择标准导出'}]);
          }
        }
        if(treeSlot.parentNode){markGroups(treeSlot);treeSlot.parentNode.removeChild(treeSlot)}
        continue;
      }
      const derivedLineMoved=current.some(e=>e.connector&&old.some(o=>o.id===e.id&&!same(resolveGeometry(before!,o),resolveGeometry(slide,e))));
      if(same(old,current)&&!derivedLineMoved){current.forEach(e=>objectNodes.set(e.id,treeSlot));continue}
      if (!isFormulaObject && !acWrapper && !derivedLineMoved && old.length === current.length && old.every((e,i) => same(e,current[i]) || onlySlideNumbersChanged(e,current[i])) && patchSlideNumberFields(node,current)) {
        current.forEach(e => objectNodes.set(e.id,treeSlot));
        continue;
      }
      const parent=matrix(object.parent),anchor=old[0],next=current.find(e=>e.id===anchor?.id);
      let transformed=false;
      if(!isMultiOrNestedAc&&!derivedLineMoved&&next&&old.length===current.length&&old.every(e=>geometryOnly(e,current.find(n=>n.id===e.id)!))){
        const pureTranslation=close(anchor.geometry.width,next.geometry.width)&&close(anchor.geometry.height,next.geometry.height)&&close(anchor.geometry.rotation,next.geometry.rotation);
        const delta=frameTransform(anchor.geometry,next.geometry);
        const consistent=old.every(e=>{const projected=transformGeometry(e.geometry,delta.values()),actual=current.find(n=>n.id===e.id)!.geometry;return (Object.keys(projected) as (keyof Geometry)[]).every(k=>close(projected[k],actual[k]))});
        if(consistent&&(!(isFormulaObject||acWrapper)||pureTranslation)){
          if(acWrapper){
            const targets=alternateContentTransformTargets(acWrapper);
            if(!targets)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此兼容对象包含多成员或缺少分支位置信息，暂不支持移动回写',[{slideId:slide.id,objectId:anchor.id,message:'多成员或嵌套兼容分支不能安全同步位置；请还原位置或使用标准导出'}]);
            const localDelta=parent.inverse().multiply(delta).multiply(parent).values();
            for(const branchTarget of targets){
              setFrame(branchTarget,transformGeometry(readFrame(branchTarget),localDelta));
            }
            transformed=true;
          }else try{
            const oldFrame=readFrame(node),resizedTable=old.length===1&&next.table&&(!close(anchor.geometry.width,next.geometry.width)||!close(anchor.geometry.height,next.geometry.height));
            // Content-sized native rows may have h=0 or a stale frame extent.
            // A resize must use the resolved editable grid, not scale those zeros.
            const nextFrame=resizedTable?transformGeometry(tableGeometry(next),parent.inverse().values()):transformGeometry(oldFrame,parent.inverse().multiply(delta).multiply(parent).values());
            setFrame(node,nextFrame,resizedTable?tableGrid(next):undefined);if(old.some(e=>e.type==='text'))scaleTextInsets(node,oldFrame,nextFrame);transformed=true;
          }catch(error){if(object.fallback||isFormulaObject)throw error}
        }
      }
      if(transformed){markGroups(treeSlot);current.forEach(e=>objectNodes.set(e.id,treeSlot));continue}
      if(isFormulaObject||acWrapper){
        throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','部分修改暂不支持保真导出，请查看导出说明或选择 SuSlide 标准导出',[{
          slideId:slide.id,
          objectId:current[0].id,
          message:isMultiOrNestedAc
            ?'此兼容对象（AlternateContent）包含多个成员或嵌套组合变换，移动或改写会导致分支错位'
            :isFormulaObject
              ?'此对象包含原生数学公式（默认锁定的只读公式预览），修改公式文字、样式或尺寸会破坏原生公式与回退分支'
              :'此对象包含多版本兼容分支（AlternateContent），直接改写会破坏分支一致性',
        }]);
      }
      if(old.length===1&&current.length===1&&anchor.connector&&next?.connector&&same({...anchor,geometry:next.geometry,connector:next.connector,style:next.style},next)&&same(anchor.style.shadow??null,next.style.shadow??null)&&patchNativeConnector(node,anchor,next,slide,parent,modelNativeIds,physicalScale)){
        markGroups(node);objectNodes.set(next.id,node);continue;
      }
      if(old.length===1&&current.length===1&&anchor.chart&&next?.chart&&same({...anchor,chart:next.chart},next)&&same(anchor.chart.options,next.chart.options)&&same(anchor.chart.categories,next.chart.categories)&&same(anchor.chart.series.map((s,i)=>[s.id,chartSeriesKind(anchor.chart!,i),chartSeriesMarkers(anchor.chart!,i)]),next.chart.series.map((s,i)=>[s.id,chartSeriesKind(next.chart!,i),chartSeriesMarkers(next.chart!,i)]))){
        if(!await patchNativeChartData(zip,part,node,anchor.chart,next.chart,referenceTargets))throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此图表的数据来源暂不支持保真回写',[{slideId:slide.id,objectId:next.id,message:'共享或特殊工作簿引用暂不能安全回写；请返回调整或选择标准导出'}]);
        objectNodes.set(next.id,node);continue;
      }
      if(object.hasLinks||descendant(node,'hlinkClick')||descendant(node,'hlinkMouseOver'))throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此对象的修改暂不能保留超链接',[{slideId:slide.id,objectId:current[0].id,message:'此修改需要重建含超链接的原生对象；标准导出会移除这些链接'}]);
      if(old.length===1&&current.length===1&&anchor&&next&&onlyTableCellTextChanged(anchor,next,same)&&patchNativeTableText(node,anchor.table!,next.table!)){
        objectNodes.set(next.id,node);continue;
      }
      const changed=current.filter(e=>!same(e,old.find(o=>o.id===e.id))||derivedLineMoved&&e.connector);
      // Editing text should not replace a shape's fill, effects, native geometry or object identity.
      if(changed.length&&old.length===current.length&&changed.every(e=>{const previous=old.find(o=>o.id===e.id)!;return e.type==='text'&&same(e.geometry,previous.geometry)&&Boolean(e.hidden)===Boolean(previous.hidden)&&Boolean(e.locked)===Boolean(previous.locked)})&&bodyOf(node)){
        const text=changed[0],previous=old.find(o=>o.id===text.id)!;
        if(changed.length===1&&patchNativeTextBody(node,previous,text)){current.forEach(e=>objectNodes.set(e.id,node));continue}
        const generatedText=generatedNode(text.id),body=generatedText&&child(generatedText,'txBody')?.cloneNode(true) as Element|undefined;
        if(body)scaleAbsoluteUnits(body,physicalScale);
        if(body){const target=bodyOf(node)!;for(const p of [...xmlElements(target)])if(p.localName==='p')target.removeChild(p);for(const p of xmlElements(body))if(p.localName==='p')target.appendChild(doc.importNode(p,true));const props=child(target,'bodyPr'),generatedProps=child(body,'bodyPr');for(const key of ['anchor','vertOverflow']){const value=generatedProps?.getAttribute(key);if(value&&props)props.setAttribute(key,value)}current.forEach(e=>objectNodes.set(e.id,node));continue}
      }
      // Independent edits to split text/background become native sibling objects, preserving surrounding source objects.
      if(object.fallback)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','此修改需要重建复杂原生对象',[{slideId:slide.id,objectId:current[0].id,message:'复杂背景与文字不能以此次方式拆分回写；请返回调整或选择标准导出'}]);
      if(mapping?.hasTiming)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','带动画对象的这类修改暂不支持保真回写',[{slideId:slide.id,objectId:current[0].id,message:'此修改需要重建原生对象，可能改变动画目标；请返回调整或选择标准导出'}]);
      markGroups(node);
      for(const e of current){const generated=generatedNode(e.id);if(!generated)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','无法生成修改后的原生对象');const copy=await cloneGenerated(generated!,parent,e);node.parentNode!.insertBefore(copy,node);objectNodes.set(e.id,copy)}
      node.parentNode!.removeChild(node);
    }
    for(const e of slide.elements)if(!handled.has(e.id)){const generated=generatedNode(e.id);if(!generated)throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','新增对象缺少导出表示');const copy=await cloneGenerated(generated!,rootMatrix,e);tree.appendChild(copy);objectNodes.set(e.id,copy)}
    if (!mapping) for (const group of slide.groups ?? []) {
      const generated = genByName.get(group.id);
      if (!generated || generated.localName !== 'grpSp') throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','新增页面的组合缺少原生结构');
      const shell = generated.cloneNode(false) as Element;
      for (const member of xmlElements(generated)) {
        if (member.localName === 'nvGrpSpPr' || member.localName === 'grpSpPr') shell.appendChild(member.cloneNode(true));
      }
      const wrapper = await cloneGenerated(shell,rootMatrix);
      // Members have already been converted into source-page coordinates. The
      // native group must use that same coordinate system for its children.
      const xfrm = child(child(wrapper,'grpSpPr'),'xfrm')!;
      const off = child(xfrm,'off')!, ext = child(xfrm,'ext')!;
      const chOff = child(xfrm,'chOff')!, chExt = child(xfrm,'chExt')!;
      for (const key of ['x','y']) chOff.setAttribute(key,off.getAttribute(key)!);
      for (const key of ['cx','cy']) chExt.setAttribute(key,ext.getAttribute(key)!);
      const members = group.objectIds.map(id => objectNodes.get(id)!);
      tree.insertBefore(wrapper,members[0]);
      for (const member of members) wrapper.appendChild(member);
    }
    // Remove empty source groups after deleting their children.
    const insideAlternateContent=(el:Element)=>{for(let p=el.parentNode;p&&p!==tree;p=p.parentNode)if(p.nodeType===1&&isAlternateContent(p as Element))return true;return false};
    for(const group of all(tree).filter(e=>e.localName==='grpSp').reverse()){
      if(alternateWrappers.has(group)||insideAlternateContent(group))continue;
      if(!shapeNodes(group).length)group.parentNode?.removeChild(group);
    }
    // Keep the native selection frame around the edited children without moving their rendered positions again.
    for(const group of all(tree).filter(e=>dirtyGroups.has(e)).reverse()){
      const groupMembers=shapeNodes(group).flatMap(n=>isAlternateContent(n)?resolveAlternateContent(n).nodes:[n]).filter(hasNodeTransform);
      if(!groupMembers.length)continue;
      const g=readFrame(group),xfrm=child(child(group,'grpSpPr'),'xfrm')!,chOff=child(xfrm,'chOff')!,chExt=child(xfrm,'chExt')!;
      const fx=['1','true'].includes(xfrm.getAttribute('flipH')??'')?-1:1,fy=['1','true'].includes(xfrm.getAttribute('flipV')??'')?-1:1;
      const transform=new OfficeMatrix().translate(g.x+g.width/2,g.y+g.height/2).rotate(g.rotation).scale(fx,fy).translate(-g.width/2,-g.height/2)
        .scale(g.width/(Number(chExt.getAttribute('cx'))/9525),g.height/(Number(chExt.getAttribute('cy'))/9525)).translate(-Number(chOff.getAttribute('x'))/9525,-Number(chOff.getAttribute('y'))/9525);
      const bounds=selectionBounds(groupMembers.map((node,i)=>({id:String(i),geometry:readFrame(node)})))!;
      setFrame(group,transformGeometry({...bounds,rotation:0},transform.values()));
      chOff.setAttribute('x',String(Math.round(bounds.x*9525)));chOff.setAttribute('y',String(Math.round(bounds.y*9525)));
      chExt.setAttribute('cx',String(Math.round(bounds.width*9525)));chExt.setAttribute('cy',String(Math.round(bounds.height*9525)));
    }
    if (!before || !same(before.elements.map(e => e.id), slide.elements.map(e => e.id))) {
      const top=(node:Element)=>{while(node.parentNode&&node.parentNode!==tree)node=node.parentNode as Element;return node};
      const order=[...new Set(slide.elements.flatMap(e=>objectNodes.has(e.id)?[top(objectNodes.get(e.id)!)]:[]))];
      for(const node of order)tree.appendChild(node);
    }
    // Bring across only the new editable shells, remapping native IDs and
    // relationship IDs exactly as for regular additions. Never rebuild the page.
    for (const element of decorations) {
      const node = generatedNode(element.id);
      if (!node) throw new DocumentError(422,'PPTX_WRITE_UNSUPPORTED','无法生成完整的页脚、页码或 Logo');
      tree.insertBefore(await cloneGenerated(node,rootMatrix), child(tree,'extLst') ?? null);
    }
    const ids=new Set(all(tree).filter(e=>e.localName==='cNvPr').map(e=>e.getAttribute('id')));
    for(const connection of all(tree).filter(e=>['stCxn','endCxn'].includes(e.localName)))if(!ids.has(connection.getAttribute('id')))connection.parentNode?.removeChild(connection);
    if(!before||slide.background!==before.background){const bg=descendant(genDoc,'bg');replaceNamed(descendant(doc,'cSld')!,bg,'bg')}
    if(!before||(slide.notes??'')!==(before.notes??'')){
      const patched = originalRelations && await updateOriginalNotes(part,originalRelations,slide.notes ?? '');
      if (!patched) {
        rels=rels.filter(r=>!r.type.endsWith('/notesSlide'));
        if(slide.notes){const note=genRels.find(r=>r.type.endsWith('/notesSlide'));if(note)rels.push({...note,id:freshRelId(rels),target:path.posix.relative(path.posix.dirname(part),await copyPart(resolvePart(genPart,note.target)))})}
      }
    }
    const used=referencedRelations(doc);rels=rels.filter(r=>!explicitRelation(r)||used.has(r.id));
    zip.file(part,serializeXml(doc));
    if (!originalRelations || rels.length !== originalRelations.length || rels.some((r, i) => r !== originalRelations[i])) {
      zip.file(relationshipPath(part),serializeXml(relationDocument(rels)));
    }
    let page=pageRefs.get(slide.id);
    if(!page){const id=freshRelId(presentationRelations);presentationRelations.push({id,type:ns.r+'/slide',target:path.posix.relative(path.posix.dirname(source.presentationPart),part),external:false});page=presentation.createElementNS(ns.p,'p:sldId');page.setAttribute('id',String(++slideNumber));page.setAttributeNS(ns.r,'r:id',id)}
    pages.push(page);
  }
  for(const node of [...xmlElements(list)])list.removeChild(node);for(const page of pages)list.appendChild(page);
  const active=new Set(pages.map(e=>e.getAttributeNS(ns.r,'id')));
  if (changedNumbering) presentation.documentElement.setAttribute('firstSlideNum',String(deck.firstSlideNumber ?? 1));
  if (changedNumbering || orderChanged) zip.file(source.presentationPart,serializeXml(presentation));
  if(orderChanged){zip.file(relationshipPath(source.presentationPart),serializeXml(relationDocument(presentationRelations.filter(r=>!r.type.endsWith('/slide')||active.has(r.id)))));}
  if(deck.title!==source.baseline.title&&zip.file('docProps/core.xml')){const core=await readXml(zip,'docProps/core.xml'),title=descendant(core,'title');if(title){title.textContent=deck.title;zip.file('docProps/core.xml',serializeXml(core))}}
  if(typesChanged)zip.file('[Content_Types].xml',serializeXml(types));
  // Remove resources orphaned by these edits, while retaining unknown source parts that were already unreferenced.
  const reachable=await reachableParts(zip);
  for(const file of Object.keys(zip.files))if(!zip.files[file].dir&&!reachable.has(file)&&(!originalNames.has(file)||originalReachable.has(file)))zip.remove(file);
  for(const entry of [...xmlElements(types.documentElement)])if(entry.localName==='Override'&&!zip.file((entry.getAttribute('PartName')??'').replace(/^\//,''))){types.documentElement.removeChild(entry);typesChanged=true}
  if(typesChanged)zip.file('[Content_Types].xml',serializeXml(types));
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
