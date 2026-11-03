import JSZip from 'jszip';
import { tableMetadata } from './table.ts';
import { addChartFontMetadata } from './chart.ts';
import { nativeConnectorSite } from './connectorRoundtrip.ts';
import { addLayoutMetadata } from './layouts.ts';
import { addThemeMetadata } from './theme.ts';
import { randomUUID } from 'node:crypto';
import { logoElements, placeholderRole, footerElements, resolvedSlide, resolveEndpoint, paragraphIndent, selectionBounds, type Deck, type Element, type ImageLayout, type Slide } from '@mappt/document';

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const emu = (value: number) => Math.round(value * 9525);

function paragraphMetadata(xml: string, element?: Element): string {
  if (!element?.paragraphs) return xml;
  let index = 0;
  const result = xml.replace(/<a:p>[\s\S]*?<\/a:p>/g, paragraphXml => {
    const paragraph = element.paragraphs![index++];
    if (!paragraph) throw new Error(`Unexpected generated paragraph count for ${element.id}`);
    const margin = Math.round(paragraphIndent(paragraph) * 12700);
    const hanging = paragraph.list ? -Math.round(18 * 12700) : 0;
    return paragraphXml.replace(/<a:pPr\b[^>]*>/, tag => tag.replace(/\s(?:marL|indent|lvl)="[^"]*"/g, '').replace(/>$/, ` marL="${margin}" indent="${hanging}" lvl="${paragraph.level ?? 0}">`));
  });
  if (index !== element.paragraphs.length) throw new Error(`Missing generated paragraphs for ${element.id}`);
  return result;
}

function objectState(xml: string, element?: Element): string {
  if(element?.type==='text'&&element.style.textOverflow)xml=xml.replace(/<a:bodyPr\b[^>]*\/?\>/,tag=>tag.replace(/\svertOverflow="[^"]*"/g,'').replace(/\/?\>$/,ending=>` vertOverflow="${element.style.textOverflow==='visible'?'overflow':'clip'}"${ending}`));
  if (element?.hidden) xml = xml.replace(/<p:cNvPr\b[^>]*>/, tag => tag.replace(/\/?\>$/, ending => ` hidden="1"${ending}`));
  if (element?.locked) {
    const kind = element.type === 'table' || element.type === 'chart' ? 'GraphicFrame' : element.type === 'image' && element.assetId ? 'Pic' : 'Sp', lockKind = kind === 'GraphicFrame' ? 'graphicFrame' : kind.toLowerCase();
    const lockAttrs = kind === 'GraphicFrame' ? 'noMove="1" noResize="1"' : 'noMove="1" noResize="1" noRot="1"';
    const tagPattern = new RegExp(`<p:cNv${kind}Pr\\b[^>]*(?:/>|>[\\s\\S]*?</p:cNv${kind}Pr>)`);
    xml = xml.replace(tagPattern, tag => {
      const lockPattern = new RegExp(`<a:${lockKind}Locks\\b[^>]*/>`);
      if (lockPattern.test(tag)) return tag.replace(lockPattern, lock => lock.replace('/>', ` ${lockAttrs}/>`));
      const lock = `<a:${lockKind}Locks ${lockAttrs}/>`;
      return tag.endsWith('/>') ? tag.slice(0, -2) + `>${lock}</p:cNv${kind}Pr>` : tag.replace(/^(<[^>]*>)/, `$1${lock}`);
    });
  }
  return xml;
}

function vectorGeometry(xml: string, element: Element): string {
  const point=(x:number,y:number)=>`<a:pt x="${Math.round(x*100000)}" y="${Math.round(y*100000)}"/>`;
  const paths=element.path!.map(path=>`<a:path w="100000" h="100000" fill="${path.fill?'norm':'none'}" stroke="${path.stroke?'1':'0'}">${path.commands.map(c=>c.type==='Z'?'<a:close/>':c.type==='M'||c.type==='L'?`<a:${c.type==='M'?'moveTo':'lnTo'}>${point(c.x,c.y)}</a:${c.type==='M'?'moveTo':'lnTo'}>`:c.type==='Q'?`<a:quadBezTo>${point(c.x1,c.y1)}${point(c.x,c.y)}</a:quadBezTo>`:`<a:cubicBezTo>${point(c.x1,c.y1)}${point(c.x2,c.y2)}${point(c.x,c.y)}</a:cubicBezTo>`).join('')}</a:path>`).join('');
  return xml.replace(/<a:prstGeom\b[^>]*>[\s\S]*?<\/a:prstGeom>/,`<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst>${paths}</a:pathLst></a:custGeom>`);
}

function imageMetadata(xml: string, nextId: () => number, element?: Element, layout?: ImageLayout, picturePlaceholder = false): string {
  if (element?.type !== 'image' || !element.image || !layout) return xml;
  const percent = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 100000);
  const c = layout.crop, d = layout.destination, g = element.geometry;
  const source = `<a:srcRect l="${percent(c.x)}" t="${percent(c.y)}" r="${percent(1 - c.x - c.width)}" b="${percent(1 - c.y - c.height)}"/>`;
  const stretch = '<a:stretch><a:fillRect/></a:stretch>';
  if (!/<a:stretch>/.test(xml)) throw new Error(`Missing generated picture fill for ${element.id}`);
  const withCrop = /<a:srcRect\b[^>]*\/>/.test(xml) ? xml.replace(/<a:srcRect\b[^>]*\/>/, source) : xml.replace('<a:stretch>', source + '<a:stretch>');
  const picture = withCrop.replace(/<a:stretch>[\s\S]*?<\/a:stretch>/, stretch);
  if (Math.abs(d.x) < .001 && Math.abs(d.y) < .001 && Math.abs(d.width - g.width) < .001 && Math.abs(d.height - g.height) < .001) return picture;
  if (picturePlaceholder) {
    // Native picture placeholders cannot be grouped. WPS maps a picture fill to
    // this inner path while retaining its outer frame and four connection sites.
    const w = emu(g.width), h = emu(g.height), x = emu(d.x), y = emu(d.y), right = emu(d.x + d.width), bottom = emu(d.y + d.height);
    const geometry = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst><a:cxn ang="16200000"><a:pos x="hc" y="0"/></a:cxn><a:cxn ang="10800000"><a:pos x="0" y="vc"/></a:cxn><a:cxn ang="5400000"><a:pos x="hc" y="h"/></a:cxn><a:cxn ang="0"><a:pos x="w" y="vc"/></a:cxn></a:cxnLst><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="${w}" h="${h}"><a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo><a:lnTo><a:pt x="${right}" y="${y}"/></a:lnTo><a:lnTo><a:pt x="${right}" y="${bottom}"/></a:lnTo><a:lnTo><a:pt x="${x}" y="${bottom}"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>`;
    if (!/<a:prstGeom\b/.test(picture)) throw new Error(`Missing generated picture geometry ${element.id}`);
    return picture.replace(/<a:prstGeom\b[^>]*>[\s\S]*?<\/a:prstGeom>/, geometry);
  }
  // WPS ignores fillRect insets on pictures. Keep the frame as a transparent native
  // group and place the original cropped picture inside it; no pixels are baked.
  const frameWidth = emu(g.width), frameHeight = emu(g.height), rotation = Math.round(((g.rotation % 360 + 360) % 360) * 60000);
  const child = picture.replace(/<a:xfrm\b[^>]*>[\s\S]*?<\/a:xfrm>/, `<a:xfrm><a:off x="${emu(d.x)}" y="${emu(d.y)}"/><a:ext cx="${emu(d.width)}" cy="${emu(d.height)}"/></a:xfrm>`)
    .replace(/(<p:cNvPr\b[^>]*?)\s+hidden="[^"]*"/, '$1');
  const bounds = `<p:sp><p:nvSpPr><p:cNvPr id="${nextId()}" name="Image frame bounds"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${frameWidth}" cy="${frameHeight}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nextId()}" name="${escape(element.id)} frame"${element.hidden ? ' hidden="1"' : ''}/><p:cNvGrpSpPr>${element.locked ? '<a:grpSpLocks noMove="1" noResize="1" noRot="1"/>' : ''}</p:cNvGrpSpPr><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm${rotation ? ` rot="${rotation}"` : ''}><a:off x="${emu(g.x)}" y="${emu(g.y)}"/><a:ext cx="${frameWidth}" cy="${frameHeight}"/><a:chOff x="0" y="0"/><a:chExt cx="${frameWidth}" cy="${frameHeight}"/></a:xfrm></p:grpSpPr>${bounds}${child}</p:grpSp>`;
}

function nativeConnector(xml: string, element: Element, slide: Slide, targets: Map<string, number>): string {
  const c = element.connector!, start = resolveEndpoint(slide, c.start), end = resolveEndpoint(slide, c.end), s = element.style;
  const connection = (which: 'start' | 'end') => {
    const endpoint = c[which];
    if (!('objectId' in endpoint)) return '';
    const target = slide.elements.find(e => e.id === endpoint.objectId)!;
    const id = targets.get(endpoint.objectId);
    if (id === undefined) throw new Error(`Missing native connector target ${endpoint.objectId}`);
    return `<a:${which === 'start' ? 'st' : 'end'}Cxn id="${id}" idx="${nativeConnectorSite(target.type, endpoint.anchor)}"/>`;
  };
  const properties = /<p:cNvPr\b[^>]*(?:\/>|>[\s\S]*?<\/p:cNvPr>)/.exec(xml)?.[0];
  if (!properties) throw new Error(`Missing generated line properties ${element.id}`);
  const locks = element.locked ? '<a:cxnSpLocks noMove="1" noResize="1" noRot="1"/>' : '';
  const transform = `<a:xfrm${start.x > end.x ? ' flipH="1"' : ''}${start.y > end.y ? ' flipV="1"' : ''}><a:off x="${emu(Math.min(start.x, end.x))}" y="${emu(Math.min(start.y, end.y))}"/><a:ext cx="${emu(Math.abs(end.x - start.x))}" cy="${emu(Math.abs(end.y - start.y))}"/></a:xfrm>`;
  const line = `<a:ln w="${emu(s.strokeWidth)}"><a:solidFill><a:srgbClr val="${s.stroke.slice(1)}"><a:alpha val="${Math.round((s.strokeWidth ? s.opacity*(s.strokeOpacity??1) : 0) * 100000)}"/></a:srgbClr></a:solidFill>${c.startArrow ? `<a:headEnd type="${c.startArrowStyle === 'open' ? 'arrow' : 'triangle'}" w="med" len="med"/>` : ''}${c.endArrow ? `<a:tailEnd type="${c.endArrowStyle === 'open' ? 'arrow' : 'triangle'}" w="med" len="med"/>` : ''}</a:ln>`;
  return `<p:cxnSp><p:nvCxnSpPr>${properties}<p:cNvCxnSpPr>${locks}${connection('start')}${connection('end')}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr>${transform}<a:prstGeom prst="line"><a:avLst/></a:prstGeom>${line}</p:spPr></p:cxnSp>`;
}

function finalizeSlide(xml: string, slide: Slide, imageLayouts: Map<string, ImageLayout>): string {
  slide = resolvedSlide(slide);
  // PptxGenJS table IDs can collide with later shapes. Allocate unique IDs before
  // building connector references and group wrappers from the generated objects.
  let generatedId = 0;
  xml = xml.replace(/(<p:cNvPr\b[^>]*\bid=")\d+("[^>]*>)/g, (_, before: string, after: string) => before + (++generatedId) + after);
  // PptxGenJS emits our supported object types as flat p:sp/p:pic/p:graphicFrame nodes.
  // Only these generated nodes are wrapped; user text is XML-escaped by the exporter.
  const objectPattern = /<p:(sp|pic|graphicFrame)\b[\s\S]*?<\/p:\1>/g;
  let nextId = Math.max(0, ...[...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map(match => Number(match[1]))) + 1;
  const nodes = [...xml.matchAll(objectPattern)].map(match => {
    const id = /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(match[0])?.[1];
    const element = slide.elements.find(e => e.id === id);
    return { xml: imageMetadata(tableMetadata(paragraphMetadata(objectState(match[0], element), element), element), () => nextId++, element, imageLayouts.get(id ?? ''), Boolean(id && placeholderRole(slide, id) === 'picture')), id };
  });
  const targets = new Map<string, number>();
  for (const node of nodes) if (node.id) {
    const bounds = /<p:cNvPr\b[^>]*id="(\d+)"[^>]*name="Image frame bounds"/.exec(node.xml);
    const direct = /<p:cNvPr\b[^>]*id="(\d+)"/.exec(node.xml);
    targets.set(node.id, Number((bounds ?? direct)![1]));
  }
  for (const node of nodes) {
    const element = slide.elements.find(e => e.id === node.id);
    if (element?.connector) node.xml = nativeConnector(node.xml, element, slide, targets);
    if (element?.path) node.xml = vectorGeometry(node.xml, element);
  }
  const replacements = new Map(nodes.filter(node => node.id).map(node => [node.id!, node.xml]));
  const grouped = new Set<string>();
  for (const group of slide.groups ?? []) {
    const members = nodes.filter(node => node.id && group.objectIds.includes(node.id));
    if (members.length !== group.objectIds.length || members.some(node => grouped.has(node.id!))) throw new Error(`Cannot export group ${group.id}: missing or overlapping native objects`);
    members.forEach(node => grouped.add(node.id!));
    const first = nodes.indexOf(members[0]);
    if (members.some((node, index) => nodes.indexOf(node) !== first + index)) throw new Error(`Cannot export group ${group.id}: non-contiguous drawing order`);
    const bounds = selectionBounds(slide.elements.filter(element => group.objectIds.includes(element.id)))!;
    const x = emu(bounds.x), y = emu(bounds.y), w = emu(bounds.width), h = emu(bounds.height);
    // Matching parent/child coordinate systems retain each child's world position and rotation.
    const groupLocked = slide.elements.some(e => group.objectIds.includes(e.id) && e.locked);
    const groupHidden = group.objectIds.every(id => slide.elements.find(e => e.id === id)?.hidden);
    const wrapper = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nextId++}" name="${escape(group.id)}" descr="${escape(group.name)}"${groupHidden ? ' hidden="1"' : ''}/><p:cNvGrpSpPr>${groupLocked ? '<a:grpSpLocks noMove="1" noResize="1" noRot="1"/>' : ''}</p:cNvGrpSpPr><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${w}" cy="${h}"/></a:xfrm></p:grpSpPr>${members.map(node => node.xml).join('')}</p:grpSp>`;
    members.forEach((node, index) => replacements.set(node.id!, index === 0 ? wrapper : ''));
  }
  return xml.replace(objectPattern, node => {
    const id = /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(node)?.[1];
    return id && replacements.has(id) ? replacements.get(id)! : node;
  });
}

export async function addNativeObjectMetadata(bytes: Buffer, deck: Deck, imageLayouts = new Map<string, ImageLayout>()): Promise<Buffer> {
  const needsMetadata = (slide: Slide) => Boolean(logoElements(deck, slide).length || slide.layout || footerElements(deck, slide).length || slide.groups?.length || slide.elements.some(e => e.locked || e.hidden || e.paragraphs || e.image || e.connector || e.table || e.chart || e.path));
  if (!deck.theme && !deck.slides.some(needsMetadata)) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  for (const [index, slide] of deck.slides.entries()) {
    if (!needsMetadata(slide)) continue;
    const filename = `ppt/slides/slide${index + 1}.xml`;
    const entry = zip.file(filename);
    if (!entry) throw new Error(`Missing generated slide ${filename}`);
    let xml = finalizeSlide(await entry.async('string'), { ...slide, elements: [...slide.elements, ...logoElements(deck, slide)] }, imageLayouts);
    const number = footerElements(deck, slide).find(f => f.kind === 'slideNumber');
    if (number) xml = xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, node => node.includes(`name="${number.element.id}"`)
      ? node.replace('<a:r>', `<a:fld id="{${randomUUID().toUpperCase()}}" type="slidenum">`).replace('</a:r>', '</a:fld>') : node);
    zip.file(filename, xml);
  }
  await addLayoutMetadata(zip, deck);
  await addThemeMetadata(zip, deck);
  await addChartFontMetadata(zip, deck);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
