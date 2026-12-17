import { z } from 'zod';
import { measureFontText } from './fontMetrics.ts';
import { defaultStyle, layoutText, makeElement, type Deck, type ElementInput, type Geometry, type Operation, type Style } from './index.ts';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const inset = z.number().finite().min(0).max(32);
const tableBorderSchema = z.object({ color, width: z.number().finite().min(0).max(8) });
type TableBorder = z.infer<typeof tableBorderSchema>;
export const tableCellStyleSchema = z.object({
  fill: color.optional(), fillOpacity: z.number().finite().min(0).max(1).optional(), color: color.optional(), fontFamily: z.string().min(1).max(100).optional(), fontSizePt: z.number().finite().min(6).max(144).optional(),
  bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(), align: z.enum(['left', 'center', 'right']).optional(), valign: z.enum(['top', 'middle', 'bottom']).optional(),
  lineHeight: z.number().finite().min(.8).max(3).optional(),
  padding: z.object({ top: inset, right: inset, bottom: inset, left: inset }).optional(),
  borders: z.object({ top: tableBorderSchema.optional(), right: tableBorderSchema.optional(), bottom: tableBorderSchema.optional(), left: tableBorderSchema.optional() }).optional(),
});
export type TableCellStyle = z.infer<typeof tableCellStyleSchema>;
export const tableCellSchema = z.object({ id, text: z.string().max(2000), style: tableCellStyleSchema.optional(), version: z.number().int().positive().optional(),
  fieldVersions: z.object({ text: z.number().int().positive(), style: z.number().int().positive() }).optional() });
export type TableCell = z.infer<typeof tableCellSchema>;
export const tableCellUpdateSchema = z.object({ cellId: id, text: z.string().max(2000).optional(), style: tableCellStyleSchema.optional() }).refine(p => p.text !== undefined || p.style !== undefined, '缺少单元格修改');
export const tableColumnSchema = z.object({ id, width: z.number().finite().min(.001).max(2560) });
export const tableRowSchema = z.object({ id, height: z.number().finite().min(.001).max(1440), cells: z.array(tableCellSchema).min(1).max(20) });
export const tableOptionsSchema = z.object({
  headerRows: z.union([z.literal(0), z.literal(1)]), bandedRows: z.boolean(), headerFill: color, headerColor: color, bandFill: color, borderColor: color,
  borderWidth: z.number().finite().min(0).max(8), padding: z.number().finite().min(0).max(32),
  theme: z.object({ headerFill: z.literal('accent').optional(), headerColor: z.literal('background').optional(), bandFill: z.literal('softAccent').optional(), borderColor: z.literal('accent').optional() }).nullable().optional(),
});
export type TableOptions = z.infer<typeof tableOptionsSchema>;
export const tableSchema = z.object({ columns: z.array(tableColumnSchema).min(1).max(20), rows: z.array(tableRowSchema).min(1).max(50), options: tableOptionsSchema })
  .refine(t => t.rows.every(r => r.cells.length === t.columns.length), '每行单元格数量必须与列数相同')
  .refine(t => { const ids = [...t.columns.map(c => c.id), ...t.rows.flatMap(r => [r.id, ...r.cells.map(c => c.id)])]; return new Set(ids).size === ids.length; }, '表格行、列、单元格 ID 不能重复')
  .refine(t => t.rows.reduce((sum, r) => sum + r.cells.reduce((n, c) => n + c.text.length, 0), 0) <= 100000, '表格文字合计不能超过 10 万字');
export type Table = z.infer<typeof tableSchema>;
/** Bulk cell operations repeatedly read global IDs from the same, immutable snapshot. */
export function cellsForBatch(deck: Deck, ops: Operation[]): ReadonlyMap<string, TableCell> | undefined {
  if (!ops.some(op => op.type === 'setTableCells' || (op.type === 'setTableCell' && ops.length > 1))) return;
  const cells = new Map<string, TableCell>();
  for (const slide of deck.slides) for (const element of slide.elements) {
    for (const row of element.table?.rows ?? []) for (const cell of row.cells) cells.set(cell.id, cell);
  }
  return cells;
}

export const defaultTableOptions: TableOptions = { headerRows: 1, bandedRows: true, headerFill: '#536FE7', headerColor: '#FFFFFF', bandFill: '#E7EEFF', borderColor: '#536FE7', borderWidth: 1, padding: 6,
  theme: { headerFill: 'accent', headerColor: 'background', bandFill: 'softAccent', borderColor: 'accent' } };
export function tableIds(table: Table): { id: string; version: number }[] {
  return [...table.columns.map(c => ({ id: c.id, version: 1 })), ...table.rows.flatMap(r => [{ id: r.id, version: 1 }, ...r.cells.map(c => ({ id: c.id, version: c.version ?? 1 }))])];
}
export function tableMinimumGrid(element: Pick<ElementInput, 'geometry' | 'table'>) {
  const t = element.table!, sumW = t.columns.reduce((s, c) => s + c.width, 0), sumH = t.rows.reduce((s, r) => s + r.height, 0);
  return { columnWidths: t.columns.map(c => c.width / sumW * element.geometry.width), rowHeights: t.rows.map(r => r.height / sumH * element.geometry.height) };
}
export function tableCellPadding(element: Pick<ElementInput, 'table'>, cell: TableCell) {
  const p = element.table!.options.padding;
  return cell.style?.padding ?? { top: p, right: p, bottom: p, left: p };
}
/** Native Office border arrays are ordered top, right, bottom, left. */
export function tableCellBorders(element: Pick<ElementInput, 'table'>, cell: TableCell): TableBorder[] {
  const o = element.table!.options;
  return (['top', 'right', 'bottom', 'left'] as const).map(side => cell.style?.borders?.[side] ?? { color: o.borderColor, width: o.borderWidth });
}
/** Native Office tables grow rows to fit their font boxes, even with clip flags. */
export function tableContentHeights(element: Pick<ElementInput, 'geometry' | 'table' | 'style'>): number[] {
  const t = element.table!, grid = tableMinimumGrid(element);
  return t.rows.map((row, r) => Math.max(8, ...row.cells.map((cell, c) => {
    const style = tableCellStyle(element, r, cell), padding = tableCellPadding(element, cell);
    // Imported cells carry an explicit line box. Preserve that spacing while
    // retaining the existing height allowance for older, unqualified cells.
    const explicit = cell.style?.lineHeight !== undefined;
    const text = layoutText({ text: cell.text, geometry: { x: 0, y: 0, width: Math.max(.1, grid.columnWidths[c] - padding.left - padding.right), height: 0, rotation: 0 }, style: { ...style, lineHeight: explicit ? style.lineHeight : Math.max(1.6, style.lineHeight ?? 1.2) } }, measureFontText);
    return (explicit ? text.height : Math.ceil(text.height)) + padding.top + padding.bottom;
  })));
}
export function tableGrid(element: Pick<ElementInput, 'geometry' | 'table' | 'style'>) {
  const minimum = tableMinimumGrid(element), content = tableContentHeights(element);
  return { ...minimum, rowHeights: minimum.rowHeights.map((height, i) => Math.max(height, content[i])) };
}
export function tableGeometry(element: ElementInput): Geometry {
  return { ...element.geometry, height: tableGrid(element).rowHeights.reduce((sum, h) => sum + h, 0) };
}
export function resolvedTable<T extends ElementInput>(element: T): T {
  if (!element.table) return element;
  const grid = tableGrid(element);
  return { ...element, geometry: { ...element.geometry, height: grid.rowHeights.reduce((s, h) => s + h, 0) }, table: { ...element.table, rows: element.table.rows.map((row, i) => ({ ...row, height: grid.rowHeights[i] })) } };
}
export function tableMinimumHeightForDisplay(element: ElementInput, target: number, width = element.geometry.width): number {
  const probe = { ...element, geometry: { ...element.geometry, width } }, content = tableContentHeights(probe), ratios = tableMinimumGrid(probe).rowHeights.map(h => h / probe.geometry.height);
  target = Math.max(target, content.reduce((s, h) => s + h, 0));
  let low = 4, high = Math.max(4, target);
  for (let i = 0; i < 40; i++) { const value = (low + high) / 2, actual = ratios.reduce((sum, ratio, r) => sum + Math.max(value * ratio, content[r]), 0); if (actual < target) low = value; else high = value; }
  return (low + high) / 2;
}
export function tableCellStyle(element: Pick<ElementInput, 'style' | 'table'>, row: number, cell: TableCell): Style {
  const options = element.table!.options, header = row < options.headerRows;
  const fill = header ? options.headerFill : options.bandedRows && (row - options.headerRows) % 2 === 1 ? options.bandFill : element.style.fill;
  return { ...element.style, fill, color: header ? options.headerColor : element.style.color, bold: header || element.style.bold, valign: element.style.valign ?? 'middle', ...cell.style };
}
export function tableLayout(element: ElementInput, measure: NonNullable<Parameters<typeof layoutText>[1]> = measureFontText) {
  const grid = tableGrid(element), t = element.table!, result: { cell: TableCell; rowIndex: number; columnIndex: number; x: number; y: number; width: number; height: number; style: Style; padding: ReturnType<typeof tableCellPadding>; borders: (TableBorder & { points: number[] })[]; text: ReturnType<typeof layoutText> }[] = [];
  let y = 0;
  t.rows.forEach((row, rowIndex) => { let x = 0;
    row.cells.forEach((cell, columnIndex) => {
      const width = grid.columnWidths[columnIndex], height = grid.rowHeights[rowIndex], style = tableCellStyle(element, rowIndex, cell), padding = tableCellPadding(element, cell);
      const text = layoutText({ text: cell.text, geometry: { x: 0, y: 0, width: Math.max(.1, width - padding.left - padding.right), height: Math.max(.1, height - padding.top - padding.bottom), rotation: 0 }, style }, measure);
      // Explicit Office line boxes place most additional leading above the
      // baseline. Keep the legacy 1.2 layout and its content-height contract.
      if (cell.style?.lineHeight !== undefined) {
        const offset = (cell.style.lineHeight - 1.2) * style.fontSizePt * 4 / 3 * .8;
        for (const fragment of text.fragments) fragment.y += offset;
      }
      const edges = [[x, y, x + width, y], [x + width, y, x + width, y + height], [x + width, y + height, x, y + height], [x, y + height, x, y]];
      const borders = tableCellBorders(element, cell).map((border, i) => ({ ...border, points: edges[i] }));
      result.push({ cell, rowIndex, columnIndex, x, y, width, height, style, padding, borders, text }); x += width;
    }); y += grid.rowHeights[rowIndex];
  });
  return result;
}
/** Paint shared edges once, with the wider border winning a cell-boundary conflict. */
export function tableBorderLines(cells: ReturnType<typeof tableLayout>) {
  const edges = new Map<string, typeof cells[number]['borders'][number]>();
  for (const cell of cells) for (const border of cell.borders) {
    const [x1, y1, x2, y2] = border.points;
    const key = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)].join(',');
    if (border.width && border.width > (edges.get(key)?.width ?? 0)) edges.set(key, border);
  }
  return [...edges.values()].sort((a, b) => a.width - b.width);
}
export function createTable(objectId: string, rows: number, columns: number, freshId: () => string, values?: string[][]): ElementInput {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || rows > 50 || columns < 1 || columns > 20) throw new Error('表格需要 1～50 行、1～20 列');
  const geometry = { x: 160, y: 190, width: 960, height: Math.max(60, Math.min(480, rows * 60)), rotation: 0 };
  const table = tableSchema.parse({ columns: Array.from({ length: columns }, () => ({ id: freshId(), width: geometry.width / columns })),
    rows: Array.from({ length: rows }, (_, r) => ({ id: freshId(), height: geometry.height / rows, cells: Array.from({ length: columns }, (_, c) => ({ id: freshId(), text: values?.[r]?.[c] ?? '' })) })), options: structuredClone(defaultTableOptions) });
  return makeElement({ id: objectId, type: 'table', name: '表格', text: '', table, geometry, style: { ...defaultStyle, fill: '#FFFFFF', color: '#17213B', fontSizePt: 18, valign: 'middle', theme: { fill: 'background', color: 'heading', fontFamily: 'body' } } });
}
export function tableMetricOperations(slideId: string, element: ElementInput, axis: 'column' | 'row', index: number, pixels: number): Operation[] {
  const grid = tableMinimumGrid(element), values = axis === 'column' ? grid.columnWidths : grid.rowHeights;
  values[index] = pixels;
  return [{ type: 'setTableGrid', slideId, objectId: element.id, ...(axis === 'column' ? { columnWidths: values } : { rowHeights: values }) },
    { type: 'setGeometry', slideId, objectId: element.id, geometry: { [axis === 'column' ? 'width' : 'height']: values.reduce((s, v) => s + v, 0) } }];
}
export function parseTableTsv(value: string, maxRows = 50): string[][] {
  const input = value.replace(/\r\n?/g, '\n'), rows: string[][] = []; let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) { if (c === '"' && input[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c; }
    else if (c === '"' && !field) quoted = true;
    else if (c === '\t') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (quoted) throw new Error('粘贴数据的引号未闭合');
  if (field || row.length || !rows.length) { row.push(field); rows.push(row); }
  if (rows.length > maxRows || rows.some(r => r.length > 20)) throw new Error(`表格最多 ${maxRows} 行、20 列，请缩小粘贴范围`);
  const width = Math.max(1, ...rows.map(r => r.length));
  return rows.map(row => Array.from({ length: width }, (_, i) => row[i] ?? ''));
}
export function copyTable(table: Table, freshId: () => string): Table {
  return { columns: table.columns.map(c => ({ ...c, id: freshId() })), rows: table.rows.map(r => ({ id: freshId(), height: r.height, cells: r.cells.map(c => ({ id: freshId(), text: c.text, ...(c.style ? { style: structuredClone(c.style) } : {}) })) })), options: structuredClone(table.options) };
}
export function themedTableOptions(options: TableOptions, colors: { accent: string; background: string; softAccent: string }): TableOptions {
  const next = structuredClone(options);
  for (const [key, role] of Object.entries(options.theme ?? {})) (next as unknown as Record<string, unknown>)[key] = colors[role as keyof typeof colors];
  return next;
}
/** Build only changed fields; structure operations retain surviving row/column/cell IDs. */
export function tableEditOperations(slideId: string, before: ElementInput, draft: ElementInput, freshId: () => string): Operation[] {
  const old = before.table!, next = tableSchema.parse(draft.table), columns = structuredClone(old.columns), rows = structuredClone(old.rows), ops: Operation[] = [];
  const oldRowIds = new Set(old.rows.map(r => r.id)), oldColumnIds = new Set(old.columns.map(c => c.id));
  if (JSON.stringify(old.columns.filter(c => next.columns.some(n => n.id === c.id)).map(c => c.id)) !== JSON.stringify(next.columns.filter(c => oldColumnIds.has(c.id)).map(c => c.id)) ||
    JSON.stringify(old.rows.filter(r => next.rows.some(n => n.id === r.id)).map(r => r.id)) !== JSON.stringify(next.rows.filter(r => oldRowIds.has(r.id)).map(r => r.id))) throw new Error('请通过插入/删除调整结构，不能直接重排已有行列');
  for (const row of next.rows) if (oldRowIds.has(row.id)) for (const column of next.columns) if (oldColumnIds.has(column.id)) {
    const original = old.rows.find(r => r.id === row.id)!.cells[old.columns.findIndex(c => c.id === column.id)], cell = row.cells[next.columns.findIndex(c => c.id === column.id)];
    if (cell.id !== original.id) throw new Error('已有单元格必须保留原 ID');
  }
  for (let i = 0; i < next.columns.length; i++) {
    const column = next.columns[i]; if (columns.some(c => c.id === column.id)) continue;
    const anchor = next.columns.slice(i + 1).find(c => columns.some(old => old.id === c.id));
    const index = anchor ? columns.findIndex(c => c.id === anchor.id) : columns.length;
    const cells = rows.map(row => next.rows.find(r => r.id === row.id)?.cells[i] ?? { id: freshId(), text: '' });
    ops.push({ type: 'insertTableColumn', slideId, objectId: before.id, index, column, cells }); columns.splice(index, 0, column); rows.forEach((r, j) => r.cells.splice(index, 0, cells[j]));
  }
  for (const column of old.columns) if (!next.columns.some(c => c.id === column.id)) {
    const index = columns.findIndex(c => c.id === column.id); ops.push({ type: 'deleteTableColumn', slideId, objectId: before.id, columnId: column.id }); columns.splice(index, 1); rows.forEach(r => r.cells.splice(index, 1));
  }
  for (let i = 0; i < next.rows.length; i++) {
    const row = next.rows[i]; if (rows.some(r => r.id === row.id)) continue;
    const anchor = next.rows.slice(i + 1).find(r => rows.some(old => old.id === r.id)); const index = anchor ? rows.findIndex(r => r.id === anchor.id) : rows.length;
    ops.push({ type: 'insertTableRow', slideId, objectId: before.id, index, row }); rows.splice(index, 0, row);
  }
  for (const row of old.rows) if (!next.rows.some(r => r.id === row.id)) { ops.push({ type: 'deleteTableRow', slideId, objectId: before.id, rowId: row.id }); rows.splice(rows.findIndex(r => r.id === row.id), 1); }
  if (JSON.stringify(columns.map(c => c.width)) !== JSON.stringify(next.columns.map(c => c.width)) || JSON.stringify(rows.map(r => r.height)) !== JSON.stringify(next.rows.map(r => r.height))) ops.push({ type: 'setTableGrid', slideId, objectId: before.id, columnWidths: next.columns.map(c => c.width), rowHeights: next.rows.map(r => r.height) });
  if (JSON.stringify(old.options) !== JSON.stringify(next.options)) ops.push({ type: 'setTableOptions', slideId, objectId: before.id, options: { ...next.options, theme: next.options.theme ?? null } });
  const originals = new Map(old.rows.flatMap(r => r.cells).map(c => [c.id, c]));
  const cells: z.infer<typeof tableCellUpdateSchema>[] = [];
  for (const row of next.rows) for (const cell of row.cells) {
    const previous = originals.get(cell.id); if (!previous) continue;
    const text = cell.text !== previous.text, style = JSON.stringify(cell.style ?? {}) !== JSON.stringify(previous.style ?? {});
    if (text || style) cells.push({ cellId: cell.id, ...(text ? { text: cell.text } : {}), ...(style ? { style: cell.style ?? {} } : {}) });
  }
  if (cells.length) ops.push({ type: 'setTableCells', slideId, objectId: before.id, cells });
  const style: Partial<Style> = {};
  for (const key of Object.keys(draft.style) as (keyof Style)[]) if (key !== 'theme' && draft.style[key] !== before.style[key]) (style as Record<string, unknown>)[key] = draft.style[key];
  if (Object.keys(style).length) ops.push({ type: 'setStyle', slideId, objectId: before.id, style });
  if (draft.geometry.width !== before.geometry.width || draft.geometry.height !== before.geometry.height) ops.push({ type: 'setGeometry', slideId, objectId: before.id, geometry: { width: draft.geometry.width, height: draft.geometry.height } });
  return ops;
}
