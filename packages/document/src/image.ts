import { z } from 'zod';

export const cropSchema = z.object({
  x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1),
  width: z.number().finite().min(.001).max(1), height: z.number().finite().min(.001).max(1),
}).refine(crop => crop.x + crop.width <= 1.000001 && crop.y + crop.height <= 1.000001, '裁剪区域不能超出原图');
export const imageFitSchema = z.enum(['stretch', 'contain', 'cover']);
export const imageFitLabels = { stretch: '拉伸', contain: '适应', cover: '填充' } as const;
export const imageOptionsSchema = z.object({ crop: cropSchema, fit: imageFitSchema });
export type ImageCrop = z.infer<typeof cropSchema>;
export type ImageOptions = z.infer<typeof imageOptionsSchema>;
export const fullCrop: ImageCrop = { x: 0, y: 0, width: 1, height: 1 };
export function imageOptions(element: { image?: ImageOptions }): ImageOptions {
  return { crop: { ...(element.image?.crop ?? fullCrop) }, fit: element.image?.fit ?? 'stretch' };
}

/** Source coordinates are fractions of the original image; destination stays inside the frame. */
export function imageLayout(options: ImageOptions, frame: { width: number; height: number }, natural: { width: number; height: number }) {
  const crop = { ...options.crop };
  const sourceWidth = crop.width * natural.width, sourceHeight = crop.height * natural.height;
  let destination = { x: 0, y: 0, width: frame.width, height: frame.height };
  if (options.fit === 'contain') {
    const scale = Math.min(frame.width / sourceWidth, frame.height / sourceHeight);
    const width = sourceWidth * scale, height = sourceHeight * scale;
    destination = { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
  } else if (options.fit === 'cover') {
    const scale = Math.max(frame.width / sourceWidth, frame.height / sourceHeight);
    const width = frame.width / scale / natural.width, height = frame.height / scale / natural.height;
    crop.x += (crop.width - width) / 2; crop.y += (crop.height - height) / 2;
    crop.width = width; crop.height = height;
  }
  return { crop, destination, source: { x: crop.x * natural.width, y: crop.y * natural.height,
    width: crop.width * natural.width, height: crop.height * natural.height } };
}
export type ImageLayout = ReturnType<typeof imageLayout>;
