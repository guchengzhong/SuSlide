import { buffer } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';
import { DOMParser } from '@xmldom/xmldom';
import PDFKit from 'pdfkit';
import svgToPdf from 'svg-to-pdfkit';
import type { Deck } from '@suslide/document';
import { previewImages, renderSlideSvg } from './preview.ts';
import { pdfFontCallback, preparePdfFonts } from './pdf-fonts.ts';
import { checkExportPreflight } from './export-preflight.ts';
import { fixedOutput, resolveRenderSource, type RenderSource } from './render-cache.ts';

const waiting = new Set<() => void>();
let active = 0;

function acquire(signal: AbortSignal) {
  signal.throwIfAborted();
  if (active < 2) { active++; return; }
  return new Promise<void>((resolve, reject) => {
    const grant = () => { signal.removeEventListener('abort', cancel); resolve(); };
    const cancel = () => { waiting.delete(grant); reject(signal.reason); };
    waiting.add(grant);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export function exportPdf(deck: RenderSource, versionId?: string, signal?: AbortSignal, allowMissingPreviews = false): Promise<Buffer> {
  const render = async (renderSignal: AbortSignal) => {
    await acquire(renderSignal);
    try {
      renderSignal.throwIfAborted();
      const resolved = await resolveRenderSource(deck);
      await checkExportPreflight(resolved, 'pdf', allowMissingPreviews);
      renderSignal.throwIfAborted();
      return await renderPdf(resolved, renderSignal);
    } finally {
      const next = waiting.values().next().value;
      if (next) { waiting.delete(next); next(); }
      else active--;
    }
  };
  return versionId ? fixedOutput([deck.id, versionId, 'pdf', ...(allowMissingPreviews ? ['confirmed'] : [])].join(':'), render, signal)
    : render(signal ?? new AbortController().signal);
}

async function renderPdf(deck: Deck, signal: AbortSignal): Promise<Buffer> {
  const options = {
    autoFirstPage: false,
    // The slide layout already applies Office/camera orientation to each image.
    ignoreOrientation: true,
    info: { Title: deck.title, Creator: 'SuSlide', Subject: `Saved presentation revision ${deck.revision}` },
  };
  const pdf = new PDFKit(options);
  const loadImage = previewImages();
  try {
    for (const slide of deck.slides) {
      await setImmediate(undefined, { signal });
      const source = await renderSlideSvg(deck, slide, loadImage, { forPdf: true, signal });
      signal.throwIfAborted();
      const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
      if (!svg) throw new Error('无法生成 PDF 页面');
      preparePdfFonts(svg);
      // svg-to-pdfkit resolves clip paths and gradients through SVGSVGElement.getElementById.
      // xmldom has a generic root element. Index its local definitions once per page.
      const ids = new Map(Array.from(svg.getElementsByTagName('*'))
        .filter(element => element.hasAttribute('id')).map(element => [element.getAttribute('id'),element]));
      Object.assign(svg, { getElementById: (id: string) => ids.get(id) ?? null });
      pdf.addPage({ size: [960, 540], margin: 0 });
      svgToPdf(pdf, svg as unknown as SVGSVGElement, 0, 0, {
        fontCallback: pdfFontCallback,
        imageCallback(uri) {
          if (!/^data:image\/(?:png|jpeg);base64,/i.test(uri)) throw new Error('PDF 图片格式无效');
          return uri;
        },
      });
    }
    signal.throwIfAborted();
    pdf.end();
    return await buffer(pdf);
  } finally {
    pdf.destroy();
  }
}
