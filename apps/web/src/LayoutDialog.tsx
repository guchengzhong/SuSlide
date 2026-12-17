import { useEffect, useRef, useState } from 'react';
import { LayoutTemplate, X } from 'lucide-react';
import { applyBatch, dependenciesFor, layoutAdditions, layoutLabels, layoutSlots, placeholderKindMatches, placeholderLabels, type Deck, type LayoutName, type PlaceholderRole, type SlideLayout, type Operation } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';
import { uid } from './useWorkspace.ts';
type Props = { deck: Deck; slideId: string; onClose: () => void; onApply: (ops: Operation[]) => Promise<boolean> };
export function LayoutDialog({ deck, slideId, onClose, onApply }: Props) {
  const slide = deck.slides.find(s => s.id === slideId)!;
  const [type, setType] = useState<LayoutName>(slide.layout?.type ?? 'blank');
  const [newIds] = useState(() => Object.fromEntries((['title', 'subtitle', 'body', 'body2', 'picture', 'data'] as const).map(role => [role, uid('object')])) as Record<PlaceholderRole, string>);
  const [mapping, setMapping] = useState<Record<PlaceholderRole, string>>(() => {
    const names: Record<PlaceholderRole, string[]> = { title: ['标题'], subtitle: ['副标题'], body: ['正文', '左栏正文'], body2: ['右栏正文'], picture: ['图片'], data: ['图表', '柱状图', '折线图', '饼图', '表格'] };
    return Object.fromEntries(Object.entries(names).map(([role, labels]) => [role, slide.layout?.slots[role as PlaceholderRole]
      ?? slide.elements.find(e => placeholderKindMatches(role === 'data' ? 'data' : role === 'picture' ? 'image' : 'text', e.type) && !e.locked && labels.includes(e.name) && !slide.groups?.some(g => g.objectIds.includes(e.id)))?.id ?? ''])) as Record<PlaceholderRole, string>;
  });
  const [seriesId] = useState(() => uid('series'));
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const busyRef = useRef(false), dialog = useRef<HTMLFormElement>(null);
  const layout: SlideLayout = { type, slots: Object.fromEntries(layoutSlots[type].map(spec => [spec.role, mapping[spec.role] || newIds[spec.role]])) };
  const ops: Operation[] = [...layoutAdditions(slide, layout, () => seriesId), { type: 'applyLayout', slideId, layout }];
  let preview = deck, issue = '';
  try { preview = applyBatch(deck, { idempotencyKey: 'layout_preview', readSet: dependenciesFor(deck, ops), ops }).deck; }
  catch (failure) { issue = failure instanceof Error ? failure.message : '此版式暂时不能应用'; }
  const surplus = Object.values(slide.layout?.slots ?? {}).filter(id => !Object.values(layout.slots).includes(id)).length;
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  function choose(next: LayoutName) {
    setType(next); setError('');
    setMapping(previous => ({ ...previous, ...(['title', 'section', 'closing'].includes(next) && !previous.subtitle && previous.body ? { subtitle: previous.body } : {}),
      ...(['content', 'columns', 'agenda', 'picture', 'data'].includes(next) && !previous.body && previous.subtitle ? { body: previous.subtitle } : {}) }));
  }
  async function apply() {
    if (busyRef.current || issue) return;
    busyRef.current = true; setBusy(true);
    try { if (await onApply(ops)) onClose(); else setError('页面已变化或保存失败，请关闭后重新打开版式。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form ref={dialog} className="image-crop-dialog layout-dialog" role="dialog" aria-modal="true" aria-labelledby="layout-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation(); if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') { const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled)')); const index = fields.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); } }
    }}>
      <header className="image-crop-header"><span><LayoutTemplate size={18} /><strong id="layout-title">更改页面版式</strong></span><IconButton label="关闭页面版式" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="layout-dialog-body"><fieldset disabled={busy}><div className="layout-presets">{(Object.keys(layoutSlots) as LayoutName[]).map(name => <button key={name} type="button" aria-label={`版式${layoutLabels[name]}`} aria-pressed={type === name} onClick={() => choose(name)}><span className={`layout-mini ${name}`}><i /><i /><i /></span>{layoutLabels[name]}</button>)}</div>
        {layoutSlots[type].map(spec => <label className="layout-binding" key={spec.role}><span>{placeholderLabels[spec.role]}占位符</span><select className="field-input" aria-label={`${placeholderLabels[spec.role]}绑定`} value={mapping[spec.role] || newIds[spec.role]} onChange={event => { setMapping(values => ({ ...values, [spec.role]: event.target.value })); setError(''); }}><option value={newIds[spec.role]}>{spec.kind === 'data' ? '新建示例柱状图' : '新建空占位符'}</option>{slide.elements.filter(e => placeholderKindMatches(spec.kind, e.type)).map(e => { const taken = Object.entries(layout.slots).some(([role, id]) => role !== spec.role && id === e.id); const disabled = Boolean(e.locked || taken || slide.groups?.some(g => g.objectIds.includes(e.id))); return <option key={e.id} value={e.id} disabled={disabled}>{e.name}{e.text ? ` · ${e.text.slice(0, 16)}` : ''}{disabled ? '（暂不可用）' : ''}</option>; })}</select></label>)}
        <p className="rich-text-help">应用会调整占位符的位置、字号和段落对齐。文字、表格/图表数据、图片裁剪、局部格式、手工颜色/字体和其他对象保留。</p>{surplus > 0 && <p className="layout-surplus">{surplus} 个原占位符将保留为{Object.values(slide.layout?.slots ?? {}).some(id => slide.elements.find(e => e.id === id)?.type !== 'text' && !Object.values(layout.slots).includes(id)) ? '普通对象' : '普通文本框'}。</p>}
      </fieldset><div className="layout-dialog-preview"><span>当前页版式预览</span><SlideCanvas deck={preview} slide={preview.slides.find(s => s.id === slideId)!} width={360} showPlaceholders /><p className="rich-text-help">空占位符的提示文字仅用于编辑，不进入演示和导出。</p></div></div>
      {(issue || error) && <div className="image-crop-error" role="alert">{issue || error}</div>}
      <footer className="image-crop-footer"><span>一次操作，可一次撤销。</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy || Boolean(issue)}>{busy ? '正在应用…' : '应用页面版式'}</button></footer>
    </form>
  </div>;
}
