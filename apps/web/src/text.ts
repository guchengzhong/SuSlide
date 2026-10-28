import type { ResolvedRunStyle } from '@mappt/document';

const context = document.createElement('canvas').getContext('2d')!;
const widths = new Map<string, number>();
export function textFont(style: ResolvedRunStyle): string {
  return `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${style.fontSizePt * 96 / 72}px ${JSON.stringify(style.fontFamily)}`;
}
export function measureText(text: string, style: ResolvedRunStyle): number {
  const font = textFont(style), key = `${font}:${text}`;
  const cached = widths.get(key);
  if (cached !== undefined) return cached;
  context.font = font;
  const value = context.measureText(text).width;
  widths.set(key, value);
  return value;
}
document.fonts.addEventListener('loadingdone', () => widths.clear());
