import type { ResolvedRunStyle } from '@suslide/document';

const context = document.createElement('canvas').getContext('2d')!;
const widths = new Map<string, number>();
export function textFont(style: ResolvedRunStyle): string {
  return `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${style.fontSizePt * 96 / 72}px ${JSON.stringify(style.fontFamily)}`;
}
export function measureText(text: string, style: ResolvedRunStyle): number {
  const font = textFont(style), key = `${font}:${text}`;
  const cached = widths.get(key);
  if (cached !== undefined) return cached;
  // Measure in a large font grid so hinting at fractional pixel sizes cannot
  // turn a fitting Office heading into two lines on a different OS.
  context.font = textFont({ ...style, fontSizePt: 150 });
  const value = context.measureText(text).width * (style.fontSizePt / 150);
  widths.set(key, value);
  return value;
}
export function drawText(context: CanvasRenderingContext2D, text: string, x: number, y: number, style: ResolvedRunStyle) {
  const scale=style.fontSizePt/150;
  context.save();context.font=textFont({...style,fontSizePt:150});context.scale(scale,scale);context.fillText(text,x/scale,y/scale);context.restore();
}
document.fonts.addEventListener('loadingdone', () => widths.clear());
