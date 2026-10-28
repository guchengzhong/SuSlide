import pptxgen from 'pptxgenjs';
import type { Deck } from '@mappt/document';
import { addNativeObjectMetadata } from './groups.ts';

export type ImageAsset = { id: string; mime: string; data: Buffer };
export async function exportPptx(deck: Deck, assets: Map<string, ImageAsset>) {
  const pptx = new pptxgen();
  pptx.defineLayout({ name: 'MAPPT', width: 1280 / 96, height: 720 / 96 });
  pptx.layout = 'MAPPT';
  pptx.author = 'Mappt';
  pptx.subject = `Mappt revision ${deck.revision}`;
  pptx.title = deck.title;
  pptx.company = 'Mappt';
  for (const page of deck.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: page.background.slice(1) };
    for (const element of page.elements) {
      const g = element.geometry;
      const style = element.style;
      const position = { x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96,
        rotate: ((g.rotation % 360) + 360) % 360, objectName: element.id };
      if (element.type === 'text') {
        slide.addText(element.text, { ...position, fontFace: style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily, fontSize: style.fontSizePt,
          bold: style.bold, italic: Boolean(style.italic), underline: style.underline ? { style: 'sng' } : undefined,
          lineSpacingMultiple: style.lineHeight ?? 1.2, color: style.color.slice(1), align: style.align, valign: 'top',
          margin: 0, breakLine: false, paraSpaceAfter: 0, transparency: (1 - style.opacity) * 100, lang: 'zh-CN' });
      } else if (element.type === 'image') {
        const asset = assets.get(element.assetId!);
        if (!asset) throw new Error(`Missing image asset: ${element.assetId}`);
        slide.addImage({ ...position, transparency: (1 - style.opacity) * 100,
          data: `data:${asset.mime};base64,${asset.data.toString('base64')}` });
      } else {
        slide.addShape(element.type === 'ellipse' ? pptx.ShapeType.ellipse : pptx.ShapeType.rect,
          { ...position, fill: { color: style.fill.slice(1), transparency: (1 - style.opacity) * 100 },
            line: { color: style.stroke.slice(1), width: style.strokeWidth * 0.75, transparency: style.strokeWidth === 0 ? 100 : (1 - style.opacity) * 100 } });
      }
    }
    slide.addNotes(`Mappt · ${page.name} · revision ${deck.revision}`);
  }
  const bytes = await pptx.write({ outputType: 'nodebuffer' }) as Buffer;
  return addNativeObjectMetadata(bytes, deck);
}
