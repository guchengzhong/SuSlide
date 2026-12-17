import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Maximize2, Monitor, Pause, Play, RotateCcw, Square, X } from 'lucide-react';
import type { Deck, Slide } from '@suslide/document';
import { SlideCanvas } from './Canvas.tsx';
function Preview({ deck, slide }: { deck: Deck; slide?: Slide }) {
  const frame = useRef<HTMLDivElement>(null), [width,setWidth] = useState(320);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWidth(Math.max(1,Math.floor(Math.min(e.contentRect.width,e.contentRect.height*16/9))))); if (frame.current) o.observe(frame.current); return () => o.disconnect(); }, []);
  return <div className="presenter-preview" ref={frame}>{slide ? <SlideCanvas deck={deck} slide={slide} width={width}/> : <span>已是最后一页</span>}</div>;
}
const clock = (ms: number) => { const s = Math.floor(ms/1000); return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n => String(n).padStart(2,'0')).join(':'); };
function PresenterTimer() {
  const [timer, setTimer] = useState(() => ({ running: true, elapsed: 0, started: Date.now() }));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!timer.running) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timer.running]);
  const elapsed = timer.elapsed + (timer.running ? Math.max(0, now - timer.started) : 0);
  function toggle() {
    const time = Date.now();
    setNow(time);
    setTimer(t => t.running
      ? { running: false, elapsed: t.elapsed + time - t.started, started: time }
      : { ...t, running: true, started: time });
  }
  function reset() {
    const time = Date.now();
    setNow(time);
    setTimer(t => ({ ...t, elapsed: 0, started: time }));
  }
  return <>
    <span className="presenter-timer" aria-label="演讲计时">{clock(elapsed)}</span>
    <button aria-label={timer.running ? '暂停计时' : '继续计时'} onClick={toggle}>{timer.running ? <Pause size={15}/> : <Play size={15}/>}</button>
    <button aria-label="重置计时" onClick={reset}><RotateCcw size={15}/></button>
  </>;
}
export function PresenterView({ deck, initialIndex, onClose }: { deck: Deck; initialIndex: number; onClose: () => void }) {
  const [index,setIndex] = useState(Math.max(0,Math.min(initialIndex,deck.slides.length-1))), [black,setBlack] = useState(false), [audience,setAudience] = useState<Window|null>(null), [audienceSize,setAudienceSize] = useState({width:1280,height:720}), [message,setMessage] = useState('');
  const [audienceReady,setAudienceReady] = useState(false);
  const dialog = useRef<HTMLDivElement>(null), audienceRef = useRef<Window|null>(null);
  const slide = deck.slides[index];
  // Keep speaker text out of the audience render's data as well as its DOM.
  const audienceDeck = useMemo(() => ({ ...deck, slides: deck.slides.map(({notes,...s}) => s) }), [deck]);
  useEffect(() => { dialog.current?.focus(); return () => { audienceRef.current?.close(); }; }, []);
  function step(offset: number) { setIndex(i => Math.max(0,Math.min(deck.slides.length-1,i+offset))); }
  function keyboard(e: KeyboardEvent | ReactKeyboardEvent) {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return;
    if (['ArrowRight','ArrowDown','PageDown',' '].includes(e.key)) { e.preventDefault(); step(1); }
    else if (['ArrowLeft','ArrowUp','PageUp'].includes(e.key)) { e.preventDefault(); step(-1); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); setIndex(e.key === 'Home' ? 0 : deck.slides.length-1); }
    else if (e.key.toLowerCase() === 'b') { e.preventDefault(); setBlack(v => !v); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  }
  useEffect(() => {
    if (!audience) return;
    const resize = () => setAudienceSize({width:audience.innerWidth,height:audience.innerHeight}), close = () => { audienceRef.current=null; setAudience(null); }, key = (e: KeyboardEvent) => keyboard(e);
    resize(); audience.addEventListener('resize',resize); audience.addEventListener('keydown',key); audience.addEventListener('beforeunload',close);
    const poll = setInterval(() => { if (audience.closed) close(); },1000);
    return () => { clearInterval(poll); audience.removeEventListener('resize',resize); audience.removeEventListener('keydown',key); audience.removeEventListener('beforeunload',close); };
  }, [audience,onClose]);
  function openAudience() {
    if (audienceRef.current && !audienceRef.current.closed) { audienceRef.current.focus(); return; }
    const child = window.open('','','popup,width=1280,height=800');
    if (!child) { setMessage('观众窗口被浏览器拦截，请允许本地页面弹窗后重试。'); return; }
    child.document.title = `${deck.title} · 观众放映`;
    child.document.body.replaceChildren();
    for (const node of document.querySelectorAll('style,link[rel="stylesheet"]')) child.document.head.append(node.cloneNode(true));
    const style = child.document.createElement('style'); style.textContent = 'html,body{margin:0;min-width:0;height:100%;background:#000;color:white;font:13px sans-serif}*{box-sizing:border-box}.audience-stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}.audience-fullscreen{position:fixed;bottom:12px;right:12px;display:flex;align-items:center;gap:5px;color:#ddd;background:#222b;border:1px solid #555;padding:6px 9px;cursor:pointer;opacity:0}.audience-stage:hover .audience-fullscreen,.audience-fullscreen:focus{opacity:1}'; child.document.head.append(style);
    audienceRef.current=child; setAudienceReady(false); setAudience(child); setMessage('');
    void Promise.all([child.document.fonts.load('400 16px "Noto Sans CJK SC"'),child.document.fonts.load('700 16px "Noto Sans CJK SC"')]).then(() => { if (audienceRef.current===child && !child.closed) setAudienceReady(true); }).catch(() => { if (!child.closed) {setAudienceReady(true);setMessage('观众窗口使用浏览器可用字体，请检查显示效果。');} });
  }
  const target = audience?.document.body;
  return <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="演讲者视图" className="presenter-view" onKeyDown={e => { if ((e.target as HTMLElement).ownerDocument === document) { e.stopPropagation(); keyboard(e); if (e.key==='Tab') { const fields=Array.from(dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),select')),i=fields.indexOf(document.activeElement as HTMLElement); if(e.shiftKey&&i<=0||!e.shiftKey&&i===fields.length-1){e.preventDefault();fields[e.shiftKey?fields.length-1:0]?.focus();} } } }}>
    <header><div><Monitor size={20}/><strong>演讲者视图</strong><span>{deck.title} · 已保存版本 {deck.revision}</span></div><div><button onClick={openAudience}><Monitor size={15}/>{audience ? '定位观众窗口' : '打开观众窗口'}</button><button aria-pressed={black} onClick={() => setBlack(v => !v)}><Square size={14}/>{black ? '恢复观众画面' : '观众黑屏'}</button><button onClick={onClose}><X size={17}/>退出演讲者视图</button></div></header>
    {message && <div className="presenter-message" role="alert">{message}</div>}
    <div className="presenter-body"><section className="presenter-current" aria-label="当前放映页面"><h3>当前页面 · {index+1} / {deck.slides.length}{black && <span>观众窗口已黑屏</span>}</h3><Preview deck={deck} slide={slide}/><div className="presenter-navigation"><button aria-label="演讲者上一页" disabled={index===0} onClick={() => step(-1)}><ChevronLeft size={22}/></button><select aria-label="演讲者跳转页面" value={index} onChange={e => setIndex(Number(e.target.value))}>{deck.slides.map((s,i) => <option key={s.id} value={i}>{i+1} · {s.name}</option>)}</select><button aria-label="演讲者下一页" disabled={index===deck.slides.length-1} onClick={() => step(1)}><ChevronRight size={22}/></button></div></section>
    <aside className="presenter-sidebar"><section className="presenter-next" aria-label="下一页预览"><h3>下一页{deck.slides[index+1] ? ` · ${index+2}` : ''}</h3><Preview deck={deck} slide={deck.slides[index+1]}/></section><section className="presenter-notes"><h3>演讲者备注</h3><div role="region" aria-label="当前页演讲者备注">{slide.notes || '这一页暂无备注。'}</div></section></aside></div>
    <footer><PresenterTimer/><span>方向键翻页 · B 黑屏 · Esc 退出</span><span>{audience ? '观众窗口已连接' : '打开观众窗口后可移至另一块屏幕'}</span></footer>
    {target && createPortal(<div className="audience-stage" aria-label="观众放映画面" data-slide-id={slide.id} data-black={black}>{!black && audienceReady && <SlideCanvas deck={audienceDeck} slide={audienceDeck.slides[index]} width={Math.max(1,Math.floor(Math.min(audienceSize.width,audienceSize.height*16/9)))}/>}<button className="audience-fullscreen" aria-label="观众窗口全屏" onClick={() => { void audience.document.documentElement.requestFullscreen().catch(() => setMessage('请在观众窗口内允许浏览器进入全屏。')); }}><Maximize2 size={14}/>全屏</button></div>,target)}
  </div>;
}
