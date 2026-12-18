import { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutTemplate, X } from 'lucide-react';
import { applyBatch, dependenciesFor, layoutLabels, layoutSlots, placeholderKindMatches, placeholderLabels, type Deck, type LayoutName, type Operation } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';
import { uid } from './useWorkspace.ts';
import './LayoutDialog.css';
import { batchLayoutOps, choosePageLayout, initialLayoutBindings, resolvePageLayout } from './layoutSelection.ts';
type Props = { deck: Deck; slideId: string; slideIds?: string[]; onClose: () => void; onApply: (ops: Operation[]) => Promise<boolean> };
export function LayoutDialog({ deck, slideId, slideIds, onClose, onApply }: Props) {
  const [pages, setPages] = useState(() => {
    const ids = new Set(slideIds?.length ? slideIds : [slideId]);
    return deck.slides.filter(s => ids.has(s.id)).map(s => initialLayoutBindings(s, uid));
  });
  const multiple = pages.length > 1;
  const [allSelected, setAllSelected] = useState(multiple);
  const [previewId, setPreviewId] = useState(slideId);
  const [type, setType] = useState<LayoutName>(deck.slides.find(s => s.id === slideId)?.layout?.type ?? 'blank');
  const invalidScope = pages.length !== new Set(slideIds?.length ? slideIds : [slideId]).size ||
    !pages.some(page => page.slideId === slideId);
  const [previewWidth, setPreviewWidth] = useState(360);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = viewport.current;
    if (!panel) return;
    const observer = new ResizeObserver(entries => {
      const width = Math.floor(entries[0].contentRect.width);
      if (width > 0) setPreviewWidth(Math.min(360, width));
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const busyRef = useRef(false), dialog = useRef<HTMLFormElement>(null);
  const { ops, preview, issue } = useMemo(() => {
    try {
      if (invalidScope) throw new Error('所选页面已变化，请重新选择后再试。');
      const scope = allSelected ? pages : pages.filter(page => page.slideId === slideId);
      const ops = batchLayoutOps(deck, scope, type);
      const preview = applyBatch(deck, { idempotencyKey: 'layout_preview', readSet: dependenciesFor(deck, ops), ops }).deck;
      return { ops, preview, issue: '' };
    } catch (failure) {
      return { ops: [], preview: deck, issue: failure instanceof Error ? failure.message : '此版式暂时不能应用' };
    }
  }, [allSelected, deck, invalidScope, pages, slideId, type]);
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  const page = pages.find(p => p.slideId === previewId);
  const slide = deck.slides.find(s => s.id === previewId);
  if (!page || !slide) return <div className="image-crop-backdrop"><div className="image-crop-dialog" role="alertdialog" aria-modal="true">
    <p>所选页面已变化，请重新选择。</p><button onClick={onClose}>关闭</button>
  </div></div>;
  const { mapping, newIds } = page;
  const layout = resolvePageLayout(page, type);
  const surplus = Object.values(slide.layout?.slots ?? {}).filter(id => !Object.values(layout.slots).includes(id)).length;
  function choose(next: LayoutName) {
    setType(next); setError('');
    setPages(previous => previous.map(page => choosePageLayout(page, next)));
  }
  async function apply() {
    if (busyRef.current || issue) return;
    busyRef.current = true; setBusy(true);
    try { if (await onApply(ops)) onClose(); else setError('页面已变化或保存失败，请关闭后重新打开版式。'); }
    catch (err) { setError(err instanceof Error ? err.message : '保存失败，请稍后重试。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form ref={dialog} className="image-crop-dialog layout-dialog" role="dialog" aria-modal="true" aria-labelledby="layout-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation(); if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') { const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled)')); const index = fields.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); } }
    }}>
      <header className="image-crop-header"><span><LayoutTemplate size={18} /><strong id="layout-title">更改页面版式</strong></span><IconButton label="关闭页面版式" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="layout-dialog-body"><fieldset disabled={busy}>
        {multiple && <div className="font-row" style={{ marginBottom: 12 }}>
          <select className="field-input" aria-label="版式应用范围" value={allSelected ? 'selected' : 'current'}
            onChange={e => { setAllSelected(e.target.value === 'selected'); setPreviewId(slideId); setError(''); }}>
            <option value="selected">所选 {pages.length} 页</option>
            <option value="current">仅当前页</option>
          </select>
          {allSelected && <select className="field-input" aria-label="版式预览页面" value={previewId}
            onChange={e => setPreviewId(e.target.value)}>
            {pages.map(page => <option key={page.slideId} value={page.slideId}>
              第 {deck.slides.findIndex(s => s.id === page.slideId) + 1} 页 · {deck.slides.find(s => s.id === page.slideId)?.name}
            </option>)}
          </select>}
        </div>}
        <div className="layout-presets">{(Object.keys(layoutSlots) as LayoutName[]).map(name => <button key={name} type="button" aria-label={`版式${layoutLabels[name]}`} aria-pressed={type === name} onClick={() => choose(name)}><span className={`layout-mini ${name}`}><i /><i /><i /></span>{layoutLabels[name]}</button>)}</div>
        {layoutSlots[type].map(spec => <label className="layout-binding" key={spec.role}><span>{placeholderLabels[spec.role]}占位符</span><select className="field-input" aria-label={`${placeholderLabels[spec.role]}绑定`} value={mapping[spec.role] || newIds[spec.role]} onChange={event => { const value = event.target.value;
          setPages(pages => pages.map(p => p.slideId === previewId ? { ...p, mapping: { ...p.mapping, [spec.role]: value } } : p));
          setError(''); }}><option value={newIds[spec.role]}>{spec.kind === 'data' ? '新建示例柱状图' : '新建空占位符'}</option>{slide.elements.filter(e => placeholderKindMatches(spec.kind, e.type)).map(e => { const taken = Object.entries(layout.slots).some(([role, id]) => role !== spec.role && id === e.id); const disabled = Boolean(e.locked || taken || slide.groups?.some(g => g.objectIds.includes(e.id))); return <option key={e.id} value={e.id} disabled={disabled}>{e.name}{e.text ? ` · ${e.text.slice(0, 16)}` : ''}{disabled ? '（暂不可用）' : ''}</option>; })}</select></label>)}
        {allSelected && <p className="rich-text-help">版式应用在所选 {pages.length} 页。切换预览页可分别指定各页的占位符。</p>}
        <p className="rich-text-help">应用会调整占位符的位置、字号和段落对齐。文字、表格/图表数据、图片裁剪、局部格式、手工颜色/字体和其他对象保留。</p>{surplus > 0 && <p className="layout-surplus">{surplus} 个原占位符将保留为{Object.values(slide.layout?.slots ?? {}).some(id => slide.elements.find(e => e.id === id)?.type !== 'text' && !Object.values(layout.slots).includes(id)) ? '普通对象' : '普通文本框'}。</p>}
      </fieldset><div className="layout-dialog-preview" ref={viewport}><span>{allSelected ? `第 ${deck.slides.indexOf(slide) + 1} 页版式预览` : '当前页版式预览'}</span><SlideCanvas deck={preview} slide={preview.slides.find(s => s.id === previewId)!} width={previewWidth} showPlaceholders /><p className="rich-text-help">空占位符的提示文字仅用于编辑，不进入演示和导出。</p></div></div>
      {(issue || error) && <div className="image-crop-error" role="alert">{issue || error}</div>}
      <footer className="image-crop-footer"><span>一次操作，可一次撤销。</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy || Boolean(issue)}>{busy ? '正在应用…' : allSelected ? `应用至所选 ${pages.length} 页` : '应用页面版式'}</button></footer>
    </form>
  </div>;
}
