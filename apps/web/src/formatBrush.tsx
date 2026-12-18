import { useEffect, useState } from 'react';
import { Paintbrush } from 'lucide-react';
import { hasTextBody, type Deck, type Element, type Operation, type RunStyle, type Slide, type Style } from '@suslide/document';

const runKeys = ['fontFamily', 'fontSizePt', 'color', 'bold', 'italic', 'underline'] as const;
const textKeys = [...runKeys, 'align', 'lineHeight', 'valign'] as const;
const fillKeys = ['fill', 'fillOpacity'] as const;
const strokeKeys = ['stroke', 'strokeWidth', 'strokeOpacity'] as const;
type FormatKey = typeof textKeys[number] | typeof fillKeys[number] | typeof strokeKeys[number];
type FormatPatch = Partial<Pick<Style, FormatKey>>;
const outlineTypes = new Set(['rect', 'roundRect', 'ellipse', 'triangle', 'path', 'line']);

function canFormat(item: Element) {
  return !item.locked && !item.hidden && (hasTextBody(item.type) || outlineTypes.has(item.type));
}
function keysFor(item: Element): FormatKey[] {
  if (!canFormat(item)) return [];
  const keys: FormatKey[] = hasTextBody(item.type) ? [...textKeys] : [];
  if (outlineTypes.has(item.type)) {
    if (item.type !== 'line') keys.push(...fillKeys);
    keys.push(...strokeKeys);
  }
  return keys;
}

const defaults = { italic: false, underline: false, valign: 'top', lineHeight: 1.2, fillOpacity: 1, strokeOpacity: 1 } as const;
function baseStyle(item: Element): Style { return { ...defaults, ...item.style }; }

export type FormatSelection = {
  style: FormatPatch;
  mixed: Set<FormatKey>;
  textCount: number;
  fillCount: number;
  strokeCount: number;
  skipped: number;
};

// Resolve the actual paragraph and run overrides, so a mixed selection never
// displays the first object's font or colour as a shared value.
export function deriveFormatSelection(elements: readonly Element[]): FormatSelection {
  const summary: FormatSelection = { style: {}, mixed: new Set(), textCount: 0, fillCount: 0, strokeCount: 0, skipped: 0 };
  const { style, mixed } = summary;
  function collect(key: FormatKey, value: Style[FormatKey]) {
    if (mixed.has(key)) return;
    if (typeof value === 'string' && value.startsWith('#')) value = value.toUpperCase();
    if (!(key in style)) Object.assign(style, { [key]: value });
    else if (style[key] !== value) {
      delete style[key];
      mixed.add(key);
    }
  }
  for (const item of elements) {
    const keys = keysFor(item);
    if (!keys.length) { summary.skipped++; continue; }
    if (keys.includes('color')) summary.textCount++;
    if (keys.includes('fill')) summary.fillCount++;
    if (keys.includes('stroke')) summary.strokeCount++;
    const base = baseStyle(item);
    for (const key of keys) {
      if (item.paragraphs?.length && (key === 'align' || key === 'lineHeight')) {
        for (const para of item.paragraphs) collect(key, para[key] ?? base[key]);
      } else if (item.paragraphs?.length && runKeys.some(k => k === key)) {
        for (const para of item.paragraphs) {
          for (const run of para.runs) collect(key, run.style?.[key as keyof RunStyle] ?? base[key]);
        }
      } else collect(key, base[key]);
    }
  }
  return summary;
}

// Only clear local overrides for fields explicitly changed. Preserve all
// others, including bullet levels, slide-number fields and superscripts.
export function buildBatchStyleOps(slide: Slide, selectedIds: readonly string[], patch: FormatPatch): Operation[] {
  const ids = new Set(selectedIds);
  const ops: Operation[] = [];
  for (const item of slide.elements) {
    if (!ids.has(item.id)) continue;
    const fields = keysFor(item).filter(k => patch[k] !== undefined);
    if (!fields.length) continue;
    const target = { slideId: slide.id, objectId: item.id };
    const base = baseStyle(item);
    const changed = fields.filter(k => patch[k] !== base[k]);
    if (changed.length) {
      const style = Object.fromEntries(changed.map(k => [k, patch[k]]));
      ops.push({ type: 'setStyle', ...target, style });
    }
    if (!item.paragraphs?.length || !hasTextBody(item.type)) continue;
    let dirty = false;
    const paragraphs = structuredClone(item.paragraphs);
    for (const para of paragraphs) {
      if (patch.align !== undefined && para.align !== undefined) { delete para.align; dirty = true; }
      if (patch.lineHeight !== undefined && para.lineHeight !== undefined) { delete para.lineHeight; dirty = true; }
      for (const run of para.runs) {
        if (!run.style) continue;
        for (const key of runKeys) {
          if (patch[key] !== undefined && run.style[key] !== undefined) {
            delete run.style[key];
            dirty = true;
          }
        }
        if (!Object.keys(run.style).length) delete run.style;
      }
    }
    if (dirty) ops.push({ type: 'setRichText', ...target, paragraphs });
  }
  return ops;
}

export function captureFormat(source: Element): FormatPatch {
  const { style } = deriveFormatSelection([source]);
  // Empty shapes contribute their outline and fill only.
  if (source.type !== 'text' && !source.text) for (const key of textKeys) delete style[key];
  return style;
}

export type FormatBrushControls = {
  active: boolean;
  sticky: boolean;
  canStart: boolean;
  toggle: (clicks: number) => void;
  apply: (ids: string[]) => void;
  cancel: () => void;
};

export function useFormatBrush({ deck, slide, source, readOnly, submit, notify }: {
  deck?: Deck | null;
  slide?: Slide;
  source?: Element;
  readOnly: boolean;
  submit: (ops: Operation[], base: Deck) => unknown;
  notify: (message: string) => void;
}): FormatBrushControls {
  const [brush, setBrush] = useState<{ deckId: string; patch: FormatPatch; sticky: boolean } | null>(null);
  const active = Boolean(brush && deck && brush.deckId === deck.id && !readOnly);
  const canStart = Boolean(deck && slide && source && canFormat(source) && !readOnly);

  useEffect(() => {
    if (!brush) return;
    if (!active) { setBrush(null); return; }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable],dialog,[role="dialog"],[role="menu"]')) return;
      event.preventDefault();
      setBrush(null);
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [active, brush]);

  function toggle(clicks: number) {
    if (active && clicks < 2) { setBrush(null); return; }
    if (!canStart || !source || !deck) return;
    const patch = captureFormat(source);
    if (!Object.keys(patch).length) { notify('请选择有统一样式的文字或形状'); return; }
    setBrush({ deckId: deck.id, patch, sticky: clicks >= 2 });
    notify(clicks >= 2 ? '连续格式刷已开启，按 Esc 退出' : '点击目标对象应用格式，双击格式刷可连续使用');
  }

  function apply(ids: string[]) {
    if (!active || !brush || !deck || !slide) return;
    const targets = slide.elements.filter(e => ids.includes(e.id));
    if (!targets.some(e => keysFor(e).some(k => brush.patch[k] !== undefined))) {
      notify('目标已锁定、隐藏或没有可匹配的样式');
      return;
    }
    const ops = buildBatchStyleOps(slide, ids, brush.patch);
    if (!brush.sticky) setBrush(null);
    if (ops.length) void submit(ops, deck);
    else notify('目标已使用相同格式');
  }
  return { active, sticky: active && Boolean(brush?.sticky), canStart, toggle, apply, cancel: () => setBrush(null) };
}

export function FormatBrushButton({ brush }: { brush: FormatBrushControls }) {
  return <button type="button" className={'ribbon-button large format-brush' + (brush.active ? ' active' : '')}
    data-testid="format-painter" aria-label="格式刷" aria-pressed={brush.active}
    title="选中对象后单击刷一次，双击连续使用，Esc 退出" disabled={!brush.active && !brush.canStart}
    onClick={event => brush.toggle(event.detail)}>
    <Paintbrush size={23} strokeWidth={1.8} /><span>{brush.sticky ? '连续刷' : '格式刷'}</span>
  </button>;
}
