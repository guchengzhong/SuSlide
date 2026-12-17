import { useEffect, useRef, useState } from 'react';
import { Palette, X } from 'lucide-react';
import { applyBatch, dependenciesFor, themeOptions, themeSchema, themes, type Deck, type Operation, type Theme } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
import { IconButton } from './ui.tsx';

type Props = { deck: Deck; onClose: () => void; onApply: (theme: Theme) => Promise<boolean> };
export function ThemeDialog({ deck, onClose, onApply }: Props) {
  const [theme, setTheme] = useState<Theme>(() => structuredClone(themeOptions(deck)));
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const busyRef = useRef(false), dialog = useRef<HTMLFormElement>(null);
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  const parsed = themeSchema.safeParse(theme);
  const source = { ...deck, slides: [deck.slides[0]] };
  const ops: Operation[] = [{ type: 'setTheme', theme: parsed.success ? parsed.data : themeOptions(deck) }];
  const preview = applyBatch(source, { idempotencyKey: 'theme_preview', readSet: dependenciesFor(source, ops), ops }).deck;
  function change(value: Theme) { setTheme(value); setError(''); }
  async function apply() {
    if (busyRef.current) return;
    if (!parsed.success) { setError('请填写主题名称、有效颜色与字体名称。'); return; }
    busyRef.current = true; setBusy(true);
    try { if (await onApply(parsed.data)) onClose(); else setError('文稿已变化或保存失败，请关闭后重新打开主题。'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <form ref={dialog} className="image-crop-dialog theme-dialog" role="dialog" aria-modal="true" aria-labelledby="theme-title" onSubmit={event => { event.preventDefault(); void apply(); }} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)'));
        const index = fields.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); }
      }
    }}>
      <header className="image-crop-header"><span><Palette size={18} /><strong id="theme-title">整稿主题</strong></span><IconButton label="关闭整稿主题" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="theme-dialog-body"><fieldset disabled={busy}>
        <div className="theme-presets">{themes.map(preset => <button key={preset.name} type="button" aria-label={`主题${preset.name}`} aria-pressed={theme.name === preset.name} onClick={() => change(structuredClone(preset))}><span style={{ background: preset.colors.background, color: preset.colors.heading }}>Aa<i style={{ background: preset.colors.accent }} /></span>{preset.name}</button>)}</div>
        <label className="field-label" htmlFor="theme-name">主题名称</label><input id="theme-name" className="field-input" value={theme.name} maxLength={100} onChange={event => change({ ...theme, name: event.target.value })} />
        <div className="theme-colors">{(['background', 'heading', 'text', 'accent', 'softAccent'] as const).map((key, i) => <label key={key}><input type="color" aria-label={`主题${['背景', '标题', '正文', '强调', '浅色强调'][i]}颜色`} value={theme.colors[key]} onChange={event => change({ ...theme, colors: { ...theme.colors, [key]: event.target.value } })} /><span>{['背景', '标题', '正文', '强调', '浅色强调'][i]}</span></label>)}</div>
        {(['heading', 'body'] as const).map((key, i) => <label className="theme-font" key={key}><span>{i === 0 ? '标题字体' : '正文字体'}</span><input className="field-input" aria-label={i === 0 ? '主题标题字体' : '主题正文字体'} list="theme-fonts" value={theme.fonts[key]} maxLength={100} onChange={event => change({ ...theme, fonts: { ...theme.fonts, [key]: event.target.value } })} /></label>)}<datalist id="theme-fonts"><option value="Noto Sans CJK SC" /><option value="Arial" /></datalist>
      </fieldset><div className="theme-preview"><span>当前文稿第 1 页预览</span><SlideCanvas deck={preview} slide={preview.slides[0]} width={360} /><p className="rich-text-help">统一更新采用主题样式的内容。手工设置的颜色、字体与锁定对象会保留。新内容继承当前主题。</p></div></div>
      {error && <div className="image-crop-error" role="alert">{error}</div>}
      <footer className="image-crop-footer"><span>应用后可一次撤销。</span><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={busy}>{busy ? '正在应用…' : '应用整稿主题'}</button></footer>
    </form>
  </div>;
}
