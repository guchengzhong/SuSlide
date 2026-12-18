import type { Slide } from '@suslide/document';

// Keep notes, asset IDs and editable objects in this editor, not in a paste
// into an unrelated app. Only a matching clipboard marker may restore them.
export const slideMime = 'application/x-suslide-slides';

export function snapshotSlides(slides: readonly Slide[]) {
  const key = crypto.randomUUID();
  const text = slides.map(s => s.name).join('\n');
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const html = `<span data-suslide-slides="${key}">${escaped}</span>`;
  return { key, slides: structuredClone(slides), text, html };
}

export function slideMarker(html: string) {
  return html.match(/\bdata-suslide-slides=["']([a-f0-9-]{36})["']/i)?.[1];
}

export async function writeSlideClipboard(snapshot: ReturnType<typeof snapshotSlides>, data?: Pick<DataTransfer, 'setData'>) {
  if (data) {
    data.setData('text/plain', snapshot.text);
    data.setData('text/html', snapshot.html);
    data.setData(slideMime, snapshot.key);
  } else {
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([snapshot.text], { type: 'text/plain' }),
      'text/html': new Blob([snapshot.html], { type: 'text/html' }),
    })]);
  }
}
