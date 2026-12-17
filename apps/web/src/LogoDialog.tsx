import { useEffect, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { defaultLogoBox, logoSchema, type Deck, type Logo } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';
import { api } from './api.ts';
type Props = { deck: Deck; expectedUserId: string; onClose: () => void; onApply: (logo: Logo | null) => Promise<boolean> };
export function LogoDialog({ deck, expectedUserId, onClose, onApply }: Props) {
  const [logo, setLogo] = useState<Logo>(() => deck.logo ? structuredClone(deck.logo) : { assetId: '', box: { ...defaultLogoBox }, opacity: 1, showOnFirstSlide: true });
  const [name, setName] = useState(deck.logo ? '当前 Logo' : '尚未选择 Logo'), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const busyRef = useRef(false), file = useRef<HTMLInputElement>(null), dialog = useRef<HTMLFormElement>(null);
  const parsed = logoSchema.safeParse(logo), sample = deck.slides[logo.showOnFirstSlide ? 0 : Math.min(1, deck.slides.length - 1)];
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  function change(patch: Partial<Logo>) { setLogo(value => ({ ...value, ...patch })); setError(''); }
  async function upload(value?: File) {
    if (!value || busyRef.current) return;
    if (!['image/png', 'image/jpeg'].includes(value.type) || value.size > 5 * 1024 * 1024) { setError('请选择 5 MB 以内的 PNG/JPEG Logo。'); return; }
    busyRef.current = true; setBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(value); });
      const asset = await api('/api/assets', { method: 'POST', headers: { 'X-Mappt-User': expectedUserId }, body: JSON.stringify({ name: value.name, mime: value.type, data, deckId: deck.id }) });
      change({ assetId: asset.id }); setName(value.name);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Logo 上传失败'); }
    finally { busyRef.current = false; setBusy(false); if (file.current) file.current.value = ''; }
  }
  async function apply(remove = false) {
    if (busyRef.current) return;
    if (!remove && !parsed.success) { setError(logo.assetId ? '请检查图框尺寸与位置，Logo 图框必须在页面内。' : '请先选择 Logo 图片。'); return; }
    busyRef.current = true; setBusy(true);
    try { if (await onApply(remove ? null : parsed.data!)) onClose(); else setError('Logo 已变化或保存失败，请关闭后重新打开。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form ref={dialog} className="image-crop-dialog logo-dialog" role="dialog" aria-modal="true" aria-labelledby="logo-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation(); if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') { const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type=file])')); const index = fields.indexOf(document.activeElement as HTMLElement); if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); } }
    }}>
      <header className="image-crop-header"><span><ImagePlus size={18} /><strong id="logo-title">整稿 Logo</strong></span><IconButton label="关闭整稿 Logo" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="logo-dialog-body"><fieldset disabled={busy}>
        <input ref={file} type="file" accept="image/png,image/jpeg" hidden aria-label="Logo 图片文件" onChange={event => { void upload(event.target.files?.[0]); }} />
        <button type="button" className="logo-upload" onClick={() => file.current?.click()}><ImagePlus size={17} />{logo.assetId ? '替换 Logo' : '上传 Logo'}</button><p className="rich-text-help logo-name">{name}</p>
        <div className="property-grid">{(['x', 'y', 'width', 'height'] as const).map((key, i) => <label key={key} className="logo-number"><span>{['X', 'Y', '宽', '高'][i]}（px）</span><input className="field-input" type="number" aria-label={`Logo ${key}`} value={logo.box[key]} onChange={event => change({ box: { ...logo.box, [key]: Number(event.target.value) } })} /></label>)}</div>
        <label className="field-label" htmlFor="logo-opacity">不透明度（%）</label><input id="logo-opacity" className="field-input" type="number" min={0} max={100} value={Math.round(logo.opacity * 100)} onChange={event => change({ opacity: Number(event.target.value) / 100 })} />
        <label className="footer-checkbox"><input type="checkbox" checked={logo.showOnFirstSlide} onChange={event => change({ showOnFirstSlide: event.target.checked })} />在首页显示 Logo</label>
        <button type="button" className="text-action" onClick={() => change({ box: { ...defaultLogoBox } })}>恢复右上角位置</button>
      </fieldset><div className="logo-dialog-preview"><span>第 {deck.slides.findIndex(s => s.id === sample.id) + 1} 页预览</span><SlideCanvas deck={{ ...deck, ...(parsed.success ? { logo: parsed.data } : {}) }} slide={sample} width={360} /><p className="rich-text-help">完整显示原图并适应图框。一处设置，统一应用到整稿；正文对象不参与。</p></div></div>
      {error && <div className="image-crop-error" role="alert">{error}</div>}
      <footer className="image-crop-footer"><span>应用后可撤销。</span>{deck.logo && <button type="button" disabled={busy} onClick={() => { void apply(true); }}>移除整稿 Logo</button>}<button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy}>{busy ? '正在处理…' : '应用整稿 Logo'}</button></footer>
    </form>
  </div>;
}
