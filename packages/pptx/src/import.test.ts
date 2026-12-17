import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, inflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { imageSize } from 'image-size';
import { applyBatch, dependenciesFor, DocumentError, makeElement, maxElementsPerSlide, newDeck, type Deck, type ElementInput, type Operation } from '@suslide/document';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';
import { parseOfficeDrawing } from './officeClipboard.ts';
import { ns, parseXml, readXml, serializeXml } from './archive.ts';
import { xmlDescendant as descendant } from './officeXml.ts';
import { tiffToPng } from './tiff.ts';

const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'import_test', ops, readSet: dependenciesFor(deck, ops) }).deck;

type TestTiffOptions = {
  width: number;
  height: number;
  pixels?: Uint8Array;
  bigEndian?: boolean;
  rowsPerStrip?: number;
  compression?: number;
  photometric?: number;
  planar?: number;
  orientation?: number;
  bitsPerSample?: number[];
  samplesPerPixel?: number;
  nextIfd?: number;
  extraTags?: { tag: number; type: number; values: number[] }[];
  stripOffsetsOverride?: number[];
  stripByteCountsOverride?: number[];
};

function buildRgbTiff(opts: TestTiffOptions): Buffer {
  const le = !(opts.bigEndian ?? true);
  const { width, height } = opts;
  const samplesPerPixel = opts.samplesPerPixel ?? 3;
  const bits = opts.bitsPerSample ?? [8, 8, 8];
  const bytesPerSample = Math.max(1, Math.ceil((bits[0] ?? 8) / 8));
  const rowBytes = Math.max(1, width) * samplesPerPixel * bytesPerSample;
  const pixels = opts.pixels ?? new Uint8Array(Math.max(1, height) * rowBytes);
  const rowsPerStrip = opts.rowsPerStrip ?? 14;
  const effRows = Math.max(1, Math.min(Math.max(1, height), rowsPerStrip));
  const stripCount = Math.max(1, Math.ceil(Math.max(1, height) / effRows));

  const expectedCounts = Array.from({ length: stripCount }, (_, s) => {
    const rows = Math.min(effRows, Math.max(0, height - s * effRows));
    return rows * rowBytes;
  });
  const stripByteCounts = opts.stripByteCountsOverride ?? expectedCounts;
  const stripOffsetsPlaceholder = new Array<number>(stripCount).fill(0);

  type RawTag = { tag: number; type: number; values: number[] };
  const intType = (v: number) => (v < 65536 ? 3 : 4);
  const tags: RawTag[] = [
    { tag: 256, type: intType(width), values: [width] },
    { tag: 257, type: intType(height), values: [height] },
    { tag: 258, type: 3, values: bits },
    { tag: 259, type: 3, values: [opts.compression ?? 1] },
    { tag: 262, type: 3, values: [opts.photometric ?? 2] },
    { tag: 273, type: 4, values: stripOffsetsPlaceholder },
    ...(opts.orientation !== undefined ? [{ tag: 274, type: 3, values: [opts.orientation] }] : []),
    { tag: 277, type: 3, values: [samplesPerPixel] },
    { tag: 278, type: intType(rowsPerStrip), values: [rowsPerStrip] },
    { tag: 279, type: 4, values: stripByteCounts },
    { tag: 282, type: 5, values: [72, 1] },
    { tag: 284, type: 3, values: [opts.planar ?? 1] },
    ...(opts.extraTags ?? []),
  ].sort((a, b) => a.tag - b.tag);

  const unitOf = (type: number) => (type === 5 ? 8 : type === 4 ? 4 : type === 3 ? 2 : 1);
  const countOf = (t: RawTag) => (t.type === 5 ? t.values.length / 2 : t.values.length);
  const ifdOffset = 8;
  const ifdSize = 2 + tags.length * 12 + 4;
  let extCursor = ifdOffset + ifdSize;
  const extPositions = new Map<RawTag, number>();
  for (const t of tags) {
    const byteLen = countOf(t) * unitOf(t.type);
    if (byteLen > 4) {
      extPositions.set(t, extCursor);
      extCursor += byteLen + (byteLen % 2);
    }
  }
  const pixelStart = extCursor;
  for (let s = 0; s < stripCount; s++) {
    stripOffsetsPlaceholder[s] = opts.stripOffsetsOverride?.[s] ?? (pixelStart + s * effRows * rowBytes);
  }

  const out = Buffer.alloc(pixelStart + pixels.byteLength);
  out[0] = le ? 0x49 : 0x4d;
  out[1] = le ? 0x49 : 0x4d;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint16(2, 42, le);
  view.setUint32(4, ifdOffset, le);
  view.setUint16(ifdOffset, tags.length, le);

  const writeValues = (targetPos: number, type: number, values: number[]) => {
    if (type === 5) {
      for (let i = 0; i < values.length; i += 2) {
        view.setUint32(targetPos + i * 4, values[i], le);
        view.setUint32(targetPos + i * 4 + 4, values[i + 1], le);
      }
    } else if (type === 4) {
      values.forEach((v, i) => view.setUint32(targetPos + i * 4, v >>> 0, le));
    } else if (type === 3) {
      values.forEach((v, i) => view.setUint16(targetPos + i * 2, v & 0xffff, le));
    } else {
      values.forEach((v, i) => { out[targetPos + i] = v & 0xff; });
    }
  };

  tags.forEach((t, idx) => {
    const pos = ifdOffset + 2 + idx * 12;
    const count = countOf(t);
    const byteLen = count * unitOf(t.type);
    view.setUint16(pos, t.tag, le);
    view.setUint16(pos + 2, t.type, le);
    view.setUint32(pos + 4, count, le);
    if (byteLen <= 4) {
      writeValues(pos + 8, t.type, t.values);
    } else {
      const extPos = extPositions.get(t)!;
      view.setUint32(pos + 8, extPos, le);
      writeValues(extPos, t.type, t.values);
    }
  });
  view.setUint32(ifdOffset + 2 + tags.length * 12, opts.nextIfd ?? 0, le);
  out.set(pixels, pixelStart);
  return out;
}

function decodeRgbPng(png: Uint8Array): { width: number; height: number; pixels: Buffer } {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8, width = 0, height = 0, sawIend = false;
  const idatParts: Uint8Array[] = [];
  while (pos < png.byteLength) {
    const length = view.getUint32(pos, false);
    const type = Buffer.from(png.subarray(pos + 4, pos + 8)).toString('ascii');
    const payload = png.subarray(pos + 8, pos + 8 + length);
    const expectedCrc = view.getUint32(pos + 8 + length, false);
    assert.equal(crc32(png.subarray(pos + 4, pos + 8 + length)) >>> 0, expectedCrc, `CRC mismatch in ${type}`);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8, false);
      height = view.getUint32(pos + 12, false);
      assert.equal(payload[8], 8);
      assert.equal(payload[9], 2);
    } else if (type === 'IDAT') {
      idatParts.push(payload);
    } else if (type === 'IEND') {
      sawIend = true;
    }
    pos += 12 + length;
  }
  assert.equal(sawIend, true);
  const inflated = inflateSync(Buffer.concat(idatParts));
  const rowBytes = width * 3, stride = 1 + rowBytes;
  assert.equal(inflated.byteLength, height * stride);
  const pixels = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * stride];
    const src = y * stride + 1, dst = y * rowBytes, prevDst = (y - 1) * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const raw = inflated[src + i];
      const a = i >= 3 ? pixels[dst + i - 3] : 0;
      const b = y > 0 ? pixels[prevDst + i] : 0;
      const c = y > 0 && i >= 3 ? pixels[prevDst + i - 3] : 0;
      let recon = raw;
      if (filter === 1) recon = (raw + a) & 0xff;
      else if (filter === 2) recon = (raw + b) & 0xff;
      else if (filter === 3) recon = (raw + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        recon = (raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      } else assert.equal(filter, 0);
      pixels[dst + i] = recon;
    }
  }
  return { width, height, pixels };
}

function makeTestPixels(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      pixels[idx] = (x * 19 + y * 7 + 25) & 0xff;
      pixels[idx + 1] = (x * 5 + y * 31 + 110) & 0xff;
      pixels[idx + 2] = ((x ^ y) * 23 + 200) & 0xff;
    }
  }
  return pixels;
}

async function embedTiffInPptx(tiffBytes: Uint8Array, opts: { hiddenPic?: boolean; extension?: string; secondSlideReuse?: boolean } = {}): Promise<Buffer> {
  const ext = opts.extension ?? 'tiff';
  const base = newDeck('tiff_deck', 'TIFF source', 'slide1');
  const pic = makeElement({ id: 'tiff_pic', name: 'Maze TIFF', type: 'image', assetId: 'seed_png', ...(opts.hiddenPic ? { hidden: true } : {}), geometry: { x: 120, y: 100, width: 480, height: 270, rotation: 0 } });
  const label = makeElement({ id: 'caption', name: 'Caption', type: 'text', text: 'Slide 24 caption', geometry: { x: 120, y: 420, width: 400, height: 60, rotation: 0 } });
  const ops: Operation[] = [
    { type: 'addElement', slideId: 'slide1', element: pic },
    { type: 'addElement', slideId: 'slide1', element: label },
    ...(opts.secondSlideReuse ? [{
      type: 'addSlide' as const,
      slideId: 'slide2',
      name: 'Slide 2',
      elements: [makeElement({ id: 'tiff_pic_2', name: 'Maze TIFF Copy', type: 'image', assetId: 'seed_png', geometry: { x: 80, y: 80, width: 320, height: 180, rotation: 0 } })],
    }] : []),
  ];
  const exported = await exportPptx(apply(base, ops), new Map([['seed_png', { id: 'seed_png', mime: 'image/png', data: onePixelPng }]]));
  const zip = await JSZip.loadAsync(exported);
  const oldMedia = zip.file(/^ppt\/media\/[^/]+\.png$/i)[0];
  assert.ok(oldMedia);
  const oldFileName = oldMedia.name.slice('ppt/media/'.length);
  const newFileName = `image24.${ext}`;
  zip.remove(oldMedia.name);
  zip.file(`ppt/media/${newFileName}`, tiffBytes);

  for (const relEntry of zip.file(/^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/)) {
    const xml = await relEntry.async('string');
    zip.file(relEntry.name, xml.replaceAll(`../media/${oldFileName}`, `../media/${newFileName}`));
  }
  const ctDoc = await readXml(zip, '[Content_Types].xml');
  if (!Array.from(ctDoc.documentElement.childNodes).some(n => n.nodeType === 1 && (n as Element).getAttribute('Extension') === ext)) {
    const def = ctDoc.createElementNS(ns.ct, 'Default');
    def.setAttribute('Extension', ext);
    def.setAttribute('ContentType', 'image/tiff');
    ctDoc.documentElement.appendChild(def);
    zip.file('[Content_Types].xml', serializeXml(ctDoc));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('单页 300 个文本框正常导入；301 个文本框及展开超限对象返回明确 DocumentError 422，且其他页错误不被误判', async () => {
  const makeBoxes = (count: number): ElementInput[] => Array.from({ length: count }, (_, i) =>
    makeElement({
      id: `tb_${i + 1}`,
      name: `文本框 ${i + 1}`,
      type: 'text',
      text: `条目 ${i + 1}`,
      geometry: { x: (i % 20) * 60, y: Math.floor(i / 20) * 40, width: 56, height: 32, rotation: 0 },
    }));

  // 1. Exactly 300 textboxes must succeed.
  const base300 = newDeck('limit_300', '300 textboxes', 'page1');
  const deck300 = apply(base300, [
    { type: 'addSlide', slideId: 's1', name: '第 1 页', elements: makeBoxes(maxElementsPerSlide) },
    { type: 'deleteSlide', slideId: 'page1' },
  ]);
  const bytes300 = await exportPptx(deck300, new Map());
  const ok300 = await importPptx(bytes300, { deckId: 'ok_300', sourceId: 'src_300', title: 'Valid 300' });
  assert.equal(ok300.deck.slides[0].elements.length, 300);

  // 2. Page 2 with 301 textboxes (Page 1 has 2 valid textboxes) -> DocumentError 422 with page 2, 301, 300, and split advice.
  const twoPageBase = newDeck('two_page', 'Two pages', 'init');
  const twoPageDeck = apply(twoPageBase, [
    { type: 'addSlide', slideId: 'p1', name: 'Page 1', elements: makeBoxes(2).map((e, i) => ({ ...e, id: `p1_${i}` })) },
    { type: 'addSlide', slideId: 'p2', name: 'Page 2', elements: makeBoxes(maxElementsPerSlide) },
    { type: 'deleteSlide', slideId: 'init' },
  ]);
  const twoPageZip = await JSZip.loadAsync(await exportPptx(twoPageDeck, new Map()));
  const slide2Doc = await readXml(twoPageZip, 'ppt/slides/slide2.xml');
  const shapes2 = Array.from(slide2Doc.getElementsByTagNameNS(ns.p, 'sp'));
  assert.equal(shapes2.length, 300);
  const extraShape = shapes2[0].cloneNode(true) as Element;
  descendant(extraShape, 'cNvPr')!.setAttribute('id', '9999');
  descendant(extraShape, 'cNvPr')!.setAttribute('name', 'tb_301');
  extraShape.getElementsByTagNameNS(ns.a, 't')[0].textContent = '条目 301';
  shapes2[0].parentNode!.appendChild(extraShape);
  twoPageZip.file('ppt/slides/slide2.xml', serializeXml(slide2Doc));
  const bytes301OnPage2 = await twoPageZip.generateAsync({ type: 'nodebuffer' });

  await assert.rejects(
    () => importPptx(bytes301OnPage2, { deckId: 'fail_301', sourceId: 'src_301', title: '301 boxes' }),
    (error: unknown) => {
      assert.ok(error instanceof DocumentError);
      assert.equal(error.status, 422);
      assert.match(error.message, /第 2 页/);
      assert.match(error.message, /301/);
      assert.match(error.message, /300/);
      assert.match(error.message, /拆分/);
      return true;
    },
  );

  // 3. Real object expansion: 151 filled rectangles with text (151 native <p:sp>, expands to 302 editable elements).
  const filledBase = newDeck('expanded_302', 'Expanded shapes', 'init');
  const filledShapes: ElementInput[] = Array.from({ length: 151 }, (_, i) => {
    const shape = makeElement({
      id: `filled_${i + 1}`,
      name: `卡片 ${i + 1}`,
      type: 'rect',
      text: `卡片内容 ${i + 1}`,
      geometry: { x: (i % 15) * 80, y: Math.floor(i / 15) * 60, width: 70, height: 48, rotation: 0 },
    });
    shape.style.fill = '#4874CB';
    shape.style.fillOpacity = 1;
    return shape;
  });
  const expandedBytes = await exportPptx(apply(filledBase, [
    { type: 'addSlide', slideId: 's_exp', name: 'Expanded', elements: filledShapes },
    { type: 'deleteSlide', slideId: 'init' },
  ]), new Map());

  await assert.rejects(
    () => importPptx(expandedBytes, { deckId: 'fail_302', sourceId: 'src_302', title: 'Expanded 302' }),
    (error: unknown) => {
      assert.ok(error instanceof DocumentError);
      assert.equal(error.status, 422);
      assert.match(error.message, /第 1 页/);
      assert.match(error.message, /302/);
      assert.match(error.message, /300/);
      assert.match(error.message, /拆分/);
      return true;
    },
  );

  // 4. Nested group containing 301 textboxes (1 top-level <p:grpSp>, expands to 301 elements).
  const groupedZip = await JSZip.loadAsync(bytes301OnPage2);
  const groupedDoc = await readXml(groupedZip, 'ppt/slides/slide2.xml');
  const tree = descendant(groupedDoc, 'spTree')!;
  const groupWrapper = parseXml(
    `<p:grpSp xmlns:p="${ns.p}" xmlns:a="${ns.a}"><p:nvGrpSpPr><p:cNvPr id="8888" name="BigGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="5143500"/><a:chOff x="0" y="0"/><a:chExt cx="9144000" cy="5143500"/></a:xfrm></p:grpSpPr></p:grpSp>`,
  );
  const grpNode = groupedDoc.importNode(groupWrapper.documentElement, true);
  for (const sp of Array.from(tree.getElementsByTagNameNS(ns.p, 'sp'))) grpNode.appendChild(sp);
  tree.appendChild(grpNode);
  groupedZip.file('ppt/slides/slide2.xml', serializeXml(groupedDoc));
  const groupedBytes = await groupedZip.generateAsync({ type: 'nodebuffer' });

  await assert.rejects(
    () => importPptx(groupedBytes, { deckId: 'fail_grp', sourceId: 'src_grp', title: 'Grouped 301' }),
    (error: unknown) => {
      assert.ok(error instanceof DocumentError);
      assert.equal(error.status, 422);
      assert.match(error.message, /第 2 页/);
      assert.match(error.message, /301/);
      assert.match(error.message, /300/);
      assert.match(error.message, /拆分/);
      return true;
    },
  );

  // 5. Page 1 has 300 textboxes, Page 2 has unrelated errors -> must NOT be misclassified as element limit.
  const otherErrBase = newDeck('other_err', 'Other page error', 'init');
  const otherErrBytes = await exportPptx(apply(otherErrBase, [
    { type: 'addSlide', slideId: 'full_page', name: 'Full 300', elements: makeBoxes(maxElementsPerSlide) },
    { type: 'addSlide', slideId: 'err_page', name: 'Error page', elements: ['dup_a', 'dup_b'].map(id => makeElement({ id, type: 'text', text: id })) },
    { type: 'deleteSlide', slideId: 'init' },
  ]), new Map());

  // 5a. Duplicate native shape ID on page 2 -> PPTX_OBJECT_ID
  const dupIdZip = await JSZip.loadAsync(otherErrBytes);
  const errSlideDoc = await readXml(dupIdZip, 'ppt/slides/slide2.xml');
  const errShapes = Array.from(errSlideDoc.getElementsByTagNameNS(ns.p, 'sp'));
  descendant(errShapes[1], 'cNvPr')!.setAttribute('id', descendant(errShapes[0], 'cNvPr')!.getAttribute('id')!);
  dupIdZip.file('ppt/slides/slide2.xml', serializeXml(errSlideDoc));
  await assert.rejects(
    () => dupIdZip.generateAsync({ type: 'nodebuffer' }).then(buf => importPptx(buf, { deckId: 'dup', sourceId: 'src_dup', title: 'Dup' })),
    (error: unknown) => error instanceof DocumentError && error.status === 422 && error.code === 'PPTX_OBJECT_ID',
  );

  // 5b. Missing transform (<a:xfrm>) on page 2 -> rethrows drawing error, never misclassified as PPTX_ELEMENT_LIMIT
  const noXfrmZip = await JSZip.loadAsync(otherErrBytes);
  const noXfrmDoc = await readXml(noXfrmZip, 'ppt/slides/slide2.xml');
  const xfrm = descendant(noXfrmDoc.getElementsByTagNameNS(ns.p, 'sp')[0], 'xfrm')!;
  xfrm.parentNode!.removeChild(xfrm);
  noXfrmZip.file('ppt/slides/slide2.xml', serializeXml(noXfrmDoc));
  await assert.rejects(
    () => noXfrmZip.generateAsync({ type: 'nodebuffer' }).then(buf => importPptx(buf, { deckId: 'no_xfrm', sourceId: 'src_xfrm', title: 'No xfrm' })),
    (error: unknown) => !(error instanceof DocumentError && error.code === 'PPTX_ELEMENT_LIMIT') && error instanceof Error && /位置信息/.test(error.message),
  );
});

test('构造大端多条带与小端 24 位彩色 RGB TIFF 在文件导入中转码为 PNG，像素精确且跨页共享资源', async () => {
  const width = 47, height = 34; // rowsPerStrip=14 -> 3 strips (14, 14, 6 rows), matching Maze strip structure
  const pixels = makeTestPixels(width, height);
  const bigEndianTiff = buildRgbTiff({ width, height, pixels, bigEndian: true, rowsPerStrip: 14 });
  const pptxBytes = await embedTiffInPptx(bigEndianTiff, { secondSlideReuse: true });

  // No `render` callback passed: any fallback would throw, proving native virtual-PNG import succeeded.
  const imported = await importPptx(pptxBytes, { deckId: 'maze_tiff', sourceId: 'maze_src', title: 'Maze 24' });
  assert.equal(imported.source.warnings.length, 0);
  assert.equal(imported.assets.length, 1);
  const asset = imported.assets[0];
  assert.equal(asset.mime, 'image/png');
  assert.ok(asset.data.byteLength <= 5 * 1024 * 1024);
  const meta = imageSize(asset.data);
  assert.equal(meta.type, 'png');
  assert.equal(meta.width, width);
  assert.equal(meta.height, height);

  const decoded = decodeRgbPng(asset.data);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.pixels.equals(pixels), true);

  // Both slides reference the single deduplicated PNG asset without fallback flags.
  const pic1 = imported.deck.slides[0].elements.find(e => e.type === 'image')!;
  const pic2 = imported.deck.slides[1].elements.find(e => e.type === 'image')!;
  assert.equal(pic1.assetId, asset.id);
  assert.equal(pic2.assetId, asset.id);
  assert.equal(pic1.officeFallback, undefined);
  assert.equal(imported.source.slides[0].objects.every(o => !o.fallback), true);

  // Little-endian 2-strip TIFF (inline 4-byte SHORT/LONG boundary) also decodes identically.
  const littleEndianTiff = buildRgbTiff({ width: 19, height: 6, pixels: makeTestPixels(19, 6), bigEndian: false, rowsPerStrip: 3 });
  const lePng = tiffToPng(littleEndianTiff);
  assert.ok(lePng);
  assert.equal(decodeRgbPng(lePng).pixels.equals(makeTestPixels(19, 6)), true);
});

test('TIFF 虚拟副本不修改原始输入字节与保真下载原件，隐藏状态与同页其他编辑保留原 TIFF；标准导出回读和剪贴板入口隔离', async () => {
  const width = 32, height = 20, pixels = makeTestPixels(width, height);
  const tiffBytes = buildRgbTiff({ width, height, pixels, bigEndian: true, rowsPerStrip: 14 });

  // 1. Source buffer & unmodified preserved export remain byte-for-byte identical, including hidden source <p:pic>.
  const originalHiddenBytes = await embedTiffInPptx(tiffBytes, { hiddenPic: true, extension: 'tif' });
  const snapshotBeforeImport = Buffer.from(originalHiddenBytes);
  const importedHidden = await importPptx(originalHiddenBytes, { deckId: 'hidden_src', sourceId: 'src_h', title: 'Hidden TIFF' });
  assert.equal(originalHiddenBytes.equals(snapshotBeforeImport), true);
  const hiddenImage = importedHidden.deck.slides[0].elements.find(e => e.type === 'image')!;
  assert.equal(hiddenImage.hidden, true);
  const untouchedExport = await exportPreservedPptx(importedHidden.deck, async () => assert.fail('未修改原稿不应重读素材'), originalHiddenBytes, importedHidden.source);
  assert.equal(untouchedExport.equals(originalHiddenBytes), true);

  // 2. Hiding a sibling element on the same slide keeps the original `ppt/media/image24.tiff` bytes & relationship intact.
  const originalBytes = await embedTiffInPptx(tiffBytes);
  const originalSnapshot = Buffer.from(originalBytes);
  const imported = await importPptx(originalBytes, { deckId: 'preserve_tiff', sourceId: 'src_p', title: 'Preserve TIFF' });
  assert.equal(originalBytes.equals(originalSnapshot), true);
  const slide = imported.deck.slides[0];
  const caption = slide.elements.find(e => e.type === 'text')!;
  const imageEl = slide.elements.find(e => e.type === 'image')!;
  const assetsMap = new Map<string, ImageAsset>(imported.assets.map(a => [a.id, a]));

  const siblingHiddenDeck = apply(imported.deck, [{ type: 'setObjectState', slideId: slide.id, objectId: caption.id, state: { hidden: true } }]);
  const siblingPreserved = await exportPreservedPptx(siblingHiddenDeck, assetsMap, originalBytes, imported.source);
  assert.equal(originalBytes.equals(originalSnapshot), true);
  const preservedZip = await JSZip.loadAsync(siblingPreserved);
  assert.ok(preservedZip.file('ppt/media/image24.tiff'));
  assert.equal((await preservedZip.file('ppt/media/image24.tiff')!.async('nodebuffer')).equals(tiffBytes), true);
  assert.equal(Object.keys(preservedZip.files).some(name => name.includes('__mappt_virtual_')), false);
  const slideRelsXml = await preservedZip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string');
  assert.match(slideRelsXml, /\.\.\/media\/image24\.tiff/);

  // 3. Hiding the imported TIFF picture itself leaves `originalBytes` untouched and roundtrips through preserved & standard export -> importPptx.
  const selfHiddenDeck = apply(imported.deck, [{ type: 'setObjectState', slideId: slide.id, objectId: imageEl.id, state: { hidden: true } }]);
  const selfPreserved = await exportPreservedPptx(selfHiddenDeck, assetsMap, originalBytes, imported.source);
  assert.equal(originalBytes.equals(originalSnapshot), true);
  const reopenedPreserved = await importPptx(selfPreserved, { deckId: 'reopen_p', sourceId: 'src_rp', title: 'Reopen preserved' });
  assert.equal(reopenedPreserved.deck.slides[0].elements.find(e => e.type === 'image')?.hidden, true);
  assert.equal(decodeRgbPng(reopenedPreserved.assets[0].data).pixels.equals(pixels), true);

  const standardBytes = await exportPptx(imported.deck, assetsMap);
  const reopenedStandard = await importPptx(standardBytes, { deckId: 'reopen_s', sourceId: 'src_rs', title: 'Reopen standard' });
  assert.equal(reopenedStandard.source.warnings.length, 0);
  assert.equal(decodeRgbPng(reopenedStandard.assets[0].data).pixels.equals(pixels), true);

  // 4. Clipboard paste path (`parseOfficeDrawing` on GVML lockedCanvas) is unaffected and still treats TIFF as fallback.
  const clipZip = new JSZip();
  clipZip.file('clipboard/drawings/drawing1.xml', `<a:lockedCanvas xmlns:a="${ns.a}" xmlns:r="${ns.r}"><a:pic><a:nvPicPr><a:cNvPr id="2" name="ClipTIFF"/><a:cNvPicPr/><a:nvPr/></a:nvPicPr><a:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></a:spPr></a:pic></a:lockedCanvas>`);
  clipZip.file('clipboard/drawings/_rels/drawing1.xml.rels', `<Relationships xmlns="${ns.rel}"><Relationship Id="rId1" Type="${ns.r}/image" Target="../media/image1.tiff"/></Relationships>`);
  clipZip.file('clipboard/media/image1.tiff', tiffBytes);
  const pasted = await parseOfficeDrawing(
    { zip: clipZip, drawingPath: 'clipboard/drawings/drawing1.xml', parseXml },
    async () => ({ id: 'clip_asset' }),
    async items => items.map(() => ({ image: onePixelPng.toString('base64') })),
  );
  assert.equal(pasted.fallbacks.length, 1);
  assert.match(pasted.fallbacks[0].reason, /PNG/);
});

test('TIFF 越界、损坏目录、不支持压缩/排布/orientation、超限 PNG 与外部关系安全回退原有占位路径', async () => {
  const width = 16, height = 16, pixels = makeTestPixels(width, height);
  const valid = buildRgbTiff({ width, height, pixels, rowsPerStrip: 6 });
  assert.ok(tiffToPng(valid));

  // Direct parser boundary & format rejections
  assert.equal(tiffToPng(valid.subarray(0, 10)), null);
  assert.equal(tiffToPng(valid.subarray(0, valid.byteLength - 1)), null);
  assert.equal(tiffToPng(valid, { maxBytes: valid.byteLength - 1 }), null);
  assert.equal(tiffToPng(valid, { maxPngBytes: 40 }), null);
  assert.equal(tiffToPng(valid, { maxDimension: 15 }), null);
  assert.equal(tiffToPng(valid, { maxPixels: 200 }), null);
  assert.equal(tiffToPng(buildRgbTiff({ width: 0, height: 10, pixels: new Uint8Array(30) })), null);
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, compression: 5 })), null); // LZW
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, photometric: 5 })), null); // CMYK
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, planar: 2 })), null); // Planar
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, orientation: 6 })), null); // Rotated
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, bitsPerSample: [16, 16, 16] })), null);
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels: new Uint8Array(width * height * 4), bitsPerSample: [8, 8, 8, 8], samplesPerPixel: 4 })), null);
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, nextIfd: 16 })), null); // Multi-page IFD
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, extraTags: [{ tag: 322, type: 3, values: [16] }] })), null); // Tiled
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, extraTags: [{ tag: 259, type: 3, values: [1] }] })), null); // Duplicate tag
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, stripOffsetsOverride: [4, 200, 400] })), null); // Offset in header
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, stripOffsetsOverride: [200, 200, 200] })), null); // Overlapping strips bomb
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, stripOffsetsOverride: [200, 400, valid.byteLength + 100] })), null); // Out-of-bounds strip
  assert.equal(tiffToPng(buildRgbTiff({ width, height, pixels, stripByteCountsOverride: [288, 288, 9999] })), null); // Mismatched strip byte count

  // Forged IFD offset past end of file
  const badIfd = Buffer.from(valid);
  badIfd.writeUInt32BE(badIfd.byteLength + 64, 4);
  assert.equal(tiffToPng(badIfd), null);

  // Import fallback verification: unsupported/out-of-bounds TIFF preserves placeholder fallback path without failing import
  for (const invalidTiff of [
    buildRgbTiff({ width, height, pixels, orientation: 3 }),
    buildRgbTiff({ width, height, pixels, compression: 5 }),
    badIfd,
  ]) {
    const pptx = await embedTiffInPptx(invalidTiff);
    let renderCalls = 0;
    const imported = await importPptx(pptx, {
      deckId: 'fallback_tiff',
      sourceId: 'fallback_src',
      title: 'Fallback TIFF',
      render: async requests => {
        renderCalls += requests.length;
        return requests.map(() => ({ image: onePixelPng.toString('base64'), placeholder: true }));
      },
    });
    assert.equal(renderCalls, 1);
    const img = imported.deck.slides[0].elements.find(e => e.type === 'image')!;
    assert.ok(img.officeFallback);
    assert.equal(imported.source.slides[0].objects.find(o => o.objectIds.includes(img.id))?.fallback, true);
    assert.ok(imported.source.warnings.some(w => w.includes('PNG')));
  }

  // External image relationship must never be read or converted, falling back cleanly
  const extZip = await JSZip.loadAsync(await embedTiffInPptx(valid));
  const relPath = 'ppt/slides/_rels/slide1.xml.rels';
  const relDoc = await readXml(extZip, relPath);
  const imgRel = Array.from(relDoc.documentElement.childNodes).find(
    n => n.nodeType === 1 && (n as Element).getAttribute('Type')?.endsWith('/image'),
  ) as Element;
  imgRel.setAttribute('Target', 'https://example.invalid/external-maze.tiff');
  imgRel.setAttribute('TargetMode', 'External');
  extZip.file(relPath, serializeXml(relDoc));
  extZip.remove('ppt/media/image24.tiff');
  const extBytes = await extZip.generateAsync({ type: 'nodebuffer' });
  const extImported = await importPptx(extBytes, {
    deckId: 'ext_rel',
    sourceId: 'ext_src',
    title: 'External Rel',
    render: async requests => requests.map(() => ({ image: onePixelPng.toString('base64'), placeholder: true })),
  });
  const extImg = extImported.deck.slides[0].elements.find(e => e.type === 'image')!;
  assert.ok(extImg.officeFallback);
  assert.match(extImg.officeFallback!, /外部资源/);
});
