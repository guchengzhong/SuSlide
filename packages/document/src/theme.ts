import { z } from 'zod';
import { chartThemeColors } from './chart.ts';
import type { Deck, ElementInput, Operation, Slide, Style } from './index.ts';
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const themeSchema = z.object({ name: z.string().min(1).max(100),
  colors: z.object({ background: color, heading: color, text: color, accent: color, softAccent: color }),
  fonts: z.object({ heading: z.string().min(1).max(100), body: z.string().min(1).max(100) }),
});
export type Theme = z.infer<typeof themeSchema>;
export const themeBindingsSchema = z.object({
  color: z.enum(['heading', 'text', 'accent']).optional(), fill: z.enum(['background', 'accent', 'softAccent']).optional(),
  stroke: z.literal('accent').optional(), fontFamily: z.enum(['heading', 'body']).optional(),
});
export type ThemeBindings = z.infer<typeof themeBindingsSchema>;
const fonts = { heading: 'Noto Sans CJK SC', body: 'Noto Sans CJK SC' };
export const themes: Theme[] = [
  { name: '清透蓝', colors: { background: '#FFFFFF', heading: '#17213B', text: '#68748D', accent: '#536FE7', softAccent: '#E7EEFF' }, fonts },
  { name: '暖纸色', colors: { background: '#FBF7EF', heading: '#453E35', text: '#81776A', accent: '#C68D55', softAccent: '#F4E5D4' }, fonts },
  { name: '森林绿', colors: { background: '#F1F7F4', heading: '#234C3B', text: '#658173', accent: '#4D9577', softAccent: '#D9EAE1' }, fonts },
  { name: '午夜蓝', colors: { background: '#19243B', heading: '#F5F7FC', text: '#B6C4DE', accent: '#8AA5FF', softAccent: '#344A71' }, fonts },
];
export const defaultTheme = themes[0];
export const themeOptions = (deck: Pick<Deck, 'theme'>): Theme => deck.theme ?? defaultTheme;
export function defaultThemeBindings(element: ElementInput): ThemeBindings {
  const heading = element.style.bold || element.style.fontSizePt >= 30;
  if (element.type === 'table' || element.type === 'chart') return { fill: 'background', color: 'heading', fontFamily: 'body' };
  if (element.type === 'text') return { color: heading ? 'heading' : 'text', fontFamily: heading ? 'heading' : 'body' };
  return element.type === 'image' ? {} : element.type === 'line' ? { stroke: 'accent' } : { fill: 'softAccent', stroke: 'accent' };
}
/** Existing literal custom colors remain literal. Known original defaults can adopt a theme once. */
export function themeBindings(element: ElementInput): ThemeBindings {
  if (element.style.theme) return element.style.theme;
  const s = element.style, heading = s.bold || s.fontSizePt >= 30;
  return {
    ...(element.type === 'text' && ['#17213B', '#68748D'].includes(s.color.toUpperCase()) ? { color: heading ? 'heading' as const : 'text' as const } : {}),
    ...(element.type !== 'image' && element.type !== 'text' && element.type !== 'line' && s.fill.toUpperCase() === '#E7EEFF' ? { fill: 'softAccent' as const } : {}),
    ...(element.type !== 'image' && element.type !== 'text' && ['#4F6FE8', '#536FE7'].includes(s.stroke.toUpperCase()) ? { stroke: 'accent' as const } : {}),
    ...(element.type === 'text' && s.fontFamily === 'Noto Sans CJK SC' ? { fontFamily: heading ? 'heading' as const : 'body' as const } : {}),
  };
}
export function themedStyle(element: ElementInput, theme: Theme, bindings = themeBindings(element)): Style {
  const style: Style = { ...element.style, theme: { ...bindings } };
  for (const field of ['color', 'fill', 'stroke'] as const) if (bindings[field]) style[field] = theme.colors[bindings[field]!];
  if (bindings.fontFamily) style.fontFamily = theme.fonts[bindings.fontFamily];
  return style;
}
export function themeOperations(deck: Deck, theme: Theme): Operation[] {
  const ops: Operation[] = [];
  for (const slide of deck.slides) {
    if (slide.themeBackground === true || (slide.themeBackground !== false && slide.background.toUpperCase() === '#FFFFFF')) {
      ops.push({ type: 'setBackground', slideId: slide.id, background: theme.colors.background, followTheme: true });
    }
    for (const element of slide.elements) {
      if (element.locked || element.type === 'image') continue;
      if (element.chart?.options.themeColors) ops.push({ type: 'setChartOptions', slideId: slide.id, objectId: element.id, options: { colors: chartThemeColors(theme), themeColors: true } });
      if (element.table && Object.keys(element.table.options.theme ?? {}).length) {
        const colors = element.table.options.theme!;
        ops.push({ type: 'setTableOptions', slideId: slide.id, objectId: element.id, options: { ...element.table.options, ...Object.fromEntries(Object.entries(colors).map(([key, role]) => [key, theme.colors[role as keyof Theme['colors']]])), theme: colors } });
      }
      const bindings = themeBindings(element);
      if (Object.keys(bindings).length) ops.push({ type: 'setStyle', slideId: slide.id, objectId: element.id, style: themedStyle(element, theme, bindings) });
    }
  }
  return ops;
}
