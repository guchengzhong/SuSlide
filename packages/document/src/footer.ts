import { z } from 'zod';
import { layoutText } from './text.ts';
import { defaultStyle, type Deck, type Element, type Slide } from './index.ts';

export const footerSchema = z.object({
  text: z.string().max(200).regex(/^[^\r\n]*$/, '页脚需为单行文字'), showSlideNumber: z.boolean(), showOnFirstSlide: z.boolean(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/), fontSizePt: z.number().finite().min(8).max(24),
}).refine(f => layoutText({ text: f.text, geometry: { x: 0, y: 0, width: 1000, height: 100, rotation: 0 }, style: { ...defaultStyle, fontSizePt: f.fontSizePt } }).height <= f.fontSizePt * 96 / 72 * 1.2 + .01, '页脚文字过长，请缩短或减小字号');
export type Footer = z.infer<typeof footerSchema>;
export const defaultFooter: Footer = { text: '', showSlideNumber: false, showOnFirstSlide: false, color: '#68748D', fontSizePt: 12 };
export const footerOptions = (deck: Pick<Deck, 'footer'>): Footer => ({ ...defaultFooter, ...deck.footer });
/** Decorations are derived from deck settings; they never become user objects or connector targets. */
export function footerElements(deck: Deck, slide: Slide): { kind: 'footer' | 'slideNumber'; element: Element }[] {
  const footer = footerOptions(deck), index = deck.slides.findIndex(s => s.id === slide.id);
  if (index < 0 || (index === 0 && !footer.showOnFirstSlide)) return [];
  const taken = new Set(slide.elements.map(e => e.id));
  const element = (kind: 'footer' | 'slideNumber', text: string, x: number, width: number): Element => {
    const prefix = `mappt_${kind}_${slide.id}`.slice(0, 90);
    let id = prefix, suffix = 0;
    while (taken.has(id)) id = `${prefix}_${++suffix}`;
    taken.add(id);
    const version = deck.fieldVersions.footer ?? 1;
    return { id, type: 'text', name: kind === 'footer' ? '整稿页脚' : '页码', text,
      geometry: { x, y: 674, width, height: 30, rotation: 0 },
      style: { ...defaultStyle, color: footer.color, fontSizePt: footer.fontSizePt, align: kind === 'footer' ? 'left' : 'right', valign: 'middle' },
      version, fieldVersions: { text: version, geometry: version, style: version } };
  };
  return [...(footer.text ? [{ kind: 'footer' as const, element: element('footer', footer.text, 80, 1000) }] : []),
    ...(footer.showSlideNumber ? [{ kind: 'slideNumber' as const, element: element('slideNumber', String(index + (deck.firstSlideNumber ?? 1)), 1120, 80) }] : [])];
}
