import { z } from 'zod';
import { defaultStyle, type Deck, type Element, type Slide } from './index.ts';
export const logoSchema = z.object({
  assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  box: z.object({ x: z.number().finite().min(0).max(1276), y: z.number().finite().min(0).max(716),
    width: z.number().finite().min(4).max(1280), height: z.number().finite().min(4).max(720) })
    .refine(b => b.x + b.width <= 1280 && b.y + b.height <= 720, 'Logo 图框不能超出页面'),
  opacity: z.number().finite().min(0).max(1), showOnFirstSlide: z.boolean(),
});
export type Logo = z.infer<typeof logoSchema>;
export const defaultLogoBox = { x: 1080, y: 24, width: 120, height: 48 };
export function logoElements(deck: Deck, slide: Slide): Element[] {
  const logo = deck.logo, index = deck.slides.findIndex(s => s.id === slide.id);
  if (!logo || index < 0 || (index === 0 && !logo.showOnFirstSlide)) return [];
  const prefix = `mappt_logo_${slide.id}`.slice(0, 90);
  let id = prefix, suffix = 0;
  while (slide.elements.some(e => e.id === id)) id = `${prefix}_${++suffix}`;
  const version = deck.fieldVersions.logo ?? 1;
  return [{ id, type: 'image', name: '整稿 Logo', text: '', assetId: logo.assetId,
    image: { crop: { x: 0, y: 0, width: 1, height: 1 }, fit: 'contain' }, geometry: { ...logo.box, rotation: 0 },
    style: { ...defaultStyle, opacity: logo.opacity }, version, fieldVersions: { text: version, image: version, geometry: version, style: version } }];
}
