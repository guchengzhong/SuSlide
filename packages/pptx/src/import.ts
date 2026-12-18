import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import { imageSize } from 'image-size';
import { applyBatch, dependenciesFor, DocumentError, maxElementsPerSlide, newDeck, refreshSlideNumberFields, validateDeck, type Deck, type Slide } from '@suslide/document';
import { parseOfficeDrawing, type OfficeDrawingSource, type OfficeFallback, type OfficePreview } from './officeClipboard.ts';
import { isAlternateContent, resolveAlternateContent } from './officeMath.ts';
import { readOfficeEntry, xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';
import { loadPptx, ns, parseXml, readXml, relationshipPath, relationships, resolvePart, serializeXml } from './archive.ts';
import { pptxPageLayout } from './pageAspect.ts';
import { nativeThemeIssue } from './nativeTheme.ts';
import { maxTiffBytes, tiffToPng } from './tiff.ts';

export type SourceObject = { shapeId: string; path: number[]; objectIds: string[]; parent: number[]; fallback: boolean; hasLinks?: boolean; hasFormula?: boolean; alternateContent?: boolean; unreliableAlternateTransform?: boolean };
export type SourceSlide = { slideId: string; part: string; objects: SourceObject[]; hasTiming?: boolean; timingTargetShapeId?: string; hasSlideNumber?: boolean; hasFooter?: boolean; hasLogo?: boolean };
export type PptxSource = { timingVersion?: 1 | 2; themeIssue?: string; presentationPart: string; width: number; height: number; slides: SourceSlide[]; baseline: Deck; warnings: string[] };
export type ImportedAsset = { id: string; name: string; mime: string; data: Buffer };
export type FilePreviewRequest = OfficeFallback & { slideIndex: number; shapeId: string };
export type PptxImportOptions = { deckId: string; title: string; sourceId: string; name?: string;
  render?: (objects: FilePreviewRequest[]) => Promise<OfficePreview[]>; cancelled?: () => boolean };
const uid = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20);
const shapes = (node: Element) => xmlElements(node).filter(e => !['nvGrpSpPr','grpSpPr','extLst'].includes(e.localName));
const nativeId = (node: Element) => descendant(node, 'cNvPr')?.getAttribute('id') ?? '';
const ph = (node: Element) => descendant(node, 'ph');

// Some Office producers emit a skeleton timing tree even on static pages.
// Recognise only the empty hierarchy. Unknown elements, attributes, build data,
// and any actual child timeline keep the original conservative edit restrictions.
export function hasActiveTiming(slide: Document): boolean {
  const empty = (node: Element): boolean => {
    if (node.namespaceURI !== ns.p || node.textContent?.trim()) return false;
    const attrs = Array.from(node.attributes).filter(a => a.name !== 'xmlns' && a.prefix !== 'xmlns');
    const items = xmlElements(node);
    if (node.localName === 'cTn') {
      const defaults: Record<string,string> = { nodeType: 'tmRoot', dur: 'indefinite', restart: 'never' };
      return node.getAttribute('nodeType') === 'tmRoot'
        && attrs.every(a => a.name === 'id' ? /^\d+$/.test(a.value) : defaults[a.name] === a.value)
        && items.every(e => e.localName === 'childTnLst' && empty(e));
    }
    if (attrs.length) return false;
    switch (node.localName) {
      case 'timing': return items.every(e => (e.localName === 'tnLst' || e.localName === 'bldLst') && empty(e));
      case 'tnLst': return items.length <= 1 && items.every(e => e.localName === 'par' && empty(e));
      case 'par': return items.length === 1 && items[0].localName === 'cTn' && empty(items[0]);
      case 'bldLst': case 'childTnLst': return items.length === 0;
      default: return false;
    }
  };
  return Array.from(slide.getElementsByTagNameNS(ns.p, 'timing')).some(t => !empty(t));
}

// Only prove independence for one simple behaviour targeting one top-level
// native shape. Triggers, build lists, unknown extensions and mixed timelines
// must keep the page-wide protection, even if one spTgt can be read.
function singleTimingTarget(doc: Document, objects: SourceObject[]): string | undefined {
  const timings = doc.getElementsByTagNameNS(ns.p,'timing');
  if (timings.length !== 1 || timings[0].parentNode !== doc.documentElement) return;
  const allowed: Record<string,string[]> = {
    timing: [], tnLst: [], par: [], childTnLst: [], cTn: ['id','dur','fill','restart','nodeType'],
    anim: ['calcmode','valueType','from','to','by'], animEffect: ['transition','filter'], set: [],
    cBhvr: [], tgtEl: [], spTgt: ['spid'], attrNameLst: [], attrName: [], to: [], strVal: ['val'],
  };
  const nodes = [timings[0], ...Array.from(timings[0].getElementsByTagNameNS('*','*'))];
  for (const node of nodes) {
    if (node.namespaceURI !== ns.p || !Object.hasOwn(allowed,node.localName)) return;
    if (Array.from(node.attributes).some(a => a.name !== 'xmlns' && a.prefix !== 'xmlns' && !allowed[node.localName].includes(a.name))) return;
  }
  const targets = nodes.filter(e => e.localName === 'spTgt');
  if (targets.length !== 1 || xmlElements(targets[0]).length || nodes.filter(n=>n.localName==='tgtEl').length !== 1) return;
  const id = targets[0].getAttribute('spid');
  if (!id || !/^[1-9]\d*$/.test(id)) return;
  const effect = nodes.filter(e=>['anim','animEffect','set'].includes(e.localName));
  if (effect.length !== 1 || nodes.filter(e=>e.localName==='cBhvr').length !== 1) return;
  const behaviour = child(effect[0],'cBhvr');
  if (child(child(behaviour,'tgtEl'),'spTgt') !== targets[0] || !child(behaviour,'cTn')) return;
  const tree = child(child(child(timings[0],'tnLst'),'par'),'cTn');
  if (!tree || effect[0].parentNode !== child(tree,'childTnLst') || nodes.filter(n=>n.localName==='cTn').length !== 2) return;
  const target = objects.find(o=>o.shapeId===id);
  if (!target || target.path.length!==1 || target.objectIds.length!==1 || target.fallback || target.alternateContent || target.hasFormula) return;
  const matches = Array.from(doc.getElementsByTagNameNS(ns.p,'cNvPr')).filter(n=>n.getAttribute('id') === id);
  const shape = matches[0]?.parentNode?.parentNode as Element | undefined;
  if (matches.length!==1 || !shape || !['sp','pic'].includes(shape.localName) || shape.parentNode!==descendant(doc,'spTree')) return;
  return id;
}

function nativeDecorations(doc: Document) {
  const placeholders = Array.from(doc.getElementsByTagNameNS(ns.p,'ph')).map(e => e.getAttribute('type'));
  const names = Array.from(doc.getElementsByTagNameNS(ns.p,'cNvPr')).map(e => e.getAttribute('name') ?? '');
  const hasSlideNumber = placeholders.includes('sldNum') ||
    Array.from(doc.getElementsByTagNameNS(ns.a,'fld')).some(f => f.getAttribute('type')?.toLowerCase() === 'slidenum');
  return {
    ...(hasSlideNumber ? {hasSlideNumber:true} : {}),
    ...(placeholders.includes('ftr') || names.some(n => n.startsWith('mappt_footer_')) ? {hasFooter:true} : {}),
    ...(names.some(n => n.startsWith('mappt_logo_')) ? {hasLogo:true} : {}),
  };
}

const timingWarning = (index: number) => `第 ${index + 1} 页的动画保留在原文件中；编辑器显示静态内容`;

/** Recheck legacy "timing node exists" flags against the original, without reimporting the deck. */
export async function refreshSourceTiming(source: PptxSource, original: Buffer): Promise<PptxSource> {
  if (source.timingVersion === 2) return source;
  const zip = await JSZip.loadAsync(original);
  const slides = source.slides.slice(), stale = new Set<string>();
  for (const [index, slide] of slides.entries()) {
    const doc = await readXml(zip,slide.part);
    const hasTiming = hasActiveTiming(doc);
    slides[index] = { ...slide, hasTiming, timingTargetShapeId: hasTiming ? singleTimingTarget(doc,slide.objects) : undefined, ...nativeDecorations(doc) };
    if (slide.hasTiming && !hasTiming) stale.add(timingWarning(index));
  }
  const themeIssue = await nativeThemeIssue(zip, source.presentationPart);
  return { ...source, timingVersion: 2, ...(themeIssue ? {themeIssue} : {}), slides, warnings: source.warnings.filter(w => !stale.has(w)) };
}

function mergeXml(document: Document, nodes: (Element | undefined)[]): Element | undefined {
  let merged: Element | undefined;
  for (const node of nodes) {
    if (!node) continue;
    if (!merged) merged = document.importNode(node, true) as Element;
    else overlayXml(merged, node);
  }
  return merged;
}
function overlayXml(target: Element, source: Element) {
  for (const attr of Array.from(source.attributes)) target.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  for (const member of xmlElements(source)) mergeChild(target, member);
}
function mergeChild(parent: Element, member: Element) {
  const previous = child(parent, member.localName);
  if (previous) overlayXml(previous, member);
  else parent.appendChild(parent.ownerDocument.importNode(member, true));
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
/** Resolve properties in the transient slide DOM. Preserved export uses the archived source XML. */
function inheritSlide(slide: Document, layout: Document | undefined, master: Document | undefined, presentation: Document) {
  const defaultTextStyle = descendant(presentation, 'defaultTextStyle');
  const masterStyles = descendant(master, 'txStyles');
  const inheritedStyles = new Map<string, { list: Element; levels: Map<string,Element>; hasLinks: boolean }>();
  const sharedTextStyles = new WeakMap<Element, ReadonlyMap<string,Element>>();
  for (const shape of Array.from(slide.getElementsByTagNameNS(ns.p, 'sp'))) {
    const placeholder = ph(shape), layoutShape = matchingPlaceholder(layout, placeholder), masterShape = matchingPlaceholder(master, placeholder);
    const body = child(shape, 'txBody');
    if (layoutShape || masterShape) {
      replaceChild(shape, mergeXml(slide, [child(masterShape,'spPr'),child(layoutShape,'spPr'),child(shape,'spPr')]));
      replaceChild(shape, mergeXml(slide, [child(masterShape,'style'),child(layoutShape,'style'),child(shape,'style')]));
      if (body) replaceChild(body, mergeXml(slide, [child(child(masterShape,'txBody'),'bodyPr'),child(child(layoutShape,'txBody'),'bodyPr'),child(body,'bodyPr')]));
    }
    if (!body) continue;
    const kind = placeholder?.getAttribute('type') ?? 'obj';
    const role = ['title','ctrTitle'].includes(kind) ? 'titleStyle' : kind === 'body' ? 'bodyStyle' : 'otherStyle';
    let inherited = inheritedStyles.get(role);
    if (!inherited) {
      const list = slide.createElementNS(ns.a, 'a:lstStyle');
      for (const source of [defaultTextStyle, child(masterStyles, role)]) {
        for (const level of xmlElements(source)) mergeChild(list, level);
      }
      const levels = new Map(xmlElements(list).map(level => [level.localName,level]));
      inherited = { list, levels, hasLinks:Boolean(descendant(list,'hlinkClick') || descendant(list,'hlinkMouseOver')) };
      inheritedStyles.set(role, inherited);
    }
    const overrides = [child(child(masterShape,'txBody'),'lstStyle'),child(child(layoutShape,'txBody'),'lstStyle'),child(body,'lstStyle')].flatMap(xmlElements);
    if (!inherited.hasLinks && !overrides.some(level => descendant(level,'hlinkClick') || descendant(level,'hlinkMouseOver'))) {
      // Paragraphs read shared defaults. Only override levels need a merged XML node.
      const levels = overrides.length ? new Map(inherited.levels) : inherited.levels;
      for (const level of overrides) {
        const previous = levels.get(level.localName);
        levels.set(level.localName,previous ? mergeXml(slide,[previous,level])! : level);
      }
      sharedTextStyles.set(body,levels);
      continue;
    }
    // Keep inherited hyperlinks in the traversal used to annotate the source-object mapping.
    const style = inherited.list.cloneNode(true) as Element;
    for (const level of overrides) mergeChild(style, level);
    replaceChild(body, style);
  }
  for (const pic of Array.from(slide.getElementsByTagNameNS(ns.p, 'pic'))) {
    const placeholder = ph(pic);
    if (!placeholder) continue;
    const spPr = child(pic, 'spPr');
    if (spPr && child(spPr, 'xfrm') && child(child(spPr, 'xfrm'), 'ext')) continue;
    const layoutShape = matchingPlaceholder(layout, placeholder), masterShape = matchingPlaceholder(master, placeholder);
    const inheritedXfrm = child(child(layoutShape, 'spPr'), 'xfrm') ?? child(child(masterShape, 'spPr'), 'xfrm');
    if (inheritedXfrm && spPr) replaceChild(spPr, mergeXml(slide, [inheritedXfrm, child(spPr, 'xfrm')]));
  }
  for (const gFrame of Array.from(slide.getElementsByTagNameNS(ns.p, 'graphicFrame'))) {
    const placeholder = ph(gFrame);
    if (!placeholder) continue;
    const ownXfrm = child(gFrame, 'xfrm');
    if (ownXfrm && child(ownXfrm, 'off') && child(ownXfrm, 'ext')) continue;
    const layoutShape = matchingPlaceholder(layout, placeholder), masterShape = matchingPlaceholder(master, placeholder);
    const inheritedXfrm = child(child(layoutShape, 'spPr'), 'xfrm') ?? child(child(masterShape, 'spPr'), 'xfrm');
    if (inheritedXfrm) {
      const target = ownXfrm ?? slide.createElementNS(ns.p, 'p:xfrm');
      for (const partName of ['off', 'ext'] as const) {
        if (!child(target, partName) && child(inheritedXfrm, partName)) {
          target.appendChild(slide.importNode(child(inheritedXfrm, partName)!, true));
        }
      }
      if (!ownXfrm) gFrame.insertBefore(target, child(gFrame, 'graphic') ?? null);
    }
  }
  return sharedTextStyles;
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

function resolvePathTarget(root: Element, itemPath: number[]): Element {
  let current: Element = root;
  let pendingNodes: Element[] | undefined;
  for (const idx of itemPath) {
    const list = pendingNodes ?? shapes(current);
    pendingNodes = undefined;
    const candidate = list[idx];
    if (!candidate) break;
    if (isAlternateContent(candidate)) {
      const resolved = resolveAlternateContent(candidate);
      if (resolved.nodes.length === 1) current = resolved.nodes[0];
      else if (resolved.nodes.length > 1) { pendingNodes = resolved.nodes; continue; }
      else current = candidate;
    } else {
      current = candidate;
    }
  }
  return current;
}

function recordTracedCount(target: { path: number[]; count: number }[], path: number[], objectIds: string[], node: Element, fallback: boolean) {
  if (node.localName !== 'grpSp') {
    target.push({ path, count: objectIds.length });
  } else if (fallback) {
    for (let i = target.length - 1; i >= 0; i--) {
      if (target[i].path.length > path.length && path.every((step, k) => target[i].path[k] === step)) target.splice(i, 1);
    }
    target.push({ path, count: objectIds.length });
  }
}

function leafShapePaths(parent: Element, prefix: number[] = [], out: number[][] = []): number[][] {
  const members = shapes(parent);
  if (!members.length && prefix.length) { out.push(prefix); return out; }
  members.forEach((node, i) => {
    const next = [...prefix, i];
    if (node.localName === 'grpSp') {
      const xfrm = child(child(node, 'grpSpPr'), 'xfrm');
      const sx = Number(child(xfrm, 'ext')?.getAttribute('cx') ?? 0) / Number(child(xfrm, 'chExt')?.getAttribute('cx') ?? 1);
      const sy = Number(child(xfrm, 'ext')?.getAttribute('cy') ?? 0) / Number(child(xfrm, 'chExt')?.getAttribute('cy') ?? 1);
      if (Number.isFinite(sx) && Number.isFinite(sy) && sx > 0 && sy > 0 && shapes(node).length) {
        leafShapePaths(node, next, out);
        return;
      }
    }
    out.push(next);
  });
  return out;
}

function buildChunkSubtree(
  chunkDoc: Document,
  sourceParent: Element,
  paths: number[][],
  depth: number,
  sourceStyles: WeakMap<Element, ReadonlyMap<string, Element>>,
  targetStyles: WeakMap<Element, ReadonlyMap<string, Element>>,
): Element {
  const clone = chunkDoc.importNode(sourceParent, false) as Element;
  for (const header of xmlElements(sourceParent)) {
    if (['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(header.localName)) clone.appendChild(chunkDoc.importNode(header, true));
  }
  const members = shapes(sourceParent), grouped = new Map<number, number[][]>();
  for (const item of paths) {
    let list = grouped.get(item[depth]);
    if (!list) { list = []; grouped.set(item[depth], list); }
    list.push(item);
  }
  for (const [idx, subPaths] of grouped) {
    const member = members[idx];
    if (!member) continue;
    if (subPaths.some(p => p.length > depth + 1)) {
      clone.appendChild(buildChunkSubtree(chunkDoc, member, subPaths, depth + 1, sourceStyles, targetStyles));
    } else {
      const leaf = chunkDoc.importNode(member, true) as Element;
      const origBodies = Array.from(member.getElementsByTagNameNS('*', 'txBody'));
      const clonedBodies = Array.from(leaf.getElementsByTagNameNS('*', 'txBody'));
      origBodies.forEach((body, i) => {
        const styles = sourceStyles.get(body);
        if (styles && clonedBodies[i]) targetStyles.set(clonedBodies[i], styles);
      });
      clone.appendChild(leaf);
    }
  }
  return clone;
}

async function countExpandedSlideElements(
  baseSource: Omit<OfficeDrawingSource, 'drawing' | 'sharedTextStyles' | 'trace'>,
  doc: Document,
  sharedTextStyles: WeakMap<Element, ReadonlyMap<string, Element>>,
  fallbackCount: number,
  checkCancelled: () => void,
): Promise<number> {
  const tree = descendant(doc, 'spTree');
  if (!tree) return fallbackCount;
  const leaves = leafShapePaths(tree);
  if (!leaves.length) return fallbackCount;
  let total = 0;
  for (let start = 0; start < leaves.length; start += 100) {
    checkCancelled();
    const slice = leaves.slice(start, start + 100);
    const chunkDoc = parseXml(`<p:sld xmlns:p="${ns.p}"/>`);
    const chunkStyles = new WeakMap<Element, ReadonlyMap<string, Element>>();
    chunkDoc.documentElement.appendChild(buildChunkSubtree(chunkDoc, tree, slice, 0, sharedTextStyles, chunkStyles));
    const chunkCounts: { path: number[]; count: number }[] = [];
    try {
      await parseOfficeDrawing(
        {
          ...baseSource,
          sharedParts: { imageAssets: new Map(baseSource.sharedParts?.imageAssets), theme: baseSource.sharedParts?.theme },
          drawing: chunkDoc,
          sharedTextStyles: chunkStyles,
          trace: (itemPath, objectIds, node, _parent, fallback) => recordTracedCount(chunkCounts, itemPath, objectIds, node, fallback),
        },
        async () => ({ id: 'asset_count' }),
      );
    } catch {
      // Any post-traversal preview/image failure occurs after trace has recorded every shape in this chunk.
    }
    total += chunkCounts.reduce((sum, item) => sum + item.count, 0);
  }
  return total > maxElementsPerSlide ? total : fallbackCount;
}

export async function importPptx(data: Uint8Array, options: PptxImportOptions) {
  function checkCancelled() {
    if (options.cancelled?.()) throw new DocumentError(409,'IMPORT_CANCELLED','导入已取消，文稿未创建');
  }
  const zip = await loadPptx(data), rel = (await relationships(zip,'')).find(r => r.type.endsWith('/officeDocument') && !r.external);
  if (!rel) throw new DocumentError(422,'INVALID_PPTX','文件中没有演示文稿');
  // Each relationship kind keeps just its last resolved layout, master or theme.
  // Imported slide and note DOMs can be released as soon as their page is parsed.
  type RelatedPart = { part: string; doc: Document };
  const recent = new Map<string, {owner: string; value: RelatedPart}>();
  async function related(owner: string, kind: string) {
    const previous = recent.get(kind);
    if (previous?.owner === owner) return previous.value;
    const target = (await relationships(zip, owner)).find(r => !r.external && r.type.endsWith('/' + kind));
    if (!target) return undefined;
    const part = resolvePart(owner, target.target);
    const value = previous?.value.part === part ? previous.value : {part, doc: await readXml(zip, part)};
    if (kind === 'slideLayout' || kind === 'slideMaster' || kind === 'theme') recent.set(kind, {owner, value});
    return value;
  }
  const presentationPart = resolvePart('',rel.target), presentation = await readXml(zip,presentationPart), size = descendant(presentation,'sldSz');
  const width = Number(size?.getAttribute('cx')), height = Number(size?.getAttribute('cy')), pageLayout = pptxPageLayout(width, height);
  const slideRefs = children(descendant(presentation,'sldIdLst'),'sldId'), rels = await relationships(zip,presentationPart);
  const tableStyles = await related(presentationPart,'tableStyles');
  if (!slideRefs.length || slideRefs.length > 100) throw new DocumentError(422,'PPTX_SLIDE_LIMIT','请选择 1～100 页的演示文稿');
  let themeIssue = await nativeThemeIssue(zip, presentationPart);
  const declaredStart = presentation.documentElement.getAttribute('firstSlideNum');
  const sourceStart = declaredStart === null ? 1 : declaredStart.trim() ? Number(declaredStart) : NaN;
  const firstSlideNumber = Number.isInteger(sourceStart) && sourceStart >= -2147483648 && sourceStart <= 2147483647 ? sourceStart : undefined;
  const empty = newDeck(options.deckId, options.title, uid('slide'));
  const slides: Slide[] = [];
  const sharedParts = { imageAssets:new Map<string,string>() };
  const contentTypes = await readXml(zip, '[Content_Types].xml');
  const tiffExtensions = new Set(['tif', 'tiff']), tiffParts = new Set<string>();
  for (const item of xmlElements(contentTypes.documentElement)) {
    const mime = (item.getAttribute('ContentType') ?? '').toLowerCase();
    if (mime !== 'image/tiff' && mime !== 'image/x-tiff') continue;
    if (item.localName === 'Default' && item.getAttribute('Extension')) tiffExtensions.add(item.getAttribute('Extension')!.toLowerCase());
    if (item.localName === 'Override' && item.getAttribute('PartName')) tiffParts.add(item.getAttribute('PartName')!.replace(/^\//, ''));
  }
  const isTiffPart = (partName: string) => tiffParts.has(partName) || tiffExtensions.has(partName.split('.').at(-1)?.toLowerCase() ?? '');
  const virtualMedia = new JSZip(), virtualPngs = new Map<string, string | null>();
  let virtualPngIndex = 0;
  const sourceSlides: SourceSlide[] = [], assets: ImportedAsset[] = [], warnings: string[] = pageLayout.warning ? [pageLayout.warning] : [], assetHashes=new Map<string,ImportedAsset>();
  for (const [index, ref] of slideRefs.entries()) {
    checkCancelled();
    const relationship = rels.find(r => r.id === ref.getAttributeNS(ns.r,'id') && r.type.endsWith('/slide') && !r.external);
    if (!relationship) throw new DocumentError(422,'INVALID_PPTX_RELATION','页面关系缺失');
    const part = resolvePart(presentationPart,relationship.target), doc = await readXml(zip,part);
    const layout = await related(part,'slideLayout'), master = layout && await related(layout.part,'slideMaster'), theme = master && await related(master.part,'theme');
    if (!theme || !master || !rels.some(r => !r.external && r.type.endsWith('/slideMaster') && resolvePart(presentationPart,r.target) === master.part)) {
      themeIssue = '原稿母版主题关系不完整，请使用标准导出';
    }
    const sharedTextStyles = inheritSlide(doc,layout?.doc,master?.doc,presentation), objects: SourceObject[] = [];
    const hasTiming = hasActiveTiming(doc);
    if (hasTiming) warnings.push(timingWarning(index));
    const masterTree=descendant(master?.doc,'spTree');
    if(masterTree&&shapes(masterTree).some(s=>!ph(s))&&doc.documentElement.getAttribute('showMasterSp')!=='0')warnings.push(`第 ${index+1} 页的母版装饰保留在原文件，编辑器暂不显示这些装饰`);
    const backgroundNode=child(descendant(doc,'cSld'),'bg')??child(descendant(layout?.doc,'cSld'),'bg')??child(descendant(master?.doc,'cSld'),'bg');
    if(['gradFill','blipFill','pattFill'].some(kind=>descendant(backgroundNode,kind)))warnings.push(`第 ${index+1} 页使用复杂背景；编辑器显示近似底色，保真导出保留原始背景`);
    let drawingZip = zip;
    const slideTree = descendant(doc, 'spTree');
    const pics = slideTree ? Array.from(slideTree.getElementsByTagNameNS('*', 'pic')) : [];
    if (pics.length) {
      const slideRels = await relationships(zip, part), relById = new Map(slideRels.map(r => [r.id, r]));
      const remapped = new Map<string, string>();
      let checkedPics = 0;
      for (const pic of pics) {
        if (++checkedPics > maxElementsPerSlide) break;
        const embed = descendant(pic, 'blip')?.getAttributeNS(ns.r, 'embed');
        if (!embed || remapped.has(embed)) continue;
        const imageRel = relById.get(embed);
        if (!imageRel || imageRel.external || !imageRel.type.endsWith('/image')) continue;
        let mediaPart: string;
        try { mediaPart = resolvePart(part, imageRel.target); } catch { continue; }
        if (/\.(png|jpe?g)$/i.test(mediaPart) || !isTiffPart(mediaPart)) continue;
        let virtualPart = virtualPngs.get(mediaPart);
        if (virtualPart === undefined) {
          checkCancelled();
          virtualPart = null;
          const entry = zip.file(mediaPart);
          if (entry && !entry.dir) {
            try {
              const png = tiffToPng(await readOfficeEntry(entry, maxTiffBytes));
              if (png) {
                let candidate = '';
                do { candidate = `ppt/media/__mappt_virtual_${++virtualPngIndex}.png`; } while (zip.file(candidate));
                virtualPart = candidate;
                virtualMedia.file(virtualPart, png);
              }
            } catch (error) {
              if (error instanceof DocumentError && error.code === 'IMPORT_CANCELLED') throw error;
            }
          }
          virtualPngs.set(mediaPart, virtualPart);
        }
        if (virtualPart) remapped.set(embed, path.posix.relative(path.posix.dirname(part), virtualPart));
      }
      if (remapped.size) {
        const relName = relationshipPath(part), relDoc = await readXml(zip, relName);
        for (const node of xmlElements(relDoc.documentElement)) {
          const replacement = remapped.get(node.getAttribute('Id') ?? '');
          if (replacement && node.getAttribute('TargetMode') !== 'External') node.setAttribute('Target', replacement);
        }
        const slideOverlay = new JSZip();
        slideOverlay.file(relName, serializeXml(relDoc));
        drawingZip = {
          files: zip.files,
          file: ((name: string | RegExp) => typeof name === 'string'
            ? slideOverlay.file(name) ?? virtualMedia.file(name) ?? zip.file(name)
            : zip.file(name)) as JSZip['file'],
        } as JSZip;
      }
    }
    const baseDrawingSource = {
      zip: drawingZip, drawingPath: part, themePath: theme?.part, pageNumber: firstSlideNumber === undefined ? undefined : firstSlideNumber + index,
      tableStyles: tableStyles?.doc, tableTextStyle: mergeXml(doc, [descendant(presentation, 'defaultTextStyle'), child(descendant(master?.doc, 'txStyles'), 'otherStyle')]),
      parseXml, rootName: 'spTree' as const, fitSelection: false, allowEmpty: true, idPrefix: uid('pptx'), sharedParts,
      matrix: pageLayout.matrix, pageScale: pageLayout.pageScale,
    };
    const tracedCounts: { path: number[]; count: number }[] = [];
    let parsed;
    try {
      parsed = await parseOfficeDrawing({
        ...baseDrawingSource, drawing: doc, sharedTextStyles,
        trace: (itemPath, objectIds, node, parent, fallback, meta) => {
          recordTracedCount(tracedCounts, itemPath, objectIds, node, fallback);
          if (node.localName !== 'grpSp' || fallback) {
            objects.push({
              shapeId: nativeId(node),
              path: itemPath,
              objectIds,
              parent: parent.values(),
              fallback,
              hasLinks: Boolean(meta?.hasLinks || descendant(node, 'hlinkClick') || descendant(node, 'hlinkMouseOver')),
              ...(meta?.hasFormula ? { hasFormula: true } : {}),
              ...(meta?.alternateContent ? { alternateContent: true } : {}),
              ...(meta?.unreliableAlternateTransform ? { unreliableAlternateTransform: true } : {}),
            });
          }
        },
      }, async file => {
        checkCancelled();
        const data=Buffer.from(await file.arrayBuffer()),hash=createHash('sha256').update(data).digest('hex');
        const existing=assetHashes.get(hash);if(existing)return existing;
        try{const size=imageSize(data);if(!size.width||!size.height||size.width*size.height>40_000_000||!['png','jpg'].includes(size.type??''))throw new Error('Invalid image')}catch{throw new DocumentError(422,'INVALID_PPTX_IMAGE','文稿包含损坏或过大的图片')}
        const asset = {id:uid('asset'),name:file.name.slice(0,200),mime:file.type,data};assets.push(asset);assetHashes.set(hash,asset);return asset;
      }, options.render ? async items => {
        const tree=descendant(doc,'spTree')!;
        return options.render!(items.map(item=>{const node=resolvePathTarget(tree,item.path);return {...item,slideIndex:index,shapeId:nativeId(node)};}));
      } : undefined);
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      const rawCount = tracedCounts.reduce((sum, item) => sum + item.count, 0);
      if (rawCount > maxElementsPerSlide) {
        const count = await countExpandedSlideElements(baseDrawingSource, doc, sharedTextStyles, rawCount, checkCancelled);
        throw new DocumentError(422, 'PPTX_ELEMENT_LIMIT', `第 ${index + 1} 页包含 ${count} 个对象，超过单页 ${maxElementsPerSlide} 个对象的上限；请将该页内容拆分到多页后再导入`, { page: index + 1, slideIndex: index, count, limit: maxElementsPerSlide });
      }
      throw error;
    }
    checkCancelled();
    for (const item of parsed.fallbacks) {
      const object=objects.find(o=>o.path.join('.')===item.path.join('.'));if(object)object.fallback=true;
      warnings.push(`第 ${index+1} 页：${item.name}保留原生结构，编辑器显示预览（${item.reason}）`);
    }
    if (parsed.formulas?.length) {
      const hasPlaceholder = parsed.formulas.some(item => item.hasPlaceholder);
      warnings.push(
        hasPlaceholder
          ? `第 ${index+1} 页包含原生数学公式，已生成默认锁定的只读公式预览（部分复杂结构显示只读占位，暂不支持原生公式编辑）；未修改公式时保真导出保留原始公式`
          : `第 ${index+1} 页包含原生数学公式，已生成默认锁定的只读公式预览（暂不支持原生公式编辑）；未修改公式时保真导出保留原始公式`,
      );
    }
    for (const item of parsed.skipped ?? []) {
      warnings.push(`第 ${index+1} 页：${item.name}（${item.reason}），编辑器已跳过显示，保真导出保留原生结构`);
    }
    if(objects.some(o=>o.hasLinks))warnings.push(`第 ${index+1} 页的超链接保留在原文件；修改对应对象的文字或外观时，导出会说明链接保留限制`);
    const slideId = uid('slide');
    const note = await related(part,'notesSlide');
    const notes = note ? Array.from(note.doc.getElementsByTagNameNS(ns.p,'sp')).filter(s=>ph(s)?.getAttribute('type')==='body').flatMap(s=>Array.from(s.getElementsByTagNameNS(ns.a,'p')).map(p=>Array.from(p.getElementsByTagNameNS(ns.a,'*')).filter(t=>t.localName==='t'||t.localName==='br').map(t=>t.localName==='br'?'\n':t.textContent??'').join(''))).join('\n') : '';
    const background = slideBackground(doc,layout?.doc,master?.doc,theme?.doc);
    const ops = [{ type:'addSlide' as const,slideId,name:`第 ${index+1} 页`,background,notes,elements:parsed.elements,groups:parsed.groups },
      {type:'deleteSlide' as const,slideId:empty.slides[0].id}];
    // Initialize each page with the normal document operations, without copying every preceding page.
    const page = applyBatch(empty,{idempotencyKey:'import_page',ops,readSet:dependenciesFor(empty,ops)}).deck.slides[0];
    slides.push(page);
    const mapped=objects.filter(o=>o.objectIds.every(id=>parsed.elements.some(e=>e.id===id)));
    if(mapped.some(o=>!/^\d+$/.test(o.shapeId))||new Set(mapped.map(o=>o.shapeId)).size!==mapped.length)throw new DocumentError(422,'PPTX_OBJECT_ID','页面包含缺失或重复的原生对象 ID，无法可靠建立编辑映射');
    sourceSlides.push({slideId,part,hasTiming,objects:mapped,...nativeDecorations(doc),
      timingTargetShapeId: hasTiming ? singleTimingTarget(doc,mapped) : undefined});
  }
  const deck: Deck = { ...empty, slides, ...(firstSlideNumber !== undefined && firstSlideNumber !== 1 ? {firstSlideNumber} : {}) };
  refreshSlideNumberFields(deck);
  deck.pptxSource={id:options.sourceId,name:options.name??options.title+'.pptx'};
  validateDeck(deck);
  const source: PptxSource = {timingVersion:2,...(themeIssue ? {themeIssue} : {}),presentationPart,width,height,slides:sourceSlides,baseline:structuredClone(deck),warnings};
  return {deck,assets,source};
}
