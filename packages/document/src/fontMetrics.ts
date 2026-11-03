import data from './fontMetrics.json' with { type: 'json' };
import type { ResolvedRunStyle } from './text.ts';

// Generated from the bundled OFL fonts by scripts/prepare_fonts.py. Keeping the
// advance widths in the model makes automatic table height deterministic in all runtimes.
const metrics = data as Record<string, { units: number; widths: Record<string, number> }>;
export const metricFontNames = Object.keys(metrics);
export const metricFontFamily = (name: string) => /^arial$|^arimo$/i.test(name) ? 'Arimo' : /^Noto Sans (?:CJK )?SC$/i.test(name) ? 'Noto Sans SC' : name;
export function measureFontText(text: string, style: ResolvedRunStyle): number {
  const family = metricFontFamily(style.fontFamily), weight = style.bold ? 'Bold' : 'Regular';
  const font = family === 'Arimo' ? metrics['Arimo-' + weight + (style.italic ? 'Italic' : '')] : family === 'Noto Sans SC' ? metrics['NotoSansSC-' + weight] : undefined;
  const fallback = metrics['NotoSansSC-' + weight], size = style.fontSizePt * 96 / 72;
  return [...text].reduce((sum, character) => {
    const code = character.codePointAt(0)!;
    if (font?.widths[code] !== undefined) return sum + size * font.widths[code] / font.units;
    if (font && fallback.widths[code] !== undefined) return sum + size * fallback.widths[code] / fallback.units;
    return sum + size * (/\s/.test(character) ? .3 : code > 255 ? 1 : .56);
  }, 0);
}
