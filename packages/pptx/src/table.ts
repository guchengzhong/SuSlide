import type PptxGenJS from 'pptxgenjs';
import { tableGrid, tableCellStyle, tableCellPadding, tableCellBorders, type Element } from '@suslide/document';
const emu = (value: number) => Math.round(value * 9525);
export function addTable(slide: PptxGenJS.Slide, element: Element) {
  const table = element.table!, g = element.geometry, grid = tableGrid(element), o = table.options;
  const rows = table.rows.map((row, r) => row.cells.map(cell => {
    const s = tableCellStyle(element, r, cell), p = tableCellPadding(element, cell);
    const borders = tableCellBorders(element, cell).map(b => ({ type: 'solid' as const, pt: b.width * .75, color: b.color.slice(1) }));
    const margin: PptxGenJS.Margin = [p.top * .75, p.right * .75, p.bottom * .75, p.left * .75];
    const border: PptxGenJS.TableCellProps['border'] = [borders[0], borders[1], borders[2], borders[3]];
    return { text: cell.text, options: { fontFace: s.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : s.fontFamily, fontSize: s.fontSizePt, bold: s.bold, italic: s.italic, underline: s.underline ? { style: 'sng' as const } : undefined,
      color: s.color.slice(1), align: s.align, valign: s.valign ?? 'middle', fill: { color: s.fill.slice(1), transparency: (1 - (s.fillOpacity ?? 1)) * 100 }, margin, breakLine: false,
      lineSpacing: s.fontSizePt * (s.lineHeight ?? 1.2), paraSpaceAfter: 0,
      border } };
  }));
  slide.addTable(rows, { x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96, objectName: element.id, autoPage: false,
    colW: grid.columnWidths.map(v => v / 96), rowH: grid.rowHeights.map(v => v / 96), margin: o.padding * .75 });
}
export function tableMetadata(xml: string, element?: Element): string {
  if (!element?.table) return xml;
  const g = element.geometry, grid = tableGrid(element);
  const widths = grid.columnWidths.map(emu), heights = grid.rowHeights.map(emu);
  widths[widths.length - 1] += emu(g.width) - widths.reduce((s, v) => s + v, 0); heights[heights.length - 1] += emu(g.height) - heights.reduce((s, v) => s + v, 0);
  xml = xml.replace(/<p:xfrm\b[^>]*>[\s\S]*?<\/p:xfrm>/, `<p:xfrm><a:off x="${emu(g.x)}" y="${emu(g.y)}"/><a:ext cx="${emu(g.width)}" cy="${emu(g.height)}"/></p:xfrm>`)
    .replace(/<a:tblGrid>[\s\S]*?<\/a:tblGrid>/, `<a:tblGrid>${widths.map(v => `<a:gridCol w="${v}"/>`).join('')}</a:tblGrid>`);
  let rowIndex = 0;
  xml = xml.replace(/<a:tr\b[^>]*>/g, tag => tag.replace(/\bh="[^"]*"/, `h="${heights[rowIndex++]}"`));
  if (rowIndex !== element.table.rows.length) throw new Error(`Generated table row count differs for ${element.id}`);
  const cells = element.table.rows.flatMap(row => row.cells); let cellIndex = 0;
  xml = xml.replace(/<a:tcPr\b[^>]*>/g, tag => {
    const p = tableCellPadding(element, cells[cellIndex++]);
    return tag.replace(/\s(?:marL|marR|marT|marB)="[^"]*"/g, '').replace(/\/?>$/, ending => ` marL="${emu(p.left)}" marR="${emu(p.right)}" marT="${emu(p.top)}" marB="${emu(p.bottom)}"${ending}`);
  });
  if (cellIndex !== cells.length) throw new Error(`Generated table cell count differs for ${element.id}`);
  xml = xml.replace(/<a:bodyPr\b[^>]*>/g, tag => tag.replace(/\s(?:vertOverflow|horzOverflow)="[^"]*"/g, '').replace(/\/?>$/, ending => ` vertOverflow="clip" horzOverflow="clip"${ending}`));
  if (element.style.opacity !== 1) xml = xml.replace(/<a:srgbClr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:srgbClr>)/g, (_, attributes: string, children = '') => {
    const alpha = Number(/<a:alpha\b[^>]*val="(\d+)"/.exec(children)?.[1] ?? 100000);
    return `<a:srgbClr${attributes}>${children.replace(/<a:alpha\b[^>]*\/>/g, '')}<a:alpha val="${Math.round(element.style.opacity * alpha)}"/></a:srgbClr>`;
  });
  return xml;
}
