import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { applyBatch, createChart, dependenciesFor, DocumentError, makeElement, newDeck, planSelection, type Deck, type Operation } from '@suslide/document';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx, preservationIssues } from './roundtrip.ts';
import { detectPptxAspect, pptxPageLayout } from './pageAspect.ts';
import { ns, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const apply = (deck: Deck, ops: Operation[]) => applyBatch(deck, { idempotencyKey: 'aspect_test', ops, readSet: dependenciesFor(deck, ops) });
const approx = (actual: number, expected: number, eps = 0.02) => assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected}`);

async function buildAspectFixture(cx: number, cy: number, options?: { withBleed?: boolean }) {
  const empty = newDeck('aspect_seed', 'Aspect source', 'slide');
  const title = makeElement({
    id: 'title',
    name: 'title',
    type: 'text',
    text: 'Original heading',
    geometry: { x: 100, y: 60, width: 320, height: 80, rotation: 0 },
  });
  title.style.fontSizePt = 20;
  const box = makeElement({
    id: 'box',
    name: 'box',
    type: 'rect',
    geometry: { x: 100, y: 200, width: 200, height: 100, rotation: 0 },
  });
  box.style.strokeWidth = 2;
  const line = makeElement({
    id: 'connector',
    name: 'connector',
    type: 'line',
    connector: { start: { objectId: 'box', anchor: 'right' }, end: { x: 380, y: 250 }, endArrow: true },
  });
  const chart = createChart('chart', 'bar', () => 'series');
  chart.name = 'chart';
  chart.geometry = { x: 420, y: 200, width: 460, height: 260, rotation: 0 };

  const ops: Operation[] = [
    { type: 'addElement', slideId: 'slide', element: title },
    { type: 'addElement', slideId: 'slide', element: box },
    { type: 'addElement', slideId: 'slide', element: line },
    { type: 'addElement', slideId: 'slide', element: chart },
  ];
  if (options?.withBleed) {
    const bleed = makeElement({
      id: 'bleed_banner',
      name: 'bleed_banner',
      type: 'rect',
      text: 'Bleed label',
      geometry: { x: 40, y: 20, width: 120, height: 40, rotation: 0 },
    });
    ops.push({ type: 'addElement', slideId: 'slide', element: bleed });
  }
  const built = apply(empty, ops).deck;
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  for (const part of Object.keys(zip.files).filter(p => /^ppt\/charts\/chart\d+\.xml$/.test(p))) {
    zip.file(part, (await zip.file(part)!.async('string')).replace(/(<c:grouping\b[^>]*val=")clustered"/, '$1stacked"'));
  }
  if (options?.withBleed) {
    const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
    const bleedNode = Array.from(slideDoc.getElementsByTagNameNS(ns.p, 'sp')).find(
      s => descendant(s, 'cNvPr')?.getAttribute('name') === 'bleed_banner',
    )!;
    child(descendant(bleedNode, 'xfrm'), 'off')!.setAttribute('x', String(-40 * 9525));
    zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
  }
  const pres = await readXml(zip, 'ppt/presentation.xml');
  const size = descendant(pres, 'sldSz')!;
  size.setAttribute('cx', String(cx));
  size.setAttribute('cy', String(cy));
  zip.file('ppt/presentation.xml', serializeXml(pres));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const imported = await importPptx(bytes, {
    deckId: 'imported_aspect',
    title: 'Imported aspect',
    sourceId: 'aspect_source',
    render: async requests => requests.map(() => ({ image: png.toString('base64') })),
  });
  return {
    bytes,
    ...imported,
    assets: new Map(imported.assets.map(a => [a.id, a as ImageAsset])),
  };
}

const byName = (deck: Deck, name: string) => deck.slides[0].elements.find(e => e.name === name || e.name === name + ' 文字')!;

test('4:3 与 16:10 导入等比缩放水平居中、输出留白提示；无修改保真导出字节一致', async () => {
  assert.equal(detectPptxAspect(12192000, 6858000), '16:9');
  assert.equal(detectPptxAspect(9144000, 5715000), '16:10');
  assert.equal(detectPptxAspect(9144000, 6858000), '4:3');

  for (const [cx, cy, expectedAspect, expectedScale, expectedOffsetX, expectedWidth] of [
    [9144000, 6858000, '4:3', 1, 160, 960],
    [12192000, 9144000, '4:3', 0.75, 160, 960],
    [9144000, 5715000, '16:10', 1.2, 64, 1152],
    [13716000, 8572500, '16:10', 0.8, 64, 1152],
  ] as const) {
    const layout = pptxPageLayout(cx, cy);
    assert.equal(layout.aspect, expectedAspect);
    approx(layout.pageScale, expectedScale, 1e-9);
    approx(layout.pageScale * layout.physicalScale, 1, 1e-12);
    approx(layout.bounds.x, expectedOffsetX, 1e-9);
    approx(layout.bounds.y, 0, 1e-9);
    approx(layout.bounds.width, expectedWidth, 1e-9);
    approx(layout.bounds.height, 720, 1e-9);
    const identity = layout.matrix.multiply(layout.matrix.inverse()).values();
    [1, 0, 0, 1, 0, 0].forEach((v, i) => approx(identity[i], v, 1e-9));

    const f = await buildAspectFixture(cx, cy);
    assert.equal(f.deck.pageSize.width, 1280);
    assert.equal(f.deck.pageSize.height, 720);
    const ratioWarning = f.source.warnings[0] ?? '';
    assert.match(ratioWarning, new RegExp(expectedAspect));
    assert.match(ratioWarning, /居中/);
    assert.match(ratioWarning, /留白/);
    assert.match(ratioWarning, /16:9/);
    assert.match(ratioWarning, /保真导出/);

    const title = byName(f.deck, 'title');
    const box = byName(f.deck, 'box');
    approx(title.geometry.x, expectedOffsetX + 100 * expectedScale);
    approx(title.geometry.y, 60 * expectedScale);
    approx(title.geometry.width, 320 * expectedScale);
    approx(title.geometry.height, 80 * expectedScale);
    approx(title.style.fontSizePt, 20 * expectedScale);
    approx(box.geometry.x, expectedOffsetX + 100 * expectedScale);
    approx(box.geometry.y, 200 * expectedScale);
    approx(box.geometry.width, 200 * expectedScale);
    approx(box.geometry.height, 100 * expectedScale);
    approx(box.style.strokeWidth, 2 * expectedScale);

    assert.deepEqual(preservationIssues(f.deck, f.source), []);
    const untouched = await exportPreservedPptx(
      f.deck,
      async () => assert.fail('未修改文稿不应读取资源'),
      f.bytes,
      f.source,
    );
    assert.equal(untouched.equals(f.bytes), true);
  }
});

test('4:3 与 16:10 原地改字、移动旋转、新增对象与新页组合保真回写维持原稿比例，回读坐标与字号一致', async () => {
  for (const [cx, cy] of [
    [12192000, 9144000], // 4:3 with pageScale = 0.75
    [9144000, 5715000],  // 16:10 with pageScale = 1.2
  ] as const) {
    const f = await buildAspectFixture(cx, cy);
    const layout = pptxPageLayout(cx, cy);
    const slide = f.deck.slides[0];
    const title = byName(f.deck, 'title');
    const box = byName(f.deck, 'box');

    const addedBox = makeElement({
      id: 'added_rotated',
      name: 'added_rotated',
      type: 'roundRect',
      geometry: { x: layout.bounds.x + 120, y: 480, width: 180, height: 80, rotation: 20 },
    });
    addedBox.style.strokeWidth = 3;

    const addedText = makeElement({
      id: 'added_note',
      name: 'added_note',
      type: 'text',
      paragraphs: [{ runs: [{ text: 'New letterbox-safe caption', style: { fontSizePt: 18, bold: true } }], lineHeight: 1.2 }],
      geometry: { x: layout.bounds.x + 360, y: 520, width: 320, height: 70, rotation: 0 },
    });
    addedText.style.fontSizePt = 18;

    const p2Left = makeElement({
      id: 'p2_left',
      name: 'p2_left',
      type: 'ellipse',
      geometry: { x: layout.bounds.x + 80, y: 140, width: 160, height: 90, rotation: 15 },
    });
    const p2Right = makeElement({
      id: 'p2_right',
      name: 'p2_right',
      type: 'rect',
      geometry: { x: layout.bounds.x + 420, y: 220, width: 150, height: 90, rotation: 0 },
    });
    const p2Link = makeElement({
      id: 'p2_link',
      name: 'p2_link',
      type: 'line',
      connector: { start: { objectId: 'p2_left', anchor: 'right' }, end: { objectId: 'p2_right', anchor: 'left' }, endArrow: true },
    });

    let edited = apply(f.deck, [
      {
        type: 'setRichText',
        slideId: slide.id,
        objectId: title.id,
        paragraphs: [{ runs: [{ text: 'Updated heading', style: { fontSizePt: title.style.fontSizePt, bold: true } }], lineHeight: 1.2 }],
      },
      { type: 'addElement', slideId: slide.id, element: addedBox },
      { type: 'addElement', slideId: slide.id, element: addedText },
      {
        type: 'addSlide',
        slideId: 'extra_slide',
        name: 'Extra slide',
        elements: [p2Left, p2Right, p2Link],
        groups: [{ id: 'p2_group', name: 'Page2 pair', objectIds: ['p2_left', 'p2_right'] }],
      },
    ]).deck;
    edited = applyBatch(edited, { idempotencyKey: 'move_box', ...planSelection(edited, slide.id, [box.id], { type: 'move', dx: 24, dy: 18 }) }).deck;
    edited = apply(edited, [
      { type: 'setGeometry', slideId: slide.id, objectId: box.id, geometry: { rotation: 15 } },
    ]).deck;

    assert.deepEqual(preservationIssues(edited, f.source), []);
    const saved = await exportPreservedPptx(edited, f.assets, f.bytes, f.source);
    const beforeZip = await JSZip.loadAsync(f.bytes);
    const afterZip = await JSZip.loadAsync(saved);

    // Original complex chart and embedded workbook remain byte-identical.
    for (const part of Object.keys(beforeZip.files).filter(n => !beforeZip.files[n].dir && /^ppt\/(charts|embeddings)\//.test(n))) {
      assert.equal((await beforeZip.file(part)!.async('nodebuffer')).equals(await afterZip.file(part)!.async('nodebuffer')), true, part);
    }
    // Preserved export retains the original slide cx/cy and w/h ratio.
    const outPres = await readXml(afterZip, f.source.presentationPart);
    const outSize = descendant(outPres, 'sldSz')!;
    assert.equal(Number(outSize.getAttribute('cx')), cx);
    assert.equal(Number(outSize.getAttribute('cy')), cy);

    // Check native inverse-scaled font size in XML (20pt in source = sz 2000).
    const outSlide1 = await readXml(afterZip, f.source.slides[0].part);
    const updatedShape = Array.from(outSlide1.getElementsByTagNameNS(ns.p, 'sp')).find(s => s.textContent?.includes('Updated heading'))!;
    assert.equal(Number(descendant(updatedShape, 'rPr')?.getAttribute('sz')), 2000);

    // Re-import the preserved export and verify every object roundtrips back to the exact editor state.
    const reopened = await importPptx(saved, {
      deckId: 'reopened',
      title: 'Reopened',
      sourceId: 'reopened_src',
      render: async requests => requests.map(() => ({ image: png.toString('base64') })),
    });
    assert.equal(reopened.deck.slides.length, 2);
    const expectedSlide1 = edited.slides[0];
    const actualTitle = byName(reopened.deck, 'title');
    assert.equal(actualTitle.text, 'Updated heading');
    approx(actualTitle.style.fontSizePt, title.style.fontSizePt);
    for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
      approx(actualTitle.geometry[key], title.geometry[key]);
    }

    const expectedBox = expectedSlide1.elements.find(e => e.id === box.id)!;
    const actualBox = byName(reopened.deck, 'box');
    for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
      approx(actualBox.geometry[key], expectedBox.geometry[key]);
    }
    const actualConnector = byName(reopened.deck, 'connector');
    assert.deepEqual(actualConnector.connector?.start, { objectId: actualBox.id, anchor: 'right' });

    const actualAddedBox = byName(reopened.deck, 'added_rotated');
    for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
      approx(actualAddedBox.geometry[key], addedBox.geometry[key]);
    }
    approx(actualAddedBox.style.strokeWidth, 3);

    const actualAddedText = byName(reopened.deck, 'added_note');
    assert.equal(actualAddedText.text, 'New letterbox-safe caption');
    approx(actualAddedText.paragraphs![0].runs[0].style!.fontSizePt!, 18);
    for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
      approx(actualAddedText.geometry[key], addedText.geometry[key]);
    }

    const page2 = reopened.deck.slides[1];
    assert.equal(page2.groups?.length, 1);
    const [rLeft, rRight, rLink] = page2.elements;
    for (const [expected, actual] of [[p2Left, rLeft], [p2Right, rRight]] as const) {
      for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
        approx(actual.geometry[key], expected.geometry[key]);
      }
    }
    assert.deepEqual(rLink.connector?.start, { objectId: rLeft.id, anchor: 'right' });
    assert.deepEqual(rLink.connector?.end, { objectId: rRight.id, anchor: 'left' });

    // Standard export uses the 16:9 canvas (1280x720 = 12192000x6858000 EMU).
    const standardZip = await JSZip.loadAsync(await exportPptx(edited, f.assets));
    const stdSize = descendant(await readXml(standardZip, 'ppt/presentation.xml'), 'sldSz')!;
    assert.equal(Number(stdSize.getAttribute('cx')), 1280 * 9525);
    assert.equal(Number(stdSize.getAttribute('cy')), 720 * 9525);
  }
});

test('越界检测考虑旋转且仅拦截新增或几何变更越界对象，原生未改出血对象不受影响', async () => {
  for (const [cx, cy, leftEdge, rightEdge] of [
    [9144000, 6858000, 160, 1120],
    [9144000, 5715000, 64, 1216],
  ] as const) {
    const f = await buildAspectFixture(cx, cy, { withBleed: true });
    const slide = f.deck.slides[0];
    const box = byName(f.deck, 'box');
    const bleedText = slide.elements.find(e => e.text === 'Bleed label')!;
    const bleedRect = slide.elements.find(e => e.name === 'bleed_banner' && e.type === 'rect')!;
    assert.ok(bleedRect.geometry.x < leftEdge);

    // 1. Native unmodified bleeding object does not block byte-identical preserved export.
    assert.deepEqual(preservationIssues(f.deck, f.source), []);
    assert.equal((await exportPreservedPptx(f.deck, f.assets, f.bytes, f.source)).equals(f.bytes), true);

    // 2. Non-geometric edits (text / style) on the native bleeding object remain allowed.
    const textEditedOnBleed = apply(f.deck, [
      { type: 'setRichText', slideId: slide.id, objectId: bleedText.id, paragraphs: [{ runs: [{ text: 'Updated bleed label' }] }] },
      { type: 'setStyle', slideId: slide.id, objectId: bleedRect.id, style: { fill: '#336699' } },
    ]).deck;
    assert.deepEqual(preservationIssues(textEditedOnBleed, f.source), []);
    assert.ok((await exportPreservedPptx(textEditedOnBleed, f.assets, f.bytes, f.source)).length > 0);

    // 3. Adding an object in left letterbox, right letterbox, or top/bottom overflow triggers standard-export guidance.
    for (const badGeometry of [
      { x: leftEdge - 30, y: 120, width: 100, height: 60, rotation: 0 },
      { x: rightEdge - 60, y: 120, width: 100, height: 60, rotation: 0 },
      { x: leftEdge + 40, y: -15, width: 100, height: 60, rotation: 0 },
      { x: leftEdge + 40, y: 680, width: 100, height: 60, rotation: 0 },
    ]) {
      const withOut = apply(f.deck, [
        { type: 'addElement', slideId: slide.id, element: makeElement({ id: 'out_obj', type: 'rect', geometry: badGeometry }) },
      ]).deck;
      const issues = preservationIssues(withOut, f.source);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].slideId, slide.id);
      assert.equal(issues[0].objectId, 'out_obj');
      assert.match(issues[0].message, /标准导出/);
      await assert.rejects(
        () => exportPreservedPptx(withOut, f.assets, f.bytes, f.source),
        (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PRESERVATION_UNSUPPORTED',
      );
    }

    // 4. Moving an existing object into the letterbox margin triggers standard-export guidance; moving back clears it.
    const movedOut = apply(f.deck, [
      { type: 'setGeometry', slideId: slide.id, objectId: box.id, geometry: { x: leftEdge - 10 } },
    ]).deck;
    assert.ok(preservationIssues(movedOut, f.source).some(i => i.objectId === box.id && /标准导出/.test(i.message)));
    await assert.rejects(() => exportPreservedPptx(movedOut, f.assets, f.bytes, f.source), /标准导出/);

    const movedBackIn = apply(movedOut, [
      { type: 'setGeometry', slideId: slide.id, objectId: box.id, geometry: { x: leftEdge + 20 } },
    ]).deck;
    assert.deepEqual(preservationIssues(movedBackIn, f.source), []);

    // 5. Rotation pushes corner outside visible page boundary even though unrotated [x, x+width] is inside.
    const rotatedCornerOut = apply(f.deck, [
      {
        type: 'addElement',
        slideId: slide.id,
        element: makeElement({
          id: 'rotated_out',
          type: 'rect',
          geometry: { x: leftEdge + 10, y: 200, width: 100, height: 200, rotation: 45 },
        }),
      },
    ]).deck;
    const rotatedIssues = preservationIssues(rotatedCornerOut, f.source);
    assert.equal(rotatedIssues.length, 1);
    assert.equal(rotatedIssues[0].objectId, 'rotated_out');
    assert.match(rotatedIssues[0].message, /标准导出/);
    await assert.rejects(() => exportPreservedPptx(rotatedCornerOut, f.assets, f.bytes, f.source), /标准导出/);

    const rotatedExistingOut = apply(f.deck, [
      {
        type: 'setGeometry',
        slideId: slide.id,
        objectId: box.id,
        geometry: { x: rightEdge - 110, y: 200, width: 100, height: 200, rotation: 45 },
      },
    ]).deck;
    assert.ok(preservationIssues(rotatedExistingOut, f.source).some(i => i.objectId === box.id && /标准导出/.test(i.message)));

    // 6. Rotated thin bar whose unrotated x < leftEdge, but whose actual 90°-rotated visual bounds lie completely inside.
    const rotatedInside = apply(f.deck, [
      {
        type: 'addElement',
        slideId: slide.id,
        element: makeElement({
          id: 'rotated_inside',
          name: 'rotated_inside',
          type: 'rect',
          geometry: { x: leftEdge - 20, y: 200, width: 200, height: 40, rotation: 90 },
        }),
      },
    ]).deck;
    assert.deepEqual(preservationIssues(rotatedInside, f.source), []);
    const exportedRotated = await exportPreservedPptx(rotatedInside, f.assets, f.bytes, f.source);
    const rereadRotated = await importPptx(exportedRotated, {
      deckId: 'rotated_reopen',
      title: 'Rotated reopen',
      sourceId: 'rot_src',
      render: async requests => requests.map(() => ({ image: png.toString('base64') })),
    });
    const actualBar = rereadRotated.deck.slides[0].elements.find(e => e.name === 'rotated_inside')!;
    approx(actualBar.geometry.x, leftEdge - 20);
    approx(actualBar.geometry.y, 200);
    approx(actualBar.geometry.width, 200);
    approx(actualBar.geometry.height, 40);
    approx(actualBar.geometry.rotation, 90);
  }
});

test('不支持的 1:1、竖版与其他非常规比例继续拒绝导入', async () => {
  const base = await exportPptx(newDeck('ratio_reject', 'Reject ratios', 'slide'), new Map());
  for (const [cx, cy] of [
    [6858000, 6858000],  // 1:1
    [5143500, 6858000],  // 3:4 portrait
    [6858000, 12192000], // 9:16 portrait
    [9144000, 6096000],  // 3:2
    [8572500, 6858000],  // 5:4
    [16002000, 6858000], // 21:9
    [0, 6858000],        // invalid zero width
  ] as const) {
    assert.equal(detectPptxAspect(cx, cy), null);
    assert.throws(
      () => pptxPageLayout(cx, cy),
      (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PAGE_SIZE',
    );
    const zip = await JSZip.loadAsync(base);
    const pres = await readXml(zip, 'ppt/presentation.xml');
    const size = descendant(pres, 'sldSz')!;
    size.setAttribute('cx', String(cx));
    size.setAttribute('cy', String(cy));
    zip.file('ppt/presentation.xml', serializeXml(pres));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    await assert.rejects(
      () => importPptx(bytes, { deckId: 'bad', title: 'Bad ratio', sourceId: 'bad_src' }),
      (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PAGE_SIZE',
    );
  }
});
