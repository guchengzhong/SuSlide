import { useEffect, useMemo, useRef, useState } from 'react';
import { Bold, Italic, Underline, Table2, X } from 'lucide-react';
import { createTable, defaultTableOptions, geometrySchema, parseTableTsv, paintColor, tableCellStyle, tableCellPadding, tableEditOperations, tableGrid, tableMinimumGrid, tableLayout, tableSchema, themeOptions, themedStyle, themedTableOptions, type Deck, type ElementInput, type Operation, type TableCellStyle, type TableOptions } from '@suslide/document';
import { ColorInput, CommitField, IconButton } from './ui.tsx';
import { uid } from './useWorkspace.ts';
type Props = { deck: Deck; slideId: string; element?: ElementInput; initialCellId?: string; onClose: () => void; onApply: (ops: Operation[], base: Deck) => Promise<boolean> };
export function TableDialog({ deck, slideId, element, initialCellId, onClose, onApply }: Props) {
  const [draft, setDraft] = useState<ElementInput>(() => { if (element) return structuredClone(element); const e = createTable(uid('table'), 4, 3, () => uid('table_part')); if (deck.theme) { e.style = themedStyle(e, deck.theme); e.table!.options = themedTableOptions(e.table!.options, deck.theme.colors); } return e; });
  const draftRef = useRef(draft), [selected, setSelected] = useState(initialCellId ?? draft.table!.rows[0].cells[0].id);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [pasting, setPasting] = useState(false), [paste, setPaste] = useState('');
  const busyRef = useRef(false), dialog = useRef<HTMLFormElement>(null);
  const table = draft.table!, rowIndex = Math.max(0, table.rows.findIndex(r => r.cells.some(c => c.id === selected))), row = table.rows[rowIndex], columnIndex = Math.max(0, row.cells.findIndex(c => c.id === selected)), cell = row.cells[columnIndex];
  const style = tableCellStyle(draft, rowIndex, cell);
  const { grid, minimum, overflow } = useMemo(() => ({
    grid: tableGrid(draft),
    minimum: tableMinimumGrid(draft),
    overflow: tableLayout(draft).filter(cell => cell.text.overflow).length,
  }), [draft]);
  useEffect(() => { dialog.current?.querySelector<HTMLTextAreaElement>(`textarea[data-cell="${selected}"]`)?.focus(); }, []);
  function change(mutate: (next: ElementInput) => void) {
    const next = structuredClone(draftRef.current); mutate(next); draftRef.current = next; setDraft(next); setError('');
  }
  function cellStyle(patch: TableCellStyle, reset = false) { change(next => { const target = next.table!.rows.flatMap(r => r.cells).find(c => c.id === cell.id)!; if (reset) delete target.style; else target.style = { ...target.style, ...patch }; }); }
  function option(patch: Partial<TableOptions>) { change(next => {
    const o = next.table!.options, theme = { ...o.theme };
    for (const key of ['headerFill', 'headerColor', 'bandFill', 'borderColor'] as const) if (key in patch) delete theme[key];
    next.table!.options = { ...o, ...patch, theme };
    for (const cell of next.table!.rows.flatMap(row => row.cells)) if (cell.style) {
      if (patch.padding !== undefined) delete cell.style.padding;
      for (const border of Object.values(cell.style.borders ?? {})) if (border) {
        if (patch.borderWidth !== undefined) border.width = patch.borderWidth;
        if (patch.borderColor !== undefined) border.color = patch.borderColor;
      }
    }
  }); }
  function dimensions(rows: number, columns: number, values?: string[][]) {
    if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || rows > 50 || columns < 1 || columns > 20) { setError('表格需要 1～50 行、1～20 列。'); return; }
    change(next => { const t = next.table!;
      while (t.columns.length < columns) { t.columns.push({ id: uid('table_column'), width: t.columns.reduce((s, c) => s + c.width, 0) / t.columns.length }); for (const r of t.rows) r.cells.push({ id: uid('table_cell'), text: '' }); }
      t.columns.splice(columns); for (const r of t.rows) r.cells.splice(columns);
      while (t.rows.length < rows) t.rows.push({ id: uid('table_row'), height: t.rows.reduce((s, r) => s + r.height, 0) / t.rows.length, cells: t.columns.map(() => ({ id: uid('table_cell'), text: '' })) });
      t.rows.splice(rows); if (values) t.rows.forEach((r, y) => r.cells.forEach((c, x) => { c.text = values[y]?.[x] ?? ''; }));
      if (!element) next.geometry.height = Math.max(60, Math.min(480, rows * 60));
    });
  }
  function structural(axis: 'row' | 'column', insert: boolean) {
    const t = draftRef.current.table!;
    if (axis === 'row' && (insert && t.rows.length === 50 || !insert && t.rows.length === 1) || axis === 'column' && (insert && t.columns.length === 20 || !insert && t.columns.length === 1)) return;
    change(next => { const t = next.table!;
      if (axis === 'row') { if (insert) { const r = { id: uid('table_row'), height: t.rows[rowIndex].height, cells: t.columns.map(() => ({ id: uid('table_cell'), text: '' })) }; t.rows.splice(rowIndex + 1, 0, r); setSelected(r.cells[columnIndex].id); } else { t.rows.splice(rowIndex, 1); setSelected(t.rows[Math.min(rowIndex, t.rows.length - 1)].cells[columnIndex].id); } }
      else if (insert) { t.columns.splice(columnIndex + 1, 0, { id: uid('table_column'), width: t.columns[columnIndex].width }); t.rows.forEach(r => r.cells.splice(columnIndex + 1, 0, { id: uid('table_cell'), text: '' })); setSelected(t.rows[rowIndex].cells[columnIndex + 1].id); }
      else { t.columns.splice(columnIndex, 1); t.rows.forEach(r => r.cells.splice(columnIndex, 1)); setSelected(t.rows[rowIndex].cells[Math.min(columnIndex, t.columns.length - 1)].id); }
    });
  }
  function metric(axis: 'row' | 'column', value: number) {
    if (!Number.isFinite(value) || value < 8) { setError('行高与列宽至少为 8 px。'); return; }
    change(next => { const t = next.table!, current = tableMinimumGrid(next);
      if (axis === 'column') { current.columnWidths[columnIndex] = value; t.columns.forEach((c, i) => { c.width = current.columnWidths[i]; }); next.geometry.width = current.columnWidths.reduce((s, v) => s + v, 0); }
      else { current.rowHeights[rowIndex] = value; t.rows.forEach((r, i) => { r.height = current.rowHeights[i]; }); next.geometry.height = current.rowHeights.reduce((s, v) => s + v, 0); }
    });
  }
  async function apply() {
    if (busyRef.current) return;
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    if (!dialog.current?.reportValidity()) return;
    const next = draftRef.current, valid = tableSchema.safeParse(next.table), geometry = geometrySchema.safeParse(next.geometry);
    if (!valid.success || !geometry.success || tableGrid(next).rowHeights.reduce((s, h) => s + h, 0) > 1440 || [...tableGrid(next).columnWidths, ...tableGrid(next).rowHeights].some(value => value < 7.999)) { setError('请检查表格尺寸、行列范围和单元格文字长度。'); return; }
    let ops: Operation[];
    try { ops = element ? tableEditOperations(slideId, element, next, () => uid('table_part')) : [{ type: 'addElement', slideId, element: next }]; }
    catch (failure) { setError(failure instanceof Error ? failure.message : '表格修改无效'); return; }
    if (!ops.length) { onClose(); return; }
    busyRef.current = true; setBusy(true);
    try { if (await onApply(ops, deck)) onClose(); else setError('内容已变化或保存失败，候选仍保留；关闭后可重新读取表格。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form ref={dialog} className="image-crop-dialog table-dialog" role="dialog" aria-modal="true" aria-labelledby="table-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation(); if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void apply(); }
      if (event.key === 'Tab') { const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')); const index = fields.indexOf(document.activeElement as HTMLElement); if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); } }
    }}>
      <header className="image-crop-header"><span><Table2 size={18} /><strong id="table-title">{element ? '编辑表格' : '插入表格'}</strong></span><IconButton label="关闭表格编辑" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <fieldset className="table-toolbar" disabled={busy}><label>行<CommitField label="表格行数" deck={deck} type="number" min={1} max={50} value={table.rows.length} onCommit={v => dimensions(Number(v), draftRef.current.table!.columns.length)} /></label><label>列<CommitField label="表格列数" deck={deck} type="number" min={1} max={20} value={table.columns.length} onCommit={v => dimensions(draftRef.current.table!.rows.length, Number(v))} /></label><button type="button" onClick={() => structural('row', true)} disabled={busy || table.rows.length >= 50}>插入行</button><button type="button" onClick={() => structural('row', false)} disabled={busy || table.rows.length === 1}>删除行</button><button type="button" onClick={() => structural('column', true)} disabled={busy || table.columns.length >= 20}>插入列</button><button type="button" onClick={() => structural('column', false)} disabled={busy || table.columns.length === 1}>删除列</button><button type="button" onClick={() => change(next => { next.table!.columns.forEach(c => { c.width = 1; }); })}>均分列宽</button><button type="button" onClick={() => change(next => { next.table!.rows.forEach(r => { r.height = 1; }); })}>均分行高</button><button type="button" onClick={() => setPasting(!pasting)}>粘贴数据</button></fieldset>
      {pasting && <div className="table-paste"><textarea aria-label="粘贴表格数据" value={paste} onChange={event => setPaste(event.target.value)} rows={3} placeholder="从 Excel 复制后粘贴，Tab 分列；支持引号内换行。" disabled={busy} /><div><span>按粘贴范围覆盖整张表格并调整行列，超出范围的原有内容会移除。</span><button type="button" disabled={busy} onClick={() => { try { const values = parseTableTsv(paste); dimensions(values.length, values[0].length, values); } catch (failure) { setError(failure instanceof Error ? failure.message : '无法解析粘贴数据'); } }}>更新表格数据</button></div></div>}
      <div className="table-dialog-body"><div className="table-data-area"><table className="table-data-grid"><colgroup><col style={{ width: 32 }} />{table.columns.map((c, i) => <col key={c.id} style={{ width: Math.max(100, Math.min(300, grid.columnWidths[i] * .7)) }} />)}</colgroup><thead><tr><th />{table.columns.map((c, i) => <th key={c.id}>{String.fromCharCode(65 + i)}</th>)}</tr></thead><tbody>{table.rows.map((r, y) => <tr key={r.id}><th>{y + 1}</th>{r.cells.map((c, x) => { const s = tableCellStyle(draft, y, c); return <td key={c.id} className={cell.id === c.id ? 'selected-cell' : ''} style={{ background: paintColor(s.fill, s.fillOpacity) }}><textarea data-cell={c.id} aria-label={`第 ${y + 1} 行第 ${x + 1} 列`} maxLength={2000} disabled={busy} value={c.text} style={{ color: s.color, fontFamily: s.fontFamily, fontWeight: s.bold ? 700 : 400, fontStyle: s.italic ? 'italic' : 'normal', textDecoration: s.underline ? 'underline' : 'none', textAlign: s.align, height: Math.max(40, Math.min(100, grid.rowHeights[y] * .7)) }} onFocus={() => setSelected(c.id)} onChange={event => change(next => { next.table!.rows[y].cells[x].text = event.target.value; })} /></td>; })}</tr>)}</tbody></table></div>
      <fieldset className="table-settings" disabled={busy}><p className="rich-text-help">行高与表格高度为最小值，文字会自动增高。当前显示高 {Math.round(grid.rowHeights.reduce((s, h) => s + h, 0))} px。</p><label className="field-label">默认字号（pt）</label><CommitField label="表格默认字号" deck={deck} type="number" min={6} max={144} step="any" value={draft.style.fontSizePt} onCommit={v => change(next => { next.style.fontSizePt = Number(v); })} disabled={busy} /><div className="section-title">单元格 {String.fromCharCode(65 + columnIndex)}{rowIndex + 1}</div><div className="text-style-row"><IconButton label="单元格粗体" active={style.bold} disabled={busy} onClick={() => cellStyle({ bold: !style.bold })}><Bold size={16} /></IconButton><IconButton label="单元格斜体" active={style.italic} disabled={busy} onClick={() => cellStyle({ italic: !style.italic })}><Italic size={16} /></IconButton><IconButton label="单元格下划线" active={style.underline} disabled={busy} onClick={() => cellStyle({ underline: !style.underline })}><Underline size={16} /></IconButton></div>
        <label className="field-label">单元格字体</label><select className="field-input" aria-label="单元格字体" value={style.fontFamily} onChange={event => cellStyle({ fontFamily: event.target.value })}><option value="Noto Sans CJK SC">Noto 简体中文</option><option value="Arial">Arial</option>{!['Noto Sans CJK SC', 'Arial'].includes(style.fontFamily) && <option value={style.fontFamily}>{style.fontFamily}</option>}</select>
        <label className="field-label">单元格字号</label><CommitField label="单元格字号" deck={deck} type="number" min={6} max={144} step="any" value={style.fontSizePt} onCommit={v => cellStyle({ fontSizePt: Number(v) })} disabled={busy} />
        <label className="field-label">行距（字号倍数）</label><CommitField label="单元格行距" deck={deck} type="number" min={.8} max={3} step="any" value={Math.round((style.lineHeight ?? 1.2) * 1000) / 1000} onCommit={v => cellStyle({ lineHeight: Number(v) })} disabled={busy} />
        <div className="table-colors"><label>文字<ColorInput aria-label="单元格文字颜色" value={style.color} onChange={event => cellStyle({ color: event.target.value })} /></label><label>填充<ColorInput aria-label="单元格填充颜色" value={style.fill} onChange={event => cellStyle({ fill: event.target.value, fillOpacity: 1 })} /></label></div>
        <label className="field-label">水平对齐</label><select className="field-input" aria-label="单元格水平对齐" value={style.align} onChange={event => cellStyle({ align: event.target.value as typeof style.align })}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select><label className="field-label">垂直对齐</label><select className="field-input" aria-label="单元格垂直对齐" value={style.valign ?? 'middle'} onChange={event => cellStyle({ valign: event.target.value as TableCellStyle['valign'] })}><option value="top">顶端</option><option value="middle">居中</option><option value="bottom">底端</option></select><button type="button" className="text-action" onClick={() => cellStyle({}, true)}>恢复单元格默认样式</button>
        <details><summary>单元格边距</summary><div className="property-grid">{(['top', 'right', 'bottom', 'left'] as const).map((side, i) => <label key={side}>{['上', '右', '下', '左'][i]}（px）<CommitField label={`单元格${['上', '右', '下', '左'][i]}边距`} deck={deck} type="number" min={0} max={32} step="any" value={tableCellPadding(draft, cell)[side]} onCommit={v => cellStyle({ padding: { ...tableCellPadding(draftRef.current, draftRef.current.table!.rows.flatMap(r => r.cells).find(c => c.id === cell.id)!), [side]: Number(v) } })} disabled={busy} /></label>)}</div></details>
        <div className="property-grid"><label>列宽（px）<CommitField label="当前列宽" deck={deck} type="number" min={8} max={2560} step="any" value={Math.round(grid.columnWidths[columnIndex] * 100) / 100} onCommit={v => metric('column', Number(v))} disabled={busy} /></label><label>最小行高（px）<CommitField label="当前行高" deck={deck} type="number" min={8} max={1440} step="any" value={Math.round(minimum.rowHeights[rowIndex] * 100) / 100} onCommit={v => metric('row', Number(v))} disabled={busy} /></label></div>
        <div className="property-grid"><label>表格宽（px）<CommitField label="表格宽度" deck={deck} type="number" min={8} max={2560} step="any" value={Math.round(draft.geometry.width * 100) / 100} onCommit={v => change(next => { next.geometry.width = Number(v); })} disabled={busy} /></label><label>最小高（px）<CommitField label="表格高度" deck={deck} type="number" min={8} max={1440} step="any" value={Math.round(draft.geometry.height * 100) / 100} onCommit={v => change(next => { next.geometry.height = Number(v); })} disabled={busy} /></label></div>
        <label className="footer-checkbox"><input type="checkbox" checked={table.options.headerRows === 1} onChange={event => option({ headerRows: event.target.checked ? 1 : 0 })} />首行为表头</label><label className="footer-checkbox"><input type="checkbox" checked={table.options.bandedRows} onChange={event => option({ bandedRows: event.target.checked })} />交替行底色</label>
        <div className="table-colors">{(['headerFill', 'headerColor', 'bandFill', 'borderColor'] as const).map((key, i) => <label key={key}>{['表头填充', '表头文字', '交替行底色', '边框'][i]}<ColorInput aria-label={['表头填充颜色', '表头文字颜色', '交替行颜色', '表格边框颜色'][i]} value={table.options[key]} onChange={event => option({ [key]: event.target.value })} /></label>)}</div>
        <button type="button" className="text-action" onClick={() => change(next => { next.table!.options = themedTableOptions({ ...next.table!.options, theme: defaultTableOptions.theme }, themeOptions(deck).colors); })}>恢复表格主题颜色</button>
        <div className="property-grid"><label>边框（px）<CommitField label="表格边框宽度" deck={deck} type="number" min={0} max={8} step="any" value={table.options.borderWidth} onCommit={v => option({ borderWidth: Number(v) })} disabled={busy} /></label><label>边距（px）<CommitField label="单元格内边距" deck={deck} type="number" min={0} max={32} step="any" value={table.options.padding} onCommit={v => option({ padding: Number(v) })} disabled={busy} /></label></div>
      </fieldset></div>
      {overflow > 0 && <div className="table-overflow" role="status">{overflow} 个单元格文字超出显示范围，请调整行高、列宽或字号。</div>}{error && <div className="image-crop-error" role="alert">{error}</div>}
      <footer className="image-crop-footer"><span>修改在应用后保存，可一次撤销。Ctrl＋Enter 应用。</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy}>{busy ? '正在应用…' : element ? '应用表格修改' : '插入表格'}</button></footer>
    </form>
  </div>;
}
