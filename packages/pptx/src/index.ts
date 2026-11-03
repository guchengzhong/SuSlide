import pptxgen from 'pptxgenjs';
import { imageSize } from 'image-size';
import { validateDeck, logoElements, footerElements, resolvedSlide, imageLayout, imageOptions, listMarkers, resolveRunStyle, type Deck, type Element, type ImageLayout } from '@mappt/document';
import { addTable } from './table.ts';
import { addChart } from './chart.ts';
import { addNativeObjectMetadata } from './groups.ts';
import { addPresentationComments, type PresentationComment } from './comments.ts';
export type { PresentationComment } from './comments.ts';

export type ImageAsset = { id: string; mime: string; data: Buffer };
function richRuns(element: Element): pptxgen.TextProps[] {
  const paragraphs = element.paragraphs!, markers = listMarkers(paragraphs);
  return paragraphs.flatMap((paragraph, index) => {
    // Mappt lineHeight is relative to font size, not Office's font-dependent single spacing.
    const lineSpacing = Math.max(...paragraph.runs.map(run => resolveRunStyle(element, run.style).fontSizePt)) * (paragraph.lineHeight ?? element.style.lineHeight ?? 1.2);
    return paragraph.runs.map((run, runIndex) => {
      const style = resolveRunStyle(element, run.style);
      const bullet = paragraph.list === 'number' ? { type: 'number' as const, indent: 18, numberStartAt: Number.parseInt(markers[index]) }
        : paragraph.list === 'bullet' ? { indent: 18, characterCode: ['2022', '25E6', '25AA', '2022', '25E6'][paragraph.level ?? 0] } : false;
      return { text: run.text, options: { fontFace: style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily,
        fontSize: style.fontSizePt, bold: style.bold, italic: style.italic, underline: style.underline ? { style: 'sng' as const } : undefined,
        color: style.color.slice(1), align: paragraph.align ?? element.style.align, bullet, indentLevel: paragraph.level ?? 0,
        lineSpacing, paraSpaceAfter: paragraph.spaceAfterPt ?? 0,
        breakLine: runIndex === paragraph.runs.length - 1 && index < paragraphs.length - 1 } };
    });
  });
}
export async function exportPptx(deck: Deck, assets: Map<string, ImageAsset>, comments: PresentationComment[] = []) {
  validateDeck(deck);
  const pptx = new pptxgen();
  pptx.defineLayout({ name: 'MAPPT', width: 1280 / 96, height: 720 / 96 });
  pptx.layout = 'MAPPT';
  pptx.author = 'Mappt';
  pptx.subject = `Mappt revision ${deck.revision}`;
  pptx.title = deck.title;
  pptx.company = 'Mappt';
  if (deck.theme) pptx.theme = { headFontFace: deck.theme.fonts.heading === 'Noto Sans CJK SC' ? 'Noto Sans SC' : deck.theme.fonts.heading, bodyFontFace: deck.theme.fonts.body === 'Noto Sans CJK SC' ? 'Noto Sans SC' : deck.theme.fonts.body };
  const imageLayouts = new Map<string, ImageLayout>();
  for (const source of deck.slides) {
    const page = resolvedSlide(source);
    const slide = pptx.addSlide();
    slide.background = { color: page.background.slice(1) };
    for (const element of [...page.elements, ...footerElements(deck, page).map(f => f.element), ...logoElements(deck, page)]) {
      const g = element.geometry;
      const style = element.style;
      const position = { x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96,
        rotate: ((g.rotation % 360) + 360) % 360, objectName: element.id };
      if (element.type === 'text') {
        slide.addText(element.paragraphs ? richRuns(element) : element.text, { ...position, fontFace: style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily, fontSize: style.fontSizePt,
          // Rich runs already resolve inheritance. PptxGenJS treats false run options
          // as missing, so a bold/italic/underlined parent would override explicit off.
          bold: element.paragraphs ? false : style.bold, italic: !element.paragraphs && Boolean(style.italic), underline: !element.paragraphs && style.underline ? { style: 'sng' } : undefined,
          lineSpacing: style.fontSizePt * (style.lineHeight ?? 1.2), color: style.color.slice(1), align: style.align, valign: style.valign ?? 'top',
          margin: 0, breakLine: false, paraSpaceAfter: 0, transparency: (1 - style.opacity) * 100, lang: 'zh-CN' });
      } else if (element.type === 'table') {
        addTable(slide, element);
      } else if (element.type === 'chart') {
        addChart(slide, element);
      } else if (element.type === 'image') {
        if (!element.assetId) {
          slide.addShape(pptx.ShapeType.rect, { ...position, fill: { color: 'FFFFFF', transparency: 100 }, line: { color: 'FFFFFF', transparency: 100 } });
          continue;
        }
        const asset = assets.get(element.assetId!);
        if (!asset) throw new Error(`Missing image asset: ${element.assetId}`);
        const size = imageSize(asset.data);
        imageLayouts.set(element.id, imageLayout(imageOptions(element), g, { width: size.width!, height: size.height! }));
        slide.addImage({ ...position, transparency: (1 - style.opacity) * 100,
          data: `data:${asset.mime};base64,${asset.data.toString('base64')}` });
      } else {
        slide.addShape(({ ellipse: pptx.ShapeType.ellipse, roundRect: pptx.ShapeType.roundRect, triangle: pptx.ShapeType.triangle, line: pptx.ShapeType.line, rect: pptx.ShapeType.rect, path: pptx.ShapeType.rect })[element.type],
          { ...position, shadow: style.shadow ? { type: 'outer', color: style.shadow.color.slice(1), opacity: style.shadow.opacity, blur: style.shadow.blur*.75, offset: Math.hypot(style.shadow.x,style.shadow.y)*.75, angle: (Math.atan2(style.shadow.y,style.shadow.x)*180/Math.PI+360)%360, rotateWithShape: style.shadow.rotateWithShape } : undefined, fill: { color: style.fill.slice(1), transparency: (1 - style.opacity * (style.fillOpacity ?? 1)) * 100 },
            line: { color: style.stroke.slice(1), width: style.strokeWidth * 0.75, transparency: style.strokeWidth === 0 ? 100 : (1 - style.opacity * (style.strokeOpacity ?? 1)) * 100 } });
      }
    }
    if (page.notes) slide.addNotes(page.notes);
  }
  const bytes = await pptx.write({ outputType: 'nodebuffer' }) as Buffer;
  return addPresentationComments(await addNativeObjectMetadata(bytes, deck, imageLayouts), deck, comments);
}
