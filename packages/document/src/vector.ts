import { z } from 'zod';
import { anchorPoint, anchorSchema, resolveGeometry, type Anchor, type Point } from './connectors.ts';
import { cropSchema, fullCrop, imageFitSchema } from './image.ts';
import { geometryBounds, type Bounds } from './geometry.ts';
import { layoutText, type TextParagraph } from './text.ts';
import { measureFontText } from './fontMetrics.ts';
import { themedStyle, type Theme } from './theme.ts';
import type { PathCommand, VectorPath } from './path.ts';
import {
  defaultStyle,
  DocumentError,
  elementInputSchema,
  makeElement,
  type ElementInput,
  type Geometry,
  type GroupInput,
  type Slide,
} from './index.ts';
import {
  booleanCombineRingSets,
  ensureRingOrientation,
  importSvgToElements,
  normalizeVectorElementFromWorldPaths,
  parseSvgPathD,
  pathCommandsBounds,
  ringsToCompoundCommands,
  segmentIntersectionParams,
} from './svg.ts';

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const vectorMaskPresetSchema = z.enum([
  'circle',
  'roundRect',
  'diamond',
  'hexagon',
  'arch',
]);
export type VectorMaskPreset = z.infer<typeof vectorMaskPresetSchema>;

export const vectorMaskSpecSchema = z.union([
  vectorMaskPresetSchema,
  z.object({ svgPath: z.string().trim().min(1).max(20_000) }),
]);
export type VectorMaskSpec = z.infer<typeof vectorMaskSpecSchema>;

const point2DSchema = z.object({
  x: z.number().finite().min(-1280).max(2560),
  y: z.number().finite().min(-720).max(1440),
});

export const booleanOperandSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rect'),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(2).max(2560),
    height: z.number().finite().min(2).max(1440),
    radius: z.number().finite().min(0).max(600).optional(),
  }),
  z.object({
    kind: z.literal('ellipse'),
    cx: z.number().finite(),
    cy: z.number().finite(),
    rx: z.number().finite().min(1).max(1280),
    ry: z.number().finite().min(1).max(720),
  }),
  z.object({
    kind: z.literal('polygon'),
    points: z.array(point2DSchema).min(3).max(120),
  }),
  z.object({
    kind: z.literal('svgPath'),
    d: z.string().trim().min(1).max(20_000),
  }),
]);
export type BooleanOperand = z.infer<typeof booleanOperandSchema>;

export const vectorBooleanOpSchema = z.enum(['union', 'subtract', 'intersect', 'xor']);
export type VectorBooleanOp = z.infer<typeof vectorBooleanOpSchema>;

export const vectorSceneItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('svg'),
    key: idSchema.optional(),
    name: z.string().trim().max(80).optional(),
    svg: z.string().trim().min(1).max(128_000),
    box: z.object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().min(16).max(1280),
      height: z.number().finite().min(16).max(720),
    }).optional(),
  }),
  z.object({
    kind: z.literal('shape'),
    key: idSchema.optional(),
    name: z.string().trim().max(80).optional(),
    shape: z.enum(['rect', 'roundRect', 'ellipse', 'triangle', 'diamond', 'hexagon', 'pill', 'ring']).default('roundRect'),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(8).max(1280),
    height: z.number().finite().min(8).max(720),
    rotation: z.number().finite().min(-360).max(360).default(0),
    label: z.string().trim().max(120).optional(),
    detail: z.string().trim().max(200).optional(),
    fill: hexColorSchema.optional(),
    fillOpacity: z.number().min(0).max(1).optional(),
    stroke: hexColorSchema.optional(),
    strokeOpacity: z.number().min(0).max(1).optional(),
    strokeWidth: z.number().min(0).max(16).optional(),
    opacity: z.number().min(0).max(1).optional(),
  }),
  z.object({
    kind: z.literal('bezier'),
    key: idSchema.optional(),
    name: z.string().trim().max(80).optional(),
    points: z.array(point2DSchema).min(2).max(60).optional(),
    svgPath: z.string().trim().min(1).max(20_000).optional(),
    tension: z.number().min(0).max(1).default(0.35),
    closed: z.boolean().default(false),
    startArrow: z.boolean().default(false),
    endArrow: z.boolean().default(false),
    arrowStyle: z.enum(['triangle', 'open']).default('triangle'),
    fill: hexColorSchema.optional(),
    fillOpacity: z.number().min(0).max(1).optional(),
    stroke: hexColorSchema.optional(),
    strokeOpacity: z.number().min(0).max(1).optional(),
    strokeWidth: z.number().min(0.5).max(16).default(2.5),
    opacity: z.number().min(0).max(1).optional(),
  }),
  z.object({
    kind: z.literal('boolean'),
    key: idSchema.optional(),
    name: z.string().trim().max(80).optional(),
    op: vectorBooleanOpSchema,
    shapes: z.array(booleanOperandSchema).min(2).max(8),
    fill: hexColorSchema.optional(),
    fillOpacity: z.number().min(0).max(1).optional(),
    stroke: hexColorSchema.optional(),
    strokeOpacity: z.number().min(0).max(1).optional(),
    strokeWidth: z.number().min(0).max(16).optional(),
    opacity: z.number().min(0).max(1).optional(),
  }),
  z.object({
    kind: z.literal('maskedImage'),
    key: idSchema.optional(),
    name: z.string().trim().max(80).optional(),
    assetId: idSchema.optional(),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(16).max(1280),
    height: z.number().finite().min(16).max(720),
    crop: cropSchema.optional(),
    fit: imageFitSchema.default('cover'),
    mask: vectorMaskSpecSchema.default('circle'),
    ringStroke: hexColorSchema.optional(),
    ringWidth: z.number().min(0).max(12).default(0),
    opacity: z.number().min(0).max(1).optional(),
  }),
]);
export type VectorSceneItem = z.input<typeof vectorSceneItemSchema>;

export const vectorRefEndpointSchema = z.union([
  point2DSchema,
  z.object({
    ref: idSchema,
    anchor: anchorSchema.optional(),
  }),
]);
export type VectorRefEndpoint = z.infer<typeof vectorRefEndpointSchema>;

export const vectorConnectionSpecSchema = z.object({
  from: vectorRefEndpointSchema,
  to: vectorRefEndpointSchema,
  routing: z.enum(['auto', 'smooth', 'orthogonal', 'straight']).default('auto'),
  startArrow: z.boolean().default(false),
  endArrow: z.boolean().default(true),
  arrowStyle: z.enum(['triangle', 'open']).default('triangle'),
  label: z.string().trim().max(80).optional(),
  stroke: hexColorSchema.optional(),
  strokeOpacity: z.number().min(0).max(1).optional(),
  strokeWidth: z.number().min(1).max(12).default(2.2),
});
export type VectorConnectionSpec = z.input<typeof vectorConnectionSpecSchema>;

export const vectorCalloutSpecSchema = z.object({
  target: vectorRefEndpointSchema,
  label: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(180).optional(),
  side: z.enum(['left', 'right', 'top', 'bottom']).optional(),
  box: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(80).max(520).optional(),
  }).optional(),
  curve: z.enum(['bezier', 'elbow']).default('bezier'),
  dot: z.boolean().default(true),
  color: hexColorSchema.optional(),
});
export type VectorCalloutSpec = z.input<typeof vectorCalloutSpecSchema>;

export const vectorSceneSpecSchema = z.object({
  svg: z.string().trim().min(1).max(128_000).optional(),
  items: z.array(vectorSceneItemSchema).max(60).optional(),
  connections: z.array(vectorConnectionSpecSchema).max(40).optional(),
  callouts: z.array(vectorCalloutSpecSchema).max(20).optional(),
  groupName: z.string().trim().min(1).max(80).optional(),
}).refine(
  v => Boolean(v.svg || v.items?.length || v.connections?.length || v.callouts?.length),
  '矢量插画至少需要提供 svg、items、connections 或 callouts 之一',
);
export type VectorSceneSpec = z.input<typeof vectorSceneSpecSchema>;

/** Normalized [0..1] vector mask paths for images and vector badges. */
export function buildMaskClipPath(spec: VectorMaskSpec): VectorPath {
  const k = 0.5522847498;
  if (spec === 'circle') {
    const r = 0.5;
    const kr = r * k;
    return [{
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: 0.5, y: 0 },
        { type: 'C', x1: 0.5 + kr, y1: 0, x2: 1, y2: 0.5 - kr, x: 1, y: 0.5 },
        { type: 'C', x1: 1, y1: 0.5 + kr, x2: 0.5 + kr, y2: 1, x: 0.5, y: 1 },
        { type: 'C', x1: 0.5 - kr, y1: 1, x2: 0, y2: 0.5 + kr, x: 0, y: 0.5 },
        { type: 'C', x1: 0, y1: 0.5 - kr, x2: 0.5 - kr, y2: 0, x: 0.5, y: 0 },
        { type: 'Z' },
      ],
    }];
  }
  if (spec === 'roundRect') {
    const r = 0.16;
    const kr = r * k;
    return [{
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: r, y: 0 },
        { type: 'L', x: 1 - r, y: 0 },
        { type: 'C', x1: 1 - r + kr, y1: 0, x2: 1, y2: r - kr, x: 1, y: r },
        { type: 'L', x: 1, y: 1 - r },
        { type: 'C', x1: 1, y1: 1 - r + kr, x2: 1 - r + kr, y2: 1, x: 1 - r, y: 1 },
        { type: 'L', x: r, y: 1 },
        { type: 'C', x1: r - kr, y1: 1, x2: 0, y2: 1 - r + kr, x: 0, y: 1 - r },
        { type: 'L', x: 0, y: r },
        { type: 'C', x1: 0, y1: r - kr, x2: r - kr, y2: 0, x: r, y: 0 },
        { type: 'Z' },
      ],
    }];
  }
  if (spec === 'diamond') {
    return [{
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: 0.5, y: 0 },
        { type: 'L', x: 1, y: 0.5 },
        { type: 'L', x: 0.5, y: 1 },
        { type: 'L', x: 0, y: 0.5 },
        { type: 'Z' },
      ],
    }];
  }
  if (spec === 'hexagon') {
    return [{
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: 0.25, y: 0.04 },
        { type: 'L', x: 0.75, y: 0.04 },
        { type: 'L', x: 1, y: 0.5 },
        { type: 'L', x: 0.75, y: 0.96 },
        { type: 'L', x: 0.25, y: 0.96 },
        { type: 'L', x: 0, y: 0.5 },
        { type: 'Z' },
      ],
    }];
  }
  if (spec === 'arch') {
    const r = 0.5;
    const kr = r * k;
    return [{
      fill: true,
      stroke: false,
      commands: [
        { type: 'M', x: 0, y: 0.5 },
        { type: 'C', x1: 0, y1: 0.5 - kr, x2: 0.5 - kr, y2: 0, x: 0.5, y: 0 },
        { type: 'C', x1: 0.5 + kr, y1: 0, x2: 1, y2: 0.5 - kr, x: 1, y: 0.5 },
        { type: 'L', x: 1, y: 1 },
        { type: 'L', x: 0, y: 1 },
        { type: 'Z' },
      ],
    }];
  }

  const subpaths = parseSvgPathD(spec.svgPath);
  const bounds = pathCommandsBounds(subpaths);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    throw new DocumentError(422, 'INVALID_MASK_PATH', '图像遮罩路径为空或尺寸无效');
  }
  const mapX = (x: number) => Math.max(-1, Math.min(2, Math.round(((x - bounds.x) / bounds.width) * 1e6) / 1e6));
  const mapY = (y: number) => Math.max(-1, Math.min(2, Math.round(((y - bounds.y) / bounds.height) * 1e6) / 1e6));
  return subpaths.map(cmds => ({
    fill: true,
    stroke: false,
    commands: cmds.map((c): PathCommand => {
      if (c.type === 'Z') return { type: 'Z' };
      if (c.type === 'M' || c.type === 'L') return { type: c.type, x: mapX(c.x), y: mapY(c.y) };
      if (c.type === 'Q') return { type: 'Q', x1: mapX(c.x1), y1: mapY(c.y1), x: mapX(c.x), y: mapY(c.y) };
      return { type: 'C', x1: mapX(c.x1), y1: mapY(c.y1), x2: mapX(c.x2), y2: mapY(c.y2), x: mapX(c.x), y: mapY(c.y) };
    }),
  }));
}

/** Build a smooth Catmull-Rom cubic Bezier curve through world-space waypoints. */
export function buildSmoothBezierCommands(
  points: Point[],
  options: { tension?: number; closed?: boolean } = {},
): PathCommand[] {
  if (points.length < 2) return [];
  if (points.length === 2) {
    return [
      { type: 'M', x: points[0].x, y: points[0].y },
      { type: 'L', x: points[1].x, y: points[1].y },
      ...(options.closed ? [{ type: 'Z' as const }] : []),
    ];
  }
  const tension = options.tension ?? 0.35;
  const closed = Boolean(options.closed);
  const cmds: PathCommand[] = [{ type: 'M', x: points[0].x, y: points[0].y }];
  const n = points.length;
  const count = closed ? n : n - 1;

  for (let i = 0; i < count; i++) {
    const p0 = closed ? points[(i - 1 + n) % n] : points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = closed ? points[(i + 2) % n] : points[Math.min(n - 1, i + 2)];

    const c1x = p1.x + ((p2.x - p0.x) * tension) / 2;
    const c1y = p1.y + ((p2.y - p0.y) * tension) / 2;
    const c2x = p2.x - ((p3.x - p1.x) * tension) / 2;
    const c2y = p2.y - ((p3.y - p1.y) * tension) / 2;

    cmds.push({ type: 'C', x1: c1x, y1: c1y, x2: c2x, y2: c2y, x: p2.x, y: p2.y });
  }
  if (closed) cmds.push({ type: 'Z' });
  return cmds;
}

function buildArrowheadSubpath(
  tip: Point,
  fromControl: Point,
  strokeWidth: number,
  arrowStyle: 'triangle' | 'open',
): { commands: PathCommand[]; fill: boolean; stroke: boolean } | null {
  const dx = tip.x - fromControl.x;
  const dy = tip.y - fromControl.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-5) return null;
  const ux = dx / len;
  const uy = dy / len;
  const size = Math.max(8, strokeWidth * 3.8);
  const half = size * 0.52;
  const left: Point = { x: tip.x - ux * size - uy * half, y: tip.y - uy * size + ux * half };
  const right: Point = { x: tip.x - ux * size + uy * half, y: tip.y - uy * size - ux * half };
  if (arrowStyle === 'open') {
    return {
      fill: false,
      stroke: true,
      commands: [
        { type: 'M', x: left.x, y: left.y },
        { type: 'L', x: tip.x, y: tip.y },
        { type: 'L', x: right.x, y: right.y },
      ],
    };
  }
  return {
    fill: true,
    stroke: false,
    commands: [
      { type: 'M', x: left.x, y: left.y },
      { type: 'L', x: tip.x, y: tip.y },
      { type: 'L', x: right.x, y: right.y },
      { type: 'Z' },
    ],
  };
}

export function buildWorldCurveSubpathsWithArrows(
  commands: PathCommand[],
  options: {
    closed?: boolean;
    fill?: boolean;
    startArrow?: boolean;
    endArrow?: boolean;
    arrowStyle?: 'triangle' | 'open';
    strokeWidth?: number;
  } = {},
): { commands: PathCommand[]; fill: boolean; stroke: boolean }[] {
  const strokeWidth = options.strokeWidth ?? 2.2;
  const arrowStyle = options.arrowStyle ?? 'triangle';
  const result: { commands: PathCommand[]; fill: boolean; stroke: boolean }[] = [
    { commands, fill: Boolean(options.fill && options.closed), stroke: true },
  ];

  if (options.closed || commands.length < 2 || commands[0].type !== 'M') return result;

  if (options.startArrow) {
    const startTip = { x: commands[0].x, y: commands[0].y };
    const second = commands[1];
    const ctrl = second.type === 'C' || second.type === 'Q'
      ? { x: second.x1, y: second.y1 }
      : second.type === 'L'
        ? { x: second.x, y: second.y }
        : null;
    if (ctrl) {
      const head = buildArrowheadSubpath(startTip, ctrl, strokeWidth, arrowStyle);
      if (head) result.push(head);
    }
  }

  if (options.endArrow) {
    const drawCmds = commands.filter(c => c.type !== 'Z');
    const last = drawCmds.at(-1);
    const prev = drawCmds.at(-2);
    if (last && prev) {
      const endTip = { x: last.x, y: last.y };
      const ctrl = last.type === 'C'
        ? (Math.hypot(endTip.x - last.x2, endTip.y - last.y2) > 0.5 ? { x: last.x2, y: last.y2 } : { x: prev.x, y: prev.y })
        : last.type === 'Q'
          ? { x: last.x1, y: last.y1 }
          : { x: prev.x, y: prev.y };
      const tail = buildArrowheadSubpath(endTip, ctrl, strokeWidth, arrowStyle);
      if (tail) result.push(tail);
    }
  }

  return result;
}

// --- 2D Polygon Boolean Engine (shared with svg.ts) ---

function operandToRings(op: BooleanOperand): Point[][] {
  if (op.kind === 'rect') {
    const r = Math.max(0, Math.min(op.width / 2, op.height / 2, op.radius ?? 0));
    if (r <= 0.5) {
      return [ensureRingOrientation([
        { x: op.x, y: op.y },
        { x: op.x + op.width, y: op.y },
        { x: op.x + op.width, y: op.y + op.height },
        { x: op.x, y: op.y + op.height },
      ], true)];
    }
    const pts: Point[] = [];
    const corners = [
      { cx: op.x + op.width - r, cy: op.y + r, start: -Math.PI / 2, end: 0 },
      { cx: op.x + op.width - r, cy: op.y + op.height - r, start: 0, end: Math.PI / 2 },
      { cx: op.x + r, cy: op.y + op.height - r, start: Math.PI / 2, end: Math.PI },
      { cx: op.x + r, cy: op.y + r, start: Math.PI, end: (3 * Math.PI) / 2 },
    ];
    for (const c of corners) {
      for (let i = 0; i <= 8; i++) {
        const ang = c.start + ((c.end - c.start) * i) / 8;
        pts.push({ x: c.cx + r * Math.cos(ang), y: c.cy + r * Math.sin(ang) });
      }
    }
    return [ensureRingOrientation(pts, true)];
  }
  if (op.kind === 'ellipse') {
    const steps = 56;
    const pts: Point[] = [];
    for (let i = 0; i < steps; i++) {
      const ang = (i / steps) * Math.PI * 2;
      pts.push({ x: op.cx + op.rx * Math.cos(ang), y: op.cy + op.ry * Math.sin(ang) });
    }
    return [ensureRingOrientation(pts, true)];
  }
  if (op.kind === 'polygon') {
    return [ensureRingOrientation(op.points, true)];
  }
  const subpaths = parseSvgPathD(op.d);
  const rings: Point[][] = [];
  for (const sp of subpaths) {
    const pts: Point[] = [];
    let cx = 0, cy = 0;
    for (const c of sp) {
      if (c.type === 'M') { cx = c.x; cy = c.y; pts.push({ x: cx, y: cy }); }
      else if (c.type === 'L') { cx = c.x; cy = c.y; pts.push({ x: cx, y: cy }); }
      else if (c.type === 'Q') {
        for (let i = 1; i <= 12; i++) {
          const t = i / 12, mt = 1 - t;
          pts.push({ x: mt * mt * cx + 2 * mt * t * c.x1 + t * t * c.x, y: mt * mt * cy + 2 * mt * t * c.y1 + t * t * c.y });
        }
        cx = c.x; cy = c.y;
      } else if (c.type === 'C') {
        for (let i = 1; i <= 14; i++) {
          const t = i / 14, mt = 1 - t;
          pts.push({
            x: mt ** 3 * cx + 3 * mt * mt * t * c.x1 + 3 * mt * t * t * c.x2 + t ** 3 * c.x,
            y: mt ** 3 * cy + 3 * mt * mt * t * c.y1 + 3 * mt * t * t * c.y2 + t ** 3 * c.y,
          });
        }
        cx = c.x; cy = c.y;
      }
    }
    if (pts.length >= 3) rings.push(pts);
  }
  return rings;
}

export function buildBooleanVectorElement(
  params: {
    id: string;
    name?: string;
    op: VectorBooleanOp;
    shapes: BooleanOperand[];
    fill: string;
    fillOpacity?: number;
    stroke: string;
    strokeOpacity?: number;
    strokeWidth?: number;
    opacity?: number;
  },
): ElementInput {
  let acc = operandToRings(params.shapes[0]);
  for (let i = 1; i < params.shapes.length; i++) {
    acc = booleanCombineRingSets(acc, operandToRings(params.shapes[i]), params.op);
  }
  if (!acc.length) {
    throw new DocumentError(422, 'EMPTY_BOOLEAN_GEOMETRY', `布尔几何运算（${params.op}）结果为空，请检查操作图形是否相交或覆盖`);
  }

  // Combine all rings (CW outer + CCW holes) inside one compound Path2D / OOXML <a:path> for nonzero-winding cutouts!
  const compoundCommands = ringsToCompoundCommands(acc);

  const strokeWidth = params.strokeWidth ?? 0;
  const el = normalizeVectorElementFromWorldPaths({
    id: params.id,
    name: params.name || `布尔图形 (${params.op})`,
    subpaths: [{ commands: compoundCommands, fill: true, stroke: strokeWidth > 0 }],
    fillColor: params.fill,
    fillOpacity: params.fillOpacity ?? 1,
    strokeColor: params.stroke,
    strokeOpacity: params.strokeOpacity ?? 1,
    strokeWidth,
    opacity: params.opacity ?? 1,
  });
  if (!el) throw new DocumentError(422, 'EMPTY_BOOLEAN_GEOMETRY', '布尔几何图形尺寸过小');
  return el;
}

// --- Obstacle-Avoiding Path Router ---

function inflateBox(b: Bounds, pad: number): Bounds {
  return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 };
}

function pointStrictlyInsideBox(p: Point, b: Bounds): boolean {
  return p.x > b.x + 0.5 && p.x < b.x + b.width - 0.5 && p.y > b.y + 0.5 && p.y < b.y + b.height - 0.5;
}

function segmentIntersectsBox(a: Point, b: Point, box: Bounds): boolean {
  if (pointStrictlyInsideBox(a, box) || pointStrictlyInsideBox(b, box)) return true;
  const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
  if (maxX <= box.x + 0.5 || minX >= box.x + box.width - 0.5 || maxY <= box.y + 0.5 || minY >= box.y + box.height - 0.5) {
    return false;
  }
  const corners: [Point, Point][] = [
    [{ x: box.x + 0.5, y: box.y + 0.5 }, { x: box.x + box.width - 0.5, y: box.y + 0.5 }],
    [{ x: box.x + box.width - 0.5, y: box.y + 0.5 }, { x: box.x + box.width - 0.5, y: box.y + box.height - 0.5 }],
    [{ x: box.x + box.width - 0.5, y: box.y + box.height - 0.5 }, { x: box.x + 0.5, y: box.y + box.height - 0.5 }],
    [{ x: box.x + 0.5, y: box.y + box.height - 0.5 }, { x: box.x + 0.5, y: box.y + 0.5 }],
  ];
  return corners.some(([c1, c2]) => segmentIntersectionParams(a, b, c1, c2) !== null);
}

function anchorNormal(anchor?: Anchor): Point {
  if (anchor === 'top') return { x: 0, y: -1 };
  if (anchor === 'bottom') return { x: 0, y: 1 };
  if (anchor === 'left') return { x: -1, y: 0 };
  if (anchor === 'right') return { x: 1, y: 0 };
  return { x: 0, y: 0 };
}

function roundedOrthogonalCommands(waypoints: Point[], cornerRadius = 14): PathCommand[] {
  if (waypoints.length < 2) return [];
  if (waypoints.length === 2) {
    return [{ type: 'M', x: waypoints[0].x, y: waypoints[0].y }, { type: 'L', x: waypoints[1].x, y: waypoints[1].y }];
  }
  const cmds: PathCommand[] = [{ type: 'M', x: waypoints[0].x, y: waypoints[0].y }];
  for (let i = 1; i < waypoints.length - 1; i++) {
    const prev = waypoints[i - 1];
    const curr = waypoints[i];
    const next = waypoints[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(cornerRadius, d1 * 0.42, d2 * 0.42);
    if (r < 2) {
      cmds.push({ type: 'L', x: curr.x, y: curr.y });
      continue;
    }
    const pBefore = {
      x: curr.x - ((curr.x - prev.x) / d1) * r,
      y: curr.y - ((curr.y - prev.y) / d1) * r,
    };
    const pAfter = {
      x: curr.x + ((next.x - curr.x) / d2) * r,
      y: curr.y + ((next.y - curr.y) / d2) * r,
    };
    cmds.push({ type: 'L', x: pBefore.x, y: pBefore.y });
    cmds.push({ type: 'Q', x1: curr.x, y1: curr.y, x: pAfter.x, y: pAfter.y });
  }
  const last = waypoints.at(-1)!;
  cmds.push({ type: 'L', x: last.x, y: last.y });
  return cmds;
}

export function routeAvoidingPathCommands(params: {
  start: Point;
  end: Point;
  startAnchor?: Anchor;
  endAnchor?: Anchor;
  obstacles: Bounds[];
  routing?: 'auto' | 'smooth' | 'orthogonal' | 'straight';
  canvasBounds?: Bounds;
}): { commands: PathCommand[]; midpoint: Point; avoidedObstacles: boolean } {
  const { start, end, startAnchor, endAnchor } = params;
  const routing = params.routing ?? 'auto';
  const canvas = params.canvasBounds ?? { x: 28, y: 36, width: 1224, height: 616 };
  const pad = 14;
  const inflated = params.obstacles.map(o => inflateBox(o, pad));

  if (routing === 'straight') {
    return {
      commands: [{ type: 'M', x: start.x, y: start.y }, { type: 'L', x: end.x, y: end.y }],
      midpoint: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
      avoidedObstacles: false,
    };
  }

  const nStart = anchorNormal(startAnchor);
  const nEnd = anchorNormal(endAnchor);
  const stub = 20;
  const sOut: Point = {
    x: Math.max(canvas.x, Math.min(canvas.x + canvas.width, start.x + nStart.x * stub)),
    y: Math.max(canvas.y, Math.min(canvas.y + canvas.height, start.y + nStart.y * stub)),
  };
  const eOut: Point = {
    x: Math.max(canvas.x, Math.min(canvas.x + canvas.width, end.x + nEnd.x * stub)),
    y: Math.max(canvas.y, Math.min(canvas.y + canvas.height, end.y + nEnd.y * stub)),
  };

  // Filter obstacles that don't enclose the stub endpoints themselves
  const activeObstacles = inflated.filter(
    box => !pointStrictlyInsideBox(sOut, box) && !pointStrictlyInsideBox(eOut, box),
  );

  // Check direct smooth cubic S-curve first when routing is 'auto' or 'smooth'
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const handle = Math.max(36, Math.min(180, dist * 0.42));
  const c1: Point = nStart.x || nStart.y
    ? { x: start.x + nStart.x * handle, y: start.y + nStart.y * handle }
    : Math.abs(end.x - start.x) >= Math.abs(end.y - start.y)
      ? { x: start.x + (end.x - start.x) * 0.45, y: start.y }
      : { x: start.x, y: start.y + (end.y - start.y) * 0.45 };
  const c2: Point = nEnd.x || nEnd.y
    ? { x: end.x + nEnd.x * handle, y: end.y + nEnd.y * handle }
    : Math.abs(end.x - start.x) >= Math.abs(end.y - start.y)
      ? { x: end.x - (end.x - start.x) * 0.45, y: end.y }
      : { x: end.x, y: end.y - (end.y - start.y) * 0.45 };

  const sampleCubic = (t: number): Point => {
    const mt = 1 - t;
    return {
      x: mt ** 3 * start.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t ** 3 * end.x,
      y: mt ** 3 * start.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t ** 3 * end.y,
    };
  };

  let directBlocked = false;
  for (let i = 2; i <= 22; i++) {
    const pt = sampleCubic(i / 24);
    if (activeObstacles.some(box => pointStrictlyInsideBox(pt, box))) {
      directBlocked = true;
      break;
    }
  }

  if (!directBlocked && routing !== 'orthogonal') {
    return {
      commands: [
        { type: 'M', x: start.x, y: start.y },
        { type: 'C', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: end.x, y: end.y },
      ],
      midpoint: sampleCubic(0.5),
      avoidedObstacles: false,
    };
  }

  // Orthogonal visibility grid shortest-path search around obstacles
  const clampX = (x: number) => Math.max(canvas.x, Math.min(canvas.x + canvas.width, Math.round(x * 10) / 10));
  const clampY = (y: number) => Math.max(canvas.y, Math.min(canvas.y + canvas.height, Math.round(y * 10) / 10));

  const xs = [...new Set([
    clampX(sOut.x),
    clampX(eOut.x),
    clampX((sOut.x + eOut.x) / 2),
    ...activeObstacles.flatMap(b => [clampX(b.x - 4), clampX(b.x + b.width + 4)]),
  ])].sort((a, b) => a - b);

  const ys = [...new Set([
    clampY(sOut.y),
    clampY(eOut.y),
    clampY((sOut.y + eOut.y) / 2),
    ...activeObstacles.flatMap(b => [clampY(b.y - 4), clampY(b.y + b.height + 4)]),
  ])].sort((a, b) => a - b);

  const gridPts: Point[] = [];
  const ptIndex = new Map<string, number>();
  for (const x of xs) {
    for (const y of ys) {
      const p = { x, y };
      if (activeObstacles.some(b => pointStrictlyInsideBox(p, b))) continue;
      const key = `${x},${y}`;
      ptIndex.set(key, gridPts.length);
      gridPts.push(p);
    }
  }

  const startKey = `${clampX(sOut.x)},${clampY(sOut.y)}`;
  const endKey = `${clampX(eOut.x)},${clampY(eOut.y)}`;
  const startNode = ptIndex.get(startKey);
  const endNode = ptIndex.get(endKey);

  let routedWaypoints: Point[] | null = null;

  if (startNode !== undefined && endNode !== undefined) {
    const adj: { to: number; cost: number; dir: 'h' | 'v' }[][] = gridPts.map(() => []);
    for (const y of ys) {
      let prevIdx: number | undefined;
      for (const x of xs) {
        const idx = ptIndex.get(`${x},${y}`);
        if (idx === undefined) continue;
        if (prevIdx !== undefined && !activeObstacles.some(b => segmentIntersectsBox(gridPts[prevIdx!], gridPts[idx], b))) {
          const d = Math.abs(gridPts[idx].x - gridPts[prevIdx].x);
          adj[prevIdx].push({ to: idx, cost: d, dir: 'h' });
          adj[idx].push({ to: prevIdx, cost: d, dir: 'h' });
        }
        prevIdx = idx;
      }
    }
    for (const x of xs) {
      let prevIdx: number | undefined;
      for (const y of ys) {
        const idx = ptIndex.get(`${x},${y}`);
        if (idx === undefined) continue;
        if (prevIdx !== undefined && !activeObstacles.some(b => segmentIntersectsBox(gridPts[prevIdx!], gridPts[idx], b))) {
          const d = Math.abs(gridPts[idx].y - gridPts[prevIdx].y);
          adj[prevIdx].push({ to: idx, cost: d, dir: 'v' });
          adj[idx].push({ to: prevIdx, cost: d, dir: 'v' });
        }
        prevIdx = idx;
      }
    }

    // State = (nodeIdx, lastDir: 0=none, 1=h, 2=v)
    const stateCount = gridPts.length * 3;
    const bestCost = new Float64Array(stateCount).fill(Infinity);
    const parentState = new Int32Array(stateCount).fill(-1);
    const visited = new Uint8Array(stateCount);

    const initState = startNode * 3;
    bestCost[initState] = 0;

    while (true) {
      let uState = -1;
      let uCost = Infinity;
      for (let s = 0; s < stateCount; s++) {
        if (!visited[s] && bestCost[s] < uCost) {
          uCost = bestCost[s];
          uState = s;
        }
      }
      if (uState < 0) break;
      visited[uState] = 1;
      const uNode = Math.floor(uState / 3);
      const uDir = uState % 3;
      if (uNode === endNode) {
        const rawChain: Point[] = [];
        let cur = uState;
        while (cur >= 0) {
          rawChain.push(gridPts[Math.floor(cur / 3)]);
          cur = parentState[cur];
        }
        rawChain.reverse();
        // Compress collinear points
        const compressed: Point[] = [];
        const full = [start, ...rawChain, end];
        for (const pt of full) {
          const prev = compressed.at(-1);
          if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1) continue;
          const prev2 = compressed.at(-2);
          if (
            prev &&
            prev2 &&
            Math.abs((prev.x - prev2.x) * (pt.y - prev.y) - (prev.y - prev2.y) * (pt.x - prev.x)) < 1
          ) {
            compressed[compressed.length - 1] = pt;
          } else {
            compressed.push(pt);
          }
        }
        routedWaypoints = compressed;
        break;
      }

      for (const edge of adj[uNode]) {
        const nextDirCode = edge.dir === 'h' ? 1 : 2;
        const bendPenalty = uDir !== 0 && uDir !== nextDirCode ? 34 : 0;
        const nextState = edge.to * 3 + nextDirCode;
        const nextCost = uCost + edge.cost + bendPenalty;
        if (nextCost < bestCost[nextState]) {
          bestCost[nextState] = nextCost;
          parentState[nextState] = uState;
        }
      }
    }
  }

  if (!routedWaypoints || routedWaypoints.length < 2) {
    const midX = (start.x + end.x) / 2;
    routedWaypoints = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
  }

  const midIdx = Math.floor(routedWaypoints.length / 2);
  const midpoint = routedWaypoints.length >= 2
    ? {
        x: (routedWaypoints[midIdx - 1].x + routedWaypoints[midIdx].x) / 2,
        y: (routedWaypoints[midIdx - 1].y + routedWaypoints[midIdx].y) / 2,
      }
    : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };

  const commands = routing === 'smooth'
    ? buildSmoothBezierCommands(routedWaypoints, { tension: 0.36 })
    : roundedOrthogonalCommands(routedWaypoints, 16);

  return { commands, midpoint, avoidedObstacles: directBlocked };
}

function chooseSmartAnchors(from: Geometry, to: Geometry): { startAnchor: Anchor; endAnchor: Anchor } {
  const fCx = from.x + from.width / 2, fCy = from.y + from.height / 2;
  const tCx = to.x + to.width / 2, tCy = to.y + to.height / 2;
  const dx = tCx - fCx, dy = tCy - fCy;
  if (Math.abs(dx) >= Math.abs(dy) * 0.85) {
    return dx >= 0 ? { startAnchor: 'right', endAnchor: 'left' } : { startAnchor: 'left', endAnchor: 'right' };
  }
  return dy >= 0 ? { startAnchor: 'bottom', endAnchor: 'top' } : { startAnchor: 'top', endAnchor: 'bottom' };
}

function fitVectorNodeText(
  id: string,
  name: string,
  geometry: Geometry,
  label: string,
  detail: string | undefined,
  theme: Theme,
  textColor: string,
): ElementInput {
  const paragraphs: TextParagraph[] = detail
    ? [
        { align: 'center', spaceAfterPt: 3, lineHeight: 1.2, runs: [{ text: label, style: { bold: true, fontSizePt: 19, color: textColor } }] },
        { align: 'center', lineHeight: 1.24, runs: [{ text: detail, style: { fontSizePt: 18, color: textColor } }] },
      ]
    : [{ align: 'center', lineHeight: 1.22, runs: [{ text: label, style: { bold: true, fontSizePt: 19, color: textColor } }] }];
  const text = paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');
  const el = makeElement({
    id,
    type: 'text',
    name,
    text,
    paragraphs,
    geometry,
    style: {
      ...defaultStyle,
      fill: theme.colors.background,
      fillOpacity: 0,
      stroke: theme.colors.background,
      strokeWidth: 0,
      color: textColor,
      fontFamily: theme.fonts.body,
      fontSizePt: 18,
      bold: !detail,
      align: 'center',
      valign: 'middle',
      lineHeight: 1.22,
      opacity: 1,
    },
  });
  return elementInputSchema.parse(el);
}

/**
 * Compile a declarative `VectorSceneSpec` (SVG, Bezier curves, Boolean geometry, Masked Images,
 * Obstacle-Avoiding Connections, and Bezier Callouts) into editable native SuSlide elements & groups.
 */
export function buildVectorScene(
  rawSpec: VectorSceneSpec,
  options: {
    box: { x: number; y: number; width: number; height: number };
    theme: Theme;
    freshId: (prefix?: string) => string;
    slide?: Pick<Slide, 'elements'>;
  },
): {
  elements: ElementInput[];
  groups: GroupInput[];
  keyedObjectIds: Record<string, string>;
  warnings: string[];
} {
  const spec = vectorSceneSpecSchema.parse(rawSpec);
  const { box, theme, freshId, slide } = options;

  const elements: ElementInput[] = [];
  const groups: GroupInput[] = [];
  const keyedElements = new Map<string, ElementInput>();
  const keyedObjectIds: Record<string, string> = {};
  const warningsSet = new Set<string>();

  const registerKey = (key: string | undefined, el: ElementInput) => {
    if (!key) return;
    if (keyedElements.has(key)) {
      throw new DocumentError(422, 'DUPLICATE_VECTOR_KEY', `矢量场景中存在重复的标识 key: ${key}`);
    }
    keyedElements.set(key, el);
    keyedObjectIds[key] = el.id;
  };

  // 1. Top-level restricted SVG decomposition
  if (spec.svg) {
    const imported = importSvgToElements(spec.svg, {
      targetBox: box,
      freshId,
      defaultFill: theme.colors.accent,
      defaultStroke: theme.colors.heading,
    });
    elements.push(...imported.elements);
    for (const w of imported.warnings) warningsSet.add(w);
    if (!spec.groupName) groups.push(...imported.groups);
  }

  // 2. Declarative vector items
  for (const [idx, item] of (spec.items ?? []).entries()) {
    if (item.kind === 'svg') {
      const imported = importSvgToElements(item.svg, {
        targetBox: item.box ?? box,
        freshId,
        defaultFill: theme.colors.accent,
        defaultStroke: theme.colors.heading,
      });
      elements.push(...imported.elements);
      for (const w of imported.warnings) warningsSet.add(w);
      if (item.key && imported.elements[0]) registerKey(item.key, imported.elements[0]);
      if (!spec.groupName) groups.push(...imported.groups);
    } else if (item.kind === 'shape') {
      const fill = item.fill ?? theme.colors.softAccent;
      const stroke = item.stroke ?? theme.colors.accent;
      const strokeWidth = item.strokeWidth ?? 1.5;
      const geo: Geometry = { x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation };
      const name = item.name || item.label || `矢量形状 ${idx + 1}`;

      let shapeEl: ElementInput;
      if (item.shape === 'rect' || item.shape === 'roundRect' || item.shape === 'ellipse' || item.shape === 'triangle') {
        shapeEl = makeElement({
          id: freshId('vs'),
          type: item.shape,
          name,
          text: '',
          geometry: geo,
          style: {
            ...defaultStyle,
            fill,
            fillOpacity: item.fillOpacity ?? 1,
            stroke,
            strokeOpacity: item.strokeOpacity ?? 1,
            strokeWidth,
            color: theme.colors.heading,
            fontFamily: theme.fonts.body,
            fontSizePt: 18,
            align: 'center',
            valign: 'middle',
            opacity: item.opacity ?? 1,
          },
        });
        if (item.label && !item.detail) {
          const textColor = item.fill?.toUpperCase() === theme.colors.accent.toUpperCase() ? theme.colors.background : theme.colors.heading;
          shapeEl.text = item.label;
          shapeEl.paragraphs = [{ align: 'center', lineHeight: 1.22, runs: [{ text: item.label, style: { bold: true, fontSizePt: 18, color: textColor } }] }];
          shapeEl.style.color = textColor;
        }
        shapeEl = elementInputSchema.parse(shapeEl);
        elements.push(shapeEl);
        if (item.label && item.detail) {
          const textColor = item.fill?.toUpperCase() === theme.colors.accent.toUpperCase() ? theme.colors.background : theme.colors.heading;
          elements.push(
            fitVectorNodeText(
              freshId('vst'),
              `${name} 标签`,
              { x: geo.x + 10, y: geo.y + 8, width: Math.max(24, geo.width - 20), height: Math.max(24, geo.height - 16), rotation: geo.rotation },
              item.label,
              item.detail,
              theme,
              textColor,
            ),
          );
        }
      } else if (item.shape === 'ring') {
        const rx = geo.width / 2, ry = geo.height / 2;
        const cx = geo.x + rx, cy = geo.y + ry;
        shapeEl = buildBooleanVectorElement({
          id: freshId('vr'),
          name,
          op: 'subtract',
          shapes: [
            { kind: 'ellipse', cx, cy, rx, ry },
            { kind: 'ellipse', cx, cy, rx: Math.max(2, rx * 0.62), ry: Math.max(2, ry * 0.62) },
          ],
          fill: item.fill ?? theme.colors.accent,
          fillOpacity: item.fillOpacity ?? 1,
          stroke,
          strokeOpacity: item.strokeOpacity ?? 1,
          strokeWidth: item.strokeWidth ?? 0,
          opacity: item.opacity ?? 1,
        });
        elements.push(shapeEl);
      } else {
        const presetPath: VectorPath = item.shape === 'diamond' || item.shape === 'hexagon'
          ? buildMaskClipPath(item.shape).map(p => ({ ...p, stroke: strokeWidth > 0 }))
          : (() => {
              // pill
              const r = Math.min(0.5, geo.height / (2 * geo.width));
              const k = 0.5522847498;
              return [{
                fill: true,
                stroke: strokeWidth > 0,
                commands: [
                  { type: 'M' as const, x: r, y: 0 },
                  { type: 'L' as const, x: 1 - r, y: 0 },
                  { type: 'C' as const, x1: 1 - r + r * k, y1: 0, x2: 1, y2: 0.5 - 0.5 * k, x: 1, y: 0.5 },
                  { type: 'C' as const, x1: 1, y1: 0.5 + 0.5 * k, x2: 1 - r + r * k, y2: 1, x: 1 - r, y: 1 },
                  { type: 'L' as const, x: r, y: 1 },
                  { type: 'C' as const, x1: r - r * k, y1: 1, x2: 0, y2: 0.5 + 0.5 * k, x: 0, y: 0.5 },
                  { type: 'C' as const, x1: 0, y1: 0.5 - 0.5 * k, x2: r - r * k, y2: 0, x: r, y: 0 },
                  { type: 'Z' as const },
                ],
              }];
            })();
        shapeEl = elementInputSchema.parse(
          makeElement({
            id: freshId('vp'),
            type: 'path',
            name,
            text: '',
            path: presetPath,
            geometry: geo,
            style: {
              ...defaultStyle,
              fill,
              fillOpacity: item.fillOpacity ?? 1,
              stroke,
              strokeOpacity: item.strokeOpacity ?? 1,
              strokeWidth,
              opacity: item.opacity ?? 1,
            },
          }),
        );
        elements.push(shapeEl);
        if (item.label) {
          const textColor = item.fill?.toUpperCase() === theme.colors.accent.toUpperCase() ? theme.colors.background : theme.colors.heading;
          elements.push(
            fitVectorNodeText(
              freshId('vst'),
              `${name} 标签`,
              { x: geo.x + 12, y: geo.y + 8, width: Math.max(24, geo.width - 24), height: Math.max(24, geo.height - 16), rotation: geo.rotation },
              item.label,
              item.detail,
              theme,
              textColor,
            ),
          );
        }
      }
      registerKey(item.key, shapeEl);
    } else if (item.kind === 'bezier') {
      if (!item.points?.length && !item.svgPath) {
        throw new DocumentError(422, 'INVALID_BEZIER_ITEM', '贝塞尔曲线必须提供 points 控制点或 svgPath 路径');
      }
      const strokeColor = item.stroke ?? theme.colors.accent;
      const hasFill = Boolean(item.fill && item.closed);
      const rawSubpaths = item.svgPath
        ? parseSvgPathD(item.svgPath)
        : [buildSmoothBezierCommands(item.points!, { tension: item.tension, closed: item.closed })];

      const worldSubpaths = rawSubpaths.flatMap((cmds, sIdx) =>
        buildWorldCurveSubpathsWithArrows(cmds, {
          closed: item.closed || cmds.some(c => c.type === 'Z'),
          fill: hasFill,
          startArrow: sIdx === 0 && item.startArrow,
          endArrow: sIdx === rawSubpaths.length - 1 && item.endArrow,
          arrowStyle: item.arrowStyle,
          strokeWidth: item.strokeWidth,
        }),
      );

      const hasFilledArrow = worldSubpaths.some(sp => sp.fill) && !hasFill;
      const bezierEl = normalizeVectorElementFromWorldPaths({
        id: freshId('vbz'),
        name: item.name || `贝塞尔曲线 ${idx + 1}`,
        subpaths: worldSubpaths,
        fillColor: hasFilledArrow ? strokeColor : item.fill ?? strokeColor,
        fillOpacity: hasFilledArrow ? (item.strokeOpacity ?? 1) : hasFill ? (item.fillOpacity ?? 0.18) : 0,
        strokeColor,
        strokeOpacity: item.strokeOpacity ?? 1,
        strokeWidth: item.strokeWidth,
        opacity: item.opacity ?? 1,
      });
      if (bezierEl) {
        elements.push(bezierEl);
        registerKey(item.key, bezierEl);
      }
    } else if (item.kind === 'boolean') {
      const boolEl = buildBooleanVectorElement({
        id: freshId('vbl'),
        name: item.name || `布尔几何 ${idx + 1}`,
        op: item.op,
        shapes: item.shapes,
        fill: item.fill ?? theme.colors.accent,
        fillOpacity: item.fillOpacity ?? 1,
        stroke: item.stroke ?? theme.colors.heading,
        strokeOpacity: item.strokeOpacity ?? 1,
        strokeWidth: item.strokeWidth ?? 0,
        opacity: item.opacity ?? 1,
      });
      elements.push(boolEl);
      registerKey(item.key, boolEl);
    } else if (item.kind === 'maskedImage') {
      const clipPath = buildMaskClipPath(item.mask);
      const imgGeo: Geometry = { x: item.x, y: item.y, width: item.width, height: item.height, rotation: 0 };
      const imgEl = elementInputSchema.parse(
        makeElement({
          id: freshId('vim'),
          type: 'image',
          name: item.name || `遮罩图片 ${idx + 1}`,
          text: '',
          ...(item.assetId ? { assetId: item.assetId } : { emptyImage: true }),
          image: {
            crop: item.crop ?? { ...fullCrop },
            fit: item.fit,
            clipPath,
          },
          geometry: imgGeo,
          style: {
            ...defaultStyle,
            opacity: item.opacity ?? 1,
          },
        }),
      );
      elements.push(imgEl);
      registerKey(item.key, imgEl);
      if (item.ringWidth > 0) {
        const ringPath = clipPath.map(p => ({ ...p, fill: false, stroke: true }));
        elements.push(
          elementInputSchema.parse(
            makeElement({
              id: freshId('vir'),
              type: 'path',
              name: `${imgEl.name} 边框`,
              text: '',
              path: ringPath,
              geometry: imgGeo,
              style: {
                ...defaultStyle,
                fill: item.ringStroke ?? theme.colors.accent,
                fillOpacity: 0,
                stroke: item.ringStroke ?? theme.colors.accent,
                strokeOpacity: 1,
                strokeWidth: item.ringWidth,
                opacity: item.opacity ?? 1,
              },
            }),
          ),
        );
      }
    }
  }

  // Helper to resolve a reference endpoint against either scene keys or existing slide objects
  const findTargetElement = (ref: string): ElementInput | undefined => {
    const inScene = keyedElements.get(ref);
    if (inScene) return inScene;
    return slide?.elements.find(e => e.id === ref && e.type !== 'line');
  };

  const resolveRefPair = (
    fromRef: VectorRefEndpoint,
    toRef: VectorRefEndpoint,
  ): { start: Point; end: Point; startAnchor?: Anchor; endAnchor?: Anchor; fromId?: string; toId?: string } => {
    const fromEl = 'ref' in fromRef ? findTargetElement(fromRef.ref) : undefined;
    const toEl = 'ref' in toRef ? findTargetElement(toRef.ref) : undefined;
    if ('ref' in fromRef && !fromEl) {
      throw new DocumentError(422, 'INVALID_VECTOR_REF', `找不到矢量连接引用的起点对象: ${fromRef.ref}`);
    }
    if ('ref' in toRef && !toEl) {
      throw new DocumentError(422, 'INVALID_VECTOR_REF', `找不到矢量连接引用的终点对象: ${toRef.ref}`);
    }

    let startAnchor = 'ref' in fromRef ? fromRef.anchor : undefined;
    let endAnchor = 'ref' in toRef ? toRef.anchor : undefined;

    if (fromEl && toEl && (!startAnchor || !endAnchor)) {
      const auto = chooseSmartAnchors(fromEl.geometry, toEl.geometry);
      startAnchor ??= auto.startAnchor;
      endAnchor ??= auto.endAnchor;
    } else if (fromEl && !startAnchor && !('ref' in toRef)) {
      const fakeTo: Geometry = { x: toRef.x - 2, y: toRef.y - 2, width: 4, height: 4, rotation: 0 };
      startAnchor = chooseSmartAnchors(fromEl.geometry, fakeTo).startAnchor;
    } else if (toEl && !endAnchor && !('ref' in fromRef)) {
      const fakeFrom: Geometry = { x: fromRef.x - 2, y: fromRef.y - 2, width: 4, height: 4, rotation: 0 };
      endAnchor = chooseSmartAnchors(fakeFrom, toEl.geometry).endAnchor;
    }

    const start = fromEl ? anchorPoint(fromEl, startAnchor ?? 'right') : (fromRef as Point);
    const end = toEl ? anchorPoint(toEl, endAnchor ?? 'left') : (toRef as Point);
    return { start, end, startAnchor, endAnchor, fromId: fromEl?.id, toId: toEl?.id };
  };

  const allObstacleCandidates = (): { id: string; bounds: Bounds }[] => {
    const existing = (slide?.elements ?? [])
      .filter(e => !e.hidden && e.type !== 'line' && !(e.type === 'rect' && e.geometry.width >= 1000 && e.geometry.height >= 500))
      .map(e => ({ id: e.id, bounds: geometryBounds(resolveGeometry(slide!, e)) }));
    const created = elements
      .filter(e => e.type !== 'line' && !e.name.endsWith('标签'))
      .map(e => ({ id: e.id, bounds: geometryBounds(e.geometry) }));
    return [...existing, ...created];
  };

  // 3. Obstacle-avoiding connections
  for (const [cIdx, conn] of (spec.connections ?? []).entries()) {
    const resolved = resolveRefPair(conn.from, conn.to);
    const obstacles = allObstacleCandidates()
      .filter(o => o.id !== resolved.fromId && o.id !== resolved.toId)
      .map(o => o.bounds);

    const routed = routeAvoidingPathCommands({
      start: resolved.start,
      end: resolved.end,
      startAnchor: resolved.startAnchor,
      endAnchor: resolved.endAnchor,
      obstacles,
      routing: conn.routing,
    });

    const strokeColor = conn.stroke ?? theme.colors.accent;
    const subpaths = buildWorldCurveSubpathsWithArrows(routed.commands, {
      startArrow: conn.startArrow,
      endArrow: conn.endArrow,
      arrowStyle: conn.arrowStyle,
      strokeWidth: conn.strokeWidth,
    });

    const connEl = normalizeVectorElementFromWorldPaths({
      id: freshId('vcn'),
      name: `避让连接线 ${cIdx + 1}`,
      subpaths,
      fillColor: strokeColor,
      fillOpacity: conn.strokeOpacity ?? 1,
      strokeColor,
      strokeOpacity: conn.strokeOpacity ?? 1,
      strokeWidth: conn.strokeWidth,
      opacity: 1,
    });
    if (connEl) elements.push(connEl);

    if (conn.label?.trim()) {
      const labelText = conn.label.trim();
      const lw = Math.min(280, Math.max(72, Math.ceil(measureFontText(labelText, {
        fontFamily: theme.fonts.body,
        fontSizePt: 18,
        bold: true,
        italic: false,
        underline: false,
        color: theme.colors.heading,
      }) + 28)));
      const probeConnLabel = makeElement({
        id: 'probe_conn_lbl',
        type: 'text',
        name: '连接标注',
        text: labelText,
        geometry: { x: 0, y: 0, width: lw, height: 36, rotation: 0 },
        style: { ...defaultStyle, fontFamily: theme.fonts.body, fontSizePt: 18, bold: true, lineHeight: 1.2 },
      });
      const lh = Math.max(34, Math.ceil(layoutText(probeConnLabel, measureFontText).height) + 6);
      const lx = Math.max(36, Math.min(1244 - lw, routed.midpoint.x - lw / 2));
      const ly = Math.max(36, Math.min(626 - lh, routed.midpoint.y - lh - 6));
      const labelEl = makeElement({
        id: freshId('vcl'),
        type: 'text',
        name: `连接标注 ${cIdx + 1}`,
        text: labelText,
        geometry: { x: lx, y: ly, width: lw, height: lh, rotation: 0 },
        style: {
          ...defaultStyle,
          fill: theme.colors.background,
          fillOpacity: 0.92,
          stroke: theme.colors.background,
          strokeWidth: 0,
          color: theme.colors.heading,
          fontFamily: theme.fonts.body,
          fontSizePt: 18,
          bold: true,
          align: 'center',
          valign: 'middle',
          opacity: 1,
        },
      });
      elements.push(elementInputSchema.parse(labelEl));
    }
  }

  // 4. Scientific & editorial Bezier callout annotations
  for (const [kIdx, callout] of (spec.callouts ?? []).entries()) {
    const targetEl = 'ref' in callout.target ? findTargetElement(callout.target.ref) : undefined;
    if ('ref' in callout.target && !targetEl) {
      throw new DocumentError(422, 'INVALID_VECTOR_REF', `找不到标注引用的目标对象: ${callout.target.ref}`);
    }
    const defaultAnchor: Anchor = callout.side === 'left' ? 'left' : callout.side === 'top' ? 'top' : callout.side === 'bottom' ? 'bottom' : 'right';
    const targetPt: Point = targetEl
      ? anchorPoint(targetEl, ('ref' in callout.target ? callout.target.anchor : undefined) ?? defaultAnchor)
      : (callout.target as Point);

    const accentColor = callout.color ?? theme.colors.accent;
    const textW = callout.box?.width ?? 236;
    const paragraphs: TextParagraph[] = callout.detail
      ? [
          { spaceAfterPt: 3, lineHeight: 1.22, runs: [{ text: callout.label, style: { bold: true, fontSizePt: 18, color: theme.colors.heading } }] },
          { lineHeight: 1.26, runs: [{ text: callout.detail, style: { fontSizePt: 18, color: theme.colors.text } }] },
        ]
      : [{ lineHeight: 1.22, runs: [{ text: callout.label, style: { bold: true, fontSizePt: 18, color: theme.colors.heading } }] }];
    const fullText = paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');

    // Measure exact height needed at 18pt so callout never overflows
    const probeTextEl = makeElement({
      id: 'probe',
      type: 'text',
      name: '标注说明',
      text: fullText,
      paragraphs,
      geometry: { x: 0, y: 0, width: textW, height: 60, rotation: 0 },
      style: { ...defaultStyle, fontFamily: theme.fonts.body, fontSizePt: 18, lineHeight: 1.24 },
    });
    const textH = Math.max(34, Math.ceil(layoutText(probeTextEl, measureFontText).height) + 6);

    const preferredSide = callout.side ?? (targetPt.x > box.x + box.width * 0.58 ? 'left' : 'right');
    let labelX = callout.box?.x ?? (preferredSide === 'left' ? targetPt.x - textW - 64 : targetPt.x + 64);
    let labelY = callout.box?.y ?? (preferredSide === 'top' ? targetPt.y - textH - 52 : preferredSide === 'bottom' ? targetPt.y + 52 : targetPt.y - textH / 2 - 18);

    labelX = Math.max(40, Math.min(1240 - textW, labelX));
    labelY = Math.max(44, Math.min(624 - textH, labelY));

    const isRightOfTarget = labelX + textW / 2 >= targetPt.x;
    const attachX = isRightOfTarget ? labelX - 8 : labelX + textW + 8;
    const attachY = labelY + Math.min(20, textH / 2);

    const leaderCmds: PathCommand[] = callout.curve === 'elbow'
      ? [
          { type: 'M', x: targetPt.x, y: targetPt.y },
          { type: 'L', x: (targetPt.x + attachX) / 2, y: attachY },
          { type: 'L', x: attachX, y: attachY },
        ]
      : [
          { type: 'M', x: targetPt.x, y: targetPt.y },
          {
            type: 'C',
            x1: targetPt.x + (attachX - targetPt.x) * 0.45,
            y1: targetPt.y,
            x2: targetPt.x + (attachX - targetPt.x) * 0.55,
            y2: attachY,
            x: attachX,
            y: attachY,
          },
        ];

    const leaderEl = normalizeVectorElementFromWorldPaths({
      id: freshId('vld'),
      name: `标注引线 ${kIdx + 1}`,
      subpaths: [{ commands: leaderCmds, fill: false, stroke: true }],
      fillColor: accentColor,
      fillOpacity: 0,
      strokeColor: accentColor,
      strokeOpacity: 0.9,
      strokeWidth: 1.8,
      opacity: 1,
    });
    if (leaderEl) elements.push(leaderEl);

    if (callout.dot) {
      const dotR = 5;
      elements.push(
        elementInputSchema.parse(
          makeElement({
            id: freshId('vdt'),
            type: 'ellipse',
            name: `标注焦点 ${kIdx + 1}`,
            text: '',
            geometry: { x: targetPt.x - dotR, y: targetPt.y - dotR, width: dotR * 2, height: dotR * 2, rotation: 0 },
            style: {
              ...defaultStyle,
              fill: accentColor,
              fillOpacity: 1,
              stroke: theme.colors.background,
              strokeWidth: 2,
              opacity: 1,
            },
          }),
        ),
      );
    }

    const align = isRightOfTarget ? 'left' : 'right';
    const alignedParagraphs = paragraphs.map(p => ({ ...p, align: align as 'left' | 'right' }));
    const labelEl = makeElement({
      id: freshId('vtx'),
      type: 'text',
      name: `图注标注 ${kIdx + 1}`,
      text: fullText,
      paragraphs: alignedParagraphs,
      geometry: { x: labelX, y: labelY, width: textW, height: textH, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: theme.colors.background,
        fillOpacity: 0,
        stroke: theme.colors.background,
        strokeWidth: 0,
        color: theme.colors.heading,
        fontFamily: theme.fonts.body,
        fontSizePt: 18,
        bold: !callout.detail,
        align,
        valign: 'top',
        lineHeight: 1.24,
        opacity: 1,
        theme: { color: 'heading', fontFamily: 'body' },
      },
    });
    labelEl.style = themedStyle(labelEl, theme);
    elements.push(elementInputSchema.parse(labelEl));
  }

  if (spec.groupName && elements.length >= 2) {
    groups.length = 0;
    groups.push({
      id: freshId('grp'),
      name: spec.groupName.slice(0, 100),
      objectIds: elements.map(e => e.id),
    });
  }

  return { elements, groups, keyedObjectIds, warnings: [...warningsSet] };
}
