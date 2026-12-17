import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Crop, RefreshCw, X } from 'lucide-react';
import { fullCrop, imageFitLabels, imageUsesCameraExif, imageOptions, type Deck, type Element, type ImageCrop, type ImageOptions } from '@suslide/document';
import { assetImage } from './api.ts';
import { drawImageFrame } from './image.ts';
import { CommitField, IconButton } from './ui.tsx';

type Props = { deck: Deck; element: Element; onClose: () => void; onApply: (options: ImageOptions) => Promise<boolean> };
type Handle = 'move' | 'draw' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type Gesture = { handle: Handle; x: number; y: number; crop: ImageCrop };
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const precise = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const handles: [Handle, string][] = [['nw', '左上角'], ['n', '上边'], ['ne', '右上角'], ['e', '右边'], ['se', '右下角'], ['s', '下边'], ['sw', '左下角'], ['w', '左边']];

export function ImageCropDialog({ deck, element, onClose, onApply }: Props) {
  const original = imageOptions(element);
  const cameraExif = imageUsesCameraExif(element, Boolean(deck.pptxSource));
  const [crop, setCrop] = useState(original.crop), cropRef = useRef(crop);
  const [fit, setFit] = useState(original.fit), fitRef = useRef(fit);
  const [image, setImage] = useState<HTMLImageElement>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const [drawing, setDrawing] = useState(false);
  const workspace = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), sourceCanvas = useRef<HTMLCanvasElement>(null), previewCanvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDivElement>(null), gesture = useRef<Gesture | null>(null);
  const dpr = window.devicePixelRatio || 1;
  const previewScale = Math.min(200 / element.geometry.width, 140 / element.geometry.height);
  const preview = { width: element.geometry.width * previewScale, height: element.geometry.height * previewScale };
  function updateCrop(patch: Partial<ImageCrop>) {
    const c = cropRef.current;
    const x = clamp(patch.x ?? c.x, 0, .999), y = clamp(patch.y ?? c.y, 0, .999);
    const next = { x: precise(x), y: precise(y), width: precise(clamp(patch.width ?? c.width, .001, 1 - x)), height: precise(clamp(patch.height ?? c.height, .001, 1 - y)) };
    cropRef.current = next; setCrop(next); setError('');
  }
  function updateFit(value: ImageOptions['fit']) { fitRef.current = value; setFit(value); }
  useEffect(() => {
    let active = true;
    setImage(undefined);
    void assetImage(element.assetId!, cameraExif).then(value => { if (active) setImage(value); }).catch(() => { if (active) setError('原图加载失败，请关闭后重试'); });
    return () => { active = false; };
  }, [element.assetId, cameraExif]);
  useEffect(() => {
    if (!workspace.current || !image) return;
    const container = workspace.current;
    const resize = () => {
      if (!container.isConnected) return;
      const scale = Math.min((container.clientWidth - 32) / image.naturalWidth, (container.clientHeight - 32) / image.naturalHeight);
      setSize({ width: Math.max(1, image.naturalWidth * scale), height: Math.max(1, image.naturalHeight * scale) });
    };
    const observer = new ResizeObserver(resize); observer.observe(container); resize();
    return () => observer.disconnect();
  }, [image]);
  useLayoutEffect(() => {
    const context = sourceCanvas.current?.getContext('2d');
    if (!context || !image || !size.width) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.clearRect(0, 0, size.width, size.height); context.drawImage(image, 0, 0, size.width, size.height);
  }, [image, size, dpr]);
  useLayoutEffect(() => {
    const context = previewCanvas.current?.getContext('2d');
    if (!context || !image) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.clearRect(0, 0, preview.width, preview.height);
    drawImageFrame(context, image, { crop, fit, flipH: original.flipH, flipV: original.flipV }, preview);
  }, [image, crop, fit, preview.width, preview.height, dpr, original.flipH, original.flipV]);
  useEffect(() => { dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  function begin(handle: Handle, event: PointerEvent<HTMLElement>) {
    if (busyRef.current || !stage.current || !image || event.button !== 0) return;
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    event.preventDefault(); event.stopPropagation();
    const bounds = stage.current.getBoundingClientRect(), x = clamp((event.clientX - bounds.left) / bounds.width, 0, 1), y = clamp((event.clientY - bounds.top) / bounds.height, 0, 1);
    gesture.current = { handle, x, y, crop: { ...cropRef.current } };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (handle === 'draw') updateCrop({ x: Math.min(.999, x), y: Math.min(.999, y), width: .001, height: .001 });
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || !stage.current || busyRef.current) return;
    const bounds = stage.current.getBoundingClientRect(), x = clamp((event.clientX - bounds.left) / bounds.width, 0, 1), y = clamp((event.clientY - bounds.top) / bounds.height, 0, 1);
    const c = start.crop, dx = x - start.x, dy = y - start.y;
    if (start.handle === 'draw') { updateCrop({ x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.max(.001, Math.abs(x - start.x)), height: Math.max(.001, Math.abs(y - start.y)) }); return; }
    if (start.handle === 'move') { updateCrop({ x: clamp(c.x + dx, 0, 1 - c.width), y: clamp(c.y + dy, 0, 1 - c.height), width: c.width, height: c.height }); return; }
    let left = c.x, right = c.x + c.width, top = c.y, bottom = c.y + c.height;
    if (start.handle.includes('w')) left = clamp(c.x + dx, 0, right - .001);
    if (start.handle.includes('e')) right = clamp(c.x + c.width + dx, left + .001, 1);
    if (start.handle.includes('n')) top = clamp(c.y + dy, 0, bottom - .001);
    if (start.handle.includes('s')) bottom = clamp(c.y + c.height + dy, top + .001, 1);
    updateCrop({ x: left, y: top, width: right - left, height: bottom - top });
  }
  async function apply() {
    if (busyRef.current || !image) return;
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    busyRef.current = true; setBusy(true);
    try {
      if (await onApply({ crop: { ...cropRef.current }, fit: fitRef.current })) onClose();
      else setError('图片已变化或保存失败，请关闭后重新打开裁剪');
    } finally { busyRef.current = false; setBusy(false); }
  }
  return <div className="image-crop-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) onClose(); }}>
    <div className="image-crop-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="image-crop-title" onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); }
      if ((event.ctrlKey || event.metaKey) && ['Enter', 's'].includes(event.key)) { event.preventDefault(); void apply(); }
      if (event.key === 'Tab') {
        const fields = Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)'));
        const current = fields.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && current <= 0) || (!event.shiftKey && current === fields.length - 1)) { event.preventDefault(); fields[event.shiftKey ? fields.length - 1 : 0]?.focus(); }
      }
    }}>
      <header className="image-crop-header"><span><Crop size={18} /><strong id="image-crop-title">裁剪图片</strong></span><IconButton label="关闭图片裁剪" disabled={busy} onClick={onClose}><X size={18} /></IconButton></header>
      <div className="image-crop-toolbar"><button aria-pressed={drawing} disabled={busy || !image} onClick={() => setDrawing(!drawing)}><Crop size={14} /> 重新框选</button><button disabled={busy || !image} onClick={() => { updateCrop(fullCrop); updateFit('contain'); }}><RefreshCw size={14} /> 恢复完整原图</button><span>拖动边角调整，拖动中间移动裁剪区域</span></div>
      <div className="image-crop-body"><div className="image-crop-workspace" ref={workspace}>
        {!image ? <span className="image-crop-loading">{error || '正在载入原图…'}</span> : <div ref={stage} className={`image-crop-stage ${drawing ? 'drawing' : ''}`} style={{ width: size.width, height: size.height }}
          onPointerDownCapture={event => { if (drawing) begin('draw', event); }} onPointerDown={event => begin('draw', event)} onPointerMove={move}
          onPointerUp={() => { gesture.current = null; setDrawing(false); }} onPointerCancel={() => { gesture.current = null; setDrawing(false); }}>
          <canvas ref={sourceCanvas} width={Math.max(1, Math.round(size.width * dpr))} height={Math.max(1, Math.round(size.height * dpr))} style={{ width: size.width, height: size.height }} aria-label="原图裁剪画布" />
          <div className="image-crop-box" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }} onPointerDown={event => begin(event.shiftKey ? 'draw' : 'move', event)}>
            {handles.map(([handle, label]) => <button type="button" key={handle} className={`image-crop-handle ${handle}`} aria-label={`裁剪${label}`} disabled={busy} onPointerDown={event => begin(handle, event)} />)}
          </div>
        </div>}
      </div><aside className="image-crop-settings"><div className="section-title">裁剪区域</div><div className="property-grid">{(['x', 'y', 'width', 'height'] as const).map((key, index) => <label key={key}><span>{['左', '上', '宽', '高'][index]}（%）</span><CommitField label={`裁剪${key}百分比`} deck={deck} type="number" min={0} max={100} step={.1} value={Math.round(crop[key] * 100000) / 1000} disabled={busy} onCommit={value => { if (Number.isFinite(Number(value))) updateCrop({ [key]: Number(value) / 100 }); }} /></label>)}</div>
        <label className="field-label">图框显示方式</label><select aria-label="裁剪图框显示方式" value={fit} disabled={busy} onChange={event => updateFit(event.target.value as ImageOptions['fit'])}>{(['contain', 'cover', 'stretch'] as const).map(value => <option key={value} value={value}>{imageFitLabels[value]}</option>)}</select>
        <label className="field-label">图框预览</label><div className="image-crop-preview"><canvas ref={previewCanvas} width={Math.max(1, Math.round(preview.width * dpr))} height={Math.max(1, Math.round(preview.height * dpr))} style={{ width: preview.width, height: preview.height }} aria-label="裁剪后图框预览" /></div>
        {image && <p className="muted">原图 {image.naturalWidth} × {image.naturalHeight}</p>}
      </aside></div>
      {error && <div className="image-crop-error" role="alert">{error}</div>}
      <footer className="image-crop-footer"><span>保留原图，不改变图框。可随时重新裁剪。</span><button disabled={busy} onClick={onClose}>取消</button><button className="primary-button" disabled={busy || !image} onClick={() => { void apply(); }}>{busy ? '正在应用…' : '应用裁剪'}</button></footer>
    </div>
  </div>;
}
