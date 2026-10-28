import { z } from 'zod';
import { imageSize } from 'image-size';
import { DocumentError } from '@mappt/document';
import { saveAsset } from './store.ts';
import type { Access } from './auth.ts';

export const imageUploadSchema = z.object({ name: z.string().min(1).max(200), mime: z.enum(['image/png', 'image/jpeg']), data: z.string().max(7_000_000) });
export async function uploadImageAsset(value: unknown, access?: Access, deckId?: string, workspaceId?: string) {
  const input = imageUploadSchema.parse(value);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new DocumentError(422, 'INVALID_IMAGE', '图片编码无效');
  const data = Buffer.from(input.data, 'base64');
  const png = input.mime === 'image/png' && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = input.mime === 'image/jpeg' && data[0] === 255 && data[1] === 216 && data[2] === 255;
  if ((!png && !jpeg) || data.length > 5 * 1024 * 1024) throw new DocumentError(422, 'INVALID_IMAGE', '仅支持 5 MB 以内的 PNG/JPEG 图片');
  let size;
  try {
    size = imageSize(data);
    if (!size.width || !size.height || size.width * size.height > 40_000_000) throw new Error('Image too large');
  } catch { throw new DocumentError(422, 'INVALID_IMAGE', '图片损坏或尺寸超过 4000 万像素'); }
  return { ...await saveAsset(input.name, input.mime, data, access, deckId, workspaceId), width: size.width, height: size.height, byteLength: data.length };
}
