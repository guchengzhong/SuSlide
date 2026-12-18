import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { listMarkers, normalizeParagraphs, resolveRunStyle, sameRunStyle, scriptFontScale, textParagraphs, type Element, type RunStyle, type Style, type TextParagraph } from '@suslide/document';

export type ParagraphCommand = 'bullet' | 'number' | 'indent' | 'outdent';
export type TextEditorHandle = { paragraphs: () => TextParagraph[]; changed: () => boolean; style: (patch: Partial<Style>) => void; paragraph: (command: ParagraphCommand) => void; history: (redo: boolean) => void };
type Props = {
  element: Element;
  scale: number;
  onFinish: (save: boolean) => void;
  onSelectionStyle: (style: Partial<Style>) => void;
  onChangeDraft?: (paragraphs: TextParagraph[], changed: boolean) => void;
};
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const precise = (value: number) => Math.round(value * 1000) / 1000;
function hexColor(value: string) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toUpperCase();
  const rgb = value.match(/\d+/g);
  return rgb && rgb.length >= 3 ? '#' + rgb.slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase() : undefined;
}
export function html(paragraphs: TextParagraph[], element: Pick<Element, 'style'>, scale: number) {
  const markers = listMarkers(paragraphs), pixels = (pt: number) => pt * 96 / 72 * scale;
  const indent = (content: string, points: number) => {
    const steps = Array.from({ length: Math.floor(points / 18) }, () => 18), remainder = precise(points % 18);
    if (remainder) steps.unshift(remainder);
    return steps.reduceRight((body, step) => `<blockquote data-model-indent="true" style="margin:0 0 0 ${pixels(step)}px;border:none;padding:0">${body}</blockquote>`, content);
  };
  return paragraphs.map((p, index) => {
    const runs = p.runs.map(run => {
      const s = resolveRunStyle(element, run.style);
      const css = `font-family:${JSON.stringify(s.fontFamily)};font-size:${pixels(s.fontSizePt)}px;font-weight:${s.bold ? 700 : 400};font-style:${s.italic ? 'italic' : 'normal'};text-decoration:${s.underline ? 'underline' : 'none'};color:${s.color}`;
      const text = escape(run.text).replaceAll('\n', '<br>');
      const tag = s.baseline && s.baseline < 0 ? 'sub' : 'sup';
      const body = s.baseline
        ? `<${tag} data-baseline="${s.baseline}" data-font-size-pt="${s.fontSizePt}" style="${escape(`font-size:${scriptFontScale * 100}%;line-height:0;position:relative;vertical-align:baseline;top:${Math.round(-s.baseline / scriptFontScale) / 100000}em`)}">${text}</${tag}>`
        : text;
      return `<span${run.field === 'slideNumber' ? ` data-slide-number="${escape(run.text)}"` : ''} style="${escape(css)}">${body}</span>`;
    }).join('');
    const paragraphSize = Math.max(...p.runs.map(run => resolveRunStyle(element, run.style).fontSizePt));
    const css = `margin:0;margin-bottom:${pixels(p.spaceAfterPt ?? 0)}px;font-size:${pixels(paragraphSize)}px;line-height:${p.lineHeight ?? element.style.lineHeight ?? 1.2};text-align:${p.align ?? element.style.align}`;
    const content = p.runs.some(run => run.text.length) ? runs : runs + '<br>';
    if (p.list) {
      const tag = p.list === 'number' ? 'ol' : 'ul';
      return indent(`<${tag}${p.list === 'number' ? ` start="${Number.parseInt(markers[index])}"` : ''} data-model-list="true" style="margin:0;padding-left:${pixels(((p.level ?? 0) + 1) * 18)}px"><li data-level="${p.level ?? 0}" style="${css}">${content}</li></${tag}>`, p.indentPt ?? 0);
    }
    return indent(`<div style="${css}">${content}</div>`, p.indentPt ?? 0);
  }).join('');
}

export function readParagraphs(root: HTMLElement, scale: number): TextParagraph[] {
  const result: TextParagraph[] = [];
  let current: TextParagraph = { runs: [] };
  const points = (value: string) => precise(Number.parseFloat(value) * 72 / 96 / scale);
  const flush = (force = false) => {
    if (current.runs.length || force) result.push({ ...current, runs: current.runs.length ? current.runs : [{ text: '' }] });
    const { runs, ...options } = current;
    current = { ...options, runs: [] };
  };
  const append = (text: string, style: RunStyle, field?: 'slideNumber') => {
    const cleaned = { ...style };
    if (!cleaned.baseline) delete cleaned.baseline;
    const previous = current.runs.at(-1), format = Object.keys(cleaned).length ? cleaned : undefined;
    if (previous && !previous.field && !field && sameRunStyle(previous.style, format)) previous.text += text;
    else current.runs.push({ text, ...(field ? {field} : {}), ...(format ? { style: { ...format } } : {}) });
  };
  function walk(node: Node, inherited: RunStyle, paragraph: Omit<TextParagraph, 'runs'>, list?: 'bullet' | 'number', depth = 0, slideHolder?: HTMLElement) {
    if (node.nodeType === 3) {
      const lines = (node.textContent ?? '').replaceAll('\u200B', '').split('\n');
      const holder = (node.parentElement?.closest?.('[data-slide-number]') as HTMLElement | null | undefined) ?? slideHolder;
      const expected = holder?.getAttribute('data-slide-number');
      const field = holder && expected !== null && expected === holder.textContent && holder.textContent === node.textContent ? 'slideNumber' : undefined;
      lines.forEach((text, index) => { if (index) flush(true); append(text, inherited, field); });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const style = { ...inherited }, css = el.style, tag = el.tagName.toUpperCase();
    const nextHolder = el.getAttribute('data-slide-number') !== null ? el : slideHolder;
    if (['B', 'STRONG'].includes(tag)) style.bold = true;
    if (['I', 'EM'].includes(tag)) style.italic = true;
    if (tag === 'U') style.underline = true;
    if (tag === 'SUP') style.baseline = style.baseline && style.baseline > 0 ? style.baseline : 30000;
    if (tag === 'SUB') style.baseline = style.baseline && style.baseline < 0 ? style.baseline : -25000;
    const rawBaseline = el.getAttribute('data-baseline');
    if (rawBaseline !== null && rawBaseline.trim() !== '') {
      const value = Math.max(-100000, Math.min(100000, Math.round(Number(rawBaseline))));
      if (Number.isFinite(value)) {
        if (value) style.baseline = value;
        else delete style.baseline;
      }
    } else if (css.verticalAlign === 'super') style.baseline = style.baseline && style.baseline > 0 ? style.baseline : 30000;
    else if (css.verticalAlign === 'sub') style.baseline = style.baseline && style.baseline < 0 ? style.baseline : -25000;
    if (css.fontWeight) style.bold = css.fontWeight === 'bold' || Number.parseInt(css.fontWeight) >= 600;
    if (css.fontStyle) style.italic = css.fontStyle === 'italic';
    if (css.textDecoration || css.textDecorationLine) style.underline = (css.textDecorationLine || css.textDecoration).includes('underline');
    const rawSize = el.getAttribute('data-font-size-pt');
    if (rawSize !== null && rawSize.trim() !== '' && Number.isFinite(Number(rawSize))) style.fontSizePt = Math.min(144, Math.max(6, precise(Number(rawSize))));
    else if (css.fontSize && css.fontSize.endsWith('px')) style.fontSizePt = Math.min(144, Math.max(6, points(css.fontSize)));
    if (css.fontFamily) style.fontFamily = css.fontFamily.replace(/^["']|["']$/g, '');
    const color = hexColor(css.color || (tag === 'FONT' ? el.getAttribute('color') ?? '' : ''));
    if (color) style.color = color;
    if (tag === 'BR') { if (el.parentNode && Array.from(el.parentNode.childNodes).length === 1) append('', style); else flush(true); return; }
    if (tag === 'UL' || tag === 'OL') {
      flush();
      for (const child of Array.from(el.childNodes)) walk(child, style, paragraph, tag === 'OL' ? 'number' : 'bullet', depth + 1, nextHolder);
      flush(); current = { ...paragraph, runs: [] }; return;
    }
    const block = ['DIV', 'P', 'LI', 'BLOCKQUOTE'].includes(tag);
    const options = { ...paragraph };
    if (['left', 'center', 'right'].includes(css.textAlign)) options.align = css.textAlign as TextParagraph['align'];
    if (css.lineHeight && /^\d*\.?\d+$/.test(css.lineHeight)) options.lineHeight = Math.min(3, Math.max(.8, Number(css.lineHeight)));
    if (css.marginLeft && points(css.marginLeft) > 0) options.indentPt = Math.min(144, (options.indentPt ?? 0) + points(css.marginLeft));
    if (css.marginBottom && points(css.marginBottom) > 0) options.spaceAfterPt = Math.min(72, points(css.marginBottom));
    if (tag === 'LI' && list) { options.list = list; options.level = Math.min(4, Math.max(0, Number(el.getAttribute('data-level') ?? 0) + depth - 1)); }
    const before = result.length;
    if (block) { flush(); current = { ...options, runs: [] }; }
    for (const child of Array.from(el.childNodes)) walk(child, style, options, list, depth, nextHolder);
    if (block) { flush(result.length === before); current = { ...paragraph, runs: [] }; }
  }
  for (const child of Array.from(root.childNodes)) walk(child, {}, {});
  flush();
  return result.length ? result : [{ runs: [{ text: '' }] }];
}

export const TextEditor = forwardRef<TextEditorHandle, Props>(function TextEditor({ element, scale, onFinish, onSelectionStyle, onChangeDraft }, ref) {
  const root = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const initial = useRef('');
  const currentScale = useRef(scale);
  const initialHtml = useRef(html(textParagraphs(element), element, scale));
  const initialSet = useRef(false);
  const composing = useRef(false);
  function emitDraft() {
    if (!onChangeDraft || !root.current) return;
    const next = normalizeParagraphs(readParagraphs(root.current, currentScale.current), element);
    onChangeDraft(next, JSON.stringify(next) !== initial.current);
  }
  function reportSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !root.current?.contains(selection.anchorNode)) return;
    savedRange.current = selection.getRangeAt(0).cloneRange();
    const anchor = selection.anchorNode instanceof HTMLElement ? selection.anchorNode : selection.anchorNode?.parentElement;
    if (!anchor) return;
    const s = getComputedStyle(anchor), color = hexColor(s.color);
    const sized = anchor.closest<HTMLElement>('[data-font-size-pt]');
    const script = anchor.closest<HTMLElement>('sup,sub,[data-baseline]');
    const sizeTarget = script?.parentElement && root.current.contains(script.parentElement) ? script.parentElement : anchor;
    const lineTarget = script ? (anchor.closest<HTMLElement>('div,p,li') ?? sizeTarget) : anchor, ls = getComputedStyle(lineTarget);
    const fontSizePt = sized && Number.isFinite(Number(sized.getAttribute('data-font-size-pt')))
      ? precise(Number(sized.getAttribute('data-font-size-pt')))
      : precise(Number.parseFloat(getComputedStyle(sizeTarget).fontSize) * 72 / 96 / currentScale.current);
    onSelectionStyle({ fontFamily: s.fontFamily.replace(/^["']|["']$/g, ''), fontSizePt,
      bold: document.queryCommandState('bold'), italic: document.queryCommandState('italic'), underline: document.queryCommandState('underline'),
      ...(color ? { color } : {}), lineHeight: Number.isFinite(Number.parseFloat(ls.lineHeight)) ? precise(Number.parseFloat(ls.lineHeight) / Number.parseFloat(ls.fontSize)) : element.style.lineHeight ?? 1.2,
      align: ['left', 'center', 'right'].includes(s.textAlign) ? s.textAlign as Style['align'] : element.style.align });
  }
  function restoreRange() {
    root.current?.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (savedRange.current && root.current?.contains(savedRange.current.commonAncestorContainer)) {
      selection?.removeAllRanges(); selection?.addRange(savedRange.current);
    }
  }
  function normalizeLists() {
    for (const list of root.current!.querySelectorAll<HTMLElement>('ul:not([data-model-list]),ol:not([data-model-list])')) {
      list.style.margin = '0'; list.style.paddingLeft = `${24 * currentScale.current}px`;
    }
    for (const block of root.current!.querySelectorAll<HTMLElement>('blockquote:not([data-model-indent])')) {
      block.style.margin = `0 0 0 ${24 * currentScale.current}px`; block.style.border = 'none'; block.style.padding = '0'; block.dataset.modelIndent = 'true';
    }
    // A paragraph's inherited font must not keep a previous larger line box after resizing its runs.
    for (const block of root.current!.querySelectorAll<HTMLElement>('div,p,li')) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let node: Node | null, size = 0;
      while ((node = walker.nextNode())) if (node.textContent && node.parentElement?.closest('div,p,li') === block) {
        const sized = node.parentElement.closest<HTMLElement>('[data-font-size-pt]');
        const holder = node.parentElement.closest<HTMLElement>('sup,sub,[data-baseline]');
        const target = holder?.parentElement && block.contains(holder.parentElement) ? holder.parentElement : node.parentElement;
        const px = sized && block.contains(sized) && Number.isFinite(Number(sized.getAttribute('data-font-size-pt')))
          ? Number(sized.getAttribute('data-font-size-pt')) * 96 / 72 * currentScale.current
          : Number.parseFloat(getComputedStyle(target).fontSize);
        size = Math.max(size, px);
      }
      if (size > 0) block.style.fontSize = `${size}px`;
    }
  }
  useLayoutEffect(() => {
    if (!initialSet.current) {
      initial.current = JSON.stringify(normalizeParagraphs(readParagraphs(root.current!, scale), element)); initialSet.current = true;
      root.current!.focus();
      const range = document.createRange(); range.selectNodeContents(root.current!); range.collapse(false);
      window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range); savedRange.current = range;
    } else if (currentScale.current !== scale) {
      const paragraphs = readParagraphs(root.current!, currentScale.current);
      root.current!.innerHTML = html(paragraphs, element, scale);
      currentScale.current = scale;
    }
  }, [scale]);
  useEffect(() => {
    document.addEventListener('selectionchange', reportSelection);
    return () => document.removeEventListener('selectionchange', reportSelection);
  });
  function hasExpandedSelection() {
    const selection = window.getSelection();
    return Boolean(
      selection &&
        selection.rangeCount > 0 &&
        !selection.isCollapsed &&
        root.current?.contains(selection.anchorNode) &&
        root.current?.contains(selection.focusNode),
    );
  }
  function applyInlineShortcut(kind: 'bold' | 'italic' | 'underline') {
    if (!root.current || !hasExpandedSelection()) return;
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand(kind, false);
    if (kind === 'underline' && element.style.underline && !document.queryCommandState('underline')) {
      const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
      if (range) {
        for (const span of root.current.querySelectorAll<HTMLElement>('span')) {
          if (range.intersectsNode(span) && !span.style.textDecoration && !span.style.textDecorationLine) {
            span.style.textDecoration = 'none';
          }
        }
      }
    }
    normalizeLists();
    reportSelection();
    emitDraft();
  }
  function applyAlignShortcut(align: 'left' | 'center' | 'right') {
    const selection = window.getSelection();
    if (!root.current || !selection?.rangeCount || !root.current.contains(selection.anchorNode)) return;
    document.execCommand('styleWithCSS', false, 'true');
    if (!root.current.querySelector('div,p,li')) document.execCommand('formatBlock', false, 'div');
    document.execCommand(({ left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' } as const)[align], false);
    normalizeLists();
    reportSelection();
    emitDraft();
  }
  useImperativeHandle(ref, () => ({
    paragraphs: () => normalizeParagraphs(readParagraphs(root.current!, currentScale.current), element),
    changed: () => JSON.stringify(normalizeParagraphs(readParagraphs(root.current!, currentScale.current), element)) !== initial.current,
    style: patch => {
      restoreRange(); document.execCommand('styleWithCSS', false, 'true');
      const command = (name: string, value?: string) => document.execCommand(name, false, value);
      if (patch.bold !== undefined && document.queryCommandState('bold') !== patch.bold) command('bold');
      if (patch.italic !== undefined && document.queryCommandState('italic') !== patch.italic) command('italic');
      if (patch.underline !== undefined && document.queryCommandState('underline') !== patch.underline) command('underline');
      if (patch.fontFamily) command('fontName', patch.fontFamily);
      if (patch.color) command('foreColor', patch.color);
      if (patch.fontSizePt !== undefined && Number.isFinite(patch.fontSizePt)) {
        const pt = Math.min(144, Math.max(6, patch.fontSizePt)), px = pt * 96 / 72 * currentScale.current;
        command('fontSize', '7');
        for (const span of root.current!.querySelectorAll<HTMLElement>('font[size="7"],span[style*="xxx-large"]')) {
          const script = span.closest<HTMLElement>('sup,sub,[data-baseline]');
          span.style.fontSize = `${script ? px * scriptFontScale : px}px`; span.removeAttribute('size');
          if (script) span.setAttribute('data-font-size-pt', String(pt));
          for (const child of span.querySelectorAll<HTMLElement>('[data-font-size-pt]')) child.setAttribute('data-font-size-pt', String(pt));
        }
      }
      if (patch.align) {
        if (!root.current!.querySelector('div,p,li')) command('formatBlock', 'div');
        command(({ left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' })[patch.align]);
      }
      if (patch.lineHeight !== undefined) {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
        let blocks = Array.from(root.current!.querySelectorAll<HTMLElement>('div,p,li')).filter(block => range?.intersectsNode(block));
        if (!blocks.length) { command('formatBlock', 'div'); blocks = Array.from(root.current!.querySelectorAll<HTMLElement>('div,p,li')); }
        for (const block of blocks) if (!blocks.some(child => child !== block && block.contains(child))) block.style.lineHeight = String(patch.lineHeight);
      }
      normalizeLists(); reportSelection(); emitDraft();
    },
    paragraph: command => {
      restoreRange();
      document.execCommand(({ bullet: 'insertUnorderedList', number: 'insertOrderedList', indent: 'indent', outdent: 'outdent' })[command]);
      normalizeLists(); reportSelection(); emitDraft();
    },
    history: redo => { restoreRange(); document.execCommand(redo ? 'redo' : 'undo'); normalizeLists(); reportSelection(); emitDraft(); },
  }));
  const g = element.geometry, s = element.style;
  const style: CSSProperties = { left: g.x * scale, top: g.y * scale, width: g.width * scale, height: g.height * scale,
    fontSize: s.fontSizePt * 96 / 72 * scale, fontFamily: s.fontFamily, fontWeight: s.bold ? 700 : 400,
    fontStyle: s.italic ? 'italic' : 'normal', lineHeight: s.lineHeight ?? 1.2, textAlign: s.align,
    color: s.color, background: 'transparent', transform: `rotate(${g.rotation}deg)`, display: 'flex', flexDirection: 'column',
    justifyContent: s.valign === 'middle' ? 'center' : s.valign === 'bottom' ? 'flex-end' : 'flex-start' };
  return <div className="canvas-text-input rich-text-shell" style={style} onMouseDown={event => { if (event.target === event.currentTarget) root.current?.focus(); }}><div ref={root} className="rich-text-editor" role="textbox" aria-label="画布文字编辑" aria-multiline="true"
    contentEditable suppressContentEditableWarning spellCheck={false} dangerouslySetInnerHTML={{ __html: initialHtml.current }}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; normalizeLists(); reportSelection(); emitDraft(); }}
    onInput={() => { if (!composing.current) { normalizeLists(); reportSelection(); } emitDraft(); }}
    onPaste={event => { event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); }}
    onBlur={event => { if (!(event.relatedTarget instanceof HTMLElement) || !event.relatedTarget.closest('.office-ribbon,.quick-access')) onFinish(true); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onFinish(false); return; }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); onFinish(true); return; }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const key = event.key.toLowerCase();
        if (key === 'b' || key === 'i' || key === 'u') {
          event.preventDefault();
          event.stopPropagation();
          applyInlineShortcut(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline');
          return;
        }
        if (key === 'l' || key === 'e' || key === 'r') {
          event.preventDefault();
          event.stopPropagation();
          applyAlignShortcut(key === 'l' ? 'left' : key === 'e' ? 'center' : 'right');
        }
      }
    }} /></div>;
});
