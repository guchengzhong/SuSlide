import { useEffect, useRef, useState } from 'react';
import { Hash, X } from 'lucide-react';
import { footerOptions, footerSchema, type Deck, type Footer } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';

type Props = { deck: Deck; onClose: () => void; onApply: (footer: Footer) => Promise<boolean> };
export function FooterDialog({ deck, onClose, onApply }: Props) {
  const [footer, setFooter] = useState(footerOptions(deck)), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const busyRef = useRef(false), dialog = useRef<HTMLFormElement>(null);
  const sample = deck.slides[footer.showOnFirstSlide ? 0 : Math.min(1, deck.slides.length - 1)];
  useEffect(() => { dialog.current?.querySelector<HTMLInputElement>('input')?.focus(); }, []);
  function change(patch: Partial<Footer>) { setFooter(value => ({ ...value, ...patch })); setError(''); }
  async function apply() {
    if (busyRef.current) return;
    const parsed = footerSchema.safeParse(footer);
    if (!parsed.success) { setError('页脚需为一行，文字过长时请缩短或减小字号（8～24 pt）。'); return; }
    busyRef.current = true; setBusy(true);
    try { if (await onApply(parsed.data)) onClose(); else setError('页脚已变化或保存失败，请关闭后重新打开。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form className="image-crop-dialog footer-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="footer-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)'));
        const index = fields.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); }
      }
    }}>
      <header className="image-crop-header"><span><Hash size={18} /><strong id="footer-title">页码与页脚</strong></span><IconButton label="关闭页码与页脚" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="footer-dialog-body"><fieldset disabled={busy}>
        <label className="field-label" htmlFor="footer-text">页脚文字</label><input id="footer-text" className="field-input" maxLength={200} value={footer.text} onChange={event => change({ text: event.target.value })} />
        <label className="footer-checkbox"><input type="checkbox" checked={footer.showSlideNumber} onChange={event => change({ showSlideNumber: event.target.checked })} />显示幻灯片页码</label>
        <label className="footer-checkbox"><input type="checkbox" checked={footer.showOnFirstSlide} onChange={event => change({ showOnFirstSlide: event.target.checked })} />在首页显示</label>
        <div className="footer-format"><label>字号（pt）<input aria-label="页脚字号" className="field-input" type="number" min={8} max={24} value={footer.fontSizePt} onChange={event => change({ fontSizePt: Number(event.target.value) })} /></label><label>颜色<input aria-label="页脚颜色" type="color" value={footer.color} onChange={event => change({ color: event.target.value })} /></label></div>
        <p className="rich-text-help">单行页脚应用到整份演示文稿。页码随页面排序更新，隐藏首页时第二页仍显示 2。</p>
      </fieldset><div className="footer-dialog-preview"><span>第 {deck.slides.findIndex(s => s.id === sample.id) + 1} 页预览</span><SlideCanvas deck={{ ...deck, footer }} slide={sample} width={320} /><p className="rich-text-help">页脚在页面底部显示；可在此统一修改。</p></div></div>
      {error && <div className="image-crop-error" role="alert">{error}</div>}
      <footer className="image-crop-footer"><span>正文与对象位置保留。</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy}>{busy ? '正在应用…' : '全部应用'}</button></footer>
    </form>
  </div>;
}
