import { Resvg } from '@resvg/resvg-js';
import path from 'node:path';
import { imageSize } from 'image-size';
import { chartSvg, tableLayout, logoElements, footerElements, resolvedSlide, imageLayout, imageOptions, layoutText, type Deck, type Slide } from '@mappt/document';
import { getAsset } from './store.ts';

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function lines(text: string, width: number, size: number): string[] {
  const result: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '', used = 0;
    for (const character of paragraph) {
      const advance = size * (/\s/.test(character) ? 0.3 : character.charCodeAt(0) > 255 ? 1 : 0.56);
      if (line && used + advance > width) { result.push(line); line = ''; used = 0; }
      line += character; used += advance;
    }
    result.push(line);
  }
  return result;
}
export async function renderSlidePng(deck: Deck, slide: Slide, width = 960): Promise<Buffer> {
  slide = resolvedSlide(slide);
  const body: string[] = [`<rect width="1280" height="720" fill="${slide.background}"/>`];
  for (const element of [...slide.elements, ...footerElements(deck, slide).map(f => f.element), ...logoElements(deck, slide)]) {
    if (element.hidden) continue;
    const g = element.geometry, s = element.style;
    const transform = `translate(${g.x} ${g.y}) rotate(${g.rotation} ${g.width / 2} ${g.height / 2})`;
    let content = '';
    if (element.type === 'text' && element.paragraphs) {
      const text = layoutText(element).fragments.map(fragment => {
        const style = fragment.style;
        const family = style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily;
        return `<text x="${fragment.x}" y="${fragment.y}" fill="${style.color}" font-family="${escape(family)}, sans-serif" font-size="${style.fontSizePt * 96 / 72}" font-weight="${style.bold ? 700 : 400}" font-style="${style.italic ? 'italic' : 'normal'}" text-decoration="${style.underline ? 'underline' : 'none'}">${escape(fragment.text)}</text>`;
      }).join('');
      content = `<defs><clipPath id="clip-${element.id}"><rect width="${g.width}" height="${g.height}"/></clipPath></defs><g clip-path="url(#clip-${element.id})">${text}</g>`;
    } else if (element.type === 'text') {
      const fontSize = s.fontSizePt * 96 / 72;
      const anchor = s.align === 'center' ? 'middle' : s.align === 'right' ? 'end' : 'start';
      const x = s.align === 'center' ? g.width / 2 : s.align === 'right' ? g.width : 0;
      const wrapped = lines(element.text, g.width, fontSize);
      const height = wrapped.length * fontSize * (s.lineHeight ?? 1.2);
      const offset = s.valign === 'middle' ? Math.max(0, (g.height - height) / 2) : s.valign === 'bottom' ? Math.max(0, g.height - height) : 0;
      const text = wrapped.map((line, i) => `<tspan x="${x}" y="${offset + fontSize * (0.94 + i * (s.lineHeight ?? 1.2))}">${escape(line)}</tspan>`).join('');
      const family = s.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : s.fontFamily;
      content = `<defs><clipPath id="clip-${element.id}"><rect width="${g.width}" height="${g.height}"/></clipPath></defs><text clip-path="url(#clip-${element.id})" fill="${s.color}" font-family="${escape(family)}, sans-serif" font-size="${fontSize}" font-weight="${s.bold ? 700 : 400}" font-style="${s.italic ? 'italic' : 'normal'}" text-decoration="${s.underline ? 'underline' : 'none'}" text-anchor="${anchor}">${text}</text>`;
    } else if (element.type === 'chart') {
      content = chartSvg(element);
    } else if (element.type === 'table') {
      const o = element.table!.options, alpha = s.opacity;
      content = tableLayout(element).map((cell, i) => {
        const clip = `table-${element.id}-${i}`, p = o.padding;
        const text = cell.text.fragments.map(f => `<text x="${cell.x + p + f.x}" y="${cell.y + p + f.y}" fill="${f.style.color}" opacity="${alpha}" font-family="${escape(f.style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : f.style.fontFamily)}" font-size="${f.style.fontSizePt * 96 / 72}" font-weight="${f.style.bold ? 700 : 400}" font-style="${f.style.italic ? 'italic' : 'normal'}" text-decoration="${f.style.underline ? 'underline' : 'none'}">${escape(f.text)}</text>`).join('');
        return `<rect x="${cell.x}" y="${cell.y}" width="${cell.width}" height="${cell.height}" fill="${cell.style.fill}" fill-opacity="${alpha}" stroke="${o.borderColor}" stroke-opacity="${alpha}" stroke-width="${o.borderWidth}"/><defs><clipPath id="${clip}"><rect x="${cell.x + p}" y="${cell.y + p}" width="${Math.max(0, cell.width - p * 2)}" height="${Math.max(0, cell.height - p * 2)}"/></clipPath></defs><g clip-path="url(#${clip})">${text}</g>`;
      }).join('');
    } else if (element.type === 'image' && !element.assetId) {
      content = '';
    } else if (element.type === 'image') {
      const asset = await getAsset(element.assetId!);
      const size = imageSize(asset.data), { source: source, destination: d } = imageLayout(imageOptions(element), g, { width: size.width!, height: size.height! });
      content = `<svg x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" viewBox="${source.x} ${source.y} ${source.width} ${source.height}" preserveAspectRatio="none" overflow="hidden"><image href="data:${asset.mime};base64,${asset.data.toString('base64')}" width="${size.width}" height="${size.height}" preserveAspectRatio="none"/></svg>`;
    } else if (element.type === 'ellipse') {
      content = `<ellipse cx="${g.width / 2}" cy="${g.height / 2}" rx="${g.width / 2}" ry="${g.height / 2}" fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'triangle') {
      content = `<path d="M ${g.width / 2} 0 L ${g.width} ${g.height} L 0 ${g.height} Z" fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'line') {
      const a = Math.min(g.width / 3, Math.max(8, s.strokeWidth * 4));
      content = `<path d="M 0 2 H ${g.width}" fill="none" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>` + (element.connector?.endArrow && s.strokeWidth > 0 ? `<path d="M ${g.width} 2 L ${g.width - a} ${2 - a / 2} L ${g.width - a} ${2 + a / 2} Z" fill="${s.stroke}"/>` : '');
    } else {
      content = `<rect rx="${element.type === 'roundRect' ? Math.min(g.width, g.height) / 6 : 0}" width="${g.width}" height="${g.height}" fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>`;
    }
    body.push(`<g transform="${transform}" opacity="${element.type === 'table' ? 1 : s.opacity}">${content}</g>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">${body.join('')}</svg>`;
  const fontDirectory = path.resolve(import.meta.dirname, '../../web/public/fonts');
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: {
    loadSystemFonts: true, defaultFontFamily: 'Noto Sans SC',
    fontFiles: [path.join(fontDirectory, 'NotoSansSC-Regular.ttf'), path.join(fontDirectory, 'NotoSansSC-Bold.ttf')],
  } }).render().asPng());
}
