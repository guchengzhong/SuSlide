import { crc32, deflateSync } from 'node:zlib';

export const maxTiffBytes = 50 * 1024 * 1024;
export const maxConvertedPngBytes = 5 * 1024 * 1024;
const maxTiffDimension = 16_384;
const maxTiffPixels = 16_000_000;
const maxIfdEntries = 256;

export type TiffLimits = {
  maxBytes?: number;
  maxDimension?: number;
  maxPixels?: number;
  maxPngBytes?: number;
};

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const emptyBytes = new Uint8Array(0);
const typeSizes: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const forbiddenTags = new Set([320, 322, 323, 324, 325, 330, 338, 512, 513, 529, 530]);
const criticalValueTags = new Set([258, 273, 279, 339]);

function pngChunk(type: 'IHDR' | 'IDAT' | 'IEND', payload: Uint8Array): Buffer<ArrayBuffer> {
  const chunk = Buffer.alloc(12 + payload.byteLength);
  chunk.writeUInt32BE(payload.byteLength, 0);
  chunk.write(type, 4, 4, 'ascii');
  chunk.set(payload, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + payload.byteLength)) >>> 0, 8 + payload.byteLength);
  return chunk;
}

/** Transcode a bounded, single-image uncompressed 24-bit RGB TIFF to PNG; return null for any unsupported or invalid input. */
export function tiffToPng(data: Uint8Array, limits: TiffLimits = {}): Buffer<ArrayBuffer> | null {
  const maxBytes = limits.maxBytes ?? maxTiffBytes;
  const maxDimension = limits.maxDimension ?? maxTiffDimension;
  const maxPixels = limits.maxPixels ?? maxTiffPixels;
  const maxPngBytes = limits.maxPngBytes ?? maxConvertedPngBytes;

  if (data.byteLength < 26 || data.byteLength > maxBytes) return null;
  const littleEndian = data[0] === 0x49 && data[1] === 0x49;
  const bigEndian = data[0] === 0x4d && data[1] === 0x4d;
  if (!littleEndian && !bigEndian) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint16(2, littleEndian) !== 42) return null;
  const ifdOffset = view.getUint32(4, littleEndian);
  if (ifdOffset < 8 || ifdOffset + 2 > data.byteLength) return null;
  const entryCount = view.getUint16(ifdOffset, littleEndian);
  if (entryCount < 1 || entryCount > maxIfdEntries) return null;
  const ifdEnd = ifdOffset + 2 + entryCount * 12 + 4;
  if (ifdEnd > data.byteLength) return null;
  if (view.getUint32(ifdEnd - 4, littleEndian) !== 0) return null;

  const reservedIntervals: [number, number][] = [[0, 8], [ifdOffset, ifdEnd]];
  const seenTags = new Set<number>();
  const entries = new Map<number, { type: number; count: number; valueOffset: number }>();

  for (let i = 0; i < entryCount; i++) {
    const pos = ifdOffset + 2 + i * 12;
    const tag = view.getUint16(pos, littleEndian);
    if (seenTags.has(tag) || forbiddenTags.has(tag)) return null;
    seenTags.add(tag);
    const type = view.getUint16(pos + 2, littleEndian);
    const unit = typeSizes[type];
    if (!unit) return null;
    const count = view.getUint32(pos + 4, littleEndian);
    const byteLength = count * unit;
    if (byteLength > data.byteLength) return null;
    let valueOffset = pos + 8;
    if (byteLength > 4) {
      valueOffset = view.getUint32(pos + 8, littleEndian);
      if (valueOffset < 8 || valueOffset + byteLength > data.byteLength) return null;
      if (valueOffset < ifdEnd && valueOffset + byteLength > ifdOffset) return null;
      if (criticalValueTags.has(tag)) reservedIntervals.push([valueOffset, valueOffset + byteLength]);
    }
    entries.set(tag, { type, count, valueOffset });
  }

  const readUints = (tag: number, allowLong: boolean, maxCount = 1): number[] | undefined | null => {
    const entry = entries.get(tag);
    if (!entry) return undefined;
    const validType = entry.type === 3 || (allowLong && entry.type === 4);
    if (!validType || entry.count < 1 || entry.count > maxCount) return null;
    const values = new Array<number>(entry.count);
    const step = entry.type === 3 ? 2 : 4;
    for (let i = 0; i < entry.count; i++) {
      values[i] = entry.type === 3
        ? view.getUint16(entry.valueOffset + i * step, littleEndian)
        : view.getUint32(entry.valueOffset + i * step, littleEndian);
    }
    return values;
  };
  const readSingle = (tag: number, allowLong: boolean): number | undefined | null => {
    const values = readUints(tag, allowLong, 1);
    return values ? values[0] : values;
  };

  const newSubfileType = readSingle(254, true);
  if (newSubfileType === null || (newSubfileType !== undefined && newSubfileType !== 0)) return null;
  const subfileType = readSingle(255, false);
  if (subfileType === null || (subfileType !== undefined && subfileType !== 1)) return null;

  const width = readSingle(256, true), height = readSingle(257, true);
  if (!width || !height || width > maxDimension || height > maxDimension || width * height > maxPixels) return null;

  const bitsPerSample = readUints(258, false, 3);
  if (!bitsPerSample || bitsPerSample.length !== 3 || bitsPerSample.some(bits => bits !== 8)) return null;

  const compression = readSingle(259, false);
  if (compression === null || (compression ?? 1) !== 1) return null;

  const photometric = readSingle(262, false);
  if (photometric !== 2) return null;

  const fillOrder = readSingle(266, false);
  if (fillOrder === null || (fillOrder ?? 1) !== 1) return null;

  const orientation = readSingle(274, false);
  if (orientation === null || (orientation ?? 1) !== 1) return null;

  const samplesPerPixel = readSingle(277, false);
  if (samplesPerPixel !== 3) return null;

  const rowsPerStripRaw = readSingle(278, true);
  if (rowsPerStripRaw === null || rowsPerStripRaw === 0) return null;
  const rowsPerStrip = Math.min(height, rowsPerStripRaw ?? height);
  const stripCount = Math.ceil(height / rowsPerStrip);

  const planar = readSingle(284, false);
  if (planar === null || (planar ?? 1) !== 1) return null;

  const predictor = readSingle(317, false);
  if (predictor === null || (predictor ?? 1) !== 1) return null;

  const sampleFormat = readUints(339, false, 3);
  if (sampleFormat === null || (sampleFormat !== undefined && (![1, 3].includes(sampleFormat.length) || sampleFormat.some(v => v !== 1)))) return null;

  const stripOffsets = readUints(273, true, stripCount);
  const stripByteCounts = readUints(279, true, stripCount);
  if (!stripOffsets || !stripByteCounts || stripOffsets.length !== stripCount || stripByteCounts.length !== stripCount) return null;

  const rowBytes = width * 3;
  const intervals: [number, number][] = [...reservedIntervals];
  for (let s = 0; s < stripCount; s++) {
    const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
    const expectedBytes = rows * rowBytes;
    const offset = stripOffsets[s], count = stripByteCounts[s];
    if (count !== expectedBytes || offset < 8 || offset + count > data.byteLength) return null;
    intervals.push([offset, offset + count]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] < intervals[i - 1][1]) return null;
  }

  const stride = 1 + rowBytes;
  const scanlines = new Uint8Array(height * stride);
  const subRow = new Uint8Array(rowBytes);
  const upRow = new Uint8Array(rowBytes);
  const paethRow = new Uint8Array(rowBytes);
  let prev: Uint8Array | undefined;
  let y = 0;

  for (let s = 0; s < stripCount; s++) {
    const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
    let rowStart = stripOffsets[s];
    for (let r = 0; r < rows; r++, y++, rowStart += rowBytes) {
      const cur = data.subarray(rowStart, rowStart + rowBytes);
      let score0 = 0, score1 = 0, score2 = 0, score4 = 0;
      for (let i = 0; i < rowBytes; i++) {
        const x = cur[i];
        const a = i >= 3 ? cur[i - 3] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= 3 ? prev[i - 3] : 0;
        const f1 = (x - a) & 0xff;
        const f2 = (x - b) & 0xff;
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        const f4 = (x - pr) & 0xff;
        subRow[i] = f1;
        upRow[i] = f2;
        paethRow[i] = f4;
        score0 += x < 128 ? x : 256 - x;
        score1 += f1 < 128 ? f1 : 256 - f1;
        score2 += f2 < 128 ? f2 : 256 - f2;
        score4 += f4 < 128 ? f4 : 256 - f4;
      }
      const dst = y * stride;
      if (score4 <= score1 && score4 <= score2 && score4 <= score0) {
        scanlines[dst] = 4;
        scanlines.set(paethRow, dst + 1);
      } else if (score1 <= score2 && score1 <= score0) {
        scanlines[dst] = 1;
        scanlines.set(subRow, dst + 1);
      } else if (score2 <= score0) {
        scanlines[dst] = 2;
        scanlines.set(upRow, dst + 1);
      } else {
        scanlines[dst] = 0;
        scanlines.set(cur, dst + 1);
      }
      prev = cur;
    }
  }

  const idatData = deflateSync(scanlines);
  if (57 + idatData.byteLength > maxPngBytes) return null;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([pngSignature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idatData), pngChunk('IEND', emptyBytes)]);
}
