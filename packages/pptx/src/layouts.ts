import type JSZip from 'jszip';
import { layoutSlots, placeholderRole, type Deck, type LayoutName, type PlaceholderRole } from '@suslide/document';
const emu = (value: number) => Math.round(value * 9525);
const kinds: Record<PlaceholderRole, string> = { title: 'title', subtitle: 'subTitle', body: 'body', body2: 'body', picture: 'pic', data: 'obj' };
const indexes: Record<PlaceholderRole, number> = { title: 0, subtitle: 1, body: 2, body2: 3, picture: 4, data: 5 };
const names = Object.keys(layoutSlots) as LayoutName[];
const ph = (role: PlaceholderRole, type?: string) => `<p:ph type="${role === 'data' && type ? type === 'table' ? 'tbl' : 'chart' : kinds[role]}" idx="${indexes[role]}"/>`;
function layoutXml(name: LayoutName, themed: boolean): string {
  const shapes = layoutSlots[name].map((spec, index) => {
    const g = spec.geometry;
    if (spec.kind === 'image' || spec.kind === 'data') return `<p:sp><p:nvSpPr><p:cNvPr id="${index + 2}" name="${spec.role}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph(spec.role)}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(g.x)}" y="${emu(g.y)}"/><a:ext cx="${emu(g.width)}" cy="${emu(g.height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
    const heading = spec.role === 'title';
    const color = themed ? `<a:schemeClr val="${heading ? 'dk1' : 'dk2'}"/>` : `<a:srgbClr val="${heading ? '17213B' : '68748D'}"/>`;
    const font = themed ? heading ? '+mj' : '+mn' : 'Noto Sans SC';
    const textStyle = `<a:solidFill>${color}</a:solidFill><a:latin typeface="${themed ? font + '-lt' : font}"/><a:ea typeface="${themed ? font + '-ea' : font}"/>`;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${index + 2}" name="${spec.role}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph(spec.role)}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(g.x)}" y="${emu(g.y)}"/><a:ext cx="${emu(g.width)}" cy="${emu(g.height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"/><a:lstStyle/><a:p><a:pPr algn="${spec.align === 'center' ? 'ctr' : 'l'}"><a:defRPr sz="${spec.fontSizePt * 100}" b="${spec.bold ? 1 : 0}">${textStyle}</a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>`;
  }).join('');
  const type = { blank: 'blank', title: 'title', content: 'tx', columns: 'twoColTx', agenda: 'tx', section: 'secHead', picture: 'picTx', closing: 'title', data: 'objTx' }[name];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="${type}" preserve="1"><p:cSld name="SuSlide_${name}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}
export async function addLayoutMetadata(zip: JSZip, deck: Deck) {
  if (!deck.slides.some(s => s.layout)) return;
  const masterName = 'ppt/slideMasters/slideMaster1.xml', relName = 'ppt/slideMasters/_rels/slideMaster1.xml.rels';
  const [master, rels, contentTypes] = await Promise.all([zip.file(masterName)!.async('string'), zip.file(relName)!.async('string'), zip.file('[Content_Types].xml')!.async('string')]);
  const existing = /<Relationship\b[^>]*Type="[^"]*\/slideLayout"[^>]*\/>/.exec(rels)?.[0];
  const blankId = existing && /\bId="([^"]*)"/.exec(existing)?.[1];
  if (!blankId || !/<p:sldLayoutIdLst>/.test(master)) throw new Error('Missing generated native layout/master relation');
  let nextId = Math.max(...[...rels.matchAll(/\bId="rId(\d+)"/g)].map(m => Number(m[1]))) + 1;
  const ids = [blankId, ...names.slice(1).map(() => `rId${nextId++}`)];
  const extraRels = names.slice(1).map((_, i) => `<Relationship Id="${ids[i + 1]}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${i + 2}.xml"/>`).join('');
  zip.file(relName, rels.replace('</Relationships>', extraRels + '</Relationships>'));
  zip.file(masterName, master.replace(/<p:sldLayoutIdLst>[\s\S]*?<\/p:sldLayoutIdLst>/, `<p:sldLayoutIdLst>${ids.map((id, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="${id}"/>`).join('')}</p:sldLayoutIdLst>`));
  const overrides: string[] = [];
  for (const [index, name] of names.entries()) {
    const filename = `ppt/slideLayouts/slideLayout${index + 1}.xml`;
    zip.file(filename, layoutXml(name, Boolean(deck.theme)));
    zip.file(`ppt/slideLayouts/_rels/slideLayout${index + 1}.xml.rels`, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>');
    if (!contentTypes.includes(`PartName="/${filename}"`)) overrides.push(`<Override PartName="/${filename}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`);
  }
  zip.file('[Content_Types].xml', contentTypes.replace('</Types>', overrides.join('') + '</Types>'));
  for (const [index, slide] of deck.slides.entries()) {
    const filename = `ppt/slides/slide${index + 1}.xml`, entry = zip.file(filename)!;
    let xml = await entry.async('string');
    xml = xml.replace(/<p:(sp|pic|graphicFrame)\b[\s\S]*?<\/p:\1>/g, node => {
      const id = /<p:cNvPr\b[^>]*\bname="([^"]*)"/.exec(node)?.[1], role = id && placeholderRole(slide, id);
      return role ? node.replace(/<p:nvPr\b[^>]*(?:\/>|>[\s\S]*?<\/p:nvPr>)/, `<p:nvPr>${ph(role, slide.elements.find(e => e.id === id)?.type)}</p:nvPr>`) : node;
    });
    zip.file(filename, xml);
    const relFile = `ppt/slides/_rels/slide${index + 1}.xml.rels`, relationships = await zip.file(relFile)!.async('string');
    zip.file(relFile, relationships.replace(/<Relationship\b[^>]*Type="[^"]*\/slideLayout"[^>]*\/>/, tag => tag.replace(/Target="[^"]*"/, `Target="../slideLayouts/slideLayout${names.indexOf(slide.layout?.type ?? 'blank') + 1}.xml"`)));
  }
}
