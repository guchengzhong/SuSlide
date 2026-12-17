import pptxgen from 'pptxgenjs';
import type JSZip from 'jszip';
import { ns, readXml, serializeXml } from './archive.ts';
import { imageSize } from 'image-size';
import { hasTextBody, cameraOrientation, imageUsesCameraExif, validateDeck, logoElements, footerElements, resolvedSlide, imageLayout, imageOptions, listMarkers, resolveRunStyle, type Deck, type Element, type ImageLayout } from '@suslide/document';
import { addTable } from './table.ts';
import { addChart } from './chart.ts';
import { addNativeObjectMetadata, type NativeImageLayout } from './groups.ts';
import { presentationCommentWriter, type PresentationComment } from './comments.ts';
export type { PresentationComment } from './comments.ts';

export type ImageAsset = { id: string; mime: string; data: Buffer };
export type PptxAssets = Map<string, ImageAsset> | ((deck: Deck) => Promise<Map<string, ImageAsset>>);
function richRuns(element: Element): pptxgen.TextProps[] {
  const paragraphs = element.paragraphs!, markers = listMarkers(paragraphs);
  return paragraphs.flatMap((paragraph, index) => {
    // SuSlide lineHeight is relative to font size, not Office's font-dependent single spacing.
    const lineSpacing = Math.max(...paragraph.runs.map(run => resolveRunStyle(element, run.style).fontSizePt)) * (paragraph.lineHeight ?? element.style.lineHeight ?? 1.2);
    return paragraph.runs.map((run, runIndex) => {
      const style = resolveRunStyle(element, run.style);
      const bullet = paragraph.list === 'number' ? { type: 'number' as const, indent: 18, numberStartAt: Number.parseInt(markers[index]) }
        : paragraph.list === 'bullet' ? { indent: 18, characterCode: ['2022', '25E6', '25AA', '2022', '25E6'][paragraph.level ?? 0] } : false;
      const options: pptxgen.TextPropsOptions & { baseline?: number } = {
        fontFace: style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily,
        fontSize: style.fontSizePt, bold: style.bold, italic: style.italic, underline: style.underline ? { style: 'sng' as const } : undefined,
        ...(style.baseline ? { baseline: style.baseline / 50 } : {}),
        color: style.color.slice(1), align: paragraph.align ?? element.style.align, bullet, indentLevel: paragraph.level ?? 0,
        lineSpacing, paraSpaceAfter: paragraph.spaceAfterPt ?? 0,
        breakLine: runIndex === paragraph.runs.length - 1 && index < paragraphs.length - 1,
      };
      return { text: run.text, options: options as pptxgen.TextPropsOptions };
    });
  });
}
function addTextBody(slide: pptxgen.Slide, element: Element, options: pptxgen.TextPropsOptions) {
  const style = element.style;
  slide.addText(element.paragraphs ? richRuns(element) : element.text, { ...options, fontFace: style.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : style.fontFamily, fontSize: style.fontSizePt,
    // Rich runs already resolve inheritance. PptxGenJS treats false run options
    // as missing, so a bold/italic/underlined parent would override explicit off.
    bold: element.paragraphs ? false : style.bold, italic: !element.paragraphs && Boolean(style.italic), underline: !element.paragraphs && style.underline ? { style: 'sng' } : undefined,
    lineSpacing: style.fontSizePt * (style.lineHeight ?? 1.2), color: style.color.slice(1), align: style.align, valign: style.valign ?? 'top',
    margin: 0, breakLine: false, paraSpaceAfter: 0, transparency: (1 - style.opacity) * 100, lang: 'zh-CN' });
}

async function writeNotesParagraphs(zip: JSZip, part: string, lines: string[]) {
  const doc = await readXml(zip, part);
  const body = Array.from(doc.getElementsByTagNameNS(ns.p, 'sp')).find(shape =>
    shape.getElementsByTagNameNS(ns.p, 'ph')[0]?.getAttribute('type') === 'body');
  const template = body?.getElementsByTagNameNS(ns.a, 'p')[0];
  if (!template?.parentNode) throw new Error(`Missing generated notes body in ${part}`);
  for (const line of lines) {
    const paragraph = template.cloneNode(true) as globalThis.Element;
    const text = paragraph.getElementsByTagNameNS(ns.a, 't')[0];
    if (!text) throw new Error(`Missing generated notes text in ${part}`);
    if (/^\s|\s$/u.test(line)) text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    text.textContent = line;
    template.parentNode.insertBefore(paragraph, template);
  }
  template.parentNode.removeChild(template);
  zip.file(part, serializeXml(doc));
}

export async function exportPptx(deck: Deck, sourceAssets: PptxAssets, comments: PresentationComment[] = []) {
  validateDeck(deck);
  const assets = typeof sourceAssets === 'function' ? await sourceAssets(deck) : sourceAssets;
  const pptx = new pptxgen();
  pptx.defineLayout({ name: 'SUSLIDE', width: 1280 / 96, height: 720 / 96 });
  pptx.layout = 'SUSLIDE';
  pptx.author = 'SuSlide';
  pptx.subject = `SuSlide revision ${deck.revision}`;
  pptx.title = deck.title;
  pptx.company = 'SuSlide';
  if (deck.theme) pptx.theme = { headFontFace: deck.theme.fonts.heading === 'Noto Sans CJK SC' ? 'Noto Sans SC' : deck.theme.fonts.heading, bodyFontFace: deck.theme.fonts.body === 'Noto Sans CJK SC' ? 'Noto Sans SC' : deck.theme.fonts.body };
  const imageLayouts = new Map<string, NativeImageLayout>();
  const pictures = new Map<string, { width: number; height: number; orientation: number; data: string }>();
  const imageSizes = new Set<number>();
  let repeatedImageSizes = false;
  const notesParts = new Map<string, string[]>();
  for (const [index, source] of deck.slides.entries()) {
    const page = resolvedSlide(source);
    const slide = pptx.addSlide();
    slide.background = { color: page.background.slice(1) };
    for (const element of [...page.elements, ...footerElements(deck, page).map(f => f.element), ...logoElements(deck, page)]) {
      const g = element.geometry;
      const style = element.style;
      const position = { x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96,
        rotate: ((g.rotation % 360) + 360) % 360, objectName: element.id };
      if (element.type === 'text') {
        addTextBody(slide, element, position);
      } else if (element.type === 'table') {
        addTable(slide, element);
      } else if (element.type === 'chart') {
        addChart(slide, element);
      } else if (element.type === 'image') {
        if (!element.assetId) {
          slide.addShape(pptx.ShapeType.rect, { ...position, fill: { color: 'FFFFFF', transparency: 100 }, line: { color: 'FFFFFF', transparency: 100 } });
          continue;
        }
        let picture = pictures.get(element.assetId);
        if (!picture) {
          const asset = assets.get(element.assetId);
          if (!asset) throw new Error(`Missing image asset: ${element.assetId}`);
          const size = imageSize(asset.data);
          picture = { width:size.width!, height:size.height!, orientation:size.orientation ?? 1, data:`data:${asset.mime};base64,${asset.data.toString('base64')}` };
          pictures.set(element.assetId, picture);
          if (imageSizes.has(asset.data.length)) repeatedImageSizes = true;
          imageSizes.add(asset.data.length);
        } else repeatedImageSizes = true;
        const orientation = imageUsesCameraExif(element,Boolean(deck.pptxSource)) ? picture.orientation : 1;
        const photo = cameraOrientation(picture.width,picture.height,orientation);
        imageLayouts.set(element.id, { ...imageLayout(imageOptions(element),g,photo), orientation });
        slide.addImage({ ...position, transparency: (1 - style.opacity) * 100,
          data: picture.data });
      } else {
        const shapeProps = { ...position, shadow: style.shadow ? { type: 'outer' as const, color: style.shadow.color.slice(1), opacity: style.shadow.opacity, blur: style.shadow.blur*.75, offset: Math.hypot(style.shadow.x,style.shadow.y)*.75, angle: (Math.atan2(style.shadow.y,style.shadow.x)*180/Math.PI+360)%360, rotateWithShape: style.shadow.rotateWithShape } : undefined, fill: { color: style.fill.slice(1), transparency: (1 - style.opacity * (style.fillOpacity ?? 1)) * 100 },
            line: { color: style.stroke.slice(1), width: style.strokeWidth * 0.75, transparency: style.strokeWidth === 0 ? 100 : (1 - style.opacity * (style.strokeOpacity ?? 1)) * 100 } };
        const shape = ({ ellipse: pptx.ShapeType.ellipse, roundRect: pptx.ShapeType.roundRect, triangle: pptx.ShapeType.triangle,
          line: pptx.ShapeType.line, rect: pptx.ShapeType.rect, path: pptx.ShapeType.rect })[element.type];
        if (hasTextBody(element.type) && (element.text || element.paragraphs)) {
          addTextBody(slide, element, { ...shapeProps, shape });
        } else slide.addShape(shape, shapeProps);
      }
    }
    if (page.notes) {
      if (/[\r\n]|^\s|\s$/u.test(page.notes)) {
        // PptxGenJS writes an entire notes string inside one DrawingML text run.
        slide.addNotes('');
        notesParts.set(`ppt/notesSlides/notesSlide${index + 1}.xml`, page.notes.split(/\r\n|[\r\n]/));
      } else slide.addNotes(page.notes);
    }
  }
  const bytes = await pptx.write({ outputType: 'nodebuffer' }) as Buffer;
  const writeComments = presentationCommentWriter(deck, comments);
  return addNativeObjectMetadata(bytes, deck, imageLayouts, repeatedImageSizes, notesParts.size ? async zip => {
    for (const [part, lines] of notesParts) await writeNotesParagraphs(zip, part, lines);
    await writeComments?.(zip);
  } : writeComments);
}
