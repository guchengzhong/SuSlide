import { z } from 'zod';
import { imageSize } from 'image-size';
import { cameraOrientation, DocumentError } from '@suslide/document';
import { getAsset, pool, saveAsset } from './store.ts';
import { assertAsset, type Access } from './auth.ts';

/** Revalidate access even when the browser already has the original image. */
export async function httpImage(id: string, access: Access, validator: string | string[] | undefined, head: boolean) {
  await assertAsset(pool, id, access);
  const tags = (Array.isArray(validator) ? validator.join(',') : validator ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  const { rows } = await pool.query<{ mime: string; etag: string; bytes: number; unchanged: boolean; encoded: string | null }>(`
    SELECT mime, etag, octet_length(data) AS bytes, unchanged,
           CASE WHEN unchanged OR $3 THEN NULL ELSE encode(data, 'base64') END AS encoded
    FROM (SELECT revision.*, (etag=ANY($2::text[]) OR '*'=ANY($2::text[])) AS unchanged
          FROM (SELECT mime, data, '"' || md5(id || ':' || xmin::text) || '"' AS etag FROM assets WHERE id=$1) revision) checked`,
    [id, tags, head]);
  const row = rows[0];
  if (!row) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  return { mime: row.mime, etag: row.etag, bytes: row.bytes, unchanged: row.unchanged,
    data: row.encoded === null ? undefined : Buffer.from(row.encoded, 'base64') };
}

export async function imageMetadata(id: string, access: Access, cameraExif = true) {
  await assertAsset(pool, id, access);
  const { rows } = await pool.query<{ name: string; mime: string; header: Buffer; bytes: number }>(
    'SELECT name, mime, substring(data FROM 1 FOR 8192) AS header, octet_length(data) AS bytes FROM assets WHERE id=$1', [id]);
  const row = rows[0];
  if (!row) throw new DocumentError(404, 'ASSET_NOT_FOUND', '图片不存在');
  let size;
  try { size = imageSize(row.header); }
  catch (error) { if (row.header.length === row.bytes) throw error; }
  // Some JPEG files carry large metadata segments before the frame header.
  if (!size?.width || !size.height) size = imageSize((await getAsset(id, access)).data);
  const { width, height } = cameraExif && size.orientation ? cameraOrientation(size.width!, size.height!, size.orientation) : size;
  return { id, name: row.name, mime: row.mime, width, height };
}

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
  const { width, height } = size.orientation ? cameraOrientation(size.width, size.height, size.orientation) : size;
  return { ...await saveAsset(input.name, input.mime, data, access, deckId, workspaceId), width, height, byteLength: data.length };
}
