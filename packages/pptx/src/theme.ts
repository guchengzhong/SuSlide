import type JSZip from 'jszip';
import { tableCellStyle, type Theme, type Deck, type Element, type ThemeBindings } from '@suslide/document';
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const font = (value: string) => value === 'Noto Sans CJK SC' ? 'Noto Sans SC' : value;
const scheme = { heading: 'dk1', text: 'dk2', background: 'lt1', accent: 'accent1', softAccent: 'accent2' };
function colorReference(xml: string, role: keyof typeof scheme): string {
  return xml.replace(/<a:srgbClr\b[^>]*(?:\/>|>[\s\S]*?<\/a:srgbClr>)/g, tag => {
    const children = tag.endsWith('/>') ? '' : tag.slice(tag.indexOf('>') + 1, tag.lastIndexOf('</'));
    return `<a:schemeClr val="${scheme[role]}">${children}</a:schemeClr>`;
  });
}
type NativeTextBindings = { color?: keyof typeof scheme; fontFamily?: ThemeBindings['fontFamily'] };
function textProperties(xml: string, bindings: NativeTextBindings) {
  if (bindings.color) xml = colorReference(xml, bindings.color);
  if (bindings.fontFamily) {
    const prefix = bindings.fontFamily === 'heading' ? '+mj' : '+mn';
    xml = xml.replace(/<a:(latin|ea|cs)\b[^>]*\/>/g, (_, kind: string) => `<a:${kind} typeface="${prefix}-${kind === 'latin' ? 'lt' : kind}"/>`);
  }
  return xml;
}
function tableTheme(xml: string, element: Element, theme: Theme, bindings: ThemeBindings): string {
  const table = element.table!, o = table.options; let index = 0;
  const role = (value: string, token?: keyof typeof scheme) => token && value.toUpperCase() === theme.colors[token].toUpperCase() ? token : undefined;
  return xml.replace(/<a:tc>[\s\S]*?<\/a:tc>/g, node => {
    const r = Math.floor(index / table.columns.length), cell = table.rows[r].cells[index++ % table.columns.length], s = tableCellStyle(element, r, cell), header = r < o.headerRows;
    const band = !header && o.bandedRows && (r - o.headerRows) % 2 === 1;
    const text: NativeTextBindings = { color: bindings.color, fontFamily: bindings.fontFamily };
    if (cell.style?.color !== undefined) delete text.color; else text.color = role(s.color, header ? o.theme?.headerColor : bindings.color);
    if (cell.style?.fontFamily !== undefined) delete text.fontFamily;
    const fill = cell.style?.fill !== undefined ? undefined : role(s.fill, header ? o.theme?.headerFill : band ? o.theme?.bandFill : bindings.fill), border = role(o.borderColor, o.theme?.borderColor);
    node = node.replace(/<a:txBody>[\s\S]*?<\/a:txBody>/, body => textProperties(body, text));
    return node.replace(/<a:tcPr\b[^>]*>[\s\S]*?<\/a:tcPr>/, properties => properties.replace(/<a:(lnL|lnR|lnT|lnB|lnTlToBr|lnBlToTr)\b[^>]*>[\s\S]*?<\/a:\1>|<a:solidFill>[\s\S]*?<\/a:solidFill>/g, (tag, line) => line ? border ? colorReference(tag, border) : tag : fill ? colorReference(tag, fill) : tag));
  });
}
function objectTheme(xml: string, element: Element, theme: Theme): string {
  if (element.locked) return xml;
  const bindings = { ...element.style.theme };
  for (const key of ['color', 'fill', 'stroke'] as const) if (bindings[key] && element.style[key].toUpperCase() !== theme.colors[bindings[key]!].toUpperCase()) delete bindings[key];
  if (bindings.fontFamily && element.style.fontFamily !== theme.fonts[bindings.fontFamily]) delete bindings.fontFamily;
  if (element.table) return tableTheme(xml, element, theme, bindings);
  if (!Object.keys(bindings).length) return xml;
  if (element.type === 'text') {
    if (!element.paragraphs) return xml.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, body => textProperties(body, bindings));
    const runs = element.paragraphs.flatMap(p => p.runs), generated = [...xml.matchAll(/<a:r>[\s\S]*?<\/a:r>/g)];
    // When the generator splits a run, retain literal run styles rather than guess its identity.
    if (runs.length !== generated.length) return xml;
    let index = 0;
    return xml.replace(/<a:r>[\s\S]*?<\/a:r>/g, run => {
      const style = runs[index++].style, inherited = { ...bindings };
      if (style?.color !== undefined) delete inherited.color;
      if (style?.fontFamily !== undefined) delete inherited.fontFamily;
      return textProperties(run, inherited);
    });
  }
  if (bindings.stroke) xml = xml.replace(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/g, line => colorReference(line, bindings.stroke!));
  if (bindings.fill) xml = xml.replace(/<p:spPr>[\s\S]*?<\/p:spPr>/, properties => {
    const start = properties.indexOf('<a:ln');
    return start < 0 ? colorReference(properties, bindings.fill!) : colorReference(properties.slice(0, start), bindings.fill!) + properties.slice(start);
  });
  return xml;
}
export async function addThemeMetadata(zip: JSZip, deck: Deck) {
  if (!deck.theme) return;
  const t = deck.theme, c = t.colors;
  const colors = { dk1: c.heading, lt1: c.background, dk2: c.text, lt2: c.background, accent1: c.accent, accent2: c.softAccent,
    accent3: c.heading, accent4: c.text, accent5: c.accent, accent6: c.softAccent, hlink: c.accent, folHlink: c.text };
  for (const entry of zip.file(/^ppt\/theme\/theme\d+\.xml$/)) {
    let xml = await entry.async('string');
    xml = xml.replace(/<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/, `<a:clrScheme name="${escape(t.name)}">${Object.entries(colors).map(([name, value]) => `<a:${name}><a:srgbClr val="${value.slice(1)}"/></a:${name}>`).join('')}</a:clrScheme>`);
    for (const [kind, family] of [['majorFont', t.fonts.heading], ['minorFont', t.fonts.body]]) {
      xml = xml.replace(new RegExp(`<a:${kind}>[\\s\\S]*?</a:${kind}>`), group => group
        .replace(/<a:(latin|ea|cs)\b[^>]*\/>/g, (_, name: string) => `<a:${name} typeface="${escape(font(family))}"/>`)
        .replace(/<a:font script="Hans"[^>]*\/>/, `<a:font script="Hans" typeface="${escape(font(family))}"/>`));
    }
    zip.file(entry.name, xml);
  }
  for (const [index, slide] of deck.slides.entries()) {
    const name = `ppt/slides/slide${index + 1}.xml`, entry = zip.file(name);
    if (!entry) throw new Error(`Missing generated theme slide ${name}`);
    let xml = await entry.async('string');
    if (slide.themeBackground && slide.background.toUpperCase() === t.colors.background.toUpperCase()) xml = xml.replace(/<p:bg>[\s\S]*?<\/p:bg>/, bg => colorReference(bg, 'background'));
    xml = xml.replace(/<p:(sp|cxnSp|graphicFrame)\b[\s\S]*?<\/p:\1>/g, node => {
      const id = /<p:cNvPr\b[^>]*name="([^"]*)"/.exec(node)?.[1], element = slide.elements.find(e => e.id === id);
      return element ? objectTheme(node, element, t) : node;
    });
    zip.file(name, xml);
  }
}
