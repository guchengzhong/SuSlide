import { Resvg } from '@resvg/resvg-js';
import { measurePreviewText, previewFontFamily, previewFontFiles } from './fonts.ts';
import { imageSize } from 'image-size';
import { chartSvg, tableLayout, tableBorderLines, logoElements, footerElements, resolvedSlide, imageLayout, imageOptions, layoutText, type Deck, type Slide, type RunStyle } from '@mappt/document';
import { getAsset } from './store.ts';
import { pathData } from '@mappt/document';

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export async function renderSlidePng(deck: Deck, slide: Slide, width = 960): Promise<Buffer> {
  slide = resolvedSlide(slide);
  const body: string[] = [`<rect width="1280" height="720" fill="${slide.background}"/>`];
  for (const element of [...slide.elements, ...footerElements(deck, slide).map(f => f.element), ...logoElements(deck, slide)]) {
    if (element.hidden) continue;
    const g = element.geometry, s = element.style;
    const transform = `translate(${g.x} ${g.y}) rotate(${g.rotation} ${g.width / 2} ${g.height / 2})`;
    let content = '';
    if (element.type === 'text') {
      const text = layoutText(element, measurePreviewText).fragments.map(fragment => {
        const style = fragment.style;
        const family = previewFontFamily(style.fontFamily);
        return `<text x="${fragment.x}" y="${fragment.y}" fill="${style.color}" font-family="${escape(family)}, sans-serif" font-size="${style.fontSizePt * 96 / 72}" font-weight="${style.bold ? 700 : 400}" font-style="${style.italic ? 'italic' : 'normal'}" text-decoration="${style.underline ? 'underline' : 'none'}">${escape(fragment.text)}</text>`;
      }).join('');
      content = `<defs><clipPath id="clip-${element.id}"><rect width="${g.width}" height="${g.height}"/></clipPath></defs><g ${s.textOverflow==='visible'?'':`clip-path="url(#clip-${element.id})"`}>${text}</g>`;
    } else if (element.type === 'chart') {
      const font = (style: RunStyle | undefined) => style ? { ...style, ...(style.fontFamily ? { fontFamily: previewFontFamily(style.fontFamily) } : {}) } : undefined;
      content = chartSvg({...element,style:{...element.style,fontFamily:previewFontFamily(element.style.fontFamily)},chart:{...element.chart!,options:{...element.chart!.options,categoryTitleStyle:font(element.chart!.options.categoryTitleStyle),valueTitleStyle:font(element.chart!.options.valueTitleStyle)}}});
    } else if (element.type === 'table') {
      const alpha = s.opacity, cells = tableLayout(element, measurePreviewText);
      const fills = cells.map(cell => `<rect x="${cell.x}" y="${cell.y}" width="${cell.width}" height="${cell.height}" fill="${cell.style.fill}" fill-opacity="${alpha * (cell.style.fillOpacity ?? 1)}"/>`).join('');
      const borders = tableBorderLines(cells).map(b => `<line x1="${b.points[0]}" y1="${b.points[1]}" x2="${b.points[2]}" y2="${b.points[3]}" stroke="${b.color}" stroke-opacity="${alpha}" stroke-width="${b.width}"/>`).join('');
      content = fills + borders + cells.map((cell, i) => {
        const clip = `table-${element.id}-${i}`, p = cell.padding;
        const text = cell.text.fragments.map(f => `<text x="${cell.x + p.left + f.x}" y="${cell.y + p.top + f.y}" fill="${f.style.color}" opacity="${alpha}" font-family="${escape(previewFontFamily(f.style.fontFamily))}" font-size="${f.style.fontSizePt * 96 / 72}" font-weight="${f.style.bold ? 700 : 400}" font-style="${f.style.italic ? 'italic' : 'normal'}" text-decoration="${f.style.underline ? 'underline' : 'none'}">${escape(f.text)}</text>`).join('');
        return `<defs><clipPath id="${clip}"><rect x="${cell.x + p.left}" y="${cell.y + p.top}" width="${Math.max(0, cell.width - p.left - p.right)}" height="${Math.max(0, cell.height - p.top - p.bottom)}"/></clipPath></defs><g clip-path="url(#${clip})">${text}</g>`;
      }).join('');
    } else if (element.type === 'image' && !element.assetId) {
      content = '';
    } else if (element.type === 'image') {
      const asset = await getAsset(element.assetId!);
      const size = imageSize(asset.data), { source: source, destination: d } = imageLayout(imageOptions(element), g, { width: size.width!, height: size.height! });
      content = `<svg x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" viewBox="${source.x} ${source.y} ${source.width} ${source.height}" preserveAspectRatio="none" overflow="hidden"><image href="data:${asset.mime};base64,${asset.data.toString('base64')}" width="${size.width}" height="${size.height}" preserveAspectRatio="none"/></svg>`;
    } else if (element.type === 'path') {
      content = element.path!.map(path=>`<path d="${pathData(path.commands,g.width,g.height)}" fill="${path.fill?s.fill:'none'}" fill-opacity="${s.fillOpacity??1}" stroke="${path.stroke?s.stroke:'none'}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`).join('');
    } else if (element.type === 'ellipse') {
      content = `<ellipse cx="${g.width / 2}" cy="${g.height / 2}" rx="${g.width / 2}" ry="${g.height / 2}" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'triangle') {
      content = `<path d="M ${g.width / 2} 0 L ${g.width} ${g.height} L 0 ${g.height} Z" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'line') {
      const a = Math.min(g.width / 3, Math.max(8, s.strokeWidth * 4));
      const arrow = (tip: number, back: number, open: boolean) => `<path d="M ${back} ${2 - a / 2} L ${tip} 2 L ${back} ${2 + a / 2}${open ? '' : ' Z'}" fill="${open ? 'none' : s.stroke}"${open ? ` stroke="${s.stroke}" stroke-width="${s.strokeWidth}"` : ''}/>`;
      content = `<path d="M 0 2 H ${g.width}" fill="none" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>` + (element.connector?.endArrow && s.strokeWidth > 0 ? arrow(g.width, g.width - a, element.connector.endArrowStyle === 'open') : '') + (element.connector?.startArrow && s.strokeWidth > 0 ? arrow(0, a, element.connector.startArrowStyle === 'open') : '');
    } else {
      content = `<rect rx="${element.type === 'roundRect' ? Math.min(g.width, g.height) / 6 : 0}" width="${g.width}" height="${g.height}" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    }
    if(element.type==='line')content=`<g opacity="${s.strokeOpacity??1}">${content}</g>`;
    if(s.shadow){const sh=s.shadow,angle=sh.rotateWithShape?0:-g.rotation*Math.PI/180,dx=sh.x*Math.cos(angle)-sh.y*Math.sin(angle),dy=sh.x*Math.sin(angle)+sh.y*Math.cos(angle),pad=sh.blur*3+Math.abs(dx)+Math.abs(dy)+4;
      content=`<defs><filter id="shadow-${element.id}" filterUnits="userSpaceOnUse" x="${-pad}" y="${-pad}" width="${g.width+pad*2}" height="${g.height+pad*2}"><feDropShadow dx="${dx}" dy="${dy}" stdDeviation="${sh.blur/2}" flood-color="${sh.color}" flood-opacity="${sh.opacity}"/></filter></defs><g filter="url(#shadow-${element.id})">${content}</g>`;
    }
    body.push(`<g transform="${transform}" opacity="${element.type === 'table' ? 1 : s.opacity}">${content}</g>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="1280" height="720">${body.join('')}</svg>`;
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: {
    loadSystemFonts: true, defaultFontFamily: 'Noto Sans SC',
    fontFiles: previewFontFiles,
  } }).render().asPng());
}
