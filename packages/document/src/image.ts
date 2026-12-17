import { z } from 'zod';
import { vectorPathSchema } from './path.ts';

export const cropSchema = z.object({
  x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1),
  width: z.number().finite().min(.001).max(1), height: z.number().finite().min(.001).max(1),
}).refine(crop => crop.x + crop.width <= 1.000001 && crop.y + crop.height <= 1.000001, '裁剪区域不能超出原图');
export const imageFitSchema = z.enum(['stretch', 'contain', 'cover']);
export const imageFitLabels = { stretch: '拉伸', contain: '适应', cover: '填充' } as const;
export const imageOptionsSchema = z.object({ crop: cropSchema, fit: imageFitSchema, exif: z.enum(['camera','office']).optional(), flipH: z.boolean().optional(), flipV: z.boolean().optional(), clipPath: vectorPathSchema.optional() });
export type ImageCrop = z.infer<typeof cropSchema>;
export type ImageOptions = z.infer<typeof imageOptionsSchema>;
export const fullCrop: ImageCrop = { x: 0, y: 0, width: 1, height: 1 };
export function imageOptions(element: { image?: ImageOptions }): ImageOptions {
  return {
    ...element.image,
    crop: { ...(element.image?.crop ?? fullCrop) },
    fit: element.image?.fit ?? 'stretch',
    ...(element.image?.clipPath ? { clipPath: structuredClone(element.image.clipPath) } : {}),
  };
}

export function imageUsesCameraExif(element: {image?: ImageOptions}, imported = false) {
  return (element.image?.exif ?? (imported ? 'office' : 'camera')) === 'camera';
}

// EXIF maps raw JPEG pixel coordinates into the upright photo coordinate system.
export function cameraOrientation(w: number, h: number, orientation = 1) {
  const transforms: Record<number, [number[], number, boolean, boolean]> = {
    2: [[-1,0,0,1,w,0],0,true,false], 3: [[-1,0,0,-1,w,h],180,false,false],
    4: [[1,0,0,-1,0,h],0,false,true], 5: [[0,1,1,0,0,0],90,false,true],
    6: [[0,1,-1,0,h,0],90,false,false], 7: [[0,-1,-1,0,h,w],90,true,false],
    8: [[0,-1,1,0,0,w],270,false,false],
  };
  const [matrix,rotation,flipH,flipV] = transforms[orientation] ?? [[1,0,0,1,0,0],0,false,false];
  const swap = orientation >= 5 && orientation <= 8;
  return {width: swap ? h : w,height: swap ? w : h,matrix,rotation,flipH,flipV,swap};
}

export function rawPhotoCrop(crop: ImageCrop, orientation: number): ImageCrop {
  const {x,y,width,height} = crop, right = Math.max(0,1-x-width), bottom = Math.max(0,1-y-height);
  switch (orientation) {
    case 2: return {...crop,x:right};
    case 3: return {...crop,x:right,y:bottom};
    case 4: return {...crop,y:bottom};
    case 5: return {x:y,y:x,width:height,height:width};
    case 6: return {x:y,y:right,width:height,height:width};
    case 7: return {x:bottom,y:right,width:height,height:width};
    case 8: return {x:bottom,y:x,width:height,height:width};
    default: return crop;
  }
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
