import type PptxGenJS from 'pptxgenjs';
import { tableGrid, tableCellStyle, type Element } from '@mappt/document';
const emu = (value: number) => Math.round(value * 9525);
export function addTable(slide: PptxGenJS.Slide, element: Element) {
  const table = element.table!, g = element.geometry, grid = tableGrid(element), o = table.options;
  const rows = table.rows.map((row, r) => row.cells.map(cell => {
    const s = tableCellStyle(element, r, cell);
    return { text: cell.text, options: { fontFace: s.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : s.fontFamily, fontSize: s.fontSizePt, bold: s.bold, italic: s.italic, underline: s.underline ? { style: 'sng' as const } : undefined,
      color: s.color.slice(1), align: s.align, valign: s.valign ?? 'middle', fill: { color: s.fill.slice(1) }, margin: o.padding * .75, breakLine: false,
      lineSpacingMultiple: s.lineHeight ?? 1.2, paraSpaceAfter: 0,
      border: { type: 'solid' as const, pt: o.borderWidth * .75, color: o.borderColor.slice(1) } } };
  }));
  slide.addTable(rows, { x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96, objectName: element.id, autoPage: false,
    colW: grid.columnWidths.map(v => v / 96), rowH: grid.rowHeights.map(v => v / 96), margin: o.padding * .75 });
}
export function tableMetadata(xml: string, element?: Element): string {
  if (!element?.table) return xml;
  const g = element.geometry, grid = tableGrid(element), padding = emu(element.table.options.padding);
  const widths = grid.columnWidths.map(emu), heights = grid.rowHeights.map(emu);
  widths[widths.length - 1] += emu(g.width) - widths.reduce((s, v) => s + v, 0); heights[heights.length - 1] += emu(g.height) - heights.reduce((s, v) => s + v, 0);
  xml = xml.replace(/<p:xfrm\b[^>]*>[\s\S]*?<\/p:xfrm>/, `<p:xfrm><a:off x="${emu(g.x)}" y="${emu(g.y)}"/><a:ext cx="${emu(g.width)}" cy="${emu(g.height)}"/></p:xfrm>`)
    .replace(/<a:tblGrid>[\s\S]*?<\/a:tblGrid>/, `<a:tblGrid>${widths.map(v => `<a:gridCol w="${v}"/>`).join('')}</a:tblGrid>`);
  let rowIndex = 0;
  xml = xml.replace(/<a:tr\b[^>]*>/g, tag => tag.replace(/\bh="[^"]*"/, `h="${heights[rowIndex++]}"`));
  if (rowIndex !== element.table.rows.length) throw new Error(`Generated table row count differs for ${element.id}`);
  xml = xml.replace(/<a:tcPr\b[^>]*>/g, tag => tag.replace(/\s(?:marL|marR|marT|marB)="[^"]*"/g, '').replace(/\/?>$/, ending => ` marL="${padding}" marR="${padding}" marT="${padding}" marB="${padding}"${ending}`));
  xml = xml.replace(/<a:bodyPr\b[^>]*>/g, tag => tag.replace(/\s(?:vertOverflow|horzOverflow)="[^"]*"/g, '').replace(/\/?>$/, ending => ` vertOverflow="clip" horzOverflow="clip"${ending}`));
  if (element.style.opacity !== 1) xml = xml.replace(/<a:srgbClr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:srgbClr>)/g, (_, attributes: string, children = '') => `<a:srgbClr${attributes}>${children.replace(/<a:alpha\b[^>]*\/>/g, '')}<a:alpha val="${Math.round(element.style.opacity * 100000)}"/></a:srgbClr>`);
  return xml;
}
