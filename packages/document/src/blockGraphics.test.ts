import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  blockGraphicSpecSchema,
  compileBlockGraphic,
  defaultStyle,
  dependenciesFor,
  evaluateBlockLocalHints,
  evaluateSlideHardCheck,
  geometryBounds,
  isAbusiveWholeSlideSingleBlock,
  makeElement,
  maxBlockGraphicElements,
  newDeck,
  resolveGeometry,
  type BlockGraphicKind,
  type Deck,
  type ElementInput,
  type Operation,
} from './index.ts';

function applyElements(deck: Deck, slideId: string, elements: readonly ElementInput[]): Deck {
  const nonLines = elements.filter(e => e.type !== 'line');
  const lines = elements.filter(e => e.type === 'line');
  const ops: Operation[] = [...nonLines, ...lines].map(element => ({
    type: 'addElement',
    slideId,
    element,
  }));
  return applyBatch(deck, {
    idempotencyKey: 'gfx_apply',
    readSet: dependenciesFor(deck, ops),
    ops,
  }).deck;
}

test('compileBlockGraphic 四类高级矢量图形几何严格落在边界内、无文字无方卡底框、元素数有界且可落入文档模型', () => {
  const kinds: BlockGraphicKind[] = ['flow', 'orbit', 'contour', 'network'];
  const boxes = [
    { x: 740, y: 120, width: 452, height: 340 },
    { x: 64, y: 520, width: 1120, height: 84 },
    { x: 980, y: 96, width: 180, height: 500 },
    { x: 120, y: 160, width: 32, height: 32 },
  ];

  for (const kind of kinds) {
    for (const box of boxes) {
      for (const density of ['low', 0.65, 'high', 8] as const) {
        const els = compileBlockGraphic(
          {
            kind,
            ...box,
            color: '#2F5BEA',
            accent: '#06B6D4',
            density,
            seed: `seed-${kind}-${box.width}x${box.height}`,
          },
          { idPrefix: `t_${kind}` },
        );

        assert.ok(els.length >= 6 && els.length <= maxBlockGraphicElements, `${kind} element count out of range: ${els.length}`);
        assert.ok(maxBlockGraphicElements <= 24);

        for (const el of els) {
          assert.equal(el.text, '', 'Graphic elements must never embed caption/title text');
          assert.notEqual(el.type, 'rect', 'Graphic elements must avoid boxy cards');
          assert.notEqual(el.type, 'roundRect', 'Graphic elements must avoid boxy rounded cards');
          if (el.type === 'path') {
            assert.ok(el.path && el.path.length >= 1);
            for (const sub of el.path!) {
              for (const cmd of sub.commands) {
                if (cmd.type === 'Z') continue;
                const pts =
                  cmd.type === 'C'
                    ? [
                        [cmd.x1, cmd.y1],
                        [cmd.x2, cmd.y2],
                        [cmd.x, cmd.y],
                      ]
                    : cmd.type === 'Q'
                      ? [
                          [cmd.x1, cmd.y1],
                          [cmd.x, cmd.y],
                        ]
                      : [[cmd.x, cmd.y]];
                for (const [nx, ny] of pts) {
                  const wx = el.geometry.x + nx * el.geometry.width;
                  const wy = el.geometry.y + ny * el.geometry.height;
                  assert.ok(
                    wx >= box.x - 0.5 && wx <= box.x + box.width + 0.5,
                    `${kind} path world X=${wx} escaped [${box.x}, ${box.x + box.width}]`,
                  );
                  assert.ok(
                    wy >= box.y - 0.5 && wy <= box.y + box.height + 0.5,
                    `${kind} path world Y=${wy} escaped [${box.y}, ${box.y + box.height}]`,
                  );
                }
              }
            }
          }
        }

        const deck = applyElements(newDeck('d_gfx', '图形几何验证', 's1'), 's1', els);
        const slide = deck.slides[0];
        for (const el of slide.elements) {
          const b = geometryBounds(resolveGeometry(slide, el));
          assert.ok(b.x >= box.x - 0.6 && b.x + b.width <= box.x + box.width + 0.6, `${kind} element ${el.id} X out of bounds`);
          assert.ok(b.y >= box.y - 0.6 && b.y + b.height <= box.y + box.height + 0.6, `${kind} element ${el.id} Y out of bounds`);
        }

        const dumpCheck = isAbusiveWholeSlideSingleBlock(
          2,
          '主舞台矢量视觉块',
          slide,
          els.map(e => e.id),
        );
        assert.equal(dumpCheck.rejected, false, 'Cohesive vector graphic block must not trigger whole-slide dump rejection');
      }
    }
  }
});

test('compileBlockGraphic 保持确定性、seed 与 density 可控，并拒绝越界或畸形输入', () => {
  const specA = {
    kind: 'orbit' as const,
    x: 200,
    y: 120,
    width: 480,
    height: 360,
    color: '#1D4ED8',
    density: 0.75,
    seed: 'cosmos-42',
  };
  const run1 = compileBlockGraphic(specA, { idPrefix: 'det' });
  const run2 = compileBlockGraphic(specA, { idPrefix: 'det' });
  assert.deepEqual(run1, run2, 'Identical graphic spec and seed must compile deterministically');

  const diffSeed = compileBlockGraphic({ ...specA, seed: 'cosmos-99' }, { idPrefix: 'det' });
  assert.notDeepEqual(run1, diffSeed, 'Changing seed must vary graphic geometry');

  const lowFlow = compileBlockGraphic(
    { kind: 'flow', x: 80, y: 120, width: 500, height: 280, color: '#3B63E6', density: 'low', seed: 7 },
    { idPrefix: 'fl' },
  );
  const highFlow = compileBlockGraphic(
    { kind: 'flow', x: 80, y: 120, width: 500, height: 280, color: '#3B63E6', density: 'high', seed: 7 },
    { idPrefix: 'fl' },
  );
  assert.ok(highFlow.length > lowFlow.length, 'Higher density must produce richer curve/particle layers');

  for (const invalid of [
    { kind: 'flow', x: 0, y: 0, width: 12, height: 100, color: '#3B63E6' },
    { kind: 'contour', x: 0, y: 0, width: 200, height: 200, color: 'blue' },
    { kind: 'network', x: 0, y: 0, width: 200, height: 200, color: '#3B63E6', seed: 'x'.repeat(80) },
    { kind: 'orbit', x: 0, y: 0, width: 200, height: 200, color: '#3B63E6', density: 0 },
    { kind: 'flow', x: 0, y: 0, width: 200, height: 200, color: '#3B63E6', extraField: true },
  ]) {
    assert.equal(blockGraphicSpecSchema.safeParse(invalid).success, false);
  }
});

test('evaluateBlockLocalHints 精准捕获当前块出界/溢出/小字/文字重叠/近似对齐，并排除装饰交叠与其他块噪音', () => {
  const base = newDeck('d_hints', '本地质检测试', 's1');
  const flowGraphic = compileBlockGraphic(
    { kind: 'flow', x: 700, y: 140, width: 480, height: 340, color: '#3B63E6', accent: '#14B8A6', seed: 'clean' },
    { idPrefix: 'clean_gfx' },
  );

  // Add an out-of-bounds element in OTHER block + layered decorative background shape + clean graphic block
  const otherOob = makeElement({
    id: 'other_blk_oob',
    type: 'text',
    text: '其他块的越界元素不应污染当前块提示',
    geometry: { x: 1180, y: 40, width: 260, height: 60, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 20, fillOpacity: 0 },
  });
  const bgPlate = makeElement({
    id: 'clean_bg_plate',
    type: 'roundRect',
    text: '',
    geometry: { x: 80, y: 80, width: 520, height: 156, rotation: 0 },
    style: { ...defaultStyle, fill: '#EEF2FF', strokeWidth: 0 },
  });
  const cleanHeroTitle = makeElement({
    id: 'clean_hero_txt',
    type: 'text',
    text: '正常叠放在装饰底板上的主标题',
    geometry: { x: 104, y: 100, width: 470, height: 104, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 30, bold: true, color: '#17213B', fillOpacity: 0 },
  });
  const cleanSingleLine = makeElement({
    id: 'clean_single_line',
    type: 'text',
    text: '单行紧凑副标题不误报溢出',
    geometry: { x: 104, y: 256, width: 380, height: 36, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 20, color: '#3E4C63', fillOpacity: 0 },
  });

  const cleanDeck = applyElements(base, 's1', [otherOob, bgPlate, cleanHeroTitle, cleanSingleLine, ...flowGraphic]);
  const cleanSlide = cleanDeck.slides[0];
  const cleanHard = evaluateSlideHardCheck(cleanDeck, cleanSlide);
  const cleanHints = evaluateBlockLocalHints(
    cleanSlide,
    ['clean_bg_plate', 'clean_hero_txt', 'clean_single_line', ...flowGraphic.map(e => e.id)],
    cleanHard,
  );
  assert.deepEqual(cleanHints, [], 'Decorative vector layers, background plate under text, single-line tight box, and other-block issues must emit 0 noise');

  // Now test defective block containing out-of-bounds, text overflow, small font, text ink overlap, and 4px near-alignment jitter
  const badOob = makeElement({
    id: 'bad_oob',
    type: 'text',
    text: '右侧越界文本标签',
    geometry: { x: 1140, y: 120, width: 240, height: 48, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 18, color: '#17213B', fillOpacity: 0 },
  });
  const badOverflow = makeElement({
    id: 'bad_ovf',
    type: 'text',
    text: '这是一段很长的多行说明文字，在仅有二十八像素高度的狭窄文本框中必然发生垂直方向文字溢出截断，需要提示调高文本框。',
    geometry: { x: 88, y: 240, width: 220, height: 28, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 18, color: '#17213B', fillOpacity: 0 },
  });
  const badSmall = makeElement({
    id: 'bad_small',
    type: 'text',
    text: '正文中难以辨认的九号过小字号说明段落内容超过二十六个字符触发提示',
    geometry: { x: 92, y: 340, width: 420, height: 48, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 9, color: '#17213B', fillOpacity: 0 },
  });
  const overlapA = makeElement({
    id: 'bad_ovl_a',
    type: 'text',
    text: '重叠主标题文字区域冲突样本',
    geometry: { x: 88, y: 440, width: 420, height: 52, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 24, bold: true, color: '#17213B', fillOpacity: 0 },
  });
  const overlapB = makeElement({
    id: 'bad_ovl_b',
    type: 'text',
    text: '直接压在同一行的副标题冲突样本',
    geometry: { x: 96, y: 444, width: 420, height: 52, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 22, bold: true, color: '#1E293B', fillOpacity: 0 },
  });

  const badDeck = applyElements(base, 's1', [badOob, badOverflow, badSmall, overlapA, overlapB]);
  const badSlide = badDeck.slides[0];
  const badHard = evaluateSlideHardCheck(badDeck, badSlide);
  const badHints = evaluateBlockLocalHints(
    badSlide,
    ['bad_oob', 'bad_ovf', 'bad_small', 'bad_ovl_a', 'bad_ovl_b'],
    badHard,
  );

  const codes = new Set(badHints.map(h => h.code));
  assert.ok(codes.has('OUT_OF_BOUNDS'), 'Expected OUT_OF_BOUNDS hint');
  assert.ok(codes.has('TEXT_OVERFLOW'), 'Expected TEXT_OVERFLOW hint');
  assert.ok(codes.has('SMALL_TEXT'), 'Expected SMALL_TEXT hint');
  assert.ok(codes.has('TEXT_OVERLAP'), 'Expected TEXT_OVERLAP hint');

  // Verify 4px near-alignment jitter (x=88 vs x=92) on an otherwise clean, well-separated fixture
  const alignA = makeElement({
    id: 'near_align_a',
    type: 'text',
    text: '主标题对齐基线',
    geometry: { x: 88, y: 140, width: 360, height: 56, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 22, bold: true, color: '#17213B', fillOpacity: 0 },
  });
  const alignB = makeElement({
    id: 'near_align_b',
    type: 'text',
    text: '副标题微偏四像素',
    geometry: { x: 92, y: 260, width: 360, height: 56, rotation: 0 },
    style: { ...defaultStyle, fontSizePt: 18, color: '#3E4C63', fillOpacity: 0 },
  });
  const alignDeck = applyElements(base, 's1', [alignA, alignB]);
  const alignSlide = alignDeck.slides[0];
  const alignHard = evaluateSlideHardCheck(alignDeck, alignSlide);
  const alignHints = evaluateBlockLocalHints(alignSlide, ['near_align_a', 'near_align_b'], alignHard);
  assert.ok(
    alignHints.some(h => h.code === 'NEAR_ALIGNMENT'),
    'Expected NEAR_ALIGNMENT hint for x=88 vs x=92',
  );
});
