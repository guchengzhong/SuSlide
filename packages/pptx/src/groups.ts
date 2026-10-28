import JSZip from 'jszip';
import { selectionBounds, type Deck, type Slide } from '@mappt/document';

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const emu = (value: number) => Math.round(value * 9525);

function groupSlide(xml: string, slide: Slide): string {
  // PptxGenJS 4.0.1 emits our four supported object types as flat p:sp/p:pic nodes.
  // Only these generated nodes are wrapped; user text is XML-escaped by the exporter.
  const objectPattern = /<p:(sp|pic)\b[\s\S]*?<\/p:\1>/g;
  const nodes = [...xml.matchAll(objectPattern)].map(match => ({ xml: match[0], id: /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(match[0])?.[1] }));
  let nextId = Math.max(0, ...[...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map(match => Number(match[1]))) + 1;
  const replacements = new Map<string, string>();
  for (const group of slide.groups ?? []) {
    const members = nodes.filter(node => node.id && group.objectIds.includes(node.id));
    if (members.length !== group.objectIds.length || members.some(node => replacements.has(node.id!))) throw new Error(`Cannot export group ${group.id}: missing or overlapping native objects`);
    const first = nodes.indexOf(members[0]);
    if (members.some((node, index) => nodes.indexOf(node) !== first + index)) throw new Error(`Cannot export group ${group.id}: non-contiguous drawing order`);
    const bounds = selectionBounds(slide.elements.filter(element => group.objectIds.includes(element.id)))!;
    const x = emu(bounds.x), y = emu(bounds.y), w = emu(bounds.width), h = emu(bounds.height);
    // Matching parent/child coordinate systems retain each child's world position and rotation.
    const wrapper = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nextId++}" name="${escape(group.id)}" descr="${escape(group.name)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${w}" cy="${h}"/></a:xfrm></p:grpSpPr>${members.map(node => node.xml).join('')}</p:grpSp>`;
    members.forEach((node, index) => replacements.set(node.id!, index === 0 ? wrapper : ''));
  }
  return xml.replace(objectPattern, node => {
    const id = /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(node)?.[1];
    return id && replacements.has(id) ? replacements.get(id)! : node;
  });
}

export async function addNativeGroups(bytes: Buffer, deck: Deck): Promise<Buffer> {
  if (!deck.slides.some(slide => slide.groups?.length)) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  for (const [index, slide] of deck.slides.entries()) {
    if (!slide.groups?.length) continue;
    const filename = `ppt/slides/slide${index + 1}.xml`;
    const entry = zip.file(filename);
    if (!entry) throw new Error(`Missing generated slide ${filename}`);
    zip.file(filename, groupSlide(await entry.async('string'), slide));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
