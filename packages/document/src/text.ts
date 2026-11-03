import { z } from 'zod';
import type { ElementInput } from './index.ts';

export const runStyleSchema = z.object({
  fontFamily: z.string().min(1).max(100).optional(), fontSizePt: z.number().min(6).max(144).optional(),
  bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});
export const paragraphSchema = z.object({
  runs: z.array(z.object({ text: z.string().max(10000).refine(text => !/[\r\n]/.test(text), '请将换行拆分为独立段落'), style: runStyleSchema.optional() })).min(1).max(1000),
  align: z.enum(['left', 'center', 'right']).optional(), list: z.enum(['bullet', 'number']).optional(),
  level: z.number().int().min(0).max(4).optional(), indentPt: z.number().min(0).max(144).optional(),
  lineHeight: z.number().min(.8).max(3).optional(), spaceAfterPt: z.number().min(0).max(72).optional(),
});
export const richTextSchema = z.array(paragraphSchema).min(1).max(200).superRefine((paragraphs, context) => {
  if (plainText(paragraphs).length > 10000) context.addIssue({ code: 'custom', message: '文本不能超过 10000 个字符' });
  if (paragraphs.reduce((sum, p) => sum + p.runs.length, 0) > 2000) context.addIssue({ code: 'custom', message: '文字片段过多' });
});
export type TextParagraph = z.infer<typeof paragraphSchema>;
export type RunStyle = z.infer<typeof runStyleSchema>;
export type ResolvedRunStyle = Required<RunStyle>;
export type TextFragment = { text: string; x: number; y: number; width: number; style: ResolvedRunStyle; marker?: boolean };
export const plainText = (paragraphs: TextParagraph[]) => paragraphs.map(p => p.runs.map(run => run.text).join('')).join('\n');
export const paragraphsFromText = (text: string): TextParagraph[] => text.split(/\r\n?|\n/).map(line => ({ runs: [{ text: line }] }));
export const textParagraphs = (element: Pick<ElementInput, 'text' | 'paragraphs'>): TextParagraph[] => element.paragraphs ?? paragraphsFromText(element.text);
export function hasRichFormatting(paragraphs: TextParagraph[]): boolean {
  return paragraphs.some(p => Object.keys(p).some(key => key !== 'runs') || p.runs.some(run => run.style && Object.keys(run.style).length));
}
export function resolveRunStyle(element: Pick<ElementInput, 'style'>, overrides?: RunStyle): ResolvedRunStyle {
  const s = element.style;
  return { fontFamily: s.fontFamily, fontSizePt: s.fontSizePt, bold: s.bold, italic: Boolean(s.italic), underline: Boolean(s.underline), color: s.color, ...overrides };
}
export function normalizeParagraphs(paragraphs: TextParagraph[], element: Pick<ElementInput, 'style'>): TextParagraph[] {
  const base = resolveRunStyle(element);
  return paragraphs.map(source => {
    const paragraph = structuredClone(source), runs: TextParagraph['runs'] = [];
    if (paragraph.align === element.style.align) delete paragraph.align;
    if (paragraph.lineHeight !== undefined && Math.abs(paragraph.lineHeight - (element.style.lineHeight ?? 1.2)) < .005) delete paragraph.lineHeight;
    if (!paragraph.indentPt) delete paragraph.indentPt;
    if (!paragraph.spaceAfterPt) delete paragraph.spaceAfterPt;
    if (!paragraph.list) delete paragraph.level;
    for (const sourceRun of paragraph.runs) {
      const style = { ...sourceRun.style };
      for (const key of Object.keys(style) as (keyof RunStyle)[]) {
        const equal = key === 'color' ? style.color?.toUpperCase() === base.color.toUpperCase()
          : key === 'fontSizePt' ? Math.abs(style.fontSizePt! - base.fontSizePt) < .01 : style[key] === base[key];
        if (equal) delete style[key];
      }
      const format = Object.keys(style).length ? style : undefined, previous = runs.at(-1);
      if (previous && JSON.stringify(previous.style) === JSON.stringify(format)) previous.text += sourceRun.text;
      else runs.push({ text: sourceRun.text, ...(format ? { style } : {}) });
    }
    return { ...paragraph, runs };
  });
}
export function listMarkers(paragraphs: TextParagraph[]): string[] {
  const counters = [0, 0, 0, 0, 0];
  return paragraphs.map(p => {
    const level = p.level ?? 0;
    if (p.list === 'number') { counters[level]++; counters.fill(0, level + 1); return `${counters[level]}.`; }
    counters.fill(0);
    return p.list === 'bullet' ? ['•', '◦', '▪', '•', '◦'][level] : '';
  });
}
export const paragraphIndent = (p: TextParagraph) => (p.indentPt ?? 0) + (p.list ? ((p.level ?? 0) + 1) * 18 : 0);

/** Logical pixels; callers can supply their renderer's font measurement. */
export function layoutText(element: Pick<ElementInput, 'text' | 'paragraphs' | 'geometry' | 'style'>,
  measure: (text: string, style: ResolvedRunStyle) => number = (text, style) => {
    const size = style.fontSizePt * 96 / 72;
    return [...text].reduce((sum, char) => sum + size * (/\s/.test(char) ? .3 : char.codePointAt(0)! > 255 ? 1 : .56), 0);
  }) {
  const paragraphs = textParagraphs(element), markers = listMarkers(paragraphs);
  const fragments: TextFragment[] = [];
  let top = 0, horizontalOverflow = false;
  const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
  for (const [index, paragraph] of paragraphs.entries()) {
    const indent = paragraphIndent(paragraph) * 96 / 72;
    const available = Math.max(1, element.geometry.width - indent);
    const align = paragraph.align ?? element.style.align;
    type Glyph = { text: string; style: ResolvedRunStyle; width: number };
    let line: Glyph[] = [], lineWidth = 0, firstLine = true;
    function flush() {
      const paragraphSize = resolveRunStyle(element, paragraph.runs[0]?.style).fontSizePt;
      const size = Math.max(line.length ? Math.max(...line.map(g => g.style.fontSizePt)) : paragraphSize,
        firstLine && markers[index] ? paragraphSize : 0) * 96 / 72;
      const extra = align === 'center' ? (available - lineWidth) / 2 : align === 'right' ? available - lineWidth : 0;
      let x = indent + Math.max(0, extra);
      const y = top + size * .94;
      if (firstLine && markers[index]) {
        const style = resolveRunStyle(element, paragraph.runs[0]?.style);
        const width = measure(markers[index], style);
        fragments.push({ text: markers[index], x: Math.max(0, x - width - style.fontSizePt * .3), y, width, style, marker: true });
      }
      for (const glyph of line) {
        const previous = fragments.at(-1);
        if (previous && !previous.marker && previous.y === y && Math.abs(previous.x + previous.width - x) < .01 && JSON.stringify(previous.style) === JSON.stringify(glyph.style)) {
          previous.text += glyph.text; previous.width += glyph.width;
        } else fragments.push({ text: glyph.text, x, y, width: glyph.width, style: glyph.style });
        x += glyph.width;
      }
      top += size * (paragraph.lineHeight ?? element.style.lineHeight ?? 1.2);
      line = []; lineWidth = 0; firstLine = false;
    }
    const glyphs: Glyph[] = [];
    for (const run of paragraph.runs) {
      const style = resolveRunStyle(element, run.style);
      for (const { segment: text } of graphemes.segment(run.text)) glyphs.push({ text, style, width: measure(text, style) });
    }
    for (let start = 0; start < glyphs.length;) {
      let end = start + 1;
      if (/^[A-Za-z0-9._'’-]$/.test(glyphs[start].text)) while (end < glyphs.length && /^[A-Za-z0-9._'’-]$/.test(glyphs[end].text)) end++;
      const token = glyphs.slice(start, end), tokenWidth = token.reduce((sum, glyph) => sum + glyph.width, 0);
      if (line.length && tokenWidth <= available && lineWidth + tokenWidth > available) flush();
      for (const glyph of token) {
        const { text, width } = glyph;
        if (text === '\n') { flush(); continue; }
        if (!line.length && !firstLine && /^\s+$/.test(text)) continue;
        if (width > available || indent >= element.geometry.width) horizontalOverflow = true;
        if (line.length && lineWidth + width > available) flush();
        line.push(glyph); lineWidth += width;
      }
      start = end;
    }
    if (line.length || firstLine) flush();
    top += (paragraph.spaceAfterPt ?? 0) * 96 / 72;
  }
  const offset = element.style.valign === 'middle' ? Math.max(0, (element.geometry.height - top) / 2)
    : element.style.valign === 'bottom' ? Math.max(0, element.geometry.height - top) : 0;
  if (offset) fragments.forEach(fragment => { fragment.y += offset; });
  return { fragments, height: top, overflow: horizontalOverflow || top > element.geometry.height + .5 };
}
