import { randomInt } from 'node:crypto';
import { renderAsync } from '@resvg/resvg-js';
import {
  DocumentError,
  injectSvgOverlay,
  renderVerificationBadgeSvg,
  verificationAlphabet,
  type Deck,
  type Slide,
  type VerificationShape,
} from '@suslide/document';
import { previewFontFamily, previewFontFiles } from './fonts.ts';
import { previewImages, renderSlide, renderSlideSvg } from './preview.ts';

const previewFont = {
  loadSystemFonts: true,
  defaultFontFamily: 'Noto Sans SC',
  fontFiles: previewFontFiles,
};

const shapes: readonly VerificationShape[] = ['circle', 'triangle', 'square', 'diamond'];

const escapeXml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function generateVisualChallenge(): { code: string; shape: VerificationShape } {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += verificationAlphabet[randomInt(0, verificationAlphabet.length)];
  }
  const shape = shapes[randomInt(0, shapes.length)];
  return { code, shape };
}

export async function renderVerifiedSlidePng(
  deck: Deck,
  slide: Slide,
  options: { width?: number; challenge?: { code: string; shape: VerificationShape } } = {},
): Promise<{ png: Buffer; width: number; height: number }> {
  const width = Math.min(1920, Math.max(320, Math.round(options.width ?? 1280)));
  let svg = await renderSlideSvg(deck, slide, previewImages());
  if (options.challenge) {
    const badge = renderVerificationBadgeSvg(options.challenge.code, options.challenge.shape, 1280);
    svg = injectSvgOverlay(svg, badge);
  }
  const rendered = await renderAsync(svg, {
    fitTo: { mode: 'width', value: width },
    font: previewFont,
  });
  return {
    png: rendered.asPng(),
    width: rendered.width,
    height: rendered.height,
  };
}

export async function renderSlideRegionPng(
  deck: Deck,
  slide: Slide,
  region: { x: number; y: number; width: number; height: number },
  outputWidth = 960,
): Promise<{ png: Buffer; width: number; height: number; region: { x: number; y: number; width: number; height: number } }> {
  const x = Math.max(0, Math.min(1272, Math.round(region.x)));
  const y = Math.max(0, Math.min(712, Math.round(region.y)));
  const w = Math.max(8, Math.min(1280 - x, Math.round(region.width)));
  const h = Math.max(8, Math.min(720 - y, Math.round(region.height)));

  const maxRegionDim = 1920;
  const maxRegionPixels = 1920 * 1080;
  let targetWidth = Math.min(maxRegionDim, Math.max(240, Math.round(outputWidth)));
  let targetHeight = Math.max(12, Math.round((targetWidth * h) / w));
  if (targetHeight > maxRegionDim) {
    const scale = maxRegionDim / targetHeight;
    targetHeight = maxRegionDim;
    targetWidth = Math.max(12, Math.round(targetWidth * scale));
  }
  if (targetWidth * targetHeight > maxRegionPixels) {
    const scale = Math.sqrt(maxRegionPixels / (targetWidth * targetHeight));
    targetWidth = Math.max(12, Math.floor(targetWidth * scale));
    targetHeight = Math.max(12, Math.floor(targetHeight * scale));
  }

  // Render full slide safely at 1920x1080 first, then crop via a clean clipPath-free wrapper SVG
  // to avoid native Resvg geom.rs clip-path panics on cropped viewBoxes.
  const fullRendered = await renderSlide(deck, slide, 1920, previewImages());
  const fullUri = `data:image/png;base64,${fullRendered.asPng().toString('base64')}`;
  const croppedSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${targetWidth}" height="${targetHeight}" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="none">` +
    `<image x="0" y="0" width="1280" height="720" preserveAspectRatio="none" href="${fullUri}"/>` +
    `</svg>`;
  const rendered = await renderAsync(croppedSvg, {
    font: { loadSystemFonts: false },
  });
  return {
    png: rendered.asPng(),
    width: rendered.width,
    height: rendered.height,
    region: { x, y, width: w, height: h },
  };
}

export async function renderContactSheetPng(
  deck: Deck,
  slides: Slide[],
  options: {
    columns?: number;
    thumbWidth?: number;
    title?: string;
    challenge?: { code: string; shape: VerificationShape };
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
  const headerH = options.challenge || options.title ? 52 : 16;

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

  const loadImage = previewImages();
  const font = escapeXml(previewFontFamily('Noto Sans CJK SC'));
  const cards: string[] = [];

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = pad + col * (thumbW + gapX);
    const y = headerH + row * (thumbH + captionH + gapY);
    const rendered = await renderSlide(deck, slide, rasterThumbW, loadImage);
    const uri = `data:image/png;base64,${rendered.asPng().toString('base64')}`;
    const label = `#${i + 1} · ${slide.name.slice(0, 24)}`;
    cards.push(
      `<g transform="translate(${x} ${y})">` +
        `<rect x="-1" y="-1" width="${thumbW + 2}" height="${thumbH + 2}" rx="4" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.5"/>` +
        `<image x="0" y="0" width="${thumbW}" height="${thumbH}" href="${uri}"/>` +
        `<text x="4" y="${thumbH + 18}" fill="#1E293B" font-family="${font}, sans-serif" font-size="13" font-weight="700">${escapeXml(label)}</text>` +
      `</g>`,
    );
  }

  const headerText = options.title
    ? `<text x="${pad}" y="31" fill="#0F172A" font-family="${font}, sans-serif" font-size="16" font-weight="700">${escapeXml(options.title.slice(0, 64))}</text>`
    : '';
  const badge = options.challenge
    ? renderVerificationBadgeSvg(options.challenge.code, options.challenge.shape, sheetWidth)
    : '';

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

export async function renderSlidesComparisonPng(
  items: { deck: Deck; slide: Slide; label: string }[],
  thumbWidth = 520,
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

  const loadImage = previewImages();
  const font = escapeXml(previewFontFamily('Noto Sans CJK SC'));
  const cells: string[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = pad + col * (thumbW + gap);
    const y = pad + row * (thumbH + labelH + gap);
    const rendered = await renderSlide(item.deck, item.slide, rasterThumbW, loadImage);
    const uri = `data:image/png;base64,${rendered.asPng().toString('base64')}`;
    cells.push(
      `<g transform="translate(${x} ${y})">` +
        `<text x="4" y="19" fill="#0F172A" font-family="${font}, sans-serif" font-size="14" font-weight="700">${escapeXml(item.label.slice(0, 42))}</text>` +
        `<rect x="-1" y="${labelH - 1}" width="${thumbW + 2}" height="${thumbH + 2}" rx="4" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.5"/>` +
        `<image x="0" y="${labelH}" width="${thumbW}" height="${thumbH}" href="${uri}"/>` +
      `</g>`,
    );
  }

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
