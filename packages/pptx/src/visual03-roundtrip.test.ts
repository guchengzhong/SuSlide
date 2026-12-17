import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  applyBatch,
  defaultStyle,
  dependenciesFor,
  diagnoseDeck,
  fullCrop,
  layoutWarnings,
  makeElement,
  measureFontText,
  newDeck,
  validateDeck,
  type Operation,
  type VectorPath,
} from '@suslide/document';
import {
  planSlideCreate,
  planVectorCreate,
} from '../../document/src/composition.ts';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx } from './roundtrip.ts';

// Existing authorized 1x1 PNG test fixture used across packages/pptx tests (no external/network I/O).
const authorizedPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

const opticsSvg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 320">
  <defs>
    <linearGradient id="waveGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0E7490" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#3B63E6" stop-opacity="0.25"/>
    </linearGradient>
    <clipPath id="lensClip">
      <rect x="20" y="20" width="460" height="280" rx="16"/>
    </clipPath>
  </defs>
  <g clip-path="url(#lensClip)">
    <path d="M 40 160 C 130 50, 220 270, 310 150 S 430 80, 468 160" fill="none" stroke="#0E7490" stroke-width="3"/>
    <ellipse cx="260" cy="160" rx="90" ry="44" fill="url(#waveGrad)"/>
  </g>
  <text x="260" y="64" font-size="22" font-weight="bold" text-anchor="middle" fill="#0F2338">非线性波导包络</text>
</svg>
`;

test('v0.3 Editorial 构图、SVG 分解、布尔镂空、避让曲线与图像矢量遮罩可导出真实 PPTX 并无损回读为原生可编辑对象', async () => {
  const initial = newDeck('deck_pptx_v03', 'v0.3 视觉回读验证', 's_cover');
  const assets = new Map<string, ImageAsset>([
    ['asset_hero_authorized', { id: 'asset_hero_authorized', mime: 'image/png', data: authorizedPng }],
  ]);

  const created = planSlideCreate(
    initial,
    {
      domain: 'tech',
      deckTitle: '光互联架构与自由矢量构图回读回归',
      footerText: '光子系统实验室 · 2026',
      showSlideNumber: true,
      pages: [
        {
          composition: 'editorial-cover',
          kicker: 'ARCHITECTURE REVIEW 2026',
          title: '片上光互联低延迟拓扑与封装工艺',
          subtitle: '高留白构图与原生矢量插画跨端一致性验证',
          body: ['系统架构组', '版本 v0.3'],
          notes: '封面备注在 PPTX 导出与回读后完整保留。',
        },
        {
          composition: 'thesis-bars',
          title: '硅光共封装将跨机柜尾延迟压缩 68%',
          body: ['光电共封消除了可插拔光模块 DSP 重定时开销。'],
          bars: [
            { label: '传统可插拔铜缆基线', value: 420, displayValue: '420 ns' },
            { label: 'LPO 线性直驱方案', value: 245, displayValue: '245 ns' },
            { label: 'CPO 共封装光互联', value: 134, displayValue: '134 ns', emphasis: true },
          ],
          source: '集群硬件环回基准实测（2026Q4）',
          notes: '条形对比数据备注。',
        },
        {
          composition: 'asymmetric-figure',
          title: '色散补偿波导内的群速度锁定效应',
          body: ['渐变折射率包络抑制高阶模串扰。'],
          svg: opticsSvg,
          caption: '图 1：波导包络与贝塞尔相位轨迹',
          source: 'FDTD 电磁仿真数据（2026）',
          notes: '科学插图页备注。',
        },
        {
          composition: 'hero-spotlight',
          title: '微环调制器阵列晶圆级键合界面实景',
          body: ['键合对准偏差小于 150 nm。'],
          assetId: 'asset_hero_authorized',
          spotlight: {
            crop: { x: 0.2, y: 0.25, width: 0.5, height: 0.5 },
            shape: 'circle',
            label: '耦合波导间距特写',
          },
          caption: '图 2：晶圆全幅图像与圆形遮罩局部放大',
          source: '洁净室光学检测台 #WAF-19',
          notes: '主角全幅图与局部遮罩放大页备注。',
        },
        {
          composition: 'curve-architecture',
          title: '三代光互联交换芯片演进曲线',
          steps: [
            { title: 'Gen1 面板可插拔', detail: '16 pJ/bit 能效' },
            { title: 'Gen2 近封装光学', detail: '8.5 pJ/bit 能效' },
            { title: 'Gen3 三维共封光引擎', detail: '3.2 pJ/bit 能效' },
          ],
          source: '芯片路线图白皮书（2026）',
          notes: '自由曲线演进页备注。',
        },
      ],
    },
    { seed: 'pptx_v03_slides' },
  );

  // Add a 6th blank slide and populate it with planVectorCreate (boolean hole + obstacle avoidance + callout)
  const withBlank = planSlideCreate(
    created.deck,
    {
      pages: [
        {
          composition: 'editorial-section',
          kicker: '03',
          title: '布尔截面与避让连接独立测试载体',
          notes: '过渡页备注。',
        },
      ],
    },
    { seed: 'pptx_v03_extra' },
  ).deck;

  const vecDeck = planVectorCreate(
    withBlank,
    {
      slideId: withBlank.slides[2].id,
      box: { x: 480, y: 390, width: 680, height: 190 },
      items: [
        {
          kind: 'boolean',
          key: 'ringCore',
          name: '中空谐振环',
          op: 'subtract',
          shapes: [
            { kind: 'ellipse', cx: 820, cy: 485, rx: 52, ry: 52 },
            { kind: 'ellipse', cx: 820, cy: 485, rx: 24, ry: 24 },
          ],
          fill: '#0E7490',
          fillOpacity: 0.75,
        },
      ],
      callouts: [
        {
          target: { ref: 'ringCore', anchor: 'right' },
          label: 'Q 值 > 1.2×10⁶',
          side: 'right',
          curve: 'bezier',
        },
      ],
    },
    { seed: 'pptx_v03_vec_overlay' },
  ).deck;

  validateDeck(vecDeck);
  assert.deepEqual(layoutWarnings(vecDeck, measureFontText), []);
  assert.equal(diagnoseDeck(vecDeck, { profile: 'general', measure: measureFontText }).counts.errors, 0);

  // 1. Export real PPTX bytes
  const pptxBytes = await exportPptx(vecDeck, assets);
  assert.ok(pptxBytes.byteLength > 4000);

  // Inspect OOXML inside slide4.xml to confirm <p:pic> received <a:custGeom> vector mask and <a:srcRect> crop
  const zip = await JSZip.loadAsync(pptxBytes);
  const slide4Xml = await zip.file('ppt/slides/slide4.xml')!.async('string');
  assert.match(slide4Xml, /<p:pic\b(?:(?!<\/p:pic>)[\s\S])*?<a:srcRect\b[^>]*l="20000"[^>]*t="25000"/);
  assert.match(slide4Xml, /<p:pic\b(?:(?!<\/p:pic>)[\s\S])*?<a:custGeom>[\s\S]*?<a:cubicBezTo>/);

  // 2. Import PPTX bytes back WITHOUT any LibreOffice fallback renderer (proves 100% native editable OOXML!)
  const reimported = await importPptx(pptxBytes, {
    deckId: 'deck_reimported_v03',
    title: 'Reimported v0.3',
    sourceId: 'src_v03',
  });

  validateDeck(reimported.deck);
  assert.equal(reimported.deck.slides.length, 6);
  assert.ok(
    reimported.deck.slides.every(s => s.elements.every(e => !e.officeFallback)),
    'Every editorial and vector element must roundtrip natively without officeFallback',
  );

  // Verify notes, titles, comparative bar text, SVG decomposed text, callout text, boolean path, and masked image clipPath
  assert.equal(reimported.deck.slides[0].notes, '封面备注在 PPTX 导出与回读后完整保留。');
  const reSlide2Text = reimported.deck.slides[1].elements.map(e => e.text).join('\n');
  assert.match(reSlide2Text, /134 ns/);
  assert.match(reSlide2Text, /CPO 共封装光互联/);

  const reSlide3 = reimported.deck.slides[2];
  const reSlide3Text = reSlide3.elements.map(e => e.text).join('\n');
  assert.match(reSlide3Text, /非线性波导包络/);
  assert.match(reSlide3Text, /Q 值 > 1\.2×10⁶/);
  assert.ok(
    reSlide3.elements.some(e => e.type === 'path' && e.path?.some(p => p.commands.filter(c => c.type === 'Z').length === 2)),
    'Boolean ring cutout compound path (outer + hole) preserved across PPTX roundtrip',
  );

  const reSlide4Images = reimported.deck.slides[3].elements.filter(e => e.type === 'image');
  assert.equal(reSlide4Images.length, 2);
  const maskedZoom = reSlide4Images.find(img => Boolean(img.image?.clipPath?.length));
  assert.ok(maskedZoom, 'Masked spotlight image must retain image.clipPath after PPTX import');
  assert.ok(maskedZoom.image!.clipPath![0].commands.some(c => c.type === 'C'));
  assert.ok(Math.abs(maskedZoom.image!.crop.x - 0.2) < 1e-4);
  assert.ok(Math.abs(maskedZoom.image!.crop.y - 0.25) < 1e-4);
  assert.ok(Math.abs(maskedZoom.image!.crop.width - 0.5) < 1e-4);
  assert.ok(Math.abs(maskedZoom.image!.crop.height - 0.5) < 1e-4);

  const reSlide5 = reimported.deck.slides[4];
  assert.ok(
    reSlide5.elements.some(e => e.type === 'path' && e.path?.some(p => p.commands.some(c => c.type === 'C'))),
    'Bezier evolution trajectory curve preserved across PPTX roundtrip',
  );

  // 3. Untouched preserved re-export remains byte-identical
  const reAssets = new Map(reimported.assets.map(a => [a.id, a as ImageAsset]));
  const preservedBytes = await exportPreservedPptx(reimported.deck, reAssets, pptxBytes, reimported.source);
  assert.equal(preservedBytes.equals(pptxBytes), true);
});

test('图像 clipPath + flipH / flipV 组合在真实 PPTX 导出与回读中完整保留非对称遮罩坐标与翻转属性', async () => {
  let deck = newDeck('deck_flipped_mask', '翻转矢量遮罩回读', 's_fm');
  // Asymmetric right-pointing chevron mask in element [0..1] space (x spans 0.08 -> 0.92)
  const asymmetricMask: VectorPath = [
    {
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: 0.08, y: 0.12 },
        { type: 'L', x: 0.92, y: 0.5 },
        { type: 'L', x: 0.08, y: 0.88 },
        { type: 'Z' },
      ],
    },
  ];

  const flippedImg = makeElement({
    id: 'img_flip_masked',
    type: 'image',
    name: '水平翻转非对称遮罩图片',
    text: '',
    assetId: 'asset_flip_png',
    image: {
      crop: { ...fullCrop },
      fit: 'cover',
      flipH: true,
      clipPath: asymmetricMask,
    },
    geometry: { x: 180, y: 140, width: 360, height: 240, rotation: 0 },
    style: { ...defaultStyle },
  });

  const addOps: Operation[] = [{ type: 'addElement', slideId: 's_fm', element: flippedImg }];
  deck = applyBatch(deck, { idempotencyKey: 'add_flipped_mask', ops: addOps, readSet: dependenciesFor(deck, addOps) }).deck;
  validateDeck(deck);

  const assets = new Map<string, ImageAsset>([
    ['asset_flip_png', { id: 'asset_flip_png', mime: 'image/png', data: authorizedPng }],
  ]);

  const pptxBytes = await exportPptx(deck, assets);
  const zip = await JSZip.loadAsync(pptxBytes);
  const slide1Xml = await zip.file('ppt/slides/slide1.xml')!.async('string');

  // Verify OOXML <p:pic> carries flipH="1" AND pre-mirrored <a:custGeom> (1 - 0.08 = 0.92 -> 92000, 1 - 0.92 = 0.08 -> 8000)
  assert.match(slide1Xml, /<p:pic\b[\s\S]*?<a:xfrm[^>]*flipH="1"/);
  assert.match(slide1Xml, /<p:pic\b[\s\S]*?<a:custGeom>[\s\S]*?<a:moveTo><a:pt x="92000" y="12000"\/><\/a:moveTo>[\s\S]*?<a:lnTo><a:pt x="8000" y="50000"\/><\/a:lnTo>/);

  const reimported = await importPptx(pptxBytes, {
    deckId: 'deck_flipped_mask_re',
    title: 'Reimported Flipped Mask',
    sourceId: 'src_fm',
  });
  validateDeck(reimported.deck);

  const restoredImg = reimported.deck.slides[0].elements.find(e => e.type === 'image');
  assert.ok(restoredImg, 'Expected masked image element after importPptx');
  assert.equal(restoredImg.officeFallback, undefined);
  assert.equal(restoredImg.image?.flipH, true);
  assert.ok(restoredImg.image?.clipPath?.length, 'flipH + clipPath must not drop clipPath');

  const cmds = restoredImg.image!.clipPath![0].commands;
  assert.equal(cmds[0].type, 'M');
  assert.equal(cmds[1].type, 'L');
  if (cmds[0].type === 'M' && cmds[1].type === 'L') {
    assert.ok(Math.abs(cmds[0].x - 0.08) < 1e-4, `Expected unmirrored M.x = 0.08, got ${cmds[0].x}`);
    assert.ok(Math.abs(cmds[0].y - 0.12) < 1e-4);
    assert.ok(Math.abs(cmds[1].x - 0.92) < 1e-4, `Expected unmirrored L.x = 0.92, got ${cmds[1].x}`);
    assert.ok(Math.abs(cmds[1].y - 0.5) < 1e-4);
  }
});
