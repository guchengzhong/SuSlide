import { renderAsync } from '@resvg/resvg-js';
import { measurePreviewText, previewFontFamily, previewFontFiles } from './fonts.ts';
import { imageSize } from 'image-size';
import { DocumentError, cameraOrientation, imageUsesCameraExif, hasTextBody, chartSvg, tableLayout, tableBorderLines, logoElements, footerElements, resolvedSlide, imageLayout, imageOptions, layoutText, type Deck, type Slide, type Element, type RunStyle } from '@suslide/document';
import { getAsset } from './store.ts';
import { fixedOutput, RenderCache, resolveRenderSource, type RenderSource } from './render-cache.ts';
import { pathData } from '@suslide/document';

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export type PreviewImage = { width: number; height: number; orientation: number; uri: string };

export const DEFAULT_ASSET_PREFETCH_CONCURRENCY = 4;
export const DEFAULT_SLIDE_RENDER_CONCURRENCY = 3;

export async function mapBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (items.length === 0) return [];
  signal?.throwIfAborted();
  const limit = Math.max(1, Math.min(8, Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runSlot = async () => {
    while (true) {
      signal?.throwIfAborted();
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runSlot()));
  return results;
}

// Each render request owns its isolated cache + single-flight decode map.
// Concurrent renders within the same request share already-fetched/in-flight assets without duplicate decoding.
export function previewImages(
  fetchAsset: (id: string) => Promise<{ mime: string; data: Buffer }> = getAsset,
) {
  const images = new RenderCache<PreviewImage>(12 * 1024 * 1024, image => image.uri.length);
  const inflight = new Map<string, Promise<PreviewImage>>();
  return async (id: string): Promise<PreviewImage> => {
    const cached = images.get(id);
    if (cached) return cached;
    const pending = inflight.get(id);
    if (pending) return pending;

    const task = (async () => {
      const asset = await fetchAsset(id);
      const { width, height, orientation } = imageSize(asset.data);
      const image: PreviewImage = {
        width: width!,
        height: height!,
        orientation: orientation ?? 1,
        uri: `data:${asset.mime};base64,${asset.data.toString('base64')}`,
      };
      images.set(id, image);
      return image;
    })().finally(() => {
      inflight.delete(id);
    });

    inflight.set(id, task);
    return task;
  };
}

export function collectUniqueSlideAssetIds(items: readonly { deck: Deck; slide: Slide }[]): string[] {
  const seen = new Set<string>();
  for (const { deck, slide } of items) {
    for (const el of slide.elements) {
      if (!el.hidden && el.type === 'image' && el.assetId) seen.add(el.assetId);
    }
    for (const el of logoElements(deck, slide)) {
      if (!el.hidden && el.type === 'image' && el.assetId) seen.add(el.assetId);
    }
  }
  return [...seen];
}

function textMarkup(element: Element) {
  const g = element.geometry, s = element.style;
  const text = layoutText(element, measurePreviewText).fragments.map(fragment => {
    const style = fragment.style;
    const family = previewFontFamily(style.fontFamily);
    return `<text x="${fragment.x}" y="${fragment.y}" fill="${style.color}" font-family="${escape(family)}, sans-serif" font-size="${style.fontSizePt * 96 / 72}" font-weight="${style.bold ? 700 : 400}" font-style="${style.italic ? 'italic' : 'normal'}" text-decoration="${style.underline ? 'underline' : 'none'}">${escape(fragment.text)}</text>`;
  }).join('');
  return `<defs><clipPath id="clip-${element.id}"><rect width="${g.width}" height="${g.height}"/></clipPath></defs><g ${s.textOverflow==='visible'?'':`clip-path="url(#clip-${element.id})"`}>${text}</g>`;
}

const previewFont = { loadSystemFonts: true, defaultFontFamily: 'Noto Sans SC', fontFiles: previewFontFiles };

type SlideSvgOptions = { forPdf?: boolean; signal?: AbortSignal };

// SVG-to-PDFKit cannot draw SVG filters. Render the colored SourceAlpha alone,
// then draw the original text, paths and images in their original stacking order.
async function shadowImage(content: string, geometry: Element['geometry'], transform: string, bounds: string, pad: number,
  dx: number, dy: number, shadow: NonNullable<Element['style']['shadow']>, pixelBudget: number, signal?: AbortSignal) {
  const { x, y, width, height, rotation } = geometry;
  const angle = rotation * Math.PI / 180, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const halfWidth = width / 2 + pad, halfHeight = height / 2 + pad;
  const extentX = halfWidth * cos + halfHeight * sin, extentY = halfWidth * sin + halfHeight * cos;
  const cx = x + width / 2, cy = y + height / 2;
  const left = Math.max(0, Math.floor(cx - extentX)), top = Math.max(0, Math.floor(cy - extentY));
  const w = Math.min(1280, Math.ceil(cx + extentX)) - left, h = Math.min(720, Math.ceil(cy + extentY)) - top;
  if (w <= 0 || h <= 0) return '';
  const scale = Math.min(1, Math.sqrt(pixelBudget / (w * h)));
  const pixelWidth = Math.max(1, Math.floor(w * scale)), pixelHeight = Math.max(1, Math.floor(h * scale));
  // Keep the original transform around the filter. Rendering it in local axes
  // before rotating the bitmap changes the offset on rotated objects in resvg.
  const mask = `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${pixelWidth}" height="${pixelHeight}" viewBox="${left} ${top} ${w} ${h}" preserveAspectRatio="none">
    <defs><filter id="shadow-mask" filterUnits="userSpaceOnUse" ${bounds}>
      <feGaussianBlur in="SourceAlpha" stdDeviation="${shadow.blur / 2}"/>
      <feOffset dx="${dx}" dy="${dy}" result="offset"/>
      <feFlood flood-color="${shadow.color}" flood-opacity="${shadow.opacity}"/>
      <feComposite in2="offset" operator="in"/>
    </filter></defs><g transform="${transform}"><g filter="url(#shadow-mask)">${content}</g></g></svg>`;
  // The native renderer attaches one task per signal. Each shadow needs its own
  // cancellation signal tied to the enclosing download.
  const rendered = await renderAsync(mask, { font: content.includes('<text') ? previewFont : { loadSystemFonts: false } }, signal && AbortSignal.any([signal]));
  return `<image x="${left}" y="${top}" width="${w}" height="${h}" preserveAspectRatio="none" href="data:image/png;base64,${rendered.asPng().toString('base64')}"/>`;
}

export async function renderSlideSvg(deck: Deck, slide: Slide, loadImage = previewImages(), options: SlideSvgOptions = {}): Promise<string> {
  slide = resolvedSlide(slide);
  const body: string[] = [`<rect width="1280" height="720" fill="${slide.background}"/>`];
  const elements = [...slide.elements, ...footerElements(deck, slide).map(f => f.element), ...logoElements(deck, slide)];
  const uniqueImageIds = [
    ...new Set(
      elements
        .filter(e => !e.hidden && e.type === 'image' && Boolean(e.assetId))
        .map(e => e.assetId!),
    ),
  ];
  if (uniqueImageIds.length > 1) {
    await mapBoundedConcurrency(uniqueImageIds, DEFAULT_ASSET_PREFETCH_CONCURRENCY, id => loadImage(id), options.signal);
  }
  // Limit the total shadow pixels retained by the PDF page as well as a single layer.
  const shadows = options.forPdf ? elements.filter(e => !e.hidden && e.style.opacity > 0 && e.style.shadow && e.style.shadow.opacity > 0).length : 0;
  const pixelBudget = Math.min(1024 * 1024, 8 * 1024 * 1024 / Math.max(shadows, 1));
  for (const element of elements) {
    options.signal?.throwIfAborted();
    if (element.hidden) continue;
    const g = element.geometry, s = element.style;
    const transform = `translate(${g.x} ${g.y}) rotate(${g.rotation} ${g.width / 2} ${g.height / 2})`;
    let content = '';
    if (element.type === 'text') {
      content = textMarkup(element);
    } else if (element.type === 'chart') {
      const font = (style: RunStyle | undefined) => style ? { ...style, ...(style.fontFamily ? { fontFamily: previewFontFamily(style.fontFamily) } : {}) } : undefined;
      content = chartSvg({...element,style:{...element.style,fontFamily:previewFontFamily(element.style.fontFamily)},chart:{...element.chart!,options:{...element.chart!.options,categoryTitleStyle:font(element.chart!.options.categoryTitleStyle),valueTitleStyle:font(element.chart!.options.valueTitleStyle)}}});
    } else if (element.type === 'table') {
      const alpha = s.opacity, cells = tableLayout(element, measurePreviewText);
      const fills = cells.map(cell => `<rect x="${cell.x}" y="${cell.y}" width="${cell.width}" height="${cell.height}" fill="${cell.style.fill}" fill-opacity="${alpha * (cell.style.fillOpacity ?? 1)}"/>`).join('');
      const borders = tableBorderLines(cells).map(b => `<line x1="${b.points[0]}" y1="${b.points[1]}" x2="${b.points[2]}" y2="${b.points[3]}" stroke="${b.color}" stroke-opacity="${alpha}" stroke-width="${b.width}"/>`).join('');
      content = fills + borders + cells.map((cell, i) => {
        const clip = `table-${element.id}-${i}`, p = cell.padding;
        const text = cell.text.fragments.map(f => `<text x="${cell.x + p.left + f.x}" y="${cell.y + p.top + f.y}" fill="${f.style.color}" opacity="${alpha}" font-family="${escape(previewFontFamily(f.style.fontFamily))}" font-size="${f.style.fontSizePt * 96 / 72}" font-weight="${f.style.bold ? 700 : 400}" font-style="${f.style.italic ? 'italic' : 'normal'}" text-decoration="${f.style.underline ? 'underline' : 'none'}">${escape(f.text)}</text>`).join('');
        return `<defs><clipPath id="${clip}"><rect x="${cell.x + p.left}" y="${cell.y + p.top}" width="${Math.max(0, cell.width - p.left - p.right)}" height="${Math.max(0, cell.height - p.top - p.bottom)}"/></clipPath></defs><g clip-path="url(#${clip})">${text}</g>`;
      }).join('');
    } else if (element.type === 'image' && !element.assetId) {
      content = '';
    } else if (element.type === 'image') {
      const image = await loadImage(element.assetId!);
      const orientation = imageUsesCameraExif(element,Boolean(deck.pptxSource)) ? image.orientation : 1;
      const photo = cameraOrientation(image.width,image.height,orientation);
      const options = imageOptions(element), { source, destination: d } = imageLayout(options,g,photo);
      const exif = orientation === 1 ? '' : ` transform="matrix(${photo.matrix.join(' ')})"`;
      content = `<svg x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" viewBox="${source.x} ${source.y} ${source.width} ${source.height}" preserveAspectRatio="none" overflow="hidden"><image${exif} href="${image.uri}" width="${image.width}" height="${image.height}" preserveAspectRatio="none"/></svg>`;
      if (options.flipH || options.flipV) content = `<g transform="translate(${options.flipH ? g.width : 0} ${options.flipV ? g.height : 0}) scale(${options.flipH ? -1 : 1} ${options.flipV ? -1 : 1})">${content}</g>`;
      if (options.clipPath?.length) {
        const clipPaths = options.clipPath.filter(p => p.fill !== false).map(p => `<path d="${pathData(p.commands, g.width, g.height)}"/>`).join('');
        if (clipPaths) content = `<defs><clipPath id="img-clip-${element.id}">${clipPaths}</clipPath></defs><g clip-path="url(#img-clip-${element.id})">${content}</g>`;
      }
    } else if (element.type === 'path') {
      content = element.path!.map(path=>`<path d="${pathData(path.commands,g.width,g.height)}" fill="${path.fill?s.fill:'none'}" fill-opacity="${s.fillOpacity??1}" stroke="${path.stroke?s.stroke:'none'}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`).join('');
    } else if (element.type === 'ellipse') {
      content = `<ellipse cx="${g.width / 2}" cy="${g.height / 2}" rx="${g.width / 2}" ry="${g.height / 2}" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'triangle') {
      content = `<path d="M ${g.width / 2} 0 L ${g.width} ${g.height} L 0 ${g.height} Z" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    } else if (element.type === 'line') {
      const a = Math.min(g.width / 3, Math.max(8, s.strokeWidth * 4));
      const arrow = (tip: number, back: number, open: boolean) => `<path d="M ${back} ${2 - a / 2} L ${tip} 2 L ${back} ${2 + a / 2}${open ? '' : ' Z'}" fill="${open ? 'none' : s.stroke}"${open ? ` stroke="${s.stroke}" stroke-width="${s.strokeWidth}"` : ''}/>`;
      content = `<path d="M 0 2 H ${g.width}" fill="none" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"/>` + (element.connector?.endArrow && s.strokeWidth > 0 ? arrow(g.width, g.width - a, element.connector.endArrowStyle === 'open') : '') + (element.connector?.startArrow && s.strokeWidth > 0 ? arrow(0, a, element.connector.startArrowStyle === 'open') : '');
    } else {
      content = `<rect rx="${element.type === 'roundRect' ? Math.min(g.width, g.height) / 6 : 0}" width="${g.width}" height="${g.height}" fill="${s.fill}" fill-opacity="${s.fillOpacity??1}" stroke="${s.stroke}" stroke-opacity="${s.strokeOpacity??1}" stroke-width="${s.strokeWidth}"/>`;
    }
    if (element.type !== 'text' && hasTextBody(element.type) && element.text) content += textMarkup(element);
    if(element.type==='line')content=`<g opacity="${s.strokeOpacity??1}">${content}</g>`;
    const opacity = element.type === 'table' ? 1 : s.opacity;
    if (s.shadow) {
      const sh = s.shadow, angle = sh.rotateWithShape ? 0 : -g.rotation * Math.PI / 180;
      const dx = sh.x * Math.cos(angle) - sh.y * Math.sin(angle), dy = sh.x * Math.sin(angle) + sh.y * Math.cos(angle);
      const pad = sh.blur * 3 + Math.abs(dx) + Math.abs(dy) + 4;
      const region = { x: -pad, y: -pad, width: g.width + pad * 2, height: g.height + pad * 2 };
      const bounds = `x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}"`;
      if (options.forPdf) {
        const image = content && s.opacity > 0 && sh.opacity > 0 ? await shadowImage(content, g, transform, bounds, pad, dx, dy, sh, pixelBudget, options.signal) : '';
        const clip = `shadow-clip-${element.id}`;
        body.push(`<g opacity="${opacity}">${image}<g transform="${transform}"><defs><clipPath id="${clip}"><rect ${bounds}/></clipPath></defs><g clip-path="url(#${clip})">${content}</g></g></g>`);
        continue;
      }
      content = `<defs><filter id="shadow-${element.id}" filterUnits="userSpaceOnUse" ${bounds}><feDropShadow dx="${dx}" dy="${dy}" stdDeviation="${sh.blur/2}" flood-color="${sh.color}" flood-opacity="${sh.opacity}"/></filter></defs><g filter="url(#shadow-${element.id})">${content}</g>`;
    }
    body.push(`<g transform="${transform}" opacity="${opacity}">${content}</g>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="1280" height="720">${body.join('')}</svg>`;
}

export async function renderSlide(deck: Deck, slide: Slide, width: number, loadImage = previewImages()) {
  const svg = await renderSlideSvg(deck, slide, loadImage);
  return renderAsync(svg, { fitTo: { mode: 'width', value: width }, font: previewFont });
}

export function renderSlidePng(deck: RenderSource, slide: Slide | Pick<Slide, 'id'>, width = 960, versionId?: string): Promise<Buffer> {
  const render = async () => {
    const document = await resolveRenderSource(deck);
    const page = 'elements' in slide ? slide : document.slides.find(s => s.id === slide.id);
    if (!page) throw new DocumentError(410, 'TARGET_DELETED', '页面不存在');
    return (await renderSlide(document, page, width)).asPng();
  };
  return versionId ? fixedOutput([deck.id, versionId, slide.id, width].join(':'), render) : render();
}

export async function renderSlidesBatchParallel(
  jobs: readonly { deck: Deck; slide: Slide; width: number }[],
  options: {
    assetConcurrency?: number;
    renderConcurrency?: number;
    loadImage?: (id: string) => Promise<PreviewImage>;
    signal?: AbortSignal;
  } = {},
): Promise<Buffer[]> {
  if (jobs.length === 0) return [];
  const loadImage = options.loadImage ?? previewImages();
  const assetLimit = Math.max(1, Math.min(6, options.assetConcurrency ?? DEFAULT_ASSET_PREFETCH_CONCURRENCY));
  const renderLimit = Math.max(1, Math.min(4, options.renderConcurrency ?? DEFAULT_SLIDE_RENDER_CONCURRENCY));

  const uniqueAssets = collectUniqueSlideAssetIds(jobs);
  if (uniqueAssets.length > 0) {
    await mapBoundedConcurrency(uniqueAssets, assetLimit, id => loadImage(id), options.signal);
  }

  return mapBoundedConcurrency(
    jobs,
    renderLimit,
    async job => (await renderSlide(job.deck, job.slide, job.width, loadImage)).asPng(),
    options.signal,
  );
}

export async function renderParallelComparisonPng(
  items: readonly { deck: Deck; slide: Slide; label: string }[],
  thumbWidth = 520,
  options: {
    assetConcurrency?: number;
    renderConcurrency?: number;
    loadImage?: (id: string) => Promise<PreviewImage>;
  } = {},
): Promise<{ png: Buffer; width: number; height: number }> {
  if (items.length < 2 || items.length > 4) {
    throw new DocumentError(422, 'INVALID_COMPARE_COUNT', '对比渲染需要 2 至 4 个页面或候选方案');
  }
  const columns = 2;
  const rows = Math.ceil(items.length / columns);
  const thumbW = Math.min(720, Math.max(280, Math.round(thumbWidth)));
  const thumbH = Math.round((thumbW * 9) / 16);
  const pad = 18;
  const gap = 18;
  const labelH = 30;
  const boardW = pad * 2 + columns * thumbW + (columns - 1) * gap;
  const boardH = pad * 2 + rows * (thumbH + labelH) + (rows - 1) * gap;

  const maxBoardDim = 2560;
  const maxBoardPixels = 4_000_000;
  const boardScale = Math.min(
    1,
    maxBoardDim / boardW,
    maxBoardDim / boardH,
    Math.sqrt(maxBoardPixels / (boardW * boardH)),
  );
  const outW = Math.max(64, Math.round(boardW * boardScale));
  const outH = Math.max(64, Math.round(boardH * boardScale));
  const rasterThumbW = Math.max(120, Math.round(thumbW * boardScale));

  const pngBuffers = await renderSlidesBatchParallel(
    items.map(item => ({ deck: item.deck, slide: item.slide, width: rasterThumbW })),
    options,
  );

  const font = escape(previewFontFamily('Noto Sans CJK SC'));
  const cells = items.map((item, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = pad + col * (thumbW + gap);
    const y = pad + row * (thumbH + labelH + gap);
    const uri = `data:image/png;base64,${pngBuffers[i].toString('base64')}`;
    return (
      `<g transform="translate(${x} ${y})">` +
      `<text x="4" y="19" fill="#0F172A" font-family="${font}, sans-serif" font-size="14" font-weight="700">${escape(item.label.slice(0, 42))}</text>` +
      `<rect x="-1" y="${labelH - 1}" width="${thumbW + 2}" height="${thumbH + 2}" rx="4" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.5"/>` +
      `<image x="0" y="${labelH}" width="${thumbW}" height="${thumbH}" href="${uri}"/>` +
      `</g>`
    );
  });

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${outW}" height="${outH}" viewBox="0 0 ${boardW} ${boardH}">` +
    `<rect width="${boardW}" height="${boardH}" fill="#E2E8F0"/>` +
    cells.join('') +
    `</svg>`;

  const rendered = await renderAsync(svg, { font: previewFont });
  return {
    png: rendered.asPng(),
    width: rendered.width,
    height: rendered.height,
  };
}

export async function renderParallelContactSheetPng(
  deck: Deck,
  slides: readonly Slide[],
  options: {
    columns?: number;
    thumbWidth?: number;
    title?: string;
    challengeSvg?: (sheetWidth: number) => string;
    assetConcurrency?: number;
    renderConcurrency?: number;
    loadImage?: (id: string) => Promise<PreviewImage>;
  } = {},
): Promise<{ png: Buffer; width: number; height: number; columns: number; rows: number }> {
  if (!slides.length) {
    throw new DocumentError(422, 'EMPTY_CONTACT_SHEET', '没有可生成缩略图总览的页面');
  }
  const defaultCols = slides.length <= 2 ? slides.length : slides.length <= 4 ? 2 : slides.length <= 12 ? 3 : 4;
  const columns = Math.min(4, Math.max(1, options.columns ?? defaultCols));
  const rows = Math.ceil(slides.length / columns);
  const thumbW = Math.min(640, Math.max(240, Math.round(options.thumbWidth ?? 384)));
  const thumbH = Math.round((thumbW * 9) / 16);
  const pad = 20;
  const gapX = 18;
  const gapY = 26;
  const captionH = 26;
  const headerH = options.challengeSvg || options.title ? 52 : 16;

  const sheetWidth = pad * 2 + columns * thumbW + Math.max(0, columns - 1) * gapX;
  const sheetHeight = headerH + pad + rows * (thumbH + captionH) + Math.max(0, rows - 1) * gapY;

  const maxSheetWidth = 2560;
  const maxSheetHeight = 3200;
  const maxSheetPixels = 4_800_000;
  const sheetScale = Math.min(
    1,
    maxSheetWidth / sheetWidth,
    maxSheetHeight / sheetHeight,
    Math.sqrt(maxSheetPixels / (sheetWidth * sheetHeight)),
  );
  const outWidth = Math.max(64, Math.round(sheetWidth * sheetScale));
  const outHeight = Math.max(64, Math.round(sheetHeight * sheetScale));
  const rasterThumbW = Math.max(96, Math.round(thumbW * sheetScale));

  const pngBuffers = await renderSlidesBatchParallel(
    slides.map(slide => ({ deck, slide, width: rasterThumbW })),
    {
      assetConcurrency: options.assetConcurrency,
      renderConcurrency: options.renderConcurrency,
      loadImage: options.loadImage,
    },
  );

  const font = escape(previewFontFamily('Noto Sans CJK SC'));
  const cards = slides.map((slide, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = pad + col * (thumbW + gapX);
    const y = headerH + row * (thumbH + captionH + gapY);
    const uri = `data:image/png;base64,${pngBuffers[i].toString('base64')}`;
    const label = `#${i + 1} · ${slide.name.slice(0, 24)}`;
    return (
      `<g transform="translate(${x} ${y})">` +
      `<rect x="-1" y="-1" width="${thumbW + 2}" height="${thumbH + 2}" rx="4" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.5"/>` +
      `<image x="0" y="0" width="${thumbW}" height="${thumbH}" href="${uri}"/>` +
      `<text x="4" y="${thumbH + 18}" fill="#1E293B" font-family="${font}, sans-serif" font-size="13" font-weight="700">${escape(label)}</text>` +
      `</g>`
    );
  });

  const headerText = options.title
    ? `<text x="${pad}" y="31" fill="#0F172A" font-family="${font}, sans-serif" font-size="16" font-weight="700">${escape(options.title.slice(0, 64))}</text>`
    : '';
  const badge = options.challengeSvg ? options.challengeSvg(sheetWidth) : '';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${outWidth}" height="${outHeight}" viewBox="0 0 ${sheetWidth} ${sheetHeight}">` +
    `<rect width="${sheetWidth}" height="${sheetHeight}" fill="#F1F5F9"/>` +
    headerText +
    cards.join('') +
    badge +
    `</svg>`;

  const finalRender = await renderAsync(svg, { font: previewFont });
  return {
    png: finalRender.asPng(),
    width: finalRender.width,
    height: finalRender.height,
    columns,
    rows,
  };
}
