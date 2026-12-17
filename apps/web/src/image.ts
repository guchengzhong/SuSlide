import { imageLayout, pathData, type ImageOptions } from '@suslide/document';

// Chromium applies camera orientation even for createImageBitmap(..., {imageOrientation: 'none'}).
// Drop only Exif APP1 segments from the temporary decode input for native Office pictures.
export async function officeImageBlob(original: Blob): Promise<Blob> {
  if (original.type !== 'image/jpeg') return original;
  const bytes = new Uint8Array(await original.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return original;

  let position = 2, keptFrom = 0;
  const kept: Blob[] = [];
  while (position < bytes.length && bytes[position] === 0xff) {
    const start = position;
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (position + 2 > bytes.length) break;
    const length = (bytes[position] << 8) | bytes[position + 1];
    const end = position + length, data = position + 2;
    if (length < 2 || end > bytes.length) break;
    if (marker === 0xe1 && length >= 8 &&
        bytes[data] === 0x45 && bytes[data + 1] === 0x78 && bytes[data + 2] === 0x69 &&
        bytes[data + 3] === 0x66 && bytes[data + 4] === 0 && bytes[data + 5] === 0) {
      kept.push(original.slice(keptFrom, start));
      keptFrom = end;
    }
    position = end;
  }
  if (!kept.length) return original;
  return new Blob([...kept, original.slice(keptFrom)], { type: original.type });
}

export function drawImageFrame(context: CanvasRenderingContext2D, image: HTMLImageElement, options: ImageOptions, frame: { width: number; height: number }) {
  const { source: s, destination: d } = imageLayout(options, frame, { width: image.naturalWidth, height: image.naturalHeight });
  context.save();
  if (options.clipPath?.length) {
    const clip = new Path2D(options.clipPath.filter(p => p.fill !== false).map(p => pathData(p.commands, frame.width, frame.height)).join(' '));
    context.clip(clip);
  }
  context.translate(d.x + (options.flipH ? d.width : 0), d.y + (options.flipV ? d.height : 0));
  context.scale(options.flipH ? -1 : 1, options.flipV ? -1 : 1);
  context.drawImage(image, s.x, s.y, s.width, s.height, 0, 0, d.width, d.height);
  context.restore();
}
