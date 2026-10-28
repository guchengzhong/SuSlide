import JSZip from 'jszip';
import { paragraphIndent, selectionBounds, type Deck, type Element, type Slide } from '@mappt/document';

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
  if (element?.hidden) xml = xml.replace(/<p:cNvPr\b[^>]*>/, tag => tag.replace(/\/?\>$/, ending => ` hidden="1"${ending}`));
  if (element?.locked) {
    const kind = element.type === 'image' ? 'Pic' : 'Sp', lockKind = kind.toLowerCase();
    const lockAttrs = 'noMove="1" noResize="1" noRot="1"';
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

function finalizeSlide(xml: string, slide: Slide): string {
  // PptxGenJS 4.0.1 emits our four supported object types as flat p:sp/p:pic nodes.
  // Only these generated nodes are wrapped; user text is XML-escaped by the exporter.
  const objectPattern = /<p:(sp|pic)\b[\s\S]*?<\/p:\1>/g;
  const nodes = [...xml.matchAll(objectPattern)].map(match => {
    const id = /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(match[0])?.[1];
    const element = slide.elements.find(e => e.id === id);
    return { xml: paragraphMetadata(objectState(match[0], element), element), id };
  });
  let nextId = Math.max(0, ...[...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map(match => Number(match[1]))) + 1;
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

export async function addNativeObjectMetadata(bytes: Buffer, deck: Deck): Promise<Buffer> {
  const needsMetadata = (slide: Slide) => Boolean(slide.groups?.length || slide.elements.some(e => e.locked || e.hidden || e.paragraphs));
  if (!deck.slides.some(needsMetadata)) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  for (const [index, slide] of deck.slides.entries()) {
    if (!needsMetadata(slide)) continue;
    const filename = `ppt/slides/slide${index + 1}.xml`;
    const entry = zip.file(filename);
    if (!entry) throw new Error(`Missing generated slide ${filename}`);
    zip.file(filename, finalizeSlide(await entry.async('string'), slide));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
