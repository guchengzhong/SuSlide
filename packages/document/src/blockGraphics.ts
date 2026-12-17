import { z } from 'zod';
import { anchorPoint, lineGeometry, resolveGeometry, type Anchor, type Point } from './connectors.ts';
import { measureFontText } from './fontMetrics.ts';
import { geometryBounds, type Bounds } from './geometry.ts';
import {
  defaultStyle,
  elementInputSchema,
  makeElement,
  type Element,
  type ElementInput,
  type Slide,
  type Style,
} from './index.ts';
import type { PathCommand } from './path.ts';
import { normalizeVectorElementFromWorldPaths } from './svg.ts';
import { hasTextBody, layoutText, resolveRunStyle, textParagraphs } from './text.ts';
import type { Theme } from './theme.ts';
import { buildSmoothBezierCommands } from './vector.ts';
import type { SlideHardCheckResult } from './visual-design.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, '颜色须为 #RRGGBB 六位十六进制格式');

export const blockGraphicKindSchema = z.enum(['flow', 'orbit', 'contour', 'network']);
export type BlockGraphicKind = z.infer<typeof blockGraphicKindSchema>;

export const blockGraphicDensitySchema = z.union([
  z.number().finite().min(0.1).max(10),
  z.enum(['low', 'medium', 'high']),
]);

export const blockGraphicSeedSchema = z.union([
  z.string().trim().min(1).max(64),
  z.number().finite().min(-1_000_000_000).max(1_000_000_000),
]);

export const blockGraphicSpecSchema = z
  .object({
    kind: blockGraphicKindSchema,
    x: z.number().finite().min(-320).max(1600),
    y: z.number().finite().min(-180).max(900),
    width: z.number().finite().min(24).max(1280),
    height: z.number().finite().min(24).max(720),
    color: hexColorSchema,
    accent: hexColorSchema.optional(),
    density: blockGraphicDensitySchema.optional(),
    seed: blockGraphicSeedSchema.optional(),
  })
  .strict();

export type BlockGraphicSpec = z.infer<typeof blockGraphicSpecSchema>;

export const maxBlockGraphicElements = 24;

function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0 || 0x9e3779b9;
}

function createDeterministicRng(seedInput: string): () => number {
  let state = hashSeed(seedInput);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeDensity(raw: BlockGraphicSpec['density']): number {
  if (raw === undefined) return 0.55;
  if (raw === 'low') return 0.25;
  if (raw === 'medium') return 0.58;
  if (raw === 'high') return 0.95;
  if (raw <= 1.2) {
    return Math.max(0, Math.min(1, (raw - 0.1) / 1.1));
  }
  return Math.max(0.45, Math.min(1, 0.45 + ((raw - 1.2) / 8.8) * 0.55));
}

function parseHexRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function formatHexRgb(r: number, g: number, b: number): string {
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function mixHex(a: string, b: string, ratio: number): string {
  const t = Math.max(0, Math.min(1, ratio));
  const [ar, ag, ab] = parseHexRgb(a);
  const [br, bg, bb] = parseHexRgb(b);
  return formatHexRgb(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function deriveHarmoniousAccent(primaryHex: string, themeAccent?: string): string {
  if (themeAccent && themeAccent.toUpperCase() !== primaryHex.toUpperCase()) {
    return mixHex(primaryHex, themeAccent, 0.72);
  }
  const [r, g, b] = parseHexRgb(primaryHex).map(v => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  } else {
    h = 0.58;
    s = 0.55;
  }
  const nextH = (h + 0.11) % 1;
  const nextS = Math.max(0.42, Math.min(0.92, s * 1.08 + 0.12));
  const nextL = l < 0.45 ? Math.min(0.68, l + 0.22) : Math.max(0.34, l - 0.16);

  const hue2rgb = (p: number, q: number, t0: number) => {
    let t = t0;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = nextL < 0.5 ? nextL * (1 + nextS) : nextL + nextS - nextL * nextS;
  const p = 2 * nextL - q;
  return formatHexRgb(
    hue2rgb(p, q, nextH + 1 / 3) * 255,
    hue2rgb(p, q, nextH) * 255,
    hue2rgb(p, q, nextH - 1 / 3) * 255,
  );
}

type InnerBox = { minX: number; minY: number; maxX: number; maxY: number };

function makeInnerBox(spec: BlockGraphicSpec, padPx = 2.6): InnerBox {
  const padX = Math.min(spec.width * 0.12, Math.max(2.2, padPx));
  const padY = Math.min(spec.height * 0.12, Math.max(2.2, padPx));
  return {
    minX: spec.x + padX,
    minY: spec.y + padY,
    maxX: spec.x + spec.width - padX,
    maxY: spec.y + spec.height - padY,
  };
}

const clampVal = (v: number, lo: number, hi: number) =>
  Math.round(Math.max(lo, Math.min(hi, v)) * 1000) / 1000;

function clampPoint(pt: Point, box: InnerBox): Point {
  return {
    x: clampVal(pt.x, box.minX, box.maxX),
    y: clampVal(pt.y, box.minY, box.maxY),
  };
}

function clampWorldCommands(commands: readonly PathCommand[], box: InnerBox): PathCommand[] {
  return commands.map((cmd): PathCommand => {
    if (cmd.type === 'Z') return { type: 'Z' };
    if (cmd.type === 'M' || cmd.type === 'L') {
      return {
        type: cmd.type,
        x: clampVal(cmd.x, box.minX, box.maxX),
        y: clampVal(cmd.y, box.minY, box.maxY),
      };
    }
    if (cmd.type === 'Q') {
      return {
        type: 'Q',
        x1: clampVal(cmd.x1, box.minX, box.maxX),
        y1: clampVal(cmd.y1, box.minY, box.maxY),
        x: clampVal(cmd.x, box.minX, box.maxX),
        y: clampVal(cmd.y, box.minY, box.maxY),
      };
    }
    return {
      type: 'C',
      x1: clampVal(cmd.x1, box.minX, box.maxX),
      y1: clampVal(cmd.y1, box.minY, box.maxY),
      x2: clampVal(cmd.x2, box.minX, box.maxX),
      y2: clampVal(cmd.y2, box.minY, box.maxY),
      x: clampVal(cmd.x, box.minX, box.maxX),
      y: clampVal(cmd.y, box.minY, box.maxY),
    };
  });
}

function buildRotatedEllipseCommands(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleRad: number,
  box: InnerBox,
  arcSpan?: { startRad: number; endRad: number },
): PathCommand[] {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const toWorld = (lx: number, ly: number): Point => ({
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  });

  if (arcSpan) {
    const steps = 10;
    const pts: Point[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = arcSpan.startRad + ((arcSpan.endRad - arcSpan.startRad) * i) / steps;
      pts.push(clampPoint(toWorld(Math.cos(t) * rx, Math.sin(t) * ry), box));
    }
    return clampWorldCommands(buildSmoothBezierCommands(pts, { tension: 0.36, closed: false }), box);
  }

  const k = 0.5522847498;
  const pTop = toWorld(0, -ry);
  const pRight = toWorld(rx, 0);
  const pBottom = toWorld(0, ry);
  const pLeft = toWorld(-rx, 0);
  const cTopR = toWorld(rx * k, -ry);
  const cRightT = toWorld(rx, -ry * k);
  const cRightB = toWorld(rx, ry * k);
  const cBottomR = toWorld(rx * k, ry);
  const cBottomL = toWorld(-rx * k, ry);
  const cLeftB = toWorld(-rx, ry * k);
  const cLeftT = toWorld(-rx, -ry * k);
  const cTopL = toWorld(-rx * k, -ry);

  return clampWorldCommands(
    [
      { type: 'M', x: pTop.x, y: pTop.y },
      { type: 'C', x1: cTopR.x, y1: cTopR.y, x2: cRightT.x, y2: cRightT.y, x: pRight.x, y: pRight.y },
      { type: 'C', x1: cRightB.x, y1: cRightB.y, x2: cBottomR.x, y2: cBottomR.y, x: pBottom.x, y: pBottom.y },
      { type: 'C', x1: cBottomL.x, y1: cBottomL.y, x2: cLeftB.x, y2: cLeftB.y, x: pLeft.x, y: pLeft.y },
      { type: 'C', x1: cLeftT.x, y1: cLeftT.y, x2: cTopL.x, y2: cTopL.y, x: pTop.x, y: pTop.y },
      { type: 'Z' },
    ],
    box,
  );
}

function makeGraphicEllipse(params: {
  id: string;
  name: string;
  cx: number;
  cy: number;
  r: number;
  box: InnerBox;
  fill: string;
  fillOpacity: number;
  stroke: string;
  strokeOpacity?: number;
  strokeWidth: number;
  opacity?: number;
  fontFamily: string;
}): ElementInput {
  const maxRx = Math.max(2, (params.box.maxX - params.box.minX) / 2);
  const maxRy = Math.max(2, (params.box.maxY - params.box.minY) / 2);
  const radius = Math.max(2, Math.min(params.r, maxRx, maxRy));
  const clampedCx = clampVal(params.cx, params.box.minX + radius, params.box.maxX - radius);
  const clampedCy = clampVal(params.cy, params.box.minY + radius, params.box.maxY - radius);
  const style: Style = {
    ...defaultStyle,
    fontFamily: params.fontFamily,
    fill: params.fill,
    fillOpacity: Math.round(Math.max(0, Math.min(1, params.fillOpacity)) * 1000) / 1000,
    stroke: params.stroke,
    strokeOpacity: Math.round(Math.max(0, Math.min(1, params.strokeOpacity ?? 1)) * 1000) / 1000,
    strokeWidth: Math.round(Math.max(0, Math.min(12, params.strokeWidth)) * 100) / 100,
    opacity: Math.round(Math.max(0.05, Math.min(1, params.opacity ?? 1)) * 1000) / 1000,
  };
  return elementInputSchema.parse(
    makeElement({
      id: params.id,
      type: 'ellipse',
      name: params.name,
      text: '',
      geometry: {
        x: clampVal(clampedCx - radius, params.box.minX, params.box.maxX - radius * 2),
        y: clampVal(clampedCy - radius, params.box.minY, params.box.maxY - radius * 2),
        width: Math.round(radius * 2 * 1000) / 1000,
        height: Math.round(radius * 2 * 1000) / 1000,
        rotation: 0,
      },
      style,
    }),
  );
}

export function compileBlockGraphic(
  rawSpec: BlockGraphicSpec,
  options: { idPrefix: string; theme?: Theme } = { idPrefix: 'gfx' },
): ElementInput[] {
  const spec = blockGraphicSpecSchema.parse(rawSpec);
  const primary = spec.color.toUpperCase();
  const accent = (spec.accent ?? deriveHarmoniousAccent(primary, options.theme?.colors.accent)).toUpperCase();
  const midColor = mixHex(primary, accent, 0.48);
  const softTint = mixHex(primary, '#FFFFFF', 0.55);
  const density = normalizeDensity(spec.density);
  const rng = createDeterministicRng(
    `${spec.kind}|${spec.seed ?? 'default'}|${Math.round(density * 1000)}`,
  );
  const fontFamily = options.theme?.fonts.body ?? defaultStyle.fontFamily;
  const inner = makeInnerBox(spec, 2.8);
  const w = Math.max(8, inner.maxX - inner.minX);
  const h = Math.max(8, inner.maxY - inner.minY);
  const minDim = Math.min(w, h);

  let seq = 0;
  const nextId = (tag: string) => `${options.idPrefix}_${tag}_${++seq}`;
  const out: ElementInput[] = [];

  const pushPath = (params: {
    tag: string;
    name: string;
    subpaths: { commands: PathCommand[]; fill: boolean; stroke: boolean }[];
    fillColor: string;
    fillOpacity: number;
    strokeColor: string;
    strokeOpacity: number;
    strokeWidth: number;
    opacity?: number;
  }) => {
    const built = normalizeVectorElementFromWorldPaths({
      id: nextId(params.tag),
      name: params.name,
      subpaths: params.subpaths,
      fillColor: params.fillColor,
      fillOpacity: Math.round(Math.max(0, Math.min(1, params.fillOpacity)) * 1000) / 1000,
      strokeColor: params.strokeColor,
      strokeOpacity: Math.round(Math.max(0, Math.min(1, params.strokeOpacity)) * 1000) / 1000,
      strokeWidth: Math.round(Math.max(0, Math.min(12, params.strokeWidth)) * 100) / 100,
      opacity: Math.round(Math.max(0.05, Math.min(1, params.opacity ?? 1)) * 1000) / 1000,
    });
    if (built) {
      built.style.fontFamily = fontFamily;
      out.push(elementInputSchema.parse(built));
    }
  };

  if (spec.kind === 'flow') {
    const curveCount = Math.max(6, Math.min(14, Math.round(6 + density * 8)));
    const segments = 6;
    const phaseBase = rng() * Math.PI * 2;
    const freq1 = 1.15 + rng() * 0.55;
    const freq2 = 2.1 + rng() * 0.7;
    const waistPos = 0.36 + rng() * 0.28;
    const curvesPoints: Point[][] = [];

    for (let i = 0; i < curveCount; i++) {
      const lane = curveCount === 1 ? 0.5 : i / (curveCount - 1);
      const pts: Point[] = [];
      for (let s = 0; s <= segments; s++) {
        const u = s / segments;
        const pinch = 0.42 + 0.58 * Math.pow(Math.abs(u - waistPos) * 1.65, 1.15);
        const spread = (lane - 0.5) * h * 0.68 * Math.min(1, pinch);
        const wave =
          Math.sin(u * Math.PI * freq1 + phaseBase + lane * 1.45) * h * 0.16 +
          Math.cos(u * Math.PI * freq2 - phaseBase * 0.6 + lane * 2.1) * h * 0.065;
        pts.push(
          clampPoint(
            {
              x: inner.minX + u * w,
              y: inner.minY + h * 0.5 + spread + wave,
            },
            inner,
          ),
        );
      }
      curvesPoints.push(pts);
    }

    if (curvesPoints.length >= 4) {
      const upper = curvesPoints[Math.floor(curveCount * 0.3)];
      const lower = [...curvesPoints[Math.floor(curveCount * 0.68)]].reverse();
      const ribbonCmds = clampWorldCommands(
        buildSmoothBezierCommands([...upper, ...lower], { tension: 0.34, closed: true }),
        inner,
      );
      pushPath({
        tag: 'veil',
        name: '流线丝带柔光层',
        subpaths: [{ commands: ribbonCmds, fill: true, stroke: false }],
        fillColor: accent,
        fillOpacity: 0.13,
        strokeColor: accent,
        strokeOpacity: 0,
        strokeWidth: 0,
      });
    }

    for (let i = 0; i < curvesPoints.length; i++) {
      const ratio = i / Math.max(1, curvesPoints.length - 1);
      const isHero = i === Math.floor(curvesPoints.length * 0.45) || i === Math.floor(curvesPoints.length * 0.55);
      const strokeColor = isHero ? accent : ratio < 0.5 ? mixHex(primary, midColor, ratio * 2) : mixHex(midColor, accent, (ratio - 0.5) * 2);
      const cmds = clampWorldCommands(buildSmoothBezierCommands(curvesPoints[i], { tension: 0.38 }), inner);
      pushPath({
        tag: 'wave',
        name: `波浪流线 ${i + 1}`,
        subpaths: [{ commands: cmds, fill: false, stroke: true }],
        fillColor: strokeColor,
        fillOpacity: 0,
        strokeColor,
        strokeOpacity: isHero ? 0.92 : 0.28 + 0.52 * Math.sin(ratio * Math.PI),
        strokeWidth: isHero ? 2.4 : 1.05 + 0.95 * Math.sin(ratio * Math.PI),
      });
    }

    const nodeCount = Math.max(3, Math.min(5, Math.round(3 + density * 2)));
    for (let n = 0; n < nodeCount; n++) {
      const curveIdx = Math.min(curvesPoints.length - 1, Math.floor(((n + 0.5) / nodeCount) * curvesPoints.length));
      const ptIdx = Math.min(segments, 1 + ((n * 2 + 1) % Math.max(2, segments - 1)));
      const anchor = curvesPoints[curveIdx][ptIdx];
      const r = Math.max(2.6, Math.min(7.5, minDim * (0.022 + (n % 2) * 0.011)));
      out.push(
        makeGraphicEllipse({
          id: nextId('drop'),
          name: `流线脉冲节点 ${n + 1}`,
          cx: anchor.x,
          cy: anchor.y,
          r,
          box: inner,
          fill: n % 2 === 0 ? accent : primary,
          fillOpacity: 0.9,
          stroke: softTint,
          strokeOpacity: 0.75,
          strokeWidth: 1.2,
          fontFamily,
        }),
      );
    }
  } else if (spec.kind === 'orbit') {
    const cx = inner.minX + w * (0.46 + (rng() - 0.5) * 0.08);
    const cy = inner.minY + h * (0.5 + (rng() - 0.5) * 0.08);
    const maxRx = Math.min(cx - inner.minX, inner.maxX - cx) * 0.94;
    const maxRy = Math.min(cy - inner.minY, inner.maxY - cy) * 0.94;
    const baseRadius = Math.max(6, Math.min(maxRx, maxRy));

    out.push(
      makeGraphicEllipse({
        id: nextId('halo'),
        name: '轨道核心光晕',
        cx,
        cy,
        r: Math.max(4, baseRadius * 0.24),
        box: inner,
        fill: accent,
        fillOpacity: 0.14,
        stroke: accent,
        strokeOpacity: 0.25,
        strokeWidth: 1,
        fontFamily,
      }),
    );
    out.push(
      makeGraphicEllipse({
        id: nextId('core'),
        name: '引力中心核',
        cx,
        cy,
        r: Math.max(3, baseRadius * 0.095),
        box: inner,
        fill: primary,
        fillOpacity: 0.95,
        stroke: accent,
        strokeOpacity: 0.85,
        strokeWidth: 1.6,
        fontFamily,
      }),
    );

    const ringCount = Math.max(3, Math.min(7, Math.round(3 + density * 4)));
    const baseTilt = (rng() - 0.5) * 0.75;
    const particleTargets: { pt: Point; ringIdx: number }[] = [];

    for (let i = 0; i < ringCount; i++) {
      const frac = (i + 1) / ringCount;
      const tilt = baseTilt + (i - (ringCount - 1) / 2) * 0.24;
      const rx = Math.max(5, maxRx * (0.34 + 0.62 * frac));
      const ry = Math.max(4, maxRy * (0.2 + 0.44 * frac));
      const isPartialArc = i % 3 === 2;
      const startA = rng() * Math.PI * 2;
      const cmds = buildRotatedEllipseCommands(
        cx,
        cy,
        rx,
        ry,
        tilt,
        inner,
        isPartialArc ? { startRad: startA, endRad: startA + Math.PI * 1.42 } : undefined,
      );
      const strokeColor = i % 2 === 0 ? primary : mixHex(primary, accent, 0.68);
      pushPath({
        tag: 'ring',
        name: `椭圆星轨 ${i + 1}`,
        subpaths: [{ commands: cmds, fill: false, stroke: true }],
        fillColor: strokeColor,
        fillOpacity: 0,
        strokeColor,
        strokeOpacity: isPartialArc ? 0.82 : 0.28 + 0.46 * (1 - frac * 0.5),
        strokeWidth: isPartialArc ? 2.1 : 1.15 + (i === ringCount - 2 ? 0.8 : 0),
      });

      const particlesOnRing = i === ringCount - 1 || i === 1 ? 2 : 1;
      for (let p = 0; p < particlesOnRing; p++) {
        const theta = startA + p * Math.PI * 0.88 + i * 1.17;
        const cos = Math.cos(tilt);
        const sin = Math.sin(tilt);
        const lx = Math.cos(theta) * rx;
        const ly = Math.sin(theta) * ry;
        particleTargets.push({
          pt: clampPoint({ x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos }, inner),
          ringIdx: i,
        });
      }
    }

    const maxParticles = Math.min(10, Math.max(4, Math.round(4 + density * 6)));
    for (let i = 0; i < Math.min(maxParticles, particleTargets.length); i++) {
      const item = particleTargets[i];
      const r = Math.max(2.4, Math.min(8.5, baseRadius * (0.032 + ((i * 3) % 4) * 0.012)));
      const useAccent = i % 2 === 0;
      out.push(
        makeGraphicEllipse({
          id: nextId('sat'),
          name: `轨道粒子 ${i + 1}`,
          cx: item.pt.x,
          cy: item.pt.y,
          r,
          box: inner,
          fill: useAccent ? accent : primary,
          fillOpacity: 0.92,
          stroke: useAccent ? softTint : accent,
          strokeOpacity: 0.6,
          strokeWidth: 1,
          fontFamily,
        }),
      );
    }
  } else if (spec.kind === 'contour') {
    const levelCount = Math.max(6, Math.min(14, Math.round(6 + density * 8)));
    const cx = inner.minX + w * (0.44 + (rng() - 0.5) * 0.12);
    const cy = inner.minY + h * (0.48 + (rng() - 0.5) * 0.12);
    const availRx = Math.min(cx - inner.minX, inner.maxX - cx) * 0.86;
    const availRy = Math.min(cy - inner.minY, inner.maxY - cy) * 0.86;
    const phase1 = rng() * Math.PI * 2;
    const phase2 = rng() * Math.PI * 2;
    const phase3 = rng() * Math.PI * 2;
    const ridgeShiftX = (rng() - 0.5) * w * 0.14;
    const ridgeShiftY = (rng() - 0.5) * h * 0.14;

    for (let lvl = levelCount - 1; lvl >= 0; lvl--) {
      const t = (lvl + 1) / levelCount;
      const sampleCount = 16;
      const ringPts: Point[] = [];
      const centerShift = 1 - t;
      const ringCx = cx + ridgeShiftX * centerShift;
      const ringCy = cy + ridgeShiftY * centerShift;

      for (let s = 0; s < sampleCount; s++) {
        const a = (s / sampleCount) * Math.PI * 2;
        const warp =
          1 +
          0.13 * Math.sin(2 * a + phase1 + t * 1.4) +
          0.08 * Math.cos(3 * a + phase2 - t * 1.9) +
          0.045 * Math.sin(5 * a + phase3);
        const px = ringCx + Math.cos(a) * availRx * t * warp;
        const py = ringCy + Math.sin(a) * availRy * t * warp;
        ringPts.push(clampPoint({ x: px, y: py }, inner));
      }

      const cmds = clampWorldCommands(buildSmoothBezierCommands(ringPts, { tension: 0.36, closed: true }), inner);
      const isInnerPeak = lvl <= 1;
      const isIndexContour = lvl % 3 === 0;
      const strokeColor = mixHex(accent, primary, t * 0.88);
      pushPath({
        tag: 'iso',
        name: `等高线层 ${levelCount - lvl}`,
        subpaths: [{ commands: cmds, fill: isInnerPeak, stroke: true }],
        fillColor: accent,
        fillOpacity: isInnerPeak ? 0.13 : 0,
        strokeColor,
        strokeOpacity: isIndexContour ? 0.86 : 0.32 + (1 - t) * 0.38,
        strokeWidth: isIndexContour ? 1.95 : 1.05,
      });
    }

    out.push(
      makeGraphicEllipse({
        id: nextId('peak'),
        name: '等高线峰顶锚点',
        cx: cx + ridgeShiftX * 0.85,
        cy: cy + ridgeShiftY * 0.85,
        r: Math.max(2.5, Math.min(6.5, minDim * 0.022)),
        box: inner,
        fill: accent,
        fillOpacity: 0.92,
        stroke: primary,
        strokeOpacity: 0.7,
        strokeWidth: 1.2,
        fontFamily,
      }),
    );
  } else {
    const colCounts = density < 0.36 ? [2, 3, 2] : density < 0.72 ? [2, 3, 3, 2] : [3, 4, 3, 2];
    const cols = colCounts.length;
    const nodeRecords: { id: string; el: ElementInput; cx: number; cy: number; r: number; col: number; row: number; isHub: boolean }[] = [];

    for (let c = 0; c < cols; c++) {
      const count = colCounts[c];
      const colU = cols === 1 ? 0.5 : 0.09 + (c / (cols - 1)) * 0.82;
      for (let rIdx = 0; rIdx < count; rIdx++) {
        const baseV = count === 1 ? 0.5 : 0.14 + (rIdx / (count - 1)) * 0.72;
        const jitterX = (rng() - 0.5) * (w / Math.max(4, cols * 3.4));
        const jitterY = (rng() - 0.5) * (h / Math.max(5, count * 3.6));
        const isHub = (c === 1 || c === 2) && rIdx === Math.floor(count / 2);
        const radius = Math.max(
          3.2,
          Math.min(12, minDim * (isHub ? 0.052 : 0.032 + rng() * 0.01)),
        );
        const ncx = clampVal(inner.minX + colU * w + jitterX, inner.minX + radius * 1.8, inner.maxX - radius * 1.8);
        const ncy = clampVal(inner.minY + baseV * h + jitterY, inner.minY + radius * 1.8, inner.maxY - radius * 1.8);

        if (isHub) {
          const haloR = Math.min(radius * 1.75, (inner.maxX - inner.minX) / 3, (inner.maxY - inner.minY) / 3);
          const haloCmds = buildRotatedEllipseCommands(ncx, ncy, haloR, haloR, 0, inner);
          pushPath({
            tag: 'hubring',
            name: '核心算力节点光环',
            subpaths: [{ commands: haloCmds, fill: true, stroke: true }],
            fillColor: accent,
            fillOpacity: 0.12,
            strokeColor: accent,
            strokeOpacity: 0.55,
            strokeWidth: 1.3,
          });
        }

        const nodeId = nextId('node');
        const nodeEl = makeGraphicEllipse({
          id: nodeId,
          name: isHub ? `核心计算节点 ${c + 1}` : `拓扑计算节点 ${c + 1}-${rIdx + 1}`,
          cx: ncx,
          cy: ncy,
          r: radius,
          box: inner,
          fill: isHub ? accent : mixHex(primary, accent, (c / Math.max(1, cols - 1)) * 0.65),
          fillOpacity: isHub ? 0.96 : 0.88,
          stroke: isHub ? primary : softTint,
          strokeOpacity: 0.8,
          strokeWidth: isHub ? 1.8 : 1.2,
          fontFamily,
        });
        nodeRecords.push({ id: nodeId, el: nodeEl, cx: ncx, cy: ncy, r: radius, col: c, row: rIdx, isHub });
      }
    }

    const remainingBudget = Math.max(4, maxBlockGraphicElements - out.length - nodeRecords.length);
    const liveLines: ElementInput[] = [];
    const edgePairs: [typeof nodeRecords[number], typeof nodeRecords[number], boolean][] = [];

    for (let c = 0; c < cols - 1; c++) {
      const leftCol = nodeRecords.filter(n => n.col === c);
      const rightCol = nodeRecords.filter(n => n.col === c + 1);
      for (let i = 0; i < leftCol.length; i++) {
        const src = leftCol[i];
        const dstPrimary = rightCol[Math.min(rightCol.length - 1, Math.round((i / Math.max(1, leftCol.length - 1)) * (rightCol.length - 1)))];
        edgePairs.push([src, dstPrimary, src.isHub || dstPrimary.isHub]);
        if (rightCol.length > 1) {
          const altIdx = (rightCol.indexOf(dstPrimary) + 1) % rightCol.length;
          if ((i + c) % 2 === 0) {
            edgePairs.push([src, rightCol[altIdx], false]);
          }
        }
      }
    }

    const selectedEdges = edgePairs.slice(0, remainingBudget);
    for (let eIdx = 0; eIdx < selectedEdges.length; eIdx++) {
      const [src, dst, isPrimaryLink] = selectedEdges[eIdx];
      if (isPrimaryLink && liveLines.length < 4) {
        const startAnchor: Anchor = src.cx <= dst.cx ? 'right' : 'left';
        const endAnchor: Anchor = src.cx <= dst.cx ? 'left' : 'right';
        const pStart = anchorPoint(src.el, startAnchor);
        const pEnd = anchorPoint(dst.el, endAnchor);
        const lg = lineGeometry(pStart, pEnd);
        liveLines.push(
          elementInputSchema.parse(
            makeElement({
              id: nextId('link'),
              type: 'line',
              name: `主干拓扑连接 ${eIdx + 1}`,
              text: '',
              connector: {
                start: { objectId: src.id, anchor: startAnchor },
                end: { objectId: dst.id, anchor: endAnchor },
                startArrow: false,
                endArrow: false,
              },
              geometry: lg,
              style: {
                ...defaultStyle,
                fontFamily,
                fill: accent,
                stroke: accent,
                strokeOpacity: 0.78,
                strokeWidth: 1.9,
                opacity: 1,
              },
            }),
          ),
        );
      } else {
        const p1 = clampPoint({ x: src.cx + src.r * 0.85, y: src.cy }, inner);
        const p2 = clampPoint({ x: dst.cx - dst.r * 0.85, y: dst.cy }, inner);
        const spanX = p2.x - p1.x;
        const archOffset = (eIdx % 2 === 0 ? 1 : -1) * Math.min(h * 0.12, Math.abs(spanX) * 0.16);
        const c1 = clampPoint({ x: p1.x + spanX * 0.44, y: p1.y + archOffset * 0.45 }, inner);
        const c2 = clampPoint({ x: p2.x - spanX * 0.44, y: p2.y - archOffset * 0.45 }, inner);
        const strokeColor = eIdx % 2 === 0 ? primary : midColor;
        pushPath({
          tag: 'arc',
          name: `神经脉冲曲线 ${eIdx + 1}`,
          subpaths: [
            {
              commands: [
                { type: 'M', x: p1.x, y: p1.y },
                { type: 'C', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: p2.x, y: p2.y },
              ],
              fill: false,
              stroke: true,
            },
          ],
          fillColor: strokeColor,
          fillOpacity: 0,
          strokeColor,
          strokeOpacity: 0.48,
          strokeWidth: 1.35,
        });
      }
    }

    for (const n of nodeRecords) out.push(n.el);
    for (const l of liveLines) out.push(l);
  }

  return out.slice(0, maxBlockGraphicElements);
}

export type BlockLocalQualityHintCode =
  | 'OUT_OF_BOUNDS'
  | 'TEXT_OVERFLOW'
  | 'SMALL_TEXT'
  | 'TEXT_OVERLAP'
  | 'LOW_CONTRAST'
  | 'NEAR_ALIGNMENT';

export type BlockLocalQualityHint = {
  code: BlockLocalQualityHintCode;
  severity: 'error' | 'hint';
  objectIds: string[];
  message: string;
};

function intersectArea(a: Bounds, b: Bounds): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ix * iy;
}

function computeTextInkBounds(el: Element, measure: Parameters<typeof layoutText>[1]): Bounds | null {
  if (!hasTextBody(el.type) || !el.text.trim() || el.geometry.rotation) return null;
  const laid = layoutText(el, measure);
  const frags = laid.fragments.filter(f => f.text.trim().length > 0);
  if (!frags.length) return null;
  const minX = Math.min(...frags.map(f => f.x));
  const minY = Math.min(...frags.map(f => f.y - (f.style.fontSizePt * 4) / 3));
  const maxX = Math.max(...frags.map(f => f.x + f.width));
  const maxY = Math.max(...frags.map(f => f.y + f.style.fontSizePt * 0.22));
  return {
    x: el.geometry.x + minX,
    y: el.geometry.y + minY,
    width: Math.max(2, maxX - minX),
    height: Math.max(2, maxY - minY),
  };
}

const isDecorativeOrVectorElement = (el: Element): boolean => {
  if (el.type === 'path' || el.type === 'line') return true;
  if ((el.type === 'ellipse' || el.type === 'triangle' || el.type === 'rect' || el.type === 'roundRect') && !el.text.trim()) {
    return true;
  }
  return false;
};

/**
 * Produce concise, executable, current-block-focused local quality hints reusing `evaluateSlideHardCheck`
 * while excluding intentional decorative/vector/background overlaps to avoid noise.
 */
export function evaluateBlockLocalHints(
  slide: Slide,
  blockObjectIds: readonly string[],
  hardCheck?: SlideHardCheckResult,
  measure: Parameters<typeof layoutText>[1] = measureFontText,
): BlockLocalQualityHint[] {
  if (!blockObjectIds.length) return [];
  const blockSet = new Set(blockObjectIds);
  const allVisible = slide.elements.filter(e => !e.hidden && (e.style.opacity ?? 1) > 0.02);
  const blockEls = allVisible.filter(e => blockSet.has(e.id));
  if (!blockEls.length) return [];

  const hints: BlockLocalQualityHint[] = [];
  const seenKeys = new Set<string>();
  const pushHint = (hint: BlockLocalQualityHint) => {
    const key = `${hint.code}:${[...hint.objectIds].sort().join(',')}`;
    if (seenKeys.has(key) || hints.length >= 6) return;
    seenKeys.add(key);
    hints.push(hint);
  };

  for (const el of blockEls) {
    const b = geometryBounds(resolveGeometry(slide, el));
    if (b.x < -0.5 || b.y < -0.5 || b.x + b.width > 1280.5 || b.y + b.height > 720.5) {
      const targetX = Math.max(24, Math.min(Math.max(24, 1280 - Math.min(1232, Math.round(b.width))), Math.round(b.x)));
      const targetY = Math.max(24, Math.min(Math.max(24, 720 - Math.min(672, Math.round(b.height))), Math.round(b.y)));
      const fixParts: string[] = [];
      if (b.width > 1280) fixParts.push('width<=1200');
      else if (b.x < -0.5 || b.x + b.width > 1280.5) fixParts.push(`x=${targetX}`);
      if (b.height > 720) fixParts.push('height<=640');
      else if (b.y < -0.5 || b.y + b.height > 720.5) fixParts.push(`y=${targetY}`);
      pushHint({
        code: 'OUT_OF_BOUNDS',
        severity: 'error',
        objectIds: [el.id],
        message: `对象 ${el.id} 超出 1280×720 页面边界（当前范围 ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}×${Math.round(b.height)}），建议调整 ${fixParts.join(', ')}`,
      });
    }
  }

  for (const el of blockEls) {
    if (!hasTextBody(el.type) || !el.text.trim()) continue;
    const laid = layoutText(el, measure);
    if (laid.overflow) {
      const suggestedH = Math.min(680, Math.ceil(laid.height + 8));
      pushHint({
        code: 'TEXT_OVERFLOW',
        severity: 'error',
        objectIds: [el.id],
        message: `文本 ${el.id} 超出框高（内容约需 ${Math.ceil(laid.height)}px，当前高 ${Math.round(el.geometry.height)}px），建议设 height>=${suggestedH} 或精简字数`,
      });
    }

    const runSizes = textParagraphs(el).flatMap(p =>
      p.runs.filter(r => r.text.trim()).map(r => resolveRunStyle(el, r.style).fontSizePt),
    );
    const minPt = runSizes.length ? Math.min(...runSizes) : el.style.fontSizePt;
    const charLen = [...el.text.trim()].length;
    const isFooterZone = el.geometry.y >= 625;
    const isCompactBadge = charLen <= 26 && minPt >= 12;
    if (minPt < 11 || (!isFooterZone && !isCompactBadge && minPt < 14)) {
      const recPt = isFooterZone || charLen <= 26 ? 12 : 16;
      pushHint({
        code: 'SMALL_TEXT',
        severity: minPt < 10 ? 'error' : 'hint',
        objectIds: [el.id],
        message: `文本 ${el.id} 字号偏小（${minPt}pt），放映可读性不足，建议提升 fontSizePt>=${recPt} 并同步核对框高`,
      });
    }
  }

  if (hardCheck) {
    for (const f of hardCheck.findings) {
      if (f.code === 'LOW_CONTRAST' && f.objectIds.some(id => blockSet.has(id))) {
        const ids = f.objectIds.filter(id => blockSet.has(id));
        pushHint({
          code: 'LOW_CONTRAST',
          severity: 'error',
          objectIds: ids,
          message: `文本 (${ids.join(', ')}) 与背景对比度过低，建议改用高明度反差字色（如深底 #FFFFFF / 浅底 #17213B）`,
        });
      }
    }
  }

  const allTextInks = allVisible
    .map(el => ({ el, ink: computeTextInkBounds(el, measure), inBlock: blockSet.has(el.id) }))
    .filter((item): item is { el: Element; ink: Bounds; inBlock: boolean } => item.ink !== null);

  for (let i = 0; i < allTextInks.length; i++) {
    for (let j = i + 1; j < allTextInks.length; j++) {
      const a = allTextInks[i];
      const b = allTextInks[j];
      if (!a.inBlock && !b.inBlock) continue;
      const area = intersectArea(a.ink, b.ink);
      const minArea = Math.min(a.ink.width * a.ink.height, b.ink.width * b.ink.height);
      if (minArea > 0 && area > 24 && area / minArea > 0.18) {
        const mover = b.inBlock ? b : a;
        const anchor = mover === b ? a : b;
        const safeY = Math.ceil(anchor.el.geometry.y + anchor.el.geometry.height + 8);
        pushHint({
          code: 'TEXT_OVERLAP',
          severity: 'error',
          objectIds: [a.el.id, b.el.id],
          message: `文字 ${a.el.id} 与 ${b.el.id} 字面明显重叠遮挡，建议将 ${mover.el.id} 下移至 y>=${safeY} 或错开水平区间`,
        });
      }
    }
  }

  const structuredBoxes = blockEls.filter(
    el => !el.geometry.rotation && !isDecorativeOrVectorElement(el) && el.geometry.width >= 60 && el.geometry.height >= 24,
  );
  for (let i = 0; i < structuredBoxes.length; i++) {
    for (let j = i + 1; j < structuredBoxes.length; j++) {
      const a = structuredBoxes[i];
      const b = structuredBoxes[j];
      const ga = a.geometry;
      const gb = b.geometry;

      const verticalSeparated = gb.y >= ga.y + ga.height - 6 || ga.y >= gb.y + gb.height - 6;
      const dx = Math.abs(ga.x - gb.x);
      if (verticalSeparated && dx >= 1.5 && dx <= 7) {
        pushHint({
          code: 'NEAR_ALIGNMENT',
          severity: 'hint',
          objectIds: [a.id, b.id],
          message: `同列元素 ${b.id} 与 ${a.id} 左边缘仅偏差 ${Math.round(dx * 10) / 10}px（近似未对齐），建议统一 x=${Math.round(ga.x)}`,
        });
        continue;
      }

      const horizontalSeparated = gb.x >= ga.x + ga.width - 6 || ga.x >= gb.x + gb.width - 6;
      const heightRatio = Math.min(ga.height, gb.height) / Math.max(ga.height, gb.height);
      const dy = Math.abs(ga.y - gb.y);
      if (horizontalSeparated && heightRatio >= 0.5 && dy >= 1.5 && dy <= 7) {
        pushHint({
          code: 'NEAR_ALIGNMENT',
          severity: 'hint',
          objectIds: [a.id, b.id],
          message: `同排元素 ${b.id} 与 ${a.id} 顶边仅偏差 ${Math.round(dy * 10) / 10}px（近似未对齐），建议统一 y=${Math.round(ga.y)}`,
        });
      }
    }
  }

  return hints;
}
