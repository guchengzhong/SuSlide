import { defaultStyle, defaultTableOptions, makeElement, resolvedTable, tableSchema, tableGrid, type ElementInput, type Geometry, type RunStyle, type TableCellStyle } from '@suslide/document';
import { xmlElements, xmlChildren as children, xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

export class OfficeTableError extends Error { name = 'OfficeTableError'; }
const unsupported = (message: string): never => { throw new OfficeTableError(message); };
const number = (node: globalThis.Element | undefined, name: string, fallback = 0) => Number(node?.getAttribute(name) ?? fallback);
const yes = (value: string | null | undefined) => value === '1' || value === 'true';
type Format = { color: (node: globalThis.Element | undefined, fallback: string) => string; font: (node: globalThis.Element | undefined, text?: string) => RunStyle; pageScale: number; scaleX: number; scaleY: number; tableStyles?: Document; textStyle?: globalThis.Element };
const inheritedAttribute = (nodes: (globalThis.Element | undefined)[], name: string, fallback: string) => nodes.findLast(n => n?.hasAttribute(name))?.getAttribute(name) ?? fallback;
const inheritedChild = (nodes: (globalThis.Element | undefined)[], name: string) => child(nodes.findLast(n => child(n, name)), name);
function checkTextStyle(nodes: (globalThis.Element | undefined)[], pageScale: number) {
  if (['baseline', 'spc'].some(key => Number(inheritedAttribute(nodes, key, '0')) !== 0) || inheritedAttribute(nodes, 'strike', 'noStrike') !== 'noStrike' || inheritedAttribute(nodes, 'cap', 'none') !== 'none' || !['none', 'sng'].includes(inheritedAttribute(nodes, 'u', 'none'))) unsupported('表格包含暂不支持的文字效果');
  const size = Number(inheritedAttribute(nodes, 'sz', '1800')) / 100 * pageScale;
  if (!Number.isFinite(size) || size < 6 || size > 144) unsupported('表格字号超出编辑范围');
  for (const name of ['effectLst', 'effectDag', 'highlight', 'uFill', 'uLn', 'ln']) {
    const effect = inheritedChild(nodes, name);
    if (effect && (name !== 'effectLst' || xmlElements(effect).length)) unsupported('表格包含暂不支持的文字效果');
  }
  const fillOwner = nodes.findLast(n => xmlElements(n).some(e => ['solidFill', 'gradFill', 'blipFill', 'pattFill', 'noFill', 'grpFill'].includes(e.localName)));
  if (fillOwner) {
    const fill = child(fillOwner, 'solidFill');
    if (!fill || number(child(xmlElements(fill)[0], 'alpha'), 'val', 100000) !== 100000) unsupported('表格包含特殊或透明文字填充');
  }
}
function checkParagraph(nodes: (globalThis.Element | undefined)[]) {
  const list = nodes.findLast(n => xmlElements(n).some(e => ['buNone', 'buChar', 'buAutoNum', 'buBlip'].includes(e.localName)));
  if (list && !child(list, 'buNone') || ['marL', 'marR', 'indent'].some(key => Number(inheritedAttribute(nodes, key, '0')) !== 0) || xmlElements(inheritedChild(nodes, 'tabLst')).length || yes(inheritedAttribute(nodes, 'rtl', '0'))) unsupported('表格包含列表或特殊段落缩进');
  if (['spcBef', 'spcAft'].some(key => xmlElements(inheritedChild(nodes, key)).some(s => number(s, 'val') !== 0))) unsupported('表格包含额外段前或段后间距');
}

const noStyleNoGridId = '{2D5ABB26-0587-4C30-8999-92F81FD0307C}';
const noStyleTableGridId = '{5940675A-B579-460E-94D1-54222C63F5DA}';
const mediumStyle2Accent1Id = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

function createNoStyleTableGrid(doc: Document): globalThis.Element {
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const tblStyle = doc.createElementNS(drawingNs, 'a:tblStyle');
  tblStyle.setAttribute('styleId', noStyleTableGridId);
  const wholeTbl = doc.createElementNS(drawingNs, 'a:wholeTbl');
  const tcStyle = doc.createElementNS(drawingNs, 'a:tcStyle');
  const tcBdr = doc.createElementNS(drawingNs, 'a:tcBdr');
  for (const side of ['left', 'right', 'top', 'bottom', 'insideH', 'insideV']) {
    const edge = doc.createElementNS(drawingNs, `a:${side}`);
    const ln = doc.createElementNS(drawingNs, 'a:ln');
    ln.setAttribute('w', '12700');
    const solid = doc.createElementNS(drawingNs, 'a:solidFill');
    const clr = doc.createElementNS(drawingNs, 'a:schemeClr');
    clr.setAttribute('val', 'tx1');
    solid.appendChild(clr);
    ln.appendChild(solid);
    edge.appendChild(ln);
    tcBdr.appendChild(edge);
  }
  const fill = doc.createElementNS(drawingNs, 'a:fill');
  fill.appendChild(doc.createElementNS(drawingNs, 'a:noFill'));
  tcStyle.appendChild(tcBdr);
  tcStyle.appendChild(fill);
  wholeTbl.appendChild(tcStyle);
  tblStyle.appendChild(wholeTbl);
  return tblStyle;
}

function createMediumStyle2Borders(doc: Document): globalThis.Element {
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const tblStyle = doc.createElementNS(drawingNs, 'a:tblStyle');
  tblStyle.setAttribute('styleId', mediumStyle2Accent1Id);
  const makeEdge = (side: string, widthEmu: string) => {
    const edge = doc.createElementNS(drawingNs, `a:${side}`);
    const ln = doc.createElementNS(drawingNs, 'a:ln');
    ln.setAttribute('w', widthEmu);
    const solid = doc.createElementNS(drawingNs, 'a:solidFill');
    const clr = doc.createElementNS(drawingNs, 'a:schemeClr');
    clr.setAttribute('val', 'lt1');
    solid.appendChild(clr);
    ln.appendChild(solid);
    edge.appendChild(ln);
    return edge;
  };
  const wholeTbl = doc.createElementNS(drawingNs, 'a:wholeTbl');
  const wholeTcStyle = doc.createElementNS(drawingNs, 'a:tcStyle');
  const wholeBdr = doc.createElementNS(drawingNs, 'a:tcBdr');
  for (const side of ['left', 'right', 'top', 'bottom', 'insideH', 'insideV']) wholeBdr.appendChild(makeEdge(side, '12700'));
  wholeTcStyle.appendChild(wholeBdr);
  wholeTbl.appendChild(wholeTcStyle);
  tblStyle.appendChild(wholeTbl);

  const firstRow = doc.createElementNS(drawingNs, 'a:firstRow');
  const firstTcStyle = doc.createElementNS(drawingNs, 'a:tcStyle');
  const firstBdr = doc.createElementNS(drawingNs, 'a:tcBdr');
  firstBdr.appendChild(makeEdge('bottom', '38100'));
  firstTcStyle.appendChild(firstBdr);
  firstRow.appendChild(firstTcStyle);
  tblStyle.appendChild(firstRow);
  return tblStyle;
}

function isExplicitlyOverriddenTable(
  props: globalThis.Element | undefined,
  rows: globalThis.Element[],
  columnCount: number,
  normalizedStyleId: string | undefined,
  textStyle: globalThis.Element | undefined,
): boolean {
  const fillTags = new Set(['solidFill', 'noFill', 'gradFill', 'blipFill', 'pattFill', 'fillRef']);
  const hasKnownFallbackBorders = normalizedStyleId === mediumStyle2Accent1Id;
  for (const [rowIndex, row] of rows.entries()) {
    const cells = children(row, 'tc');
    for (const [columnIndex, cell] of cells.entries()) {
      const cp = child(cell, 'tcPr');
      if (!cp || !xmlElements(cp).some(e => fillTags.has(e.localName))) return false;
      if (!hasKnownFallbackBorders && !(['lnT', 'lnR', 'lnB', 'lnL'] as const).every(side => Boolean(child(cp, side)))) return false;

      const regionStyledText = (yes(props?.getAttribute('firstRow')) && rowIndex === 0)
        || (yes(props?.getAttribute('lastRow')) && rowIndex === rows.length - 1)
        || (yes(props?.getAttribute('firstCol')) && columnIndex === 0)
        || (yes(props?.getAttribute('lastCol')) && columnIndex === columnCount - 1);
      const body = child(cell, 'txBody'), listStyle = child(body, 'lstStyle');
      for (const p of children(body, 'p')) {
        const pp = child(p, 'pPr'), lvl = `lvl${number(pp, 'lvl') + 1}pPr`;
        const inheritedRuns = [
          child(child(textStyle, 'defPPr'), 'defRPr'),
          child(child(textStyle, lvl), 'defRPr'),
          child(child(listStyle, 'defPPr'), 'defRPr'),
          child(child(listStyle, lvl), 'defRPr'),
          child(pp, 'defRPr'),
        ];
        for (const r of xmlElements(p)) {
          if (r.localName !== 'r' && r.localName !== 'fld') continue;
          const val = child(r, 't')?.textContent ?? '';
          if (!val.trim()) continue;
          const chain = [...inheritedRuns, child(r, 'rPr')];
          if (!chain.some(n => Boolean(child(n, 'solidFill')))) return false;
          if (regionStyledText && !chain.some(n => Boolean(n?.hasAttribute('b')))) return false;
        }
      }
    }
  }
  return true;
}

/** Read native cells; unsupported structures remain intact through the source-package fallback. */
export function officeTable(node: globalThis.Element, id: string, name: string, geometry: Geometry, freshId: () => string, format: Format): ElementInput {
  const tbl = descendant(node, 'tbl')!, props = child(tbl, 'tblPr'), rows = children(tbl, 'tr'), columns = children(child(tbl, 'tblGrid'), 'gridCol');
  if (!rows.length || rows.length > 50 || !columns.length || columns.length > 20) unsupported('表格超出 50 行、20 列的编辑范围');
  if (Math.abs(geometry.rotation) > .001 || yes(props?.getAttribute('rtl'))) unsupported('旋转或从右向左排列的表格暂不支持编辑');
  const styled = Boolean(child(props, 'tableStyleId')?.textContent?.trim() || child(props, 'tableStyle'));
  const styleId = child(props, 'tableStyleId')?.textContent?.trim();
  const normalizedStyleId = styleId?.toUpperCase();
  let style: globalThis.Element | undefined = child(props, 'tableStyle') ?? Array.from(format.tableStyles?.getElementsByTagNameNS('*', 'tblStyle') ?? []).find(s => s.getAttribute('styleId')?.toUpperCase() === normalizedStyleId);
  if (styled && !style) {
    if (normalizedStyleId === noStyleNoGridId) {
      style = undefined;
    } else if (normalizedStyleId === noStyleTableGridId) {
      style = createNoStyleTableGrid(tbl.ownerDocument);
    } else if (isExplicitlyOverriddenTable(props, rows, columns.length, normalizedStyleId, format.textStyle)) {
      if (normalizedStyleId === mediumStyle2Accent1Id) style = createMediumStyle2Borders(tbl.ownerDocument);
    } else {
      unsupported('此表格的主题样式定义缺失，暂不能完整解析');
    }
  }
  const widths = columns.map(c => number(c, 'w')), rawHeights = rows.map(r => number(r, 'h'));
  if (widths.some(v => !Number.isFinite(v) || v <= 0) || rawHeights.some(v => !Number.isFinite(v) || v < 0)) unsupported('表格行高或列宽无效');
  // WPS writes h=0 for content-sized rows. A small temporary minimum lets the
  // regular cell layout resolve their actual height without dividing by zero.
  const heights = rawHeights.map(v => v || 4 * 9525 / format.scaleY);
  const totalWidth = widths.reduce((a, b) => a + b, 0), totalHeight = heights.reduce((a, b) => a + b, 0);
  // WPS lays native tables out from their row/column grid, even when the frame
  // extent is stale. Normalizing the grid to that extent would compress content.
  geometry = { ...geometry, width: totalWidth / 9525 * format.scaleX, height: totalHeight / 9525 * format.scaleY };
  const { color, font, pageScale } = format;
  const table = {
    columns: widths.map(width => ({ id: freshId(), width: width / totalWidth * geometry.width })),
    rows: rows.map((row, rowIndex) => {
      const cells = children(row, 'tc');
      if (cells.length !== columns.length) unsupported('表格包含暂不支持的合并单元格');
      return { id: freshId(), height: heights[rowIndex] / totalHeight * geometry.height, cells: cells.map((cell, columnIndex) => {
        if (number(cell, 'gridSpan', 1) !== 1 || number(cell, 'rowSpan', 1) !== 1 || yes(cell.getAttribute('hMerge')) || yes(cell.getAttribute('vMerge'))) unsupported('表格包含暂不支持的合并单元格');
        const cp = child(cell, 'tcPr'), body = child(cell, 'txBody'), bp = child(body, 'bodyPr');
        const firstRow = yes(props?.getAttribute('firstRow')) && rowIndex === 0, lastRow = yes(props?.getAttribute('lastRow')) && rowIndex === rows.length - 1;
        const firstCol = yes(props?.getAttribute('firstCol')) && columnIndex === 0, lastCol = yes(props?.getAttribute('lastCol')) && columnIndex === columns.length - 1;
        const regions = [child(style, 'wholeTbl'),
          !firstRow && !lastRow && yes(props?.getAttribute('bandRow')) ? child(style, `band${(rowIndex - Number(yes(props?.getAttribute('firstRow')))) % 2 + 1}H`) : undefined,
          !firstCol && !lastCol && yes(props?.getAttribute('bandCol')) ? child(style, `band${(columnIndex - Number(yes(props?.getAttribute('firstCol')))) % 2 + 1}V`) : undefined,
          firstCol ? child(style, 'firstCol') : undefined, lastCol ? child(style, 'lastCol') : undefined,
          firstRow ? child(style, 'firstRow') : undefined, lastRow ? child(style, 'lastRow') : undefined,
          firstRow && firstCol ? child(style, 'nwCell') : undefined, firstRow && lastCol ? child(style, 'neCell') : undefined,
          lastRow && firstCol ? child(style, 'swCell') : undefined, lastRow && lastCol ? child(style, 'seCell') : undefined].filter((r): r is globalThis.Element => Boolean(r));
        const fills = [...regions.map(r => child(child(r, 'tcStyle'), 'fill')), cp].filter((p): p is globalThis.Element => Boolean(p));
        const fillOwner = fills.findLast(p => xmlElements(p).some(e => ['solidFill', 'noFill', 'gradFill', 'blipFill', 'pattFill', 'fillRef'].includes(e.localName)));
        if ([cp, bp].some(p => p?.hasAttribute('vert') && p.getAttribute('vert') !== 'horz') || number(bp, 'rot') !== 0) unsupported('表格包含竖排或旋转文字');
        if (['gradFill', 'blipFill', 'pattFill', 'fillRef'].some(key => child(fillOwner, key)) || child(cp, 'cell3D')) unsupported('表格包含复杂填充或三维效果');
        const fill = child(fillOwner, 'solidFill'), noFill = child(fillOwner, 'noFill');
        // Unknown built-in styles must not silently turn into a plain white table.
        const opacity = noFill || !fill ? 0 : number(child(xmlElements(fill)[0], 'alpha'), 'val', 100000) / 100000;
        const padding = { left: number(cp, 'marL', 91440) / 9525 * pageScale, right: number(cp, 'marR', 91440) / 9525 * pageScale,
          top: number(cp, 'marT', 45720) / 9525 * pageScale, bottom: number(cp, 'marB', 45720) / 9525 * pageScale };
        const borders: NonNullable<TableCellStyle['borders']> = {};
        for (const [side, tag] of [['top', 'lnT'], ['right', 'lnR'], ['bottom', 'lnB'], ['left', 'lnL']] as const) {
          const inner = (side === 'top' && rowIndex > 0 || side === 'bottom' && rowIndex < rows.length - 1) ? 'insideH' : (side === 'left' && columnIndex > 0 || side === 'right' && columnIndex < columns.length - 1) ? 'insideV' : undefined;
          const border = regions.map(r => { const b = child(child(r, 'tcStyle'), 'tcBdr'); return (inner ? child(b, inner) : undefined) ?? child(b, side); }).findLast(Boolean);
          if (child(border, 'lnRef')) unsupported('表格使用暂不支持的主题线条引用');
          const line = child(cp, tag) ?? child(border, 'ln'), solid = child(line, 'solidFill');
          const hasLinePaint = Boolean(solid || child(line, 'gradFill') || child(line, 'pattFill'));
          const transparent = child(line, 'noFill') || (line && !hasLinePaint) || solid && number(child(xmlElements(solid)[0], 'alpha'), 'val', 100000) === 0;
          const width = !line || transparent ? 0 : number(line, 'w', 9525) / 9525 * pageScale;
          if (width && (['gradFill', 'pattFill', 'custDash'].some(key => child(line, key)) || (child(line, 'prstDash')?.getAttribute('val') ?? 'solid') !== 'solid' || (line?.getAttribute('cmpd') ?? 'sng') !== 'sng' || number(child(xmlElements(solid)[0], 'alpha'), 'val', 100000) !== 100000)) unsupported('表格包含特殊或半透明边框');
          borders[side] = { color: color(solid, '#000000'), width };
        }
        if (['lnTlToBr', 'lnBlToTr'].some(tag => child(cp, tag) && !child(child(cp, tag), 'noFill'))) unsupported('表格包含斜线边框');
        const cellStyle: TableCellStyle = { fill: color(fill, '#FFFFFF'), fillOpacity: opacity, padding, borders,
          valign: ({ t: 'top', ctr: 'middle', b: 'bottom' } as const)[(cp?.getAttribute('anchor') ?? bp?.getAttribute('anchor') ?? 't') as 't'] };
        if (!cellStyle.valign) unsupported('表格包含分散垂直对齐');
        const texts: string[] = [], formats: (RunStyle & { align: 'left' | 'center' | 'right'; lineHeight: number })[] = [];
        const listStyle = child(body, 'lstStyle');
        const cellScriptSample = Array.from(body?.getElementsByTagNameNS('*', 't') ?? []).map(t => t.textContent ?? '').join('');
        for (const p of children(body, 'p')) {
          const pp = child(p, 'pPr'), level = child(listStyle, `lvl${number(pp, 'lvl') + 1}pPr`), globalLevel = child(format.textStyle, `lvl${number(pp, 'lvl') + 1}pPr`);
          const paragraphSources = [child(format.textStyle, 'defPPr'), globalLevel, child(listStyle, 'defPPr'), level, pp];
          checkParagraph(paragraphSources);
          const runSources = [child(child(format.textStyle, 'defPPr'), 'defRPr'), child(globalLevel, 'defRPr'), ...regions.map(r => child(r, 'tcTxStyle')), child(child(listStyle, 'defPPr'), 'defRPr'), child(level, 'defRPr'), child(pp, 'defRPr')];
          const align = ({ l: 'left', ctr: 'center', r: 'right' } as const)[inheritedAttribute(paragraphSources, 'algn', 'l') as 'l'];
          if (!align) unsupported('表格包含分散或两端对齐文字');
          let text = ''; const runs: { text: string; style: RunStyle }[] = [];
          const hasNonEmptyRun = xmlElements(p).some(r => (r.localName === 'r' || r.localName === 'fld') && (child(r, 't')?.textContent ?? '').length > 0);
          const base = (value: string): RunStyle => {
            const sample = cellScriptSample || value;
            let result: RunStyle = { fontFamily: 'Arial', fontSizePt: 18 * pageScale, color: '#000000', bold: false, italic: false, underline: false,
              ...font(child(child(format.textStyle, 'defPPr'), 'defRPr'), sample), ...font(child(globalLevel, 'defRPr'), sample) };
            for (const region of regions) { const tx = child(region, 'tcTxStyle'); if (!tx) continue;
              result = { ...result, ...font(tx, sample), color: color(tx, result.color!),
                ...(['on', 'off'].includes(tx.getAttribute('b') ?? '') ? { bold: tx.getAttribute('b') === 'on' } : {}),
                ...(['on', 'off'].includes(tx.getAttribute('i') ?? '') ? { italic: tx.getAttribute('i') === 'on' } : {}) };
            }
            return { ...result, ...font(child(child(listStyle, 'defPPr'), 'defRPr'), sample), ...font(child(level, 'defRPr'), sample), ...font(child(pp, 'defRPr'), sample) };
          };
          for (const r of xmlElements(p)) {
            if (r.localName === 'br') text += '\n';
            else if (r.localName === 'r' || r.localName === 'fld') {
              const value = child(r, 't')?.textContent ?? '', rp = child(r, 'rPr');
              checkTextStyle([...runSources, rp], pageScale);
              if (!value && hasNonEmptyRun) continue;
              const sample = cellScriptSample || value;
              runs.push({ text: value, style: { ...base(value), ...font(rp, sample) } }); text += value;
            }
          }
          if (!runs.length) { checkTextStyle([...runSources, child(p, 'endParaRPr')], pageScale); runs.push({ text: '', style: { ...base(''), ...font(child(p, 'endParaRPr'), cellScriptSample) } }); }
          const spacing = inheritedChild(paragraphSources, 'lnSpc');
          for (const run of runs) {
            const lineHeight = child(spacing, 'spcPts') ? number(child(spacing, 'spcPts'), 'val') / 100 * pageScale / run.style.fontSizePt! : 1.2 * number(child(spacing, 'spcPct'), 'val', 100000) / 100000;
            formats.push({ ...run.style, align, lineHeight });
          }
          texts.push(text.replace(/\r\n?|\v/g, '\n'));
        }
        const first = formats[0] ?? { fontFamily: 'Arial', fontSizePt: 18 * pageScale, color: '#000000', bold: false, italic: false, underline: false, align: 'left' as const, lineHeight: 1.2 };
        if (formats.some(f => Object.keys(first).some(key => f[key as keyof typeof f] !== first[key as keyof typeof first]))) unsupported('单元格内混合字体或段落格式暂不支持编辑');
        return { id: freshId(), text: texts.join('\n'), style: { ...cellStyle, ...first } };
      }) };
    }),
    options: { ...structuredClone(defaultTableOptions), headerRows: 0 as const, bandedRows: false, borderWidth: 0, padding: 0, theme: null },
  };
  const parsed = tableSchema.safeParse(table);
  if (!parsed.success) unsupported('表格的文字、边距或边框超出编辑范围');
  const element = makeElement({ id, name, type: 'table', geometry, table: parsed.data, style: { ...defaultStyle, fill: '#FFFFFF', color: '#000000', fontFamily: 'Arial', fontSizePt: 18 * pageScale } });
  const grid = tableGrid(element);
  if ([...grid.columnWidths, ...grid.rowHeights].some(v => v < 8) || grid.rowHeights.reduce((a, b) => a + b, 0) > 1440) unsupported('表格尺寸或内容高度超出编辑范围');
  return resolvedTable(element);
}
