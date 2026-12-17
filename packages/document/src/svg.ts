import {
  defaultStyle,
  DocumentError,
  elementInputSchema,
  hasRichFormatting,
  makeElement,
  maxElementsPerSlide,
  measureFontText,
  normalizeParagraphs,
  type ElementInput,
  type Geometry,
  type GroupInput,
  type PathCommand,
  type RunStyle,
  type TextParagraph,
  type VectorPath,
} from './index.ts';

export const maxSvgInputChars = 128_000;
const maxXmlDepth = 32;
const maxXmlNodes = 500;
const maxDecomposedElements = 180;

export type SvgImportOptions = {
  targetBox?: { x: number; y: number; width: number; height: number };
  freshId?: (prefix?: string) => string;
  groupName?: string;
  defaultStroke?: string;
  defaultFill?: string;
};

export type SvgImportResult = {
  elements: ElementInput[];
  groups: GroupInput[];
  bounds: { x: number; y: number; width: number; height: number };
  viewBox: { x: number; y: number; width: number; height: number };
  warnings: string[];
};

type Matrix2D = [number, number, number, number, number, number]; // [a, b, c, d, e, f]

type XmlNode = {
  tag: string;
  rawTag: string;
  attrs: Record<string, string>;
  children: (XmlNode | string)[];
};

type GradientStop = {
  offset: number;
  color: string;
  opacity: number;
};

type GradientDef = {
  id: string;
  kind: 'linear';
  rawX1?: string;
  rawY1?: string;
  rawX2?: string;
  rawY2?: string;
  units: 'objectBoundingBox' | 'userSpaceOnUse';
  stops: GradientStop[];
  href?: string;
};

type MarkerDef = {
  id: string;
  isArrow: boolean;
};

type InheritedSvgStyle = {
  fill?: string;
  fillOpacity: number;
  stroke?: string;
  strokeOpacity: number;
  strokeWidth: number;
  opacity: number;
  color: string;
  fontSize: number;
  fontFamily: string;
  fontWeight: string;
  fontStyle: string;
  textAnchor: 'start' | 'middle' | 'end';
  display?: string;
  visibility?: string;
};

const namedColors: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  maroon: '#800000',
  crimson: '#DC143C',
  coral: '#FF7F50',
  tomato: '#FF6347',
  salmon: '#FA8072',
  orange: '#FFA500',
  orangered: '#FF4500',
  amber: '#FFBF00',
  gold: '#FFD700',
  yellow: '#FFFF00',
  khaki: '#F0E68C',
  olive: '#808000',
  lime: '#00FF00',
  limegreen: '#32CD32',
  green: '#008000',
  emerald: '#50C878',
  forestgreen: '#228B22',
  seagreen: '#2E8B57',
  teal: '#008080',
  turquoise: '#40E0D0',
  cyan: '#00FFFF',
  aqua: '#00FFFF',
  sky: '#87CEEB',
  skyblue: '#87CEEB',
  steelblue: '#4682B4',
  dodgerblue: '#1E90FF',
  royalblue: '#4169E1',
  blue: '#0000FF',
  navy: '#000080',
  midnightblue: '#191970',
  indigo: '#4B0082',
  violet: '#EE82EE',
  orchid: '#DA70D6',
  plum: '#DDA0DD',
  purple: '#800080',
  magenta: '#FF00FF',
  fuchsia: '#FF00FF',
  pink: '#FFC0CB',
  hotpink: '#FF69B4',
  brown: '#A52A2A',
  sienna: '#A0522D',
  tan: '#D2B48C',
  beige: '#F5F5DC',
  ivory: '#FFFFF0',
  gray: '#808080',
  grey: '#808080',
  darkgray: '#A9A9A9',
  darkgrey: '#A9A9A9',
  dimgray: '#696969',
  dimgrey: '#696969',
  lightgray: '#D3D3D3',
  lightgrey: '#D3D3D3',
  silver: '#C0C0C0',
  slategray: '#708090',
  slategrey: '#708090',
  darkslategray: '#2F4F4F',
  darkslategrey: '#2F4F4F',
};

const unsafeTags = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'canvas',
  'applet',
  'a',
  'image',
  'feimage',
]);

const unsupportedTags = new Set([
  'filter',
  'pattern',
  'mask',
  'textpath',
  'switch',
  'animate',
  'animatetransform',
  'animatemotion',
  'animatecolor',
  'set',
  'mpath',
  'view',
  'cursor',
  'font',
]);

const metadataTags = new Set([
  'title',
  'desc',
  'metadata',
]);

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity === 'nbsp') return ' ';
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

function assertSafeValue(attrName: string, value: string) {
  if (/^on[a-z]/i.test(attrName)) {
    throw new DocumentError(422, 'SVG_UNSAFE', `SVG 包含出于安全限制被拒绝的事件属性 ${attrName}`);
  }
  const trimmed = value.trim();
  if (/(?:javascript|vbscript|data|file)\s*:/i.test(trimmed)) {
    throw new DocumentError(422, 'SVG_UNSAFE', `SVG 属性 ${attrName} 包含被禁止的脚本或内联数据协议`);
  }
  if (attrName !== 'xmlns' && !attrName.startsWith('xmlns:') && /(?:https?:)?\/\//i.test(trimmed)) {
    throw new DocumentError(422, 'SVG_UNSAFE', `SVG 属性 ${attrName} 包含被禁止的外部网络链接`);
  }
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let lastIndex = 0;
  for (const match of attrText.matchAll(attrRegex)) {
    const gap = attrText.slice(lastIndex, match.index).trim();
    if (gap) throw new DocumentError(422, 'SVG_INVALID', `SVG 属性语法格式无效: ${gap.slice(0, 32)}`);
    lastIndex = (match.index ?? 0) + match[0].length;
    const rawName = match[1];
    const value = decodeEntities(match[2] ?? match[3] ?? '');
    assertSafeValue(rawName, value);
    const localName = rawName.includes(':') && !rawName.startsWith('xmlns:')
      ? rawName.split(':').at(-1)!
      : rawName;
    attrs[localName] = value;
  }
  const trailing = attrText.slice(lastIndex).trim();
  if (trailing) throw new DocumentError(422, 'SVG_INVALID', `SVG 属性未加引号或语法不正确: ${trailing.slice(0, 32)}`);
  return attrs;
}

function parseRestrictedSvgXml(source: string): XmlNode {
  if (typeof source !== 'string' || !source.trim()) {
    throw new DocumentError(422, 'SVG_INVALID', '请输入有效的 SVG 内容');
  }
  if (source.length > maxSvgInputChars) {
    throw new DocumentError(422, 'SVG_TOO_LARGE', `SVG 内容过大（最多 ${Math.round(maxSvgInputChars / 1000)} KB），请精简路径或拆分后导入`);
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) {
    throw new DocumentError(422, 'SVG_UNSAFE', 'SVG 包含被禁止的 DOCTYPE 或外部实体声明');
  }
  if (/<!\[CDATA\[/i.test(source)) {
    throw new DocumentError(422, 'SVG_UNSAFE', 'SVG 包含被禁止的 CDATA 区块');
  }

  const cleaned = source
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml\b[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  if (/<\?/.test(cleaned)) {
    throw new DocumentError(422, 'SVG_UNSAFE', 'SVG 包含不支持的 XML 处理指令');
  }

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let nodeCount = 0;
  let cursor = 0;

  while (cursor < cleaned.length) {
    const lt = cleaned.indexOf('<', cursor);
    if (lt < 0) {
      const tail = cleaned.slice(cursor).trim();
      if (tail && stack.length) stack.at(-1)!.children.push(decodeEntities(cleaned.slice(cursor)));
      else if (tail) throw new DocumentError(422, 'SVG_INVALID', 'SVG 根节点外存在多余文本');
      break;
    }
    if (lt > cursor && stack.length) {
      const textChunk = cleaned.slice(cursor, lt);
      if (textChunk) stack.at(-1)!.children.push(decodeEntities(textChunk));
    } else if (lt > cursor && cleaned.slice(cursor, lt).trim()) {
      throw new DocumentError(422, 'SVG_INVALID', 'SVG 根节点前存在无效字符');
    }

    // Find matching '>' respecting quotes
    let gt = -1;
    let quote: '"' | "'" | null = null;
    for (let i = lt + 1; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = i;
        break;
      }
    }
    if (gt < 0) throw new DocumentError(422, 'SVG_INVALID', 'SVG XML 标签缺少闭合尖括号');

    const inner = cleaned.slice(lt + 1, gt).trim();
    cursor = gt + 1;
    if (!inner) throw new DocumentError(422, 'SVG_INVALID', 'SVG 包含空标签');

    if (inner.startsWith('/')) {
      const closeRaw = inner.slice(1).trim();
      const closeTag = (closeRaw.includes(':') ? closeRaw.split(':').at(-1)! : closeRaw).toLowerCase();
      const current = stack.pop();
      if (!current || current.tag !== closeTag) {
        throw new DocumentError(422, 'SVG_INVALID', `SVG 标签闭合不匹配: </${closeRaw}>`);
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const nameMatch = /^([a-zA-Z_][\w:.-]*)/.exec(body);
    if (!nameMatch) throw new DocumentError(422, 'SVG_INVALID', `SVG 标签名无效: <${body.slice(0, 24)}>`);
    const rawTag = nameMatch[1];
    const tag = (rawTag.includes(':') ? rawTag.split(':').at(-1)! : rawTag).toLowerCase();

    if (unsafeTags.has(tag)) {
      if (tag === 'image' || tag === 'feimage') {
        throw new DocumentError(422, 'SVG_UNSAFE', 'SVG 内不支持嵌入外部或位图 <image>，请使用已上传的真实图片 assetId');
      }
      throw new DocumentError(422, 'SVG_UNSAFE', `SVG 包含出于安全限制被拒绝的标签 <${rawTag}>`);
    }
    if (tag === 'radialgradient') {
      throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG 暂不支持 <radialGradient> 径向渐变，请改用 <linearGradient> 线性渐变或纯色填充');
    }
    if (unsupportedTags.has(tag) || tag.startsWith('fe')) {
      throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG 包含暂不支持的复杂效果标签 <${rawTag}>，请移除滤镜、图案、蒙版或动画后再导入`);
    }

    nodeCount++;
    if (nodeCount > maxXmlNodes) {
      throw new DocumentError(422, 'SVG_TOO_COMPLEX', `SVG 节点数量超过上限（最多 ${maxXmlNodes} 个节点），请精简或拆分后导入`);
    }
    if (stack.length >= maxXmlDepth) {
      throw new DocumentError(422, 'SVG_TOO_COMPLEX', 'SVG 嵌套层级过深，请扁平化后导入');
    }

    const attrs = parseAttributes(body.slice(rawTag.length));
    const node: XmlNode = { tag, rawTag, attrs, children: [] };
    if (!root) {
      if (tag !== 'svg') throw new DocumentError(422, 'SVG_INVALID', 'SVG 根节点必须为 <svg>');
      root = node;
    } else if (!stack.length) {
      throw new DocumentError(422, 'SVG_INVALID', 'SVG 只能包含单个根 <svg> 节点');
    } else {
      stack.at(-1)!.children.push(node);
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new DocumentError(422, 'SVG_INVALID', `SVG 标签 <${stack.at(-1)!.rawTag}> 未闭合`);
  }
  if (!root) {
    throw new DocumentError(422, 'SVG_INVALID', '未找到 <svg> 根节点');
  }
  return root;
}

function mulMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m: Matrix2D, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function parseSvgTransform(raw: string | undefined): Matrix2D {
  let current: Matrix2D = [1, 0, 0, 1, 0, 0];
  if (!raw?.trim()) return current;
  const fnRegex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let matched = false;
  for (const match of raw.matchAll(fnRegex)) {
    matched = true;
    const kind = match[1].toLowerCase();
    const nums = (match[2].match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
    if (nums.some(n => !Number.isFinite(n))) {
      throw new DocumentError(422, 'SVG_INVALID', `SVG transform 数值无效: ${match[0]}`);
    }
    let next: Matrix2D = [1, 0, 0, 1, 0, 0];
    if (kind === 'translate') {
      next = [1, 0, 0, 1, nums[0] ?? 0, nums[1] ?? 0];
    } else if (kind === 'scale') {
      const sx = nums[0] ?? 1;
      const sy = nums[1] ?? sx;
      next = [sx, 0, 0, sy, 0, 0];
    } else if (kind === 'rotate') {
      const rad = ((nums[0] ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot: Matrix2D = [cos, sin, -sin, cos, 0, 0];
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        next = mulMatrix(mulMatrix([1, 0, 0, 1, cx, cy], rot), [1, 0, 0, 1, -cx, -cy]);
      } else {
        next = rot;
      }
    } else if (kind === 'skewx') {
      next = [1, 0, Math.tan(((nums[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
    } else if (kind === 'skewy') {
      next = [1, Math.tan(((nums[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    } else if (kind === 'matrix' && nums.length === 6) {
      next = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else {
      throw new DocumentError(422, 'SVG_INVALID', `SVG transform 参数数量不正确: ${match[0]}`);
    }
    current = mulMatrix(current, next);
  }
  if (!matched && raw.trim() !== 'none') {
    throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG 包含不支持的 transform 语法: ${raw.slice(0, 40)}`);
  }
  return current;
}

function parseLength(raw: string | undefined, reference = 100, fallback = 0): number {
  if (raw === undefined || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|%|em|rem|cm|mm|in)?$/i.exec(trimmed);
  if (!match) return fallback;
  const val = Number(match[1]);
  if (!Number.isFinite(val)) return fallback;
  const unit = (match[2] ?? 'px').toLowerCase();
  if (unit === '%') return (val / 100) * reference;
  if (unit === 'pt') return (val * 96) / 72;
  if (unit === 'in') return val * 96;
  if (unit === 'cm') return (val * 96) / 2.54;
  if (unit === 'mm') return (val * 96) / 25.4;
  if (unit === 'em' || unit === 'rem') return val * 16;
  return val;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
}

export function parseSvgPaint(
  raw: string | undefined,
  currentColor = '#17213B',
): { kind: 'none' } | { kind: 'url'; id: string } | { kind: 'solid'; color: string; opacity: number } | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^none$/i.test(trimmed) || /^transparent$/i.test(trimmed)) {
    if (/^transparent$/i.test(trimmed)) return { kind: 'solid', color: '#000000', opacity: 0 };
    return { kind: 'none' };
  }
  if (/^currentcolor$/i.test(trimmed)) {
    return { kind: 'solid', color: currentColor, opacity: 1 };
  }
  const urlMatch = /^url\(\s*['"]?#([a-zA-Z0-9_.:-]+)['"]?\s*\)$/i.exec(trimmed);
  if (urlMatch) {
    return { kind: 'url', id: urlMatch[1] };
  }
  if (/^url\(/i.test(trimmed)) {
    throw new DocumentError(422, 'SVG_UNSAFE', `SVG 引用了非本地资源路径: ${trimmed.slice(0, 48)}`);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return { kind: 'solid', color: trimmed.toUpperCase(), opacity: 1 };
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return { kind: 'solid', color: `#${r}${r}${g}${g}${b}${b}`.toUpperCase(), opacity: 1 };
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    const hex = trimmed.slice(0, 7).toUpperCase();
    const alpha = Number.parseInt(trimmed.slice(7, 9), 16) / 255;
    return { kind: 'solid', color: hex, opacity: clamp01(alpha) };
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\)$/i.exec(trimmed);
  if (rgbMatch) {
    const parts = rgbMatch[1].trim().split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const parseChannel = (p: string) => (p.endsWith('%') ? (Number.parseFloat(p) / 100) * 255 : Number.parseFloat(p));
      const r = parseChannel(parts[0]);
      const g = parseChannel(parts[1]);
      const b = parseChannel(parts[2]);
      const a = parts[3] !== undefined ? (parts[3].endsWith('%') ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3])) : 1;
      if ([r, g, b, a].every(Number.isFinite)) {
        return { kind: 'solid', color: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`, opacity: clamp01(a) };
      }
    }
  }
  const named = namedColors[trimmed.toLowerCase()];
  if (named) return { kind: 'solid', color: named, opacity: 1 };
  throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG 包含暂不支持的颜色格式: ${trimmed.slice(0, 32)}`);
}

function interpolateHexColor(c1: string, c2: string, t: number): string {
  const f = clamp01(t);
  const r1 = Number.parseInt(c1.slice(1, 3), 16);
  const g1 = Number.parseInt(c1.slice(3, 5), 16);
  const b1 = Number.parseInt(c1.slice(5, 7), 16);
  const r2 = Number.parseInt(c2.slice(1, 3), 16);
  const g2 = Number.parseInt(c2.slice(3, 5), 16);
  const b2 = Number.parseInt(c2.slice(5, 7), 16);
  return `#${toHexByte(r1 + (r2 - r1) * f)}${toHexByte(g1 + (g2 - g1) * f)}${toHexByte(b1 + (b2 - b1) * f)}`;
}

function sampleGradient(stops: GradientStop[], t: number): { color: string; opacity: number } {
  if (!stops.length) return { color: '#3B63E6', opacity: 1 };
  if (stops.length === 1 || t <= stops[0].offset) return { color: stops[0].color, opacity: stops[0].opacity };
  const last = stops.at(-1)!;
  if (t >= last.offset) return { color: last.color, opacity: last.opacity };
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const localT = span > 1e-6 ? (t - a.offset) / span : 0;
      return {
        color: interpolateHexColor(a.color, b.color, localT),
        opacity: clamp01(a.opacity + (b.opacity - a.opacity) * localT),
      };
    }
  }
  return { color: last.color, opacity: last.opacity };
}

function arcToCubicSegments(
  x1: number,
  y1: number,
  rxInput: number,
  ryInput: number,
  xAxisRotationDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  x2: number,
  y2: number,
): PathCommand[] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-7) return [];
  let rx = Math.abs(rxInput);
  let ry = Math.abs(ryInput);
  if (rx < 1e-7 || ry < 1e-7) {
    return [{ type: 'L', x: x2, y: y2 }];
  }
  const phi = (xAxisRotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const root = Math.sqrt(lambda);
    rx *= root;
    ry *= root;
  }

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const num = Math.max(0, rxSq * rySq - rxSq * y1pSq - rySq * x1pSq);
  const den = rxSq * y1pSq + rySq * x1pSq;
  const sign = largeArcFlag === sweepFlag ? -1 : 1;
  const coef = den > 1e-12 ? sign * Math.sqrt(num / den) : 0;

  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const vectorAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cosVal = len > 1e-12 ? Math.max(-1, Math.min(1, dot / len)) : 1;
    const ang = Math.acos(cosVal);
    return ux * vy - uy * vx < 0 ? -ang : ang;
  };

  const theta1 = vectorAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let deltaTheta = vectorAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweepFlag && deltaTheta > 0) deltaTheta -= Math.PI * 2;
  else if (sweepFlag && deltaTheta < 0) deltaTheta += Math.PI * 2;

  const segments = Math.max(1, Math.ceil(Math.abs(deltaTheta) / (Math.PI / 2)));
  const step = deltaTheta / segments;
  const k = (4 / 3) * Math.tan(step / 4);

  const mapEllipse = (theta: number) => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return {
      x: cx + cosPhi * rx * c - sinPhi * ry * s,
      y: cy + sinPhi * rx * c + cosPhi * ry * s,
      dx: -cosPhi * rx * s - sinPhi * ry * c,
      dy: -sinPhi * rx * s + cosPhi * ry * c,
    };
  };

  const out: PathCommand[] = [];
  for (let i = 0; i < segments; i++) {
    const p1 = mapEllipse(theta1 + i * step);
    const p2 = mapEllipse(theta1 + (i + 1) * step);
    out.push({
      type: 'C',
      x1: p1.x + k * p1.dx,
      y1: p1.y + k * p1.dy,
      x2: p2.x - k * p2.dx,
      y2: p2.y - k * p2.dy,
      x: i === segments - 1 ? x2 : p2.x,
      y: i === segments - 1 ? y2 : p2.y,
    });
  }
  return out;
}

/** Parse any SVG 1.1 / SVG 2 path `d` string into absolute M/L/Q/C/Z commands. */
export function parseSvgPathD(d: string): PathCommand[][] {
  const src = d.trim();
  if (!src) return [];

  let idx = 0;
  const len = src.length;
  const skipDelims = () => {
    while (idx < len && (src[idx] === ',' || /\s/.test(src[idx]))) idx++;
  };
  const readNumber = (): number | null => {
    skipDelims();
    if (idx >= len) return null;
    const sub = src.slice(idx);
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(sub);
    if (!m) return null;
    idx += m[0].length;
    const val = Number(m[0]);
    if (!Number.isFinite(val)) throw new DocumentError(422, 'SVG_INVALID', 'SVG 路径包含无效数值');
    return val;
  };
  const readFlag = (): number | null => {
    skipDelims();
    if (idx >= len) return null;
    const ch = src[idx];
    if (ch === '0' || ch === '1') {
      idx++;
      return ch === '1' ? 1 : 0;
    }
    return null;
  };

  const subpaths: PathCommand[][] = [];
  let currentPath: PathCommand[] = [];
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let startX = 0;
  let startY = 0;
  let prevCmd = '';
  let lastCtrlX = 0;
  let lastCtrlY = 0;

  const ensureStarted = () => {
    if (!currentPath.length) {
      currentPath = [{ type: 'M', x: cx, y: cy }];
      subpaths.push(currentPath);
    }
  };

  while (idx < len) {
    skipDelims();
    if (idx >= len) break;
    const ch = src[idx];
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) {
      cmd = ch;
      idx++;
    } else if (!cmd) {
      throw new DocumentError(422, 'SVG_INVALID', `SVG 路径缺少起始命令: ${src.slice(idx, idx + 20)}`);
    }

    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      if (currentPath.length) {
        currentPath.push({ type: 'Z' });
        cx = startX;
        cy = startY;
        currentPath = [];
      }
      prevCmd = 'Z';
      cmd = '';
      continue;
    }

    if (upper === 'M') {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) throw new DocumentError(422, 'SVG_INVALID', 'SVG M 命令缺少坐标');
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      startX = cx;
      startY = cy;
      currentPath = [{ type: 'M', x: cx, y: cy }];
      subpaths.push(currentPath);
      prevCmd = 'M';
      cmd = rel ? 'l' : 'L';
    } else if (upper === 'L') {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) throw new DocumentError(422, 'SVG_INVALID', 'SVG L 命令缺少坐标');
      ensureStarted();
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      currentPath.push({ type: 'L', x: cx, y: cy });
      prevCmd = 'L';
    } else if (upper === 'H') {
      const x = readNumber();
      if (x === null) throw new DocumentError(422, 'SVG_INVALID', 'SVG H 命令缺少坐标');
      ensureStarted();
      cx = rel ? cx + x : x;
      currentPath.push({ type: 'L', x: cx, y: cy });
      prevCmd = 'H';
    } else if (upper === 'V') {
      const y = readNumber();
      if (y === null) throw new DocumentError(422, 'SVG_INVALID', 'SVG V 命令缺少坐标');
      ensureStarted();
      cy = rel ? cy + y : y;
      currentPath.push({ type: 'L', x: cx, y: cy });
      prevCmd = 'V';
    } else if (upper === 'C') {
      const x1 = readNumber(), y1 = readNumber(), x2 = readNumber(), y2 = readNumber(), x = readNumber(), y = readNumber();
      if ([x1, y1, x2, y2, x, y].some(v => v === null)) throw new DocumentError(422, 'SVG_INVALID', 'SVG C 贝塞尔命令参数不足');
      ensureStarted();
      const ax1 = rel ? cx + x1! : x1!;
      const ay1 = rel ? cy + y1! : y1!;
      const ax2 = rel ? cx + x2! : x2!;
      const ay2 = rel ? cy + y2! : y2!;
      cx = rel ? cx + x! : x!;
      cy = rel ? cy + y! : y!;
      currentPath.push({ type: 'C', x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: cx, y: cy });
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      prevCmd = 'C';
    } else if (upper === 'S') {
      const x2 = readNumber(), y2 = readNumber(), x = readNumber(), y = readNumber();
      if ([x2, y2, x, y].some(v => v === null)) throw new DocumentError(422, 'SVG_INVALID', 'SVG S 平滑贝塞尔命令参数不足');
      ensureStarted();
      const ax1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cy - lastCtrlY : cy;
      const ax2 = rel ? cx + x2! : x2!;
      const ay2 = rel ? cy + y2! : y2!;
      cx = rel ? cx + x! : x!;
      cy = rel ? cy + y! : y!;
      currentPath.push({ type: 'C', x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: cx, y: cy });
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      prevCmd = 'S';
    } else if (upper === 'Q') {
      const x1 = readNumber(), y1 = readNumber(), x = readNumber(), y = readNumber();
      if ([x1, y1, x, y].some(v => v === null)) throw new DocumentError(422, 'SVG_INVALID', 'SVG Q 二次贝塞尔命令参数不足');
      ensureStarted();
      const ax1 = rel ? cx + x1! : x1!;
      const ay1 = rel ? cy + y1! : y1!;
      cx = rel ? cx + x! : x!;
      cy = rel ? cy + y! : y!;
      currentPath.push({ type: 'Q', x1: ax1, y1: ay1, x: cx, y: cy });
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      prevCmd = 'Q';
    } else if (upper === 'T') {
      const x = readNumber(), y = readNumber();
      if (x === null || y === null) throw new DocumentError(422, 'SVG_INVALID', 'SVG T 平滑二次贝塞尔命令参数不足');
      ensureStarted();
      const ax1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cy - lastCtrlY : cy;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      currentPath.push({ type: 'Q', x1: ax1, y1: ay1, x: cx, y: cy });
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      prevCmd = 'T';
    } else if (upper === 'A') {
      const rx = readNumber(), ry = readNumber(), rot = readNumber();
      const largeArc = readFlag(), sweep = readFlag();
      const x = readNumber(), y = readNumber();
      if ([rx, ry, rot, largeArc, sweep, x, y].some(v => v === null)) {
        throw new DocumentError(422, 'SVG_INVALID', 'SVG A 圆弧命令参数不足');
      }
      ensureStarted();
      const nx = rel ? cx + x! : x!;
      const ny = rel ? cy + y! : y!;
      const cubics = arcToCubicSegments(cx, cy, rx!, ry!, rot!, largeArc!, sweep!, nx, ny);
      currentPath.push(...cubics);
      cx = nx;
      cy = ny;
      prevCmd = 'A';
    }
  }

  return subpaths.filter(sp => sp.length >= 2);
}

export function transformPathCommands(commands: PathCommand[], m: Matrix2D): PathCommand[] {
  return commands.map(c => {
    if (c.type === 'Z') return { type: 'Z' };
    if (c.type === 'M' || c.type === 'L') {
      const p = applyPoint(m, c.x, c.y);
      return { type: c.type, x: p.x, y: p.y };
    }
    if (c.type === 'Q') {
      const p1 = applyPoint(m, c.x1, c.y1);
      const p = applyPoint(m, c.x, c.y);
      return { type: 'Q', x1: p1.x, y1: p1.y, x: p.x, y: p.y };
    }
    const p1 = applyPoint(m, c.x1, c.y1);
    const p2 = applyPoint(m, c.x2, c.y2);
    const p = applyPoint(m, c.x, c.y);
    return { type: 'C', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x: p.x, y: p.y };
  });
}

function evalQuad(p0: number, p1: number, p2: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
}

function evalCubic(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

export function pathCommandsBounds(subpaths: PathCommand[][]): { x: number; y: number; width: number; height: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const cmds of subpaths) {
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    for (const c of cmds) {
      if (c.type === 'M') {
        cx = sx = c.x;
        cy = sy = c.y;
        include(cx, cy);
      } else if (c.type === 'L') {
        include(c.x, c.y);
        cx = c.x;
        cy = c.y;
      } else if (c.type === 'Z') {
        cx = sx;
        cy = sy;
      } else if (c.type === 'Q') {
        include(c.x, c.y);
        for (const [p0, p1, p2, axis] of [[cx, c.x1, c.x, 'x'], [cy, c.y1, c.y, 'y']] as const) {
          const denom = p0 - 2 * p1 + p2;
          if (Math.abs(denom) > 1e-9) {
            const t = (p0 - p1) / denom;
            if (t > 0 && t < 1) {
              const v = evalQuad(p0, p1, p2, t);
              if (axis === 'x') include(v, cy);
              else include(cx, v);
            }
          }
        }
        cx = c.x;
        cy = c.y;
      } else if (c.type === 'C') {
        include(c.x, c.y);
        for (const [p0, p1, p2, p3, axis] of [[cx, c.x1, c.x2, c.x, 'x'], [cy, c.y1, c.y2, c.y, 'y']] as const) {
          const a = -p0 + 3 * p1 - 3 * p2 + p3;
          const b = 2 * (p0 - 2 * p1 + p2);
          const cc = p1 - p0;
          const roots: number[] = [];
          if (Math.abs(a) < 1e-9) {
            if (Math.abs(b) > 1e-9) roots.push(-cc / b);
          } else {
            const disc = b * b - 4 * a * cc;
            if (disc >= 0) {
              const sq = Math.sqrt(disc);
              roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
            }
          }
          for (const t of roots) {
            if (t > 0 && t < 1) {
              const v = evalCubic(p0, p1, p2, p3, t);
              if (axis === 'x') include(v, cy);
              else include(cx, v);
            }
          }
        }
        cx = c.x;
        cy = c.y;
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, width: Math.max(0.001, maxX - minX), height: Math.max(0.001, maxY - minY) };
}

export function normalizeVectorElementFromWorldPaths(
  params: {
    id: string;
    name: string;
    subpaths: { commands: PathCommand[]; fill: boolean; stroke: boolean }[];
    fillColor: string;
    fillOpacity: number;
    strokeColor: string;
    strokeOpacity: number;
    strokeWidth: number;
    opacity: number;
  },
): ElementInput | null {
  const validSubpaths = params.subpaths.filter(sp => sp.commands.length >= 2 && sp.commands[0].type === 'M');
  if (!validSubpaths.length) return null;
  const rawBounds = pathCommandsBounds(validSubpaths.map(s => s.commands));
  if (!rawBounds) return null;

  const width = Math.max(4, rawBounds.width);
  const height = Math.max(4, rawBounds.height);
  const x = rawBounds.x - (width - rawBounds.width) / 2;
  const y = rawBounds.y - (height - rawBounds.height) / 2;

  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const normX = (wx: number) => round6((wx - x) / width);
  const normY = (wy: number) => round6((wy - y) / height);

  const path: VectorPath = validSubpaths.slice(0, 100).map(sp => ({
    fill: sp.fill,
    stroke: sp.stroke,
    commands: sp.commands.slice(0, 2000).map((c): PathCommand => {
      if (c.type === 'Z') return { type: 'Z' };
      if (c.type === 'M' || c.type === 'L') return { type: c.type, x: normX(c.x), y: normY(c.y) };
      if (c.type === 'Q') return { type: 'Q', x1: normX(c.x1), y1: normY(c.y1), x: normX(c.x), y: normY(c.y) };
      return { type: 'C', x1: normX(c.x1), y1: normY(c.y1), x2: normX(c.x2), y2: normY(c.y2), x: normX(c.x), y: normY(c.y) };
    }),
  }));

  const totalCommands = path.reduce((n, p) => n + p.commands.length, 0);
  if (totalCommands > 5000) {
    throw new DocumentError(422, 'SVG_TOO_COMPLEX', '单个 SVG 路径顶点过多（超过 5000 段），请简化路径后导入');
  }

  const geometry: Geometry = {
    x: Math.max(-2560, Math.min(3840, round6(x))),
    y: Math.max(-1440, Math.min(2160, round6(y))),
    width: Math.min(2560, round6(width)),
    height: Math.min(1440, round6(height)),
    rotation: 0,
  };

  const el = makeElement({
    id: params.id,
    type: 'path',
    name: params.name.slice(0, 100) || 'SVG 路径',
    text: '',
    path,
    geometry,
    style: {
      ...defaultStyle,
      fill: params.fillColor,
      fillOpacity: clamp01(params.fillOpacity),
      stroke: params.strokeColor,
      strokeOpacity: clamp01(params.strokeOpacity),
      strokeWidth: Math.max(0, Math.min(20, round6(params.strokeWidth))),
      opacity: clamp01(params.opacity),
    },
  });
  return elementInputSchema.parse(el);
}

function ellipseToPathCommands(cx: number, cy: number, rx: number, ry: number): PathCommand[] {
  const k = 0.5522847498;
  const kx = rx * k;
  const ky = ry * k;
  return [
    { type: 'M', x: cx, y: cy - ry },
    { type: 'C', x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { type: 'C', x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { type: 'C', x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { type: 'C', x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { type: 'Z' },
  ];
}

function rectToPathCommands(x: number, y: number, w: number, h: number, rx = 0, ry = 0): PathCommand[] {
  const crx = Math.max(0, Math.min(w / 2, rx));
  const cry = Math.max(0, Math.min(h / 2, ry || rx));
  if (crx <= 1e-4 || cry <= 1e-4) {
    return [
      { type: 'M', x, y },
      { type: 'L', x: x + w, y },
      { type: 'L', x: x + w, y: y + h },
      { type: 'L', x, y: y + h },
      { type: 'Z' },
    ];
  }
  const k = 0.5522847498;
  const kx = crx * k;
  const ky = cry * k;
  return [
    { type: 'M', x: x + crx, y },
    { type: 'L', x: x + w - crx, y },
    { type: 'C', x1: x + w - crx + kx, y1: y, x2: x + w, y2: y + cry - ky, x: x + w, y: y + cry },
    { type: 'L', x: x + w, y: y + h - cry },
    { type: 'C', x1: x + w, y1: y + h - cry + ky, x2: x + w - crx + kx, y2: y + h, x: x + w - crx, y: y + h },
    { type: 'L', x: x + crx, y: y + h },
    { type: 'C', x1: x + crx - kx, y1: y + h, x2: x, y2: y + h - cry + ky, x, y: y + h - cry },
    { type: 'L', x, y: y + cry },
    { type: 'C', x1: x, y1: y + cry - ky, x2: x + crx - kx, y2: y, x: x + crx, y },
    { type: 'Z' },
  ];
}

function parsePointsList(raw: string | undefined): { x: number; y: number }[] {
  if (!raw?.trim()) return [];
  const nums = (raw.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) {
      pts.push({ x: nums[i], y: nums[i + 1] });
    }
  }
  return pts;
}

function flattenSubpathToRing(cmds: PathCommand[], steps = 12): { x: number; y: number }[] {
  const ring: { x: number; y: number }[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (const c of cmds) {
    if (c.type === 'M') {
      cx = sx = c.x;
      cy = sy = c.y;
      ring.push({ x: cx, y: cy });
    } else if (c.type === 'L') {
      cx = c.x;
      cy = c.y;
      ring.push({ x: cx, y: cy });
    } else if (c.type === 'Q') {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        ring.push({ x: evalQuad(cx, c.x1, c.x, t), y: evalQuad(cy, c.y1, c.y, t) });
      }
      cx = c.x;
      cy = c.y;
    } else if (c.type === 'C') {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        ring.push({ x: evalCubic(cx, c.x1, c.x2, c.x, t), y: evalCubic(cy, c.y1, c.y2, c.y, t) });
      }
      cx = c.x;
      cy = c.y;
    } else if (c.type === 'Z') {
      cx = sx;
      cy = sy;
    }
  }
  return ring;
}

export type Point2D = { x: number; y: number };

export function signedRingArea(ring: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

export function ensureRingOrientation(ring: Point2D[], clockwiseInScreen: boolean): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of ring) {
    const prev = cleaned.at(-1);
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-6) cleaned.push(pt);
  }
  if (cleaned.length >= 2 && Math.hypot(cleaned[0].x - cleaned.at(-1)!.x, cleaned[0].y - cleaned.at(-1)!.y) <= 1e-6) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return [];
  const area = signedRingArea(cleaned);
  if ((area >= 0) === clockwiseInScreen) return cleaned;
  return cleaned.reverse();
}

function pointInSingleRing(pt: Point2D, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x, yi = ring[i].y;
    const xj = ring[j].x, yj = ring[j].y;
    const intersect = (yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInRings(pt: Point2D, rings: Point2D[][]): boolean {
  let winding = 0;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if (a.y <= pt.y) {
        if (b.y > pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) > 0) winding++;
      } else if (b.y <= pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) < 0) {
        winding--;
      }
    }
  }
  return winding !== 0;
}

export function normalizeRingSetOrientations(ringsInput: Point2D[][]): Point2D[][] {
  const valid = ringsInput
    .map(r => ensureRingOrientation(r, true))
    .filter(r => r.length >= 3 && Math.abs(signedRingArea(r)) >= 1e-4);
  if (valid.length <= 1) return valid;
  return valid.map((ring, idx) => {
    const sample = ring[0];
    let depth = 0;
    for (let j = 0; j < valid.length; j++) {
      if (j !== idx && pointInSingleRing(sample, valid[j])) depth++;
    }
    return ensureRingOrientation(ring, depth % 2 === 0);
  });
}

export function segmentIntersectionParams(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
): { ta: number; tb: number } | null {
  const dax = a2.x - a1.x, day = a2.y - a1.y;
  const dbx = b2.x - b1.x, dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-10) return null;
  const dx = b1.x - a1.x, dy = b1.y - a1.y;
  const ta = (dx * dby - dy * dbx) / denom;
  const tb = (dx * day - dy * dax) / denom;
  const eps = 1e-8;
  if (ta >= -eps && ta <= 1 + eps && tb >= -eps && tb <= 1 + eps) {
    return { ta: Math.max(0, Math.min(1, ta)), tb: Math.max(0, Math.min(1, tb)) };
  }
  return null;
}

export function booleanCombineRingSets(
  ringsAInput: Point2D[][],
  ringsBInput: Point2D[][],
  op: 'union' | 'subtract' | 'intersect' | 'xor',
): Point2D[][] {
  const ringsA = normalizeRingSetOrientations(ringsAInput);
  const ringsBNorm = normalizeRingSetOrientations(ringsBInput);
  if (!ringsA.length) return op === 'union' || op === 'xor' ? ringsBNorm : [];
  if (!ringsBNorm.length) return op === 'intersect' ? [] : ringsA;

  if (op === 'xor') {
    return normalizeRingSetOrientations([
      ...booleanCombineRingSets(ringsA, ringsBNorm, 'subtract'),
      ...booleanCombineRingSets(ringsBNorm, ringsA, 'subtract'),
    ]);
  }

  // Tiny deterministic perturbation on B avoids exact vertex-edge degeneracy
  const ringsB = ringsBNorm.map((ring, ri) => ring.map((p, pi) => ({
    x: p.x + 1.37e-4 * Math.cos(ri * 7 + pi * 3 + 0.5),
    y: p.y + 1.19e-4 * Math.sin(ri * 5 + pi * 11 + 0.3),
  })));

  type DirectedSeg = { a: Point2D; b: Point2D };
  const edgesA: DirectedSeg[] = [];
  for (const r of ringsA) for (let i = 0; i < r.length; i++) edgesA.push({ a: r[i], b: r[(i + 1) % r.length] });
  const edgesB: DirectedSeg[] = [];
  for (const r of ringsB) for (let i = 0; i < r.length; i++) edgesB.push({ a: r[i], b: r[(i + 1) % r.length] });

  const splitsA: number[][] = edgesA.map(() => [0, 1]);
  const splitsB: number[][] = edgesB.map(() => [0, 1]);

  for (let i = 0; i < edgesA.length; i++) {
    const ea = edgesA[i];
    for (let j = 0; j < edgesB.length; j++) {
      const eb = edgesB[j];
      const hit = segmentIntersectionParams(ea.a, ea.b, eb.a, eb.b);
      if (hit) {
        splitsA[i].push(hit.ta);
        splitsB[j].push(hit.tb);
      }
    }
  }

  const subdivide = (edge: DirectedSeg, params: number[]): DirectedSeg[] => {
    const sorted = [...params].sort((x, y) => x - y);
    const unique: number[] = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - unique.at(-1)! > 1e-7) unique.push(sorted[i]);
    }
    const segs: DirectedSeg[] = [];
    for (let i = 0; i < unique.length - 1; i++) {
      const t0 = unique[i], t1 = unique[i + 1];
      const p0 = { x: edge.a.x + (edge.b.x - edge.a.x) * t0, y: edge.a.y + (edge.b.y - edge.a.y) * t0 };
      const p1 = { x: edge.a.x + (edge.b.x - edge.a.x) * t1, y: edge.a.y + (edge.b.y - edge.a.y) * t1 };
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 1e-5) segs.push({ a: p0, b: p1 });
    }
    return segs;
  };

  const kept: DirectedSeg[] = [];
  for (let i = 0; i < edgesA.length; i++) {
    for (const seg of subdivide(edgesA[i], splitsA[i])) {
      const mid = { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 };
      const inB = pointInRings(mid, ringsB);
      if (op === 'union' && !inB) kept.push(seg);
      else if (op === 'intersect' && inB) kept.push(seg);
      else if (op === 'subtract' && !inB) kept.push(seg);
    }
  }
  for (let j = 0; j < edgesB.length; j++) {
    for (const seg of subdivide(edgesB[j], splitsB[j])) {
      const mid = { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 };
      const inA = pointInRings(mid, ringsA);
      if (op === 'union' && !inA) kept.push(seg);
      else if (op === 'intersect' && inA) kept.push(seg);
      else if (op === 'subtract' && inA) kept.push({ a: seg.b, b: seg.a });
    }
  }

  if (!kept.length) return [];

  // Cluster endpoints by true Euclidean distance (<= 1.5e-3) to avoid grid-boundary splits
  const canonical: Point2D[] = [];
  const vertexId = (p: Point2D): number => {
    for (let k = 0; k < canonical.length; k++) {
      if (Math.hypot(p.x - canonical[k].x, p.y - canonical[k].y) <= 1.5e-3) return k;
    }
    canonical.push(p);
    return canonical.length - 1;
  };

  const segStartVid = kept.map(s => vertexId(s.a));
  const segEndVid = kept.map(s => vertexId(s.b));
  const outgoing = new Map<number, number[]>();
  kept.forEach((_seg, idx) => {
    const vid = segStartVid[idx];
    const arr = outgoing.get(vid);
    if (arr) arr.push(idx);
    else outgoing.set(vid, [idx]);
  });

  const used = new Set<number>();
  const loops: Point2D[][] = [];

  for (let startIdx = 0; startIdx < kept.length; startIdx++) {
    if (used.has(startIdx)) continue;
    const ring: Point2D[] = [];
    let currIdx = startIdx;
    const startVid = segStartVid[startIdx];

    for (let guard = 0; guard <= kept.length + 2; guard++) {
      used.add(currIdx);
      const seg = kept[currIdx];
      ring.push(seg.a);
      const nextVid = segEndVid[currIdx];
      if (nextVid === startVid && ring.length >= 3) {
        loops.push(ring);
        break;
      }
      const candidates = (outgoing.get(nextVid) ?? []).filter(idx => !used.has(idx));
      if (!candidates.length) break;
      if (candidates.length === 1) {
        currIdx = candidates[0];
      } else {
        const inAng = Math.atan2(seg.b.y - seg.a.y, seg.b.x - seg.a.x);
        candidates.sort((i1, i2) => {
          const s1 = kept[i1], s2 = kept[i2];
          const a1 = ((Math.atan2(s1.b.y - s1.a.y, s1.b.x - s1.a.x) - inAng) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
          const a2 = ((Math.atan2(s2.b.y - s2.a.y, s2.b.x - s2.a.x) - inAng) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
          return a1 - a2;
        });
        currIdx = candidates[0];
      }
    }
  }

  return loops
    .map(loop => {
      const simplified: Point2D[] = [];
      for (let i = 0; i < loop.length; i++) {
        const prev = loop[(i - 1 + loop.length) % loop.length];
        const curr = loop[i];
        const next = loop[(i + 1) % loop.length];
        const cross = Math.abs((curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x));
        if (cross > 1e-4 || loop.length - (i - simplified.length) <= 3) simplified.push(curr);
      }
      return simplified;
    })
    .filter(loop => loop.length >= 3 && Math.abs(signedRingArea(loop)) >= 1e-3);
}

export function ringsToCompoundCommands(rings: Point2D[]): PathCommand[];
export function ringsToCompoundCommands(rings: Point2D[][]): PathCommand[];
export function ringsToCompoundCommands(rings: Point2D[] | Point2D[][]): PathCommand[] {
  if (!rings.length) return [];
  const list = Array.isArray(rings[0]) ? (rings as Point2D[][]) : [rings as Point2D[]];
  const out: PathCommand[] = [];
  for (const ring of list) {
    if (ring.length < 3) continue;
    out.push({ type: 'M', x: ring[0].x, y: ring[0].y });
    for (let i = 1; i < ring.length; i++) {
      out.push({ type: 'L', x: ring[i].x, y: ring[i].y });
    }
    out.push({ type: 'Z' });
  }
  return out;
}

function clipOpenPolylinesByRings(polylines: Point2D[][], clipRingsInput: Point2D[][]): Point2D[][] {
  const clipRings = normalizeRingSetOrientations(clipRingsInput);
  if (!clipRings.length) return [];
  const clipEdges: { a: Point2D; b: Point2D }[] = [];
  for (const r of clipRings) {
    for (let i = 0; i < r.length; i++) clipEdges.push({ a: r[i], b: r[(i + 1) % r.length] });
  }
  const out: Point2D[][] = [];
  for (const poly of polylines) {
    let current: Point2D[] = [];
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b = poly[i + 1];
      const ts = [0, 1];
      for (const ce of clipEdges) {
        const hit = segmentIntersectionParams(a, b, ce.a, ce.b);
        if (hit) ts.push(hit.ta);
      }
      ts.sort((x, y) => x - y);
      const uniq = [ts[0]];
      for (let k = 1; k < ts.length; k++) if (ts[k] - uniq.at(-1)! > 1e-7) uniq.push(ts[k]);
      for (let k = 0; k < uniq.length - 1; k++) {
        const t0 = uniq[k], t1 = uniq[k + 1];
        const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
        const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
        const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        if (pointInRings(mid, clipRings)) {
          if (!current.length) current.push(p0, p1);
          else if (Math.hypot(current.at(-1)!.x - p0.x, current.at(-1)!.y - p0.y) <= 1e-4) current.push(p1);
          else {
            if (current.length >= 2) out.push(current);
            current = [p0, p1];
          }
        } else if (current.length >= 2) {
          out.push(current);
          current = [];
        } else {
          current = [];
        }
      }
    }
    if (current.length >= 2) out.push(current);
  }
  return out;
}

function parseInlineStyle(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw?.trim()) return out;
  for (const part of raw.split(';')) {
    const colon = part.indexOf(':');
    if (colon <= 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '');
    if (!prop || !val) continue;
    assertSafeValue(prop, val);
    out[prop] = val;
  }
  return out;
}

function parseSimpleCssBlock(cssText: string): Map<string, Record<string, string>> {
  if (/@import|@font-face|url\s*\(\s*['"]?(?:https?:|\/\/|data:|javascript:)/i.test(cssText)) {
    throw new DocumentError(422, 'SVG_UNSAFE', 'SVG <style> 包含被禁止的外部样式导入或链接');
  }
  const map = new Map<string, Record<string, string>>();
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of cleaned.matchAll(ruleRegex)) {
    const selectors = m[1].split(',').map(s => s.trim()).filter(Boolean);
    const props = parseInlineStyle(m[2]);
    for (const sel of selectors) {
      if (!/^[.#]?[a-zA-Z0-9_-]+$/.test(sel)) {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <style> 包含复杂 CSS 选择器 "${sel.slice(0, 24)}"，请转为内联属性后导入`);
      }
      map.set(sel, { ...(map.get(sel) ?? {}), ...props });
    }
  }
  return map;
}

function createLocalIdFactory() {
  let seq = 0;
  return (prefix = 'svg') => `${prefix}_${++seq}`;
}

function isAxisAlignedMatrix(m: Matrix2D): { scaleX: number; scaleY: number; rotationDeg: number } | null {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  if (sx < 1e-6 || sy < 1e-6) return null;
  const dot = m[0] * m[2] + m[1] * m[3];
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(dot) > 1e-3 * sx * sy || det < 0) return null;
  const rotationDeg = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  return { scaleX: sx, scaleY: sy, rotationDeg };
}

/**
 * Safely parse and decompose a restricted SVG string into editable native SuSlide elements and groups.
 */
export function importSvgToElements(svgSource: string, options: SvgImportOptions = {}): SvgImportResult {
  const root = parseRestrictedSvgXml(svgSource);
  const freshId = options.freshId ?? createLocalIdFactory();
  const targetBox = options.targetBox ?? { x: 240, y: 120, width: 800, height: 480 };

  const warningsSet = new Set<string>();
  const cssRules = new Map<string, Record<string, string>>();
  const defsById = new Map<string, XmlNode>();
  const gradients = new Map<string, GradientDef>();
  const clipPaths = new Map<string, { node: XmlNode; units: string }>();
  const markers = new Map<string, MarkerDef>();

  const indexDefs = (node: XmlNode, inDefs = false) => {
    if (node.tag === 'style') {
      const css = node.children.filter((c): c is string => typeof c === 'string').join('\n');
      for (const [k, v] of parseSimpleCssBlock(css)) cssRules.set(k, { ...(cssRules.get(k) ?? {}), ...v });
      return;
    }
    const id = node.attrs.id?.trim();
    if (id && (inDefs || node.tag === 'clippath' || node.tag === 'lineargradient' || node.tag === 'marker')) {
      defsById.set(id, node);
    }
    if (node.tag === 'lineargradient') {
      if (node.attrs.gradientTransform && node.attrs.gradientTransform.trim() !== 'none') {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <linearGradient> 暂不支持 gradientTransform 变换矩阵，请烘焙渐变坐标后导入');
      }
      if (node.attrs.spreadMethod && node.attrs.spreadMethod.trim() !== 'pad') {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <linearGradient> 暂不支持 spreadMethod="${node.attrs.spreadMethod}"，仅支持默认 pad 模式`);
      }
      if (id) {
        const stops: GradientStop[] = [];
        for (const ch of node.children) {
          if (typeof ch === 'string' || ch.tag !== 'stop') continue;
          const st = parseInlineStyle(ch.attrs.style);
          const rawOff = ch.attrs.offset ?? st.offset ?? '0';
          const off = rawOff.trim().endsWith('%') ? Number.parseFloat(rawOff) / 100 : Number.parseFloat(rawOff);
          const stopColorRaw = st['stop-color'] ?? ch.attrs['stop-color'] ?? '#3B63E6';
          const parsedStop = parseSvgPaint(stopColorRaw);
          const stopOpacityRaw = st['stop-opacity'] ?? ch.attrs['stop-opacity'];
          const stopOp = stopOpacityRaw !== undefined ? Number.parseFloat(stopOpacityRaw) : 1;
          if (parsedStop && parsedStop.kind === 'solid') {
            stops.push({
              offset: clamp01(Number.isFinite(off) ? off : 0),
              color: parsedStop.color,
              opacity: clamp01(parsedStop.opacity * (Number.isFinite(stopOp) ? stopOp : 1)),
            });
          }
        }
        stops.sort((a, b) => a.offset - b.offset);
        const hrefRaw = node.attrs.href ?? node.attrs['xlink:href'];
        const href = hrefRaw?.startsWith('#') ? hrefRaw.slice(1) : undefined;
        if (hrefRaw && !href) throw new DocumentError(422, 'SVG_UNSAFE', 'SVG 渐变禁止引用外部链接');
        const unitsAttr = node.attrs.gradientUnits?.trim();
        if (unitsAttr && unitsAttr !== 'userSpaceOnUse' && unitsAttr !== 'objectBoundingBox') {
          throw new DocumentError(422, 'SVG_INVALID', `SVG gradientUnits 无效: ${unitsAttr}`);
        }
        gradients.set(id, {
          id,
          kind: 'linear',
          rawX1: node.attrs.x1,
          rawY1: node.attrs.y1,
          rawX2: node.attrs.x2,
          rawY2: node.attrs.y2,
          units: unitsAttr === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'objectBoundingBox',
          stops,
          href,
        });
      }
      return;
    }
    if (node.tag === 'clippath') {
      const units = (node.attrs.clipPathUnits ?? 'userSpaceOnUse').trim();
      if (units !== 'userSpaceOnUse') {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <clipPath> 暂不支持 clipPathUnits="${units}"，请使用默认 userSpaceOnUse 坐标`);
      }
      if (id) clipPaths.set(id, { node, units });
      return;
    }
    if (node.tag === 'marker') {
      if (id) {
        const hasShape = node.children.some(c => typeof c !== 'string' && ['path', 'polygon', 'polyline', 'circle'].includes(c.tag));
        markers.set(id, { id, isArrow: hasShape });
      }
      return;
    }
    const nextInDefs = inDefs || node.tag === 'defs' || node.tag === 'symbol';
    for (const ch of node.children) {
      if (typeof ch !== 'string') indexDefs(ch, nextInDefs);
    }
  };
  indexDefs(root, false);

  // Resolve inherited gradient stops and coordinates via local #href
  for (const grad of gradients.values()) {
    let hops = 0;
    let cur: GradientDef | undefined = grad;
    while (cur?.href && hops < 5) {
      cur = gradients.get(cur.href);
      if (!cur) break;
      if (!grad.stops.length && cur.stops.length) grad.stops = [...cur.stops];
      if (grad.rawX1 === undefined && cur.rawX1 !== undefined) grad.rawX1 = cur.rawX1;
      if (grad.rawY1 === undefined && cur.rawY1 !== undefined) grad.rawY1 = cur.rawY1;
      if (grad.rawX2 === undefined && cur.rawX2 !== undefined) grad.rawX2 = cur.rawX2;
      if (grad.rawY2 === undefined && cur.rawY2 !== undefined) grad.rawY2 = cur.rawY2;
      hops++;
    }
  }

  // Determine source SVG viewBox
  let vb = { x: 0, y: 0, width: 0, height: 0 };
  if (root.attrs.viewBox) {
    const parts = (root.attrs.viewBox.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      vb = { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
    } else {
      throw new DocumentError(422, 'SVG_INVALID', `SVG viewBox 格式无效: ${root.attrs.viewBox}`);
    }
  } else {
    const w = parseLength(root.attrs.width, targetBox.width, 0);
    const h = parseLength(root.attrs.height, targetBox.height, 0);
    if (w > 0 && h > 0) vb = { x: 0, y: 0, width: w, height: h };
  }

  const resolveNodeAttrs = (node: XmlNode): Record<string, string> => {
    const merged: Record<string, string> = {};
    const tagStyle = cssRules.get(node.tag);
    if (tagStyle) Object.assign(merged, tagStyle);
    if (node.attrs.class) {
      for (const cls of node.attrs.class.split(/\s+/).filter(Boolean)) {
        const clsStyle = cssRules.get(`.${cls}`);
        if (clsStyle) Object.assign(merged, clsStyle);
      }
    }
    if (node.attrs.id) {
      const idStyle = cssRules.get(`#${node.attrs.id}`);
      if (idStyle) Object.assign(merged, idStyle);
    }
    Object.assign(merged, node.attrs);
    Object.assign(merged, parseInlineStyle(node.attrs.style));
    if (merged.filter && merged.filter !== 'none') {
      throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG 包含暂不支持的 filter 滤镜属性，请移除后导入');
    }
    if (merged.mask && merged.mask !== 'none') {
      throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG 包含暂不支持的 mask 遮罩属性，请改用 <clipPath> 矢量裁剪');
    }
    return merged;
  };

  const shapeSubpathsInLocal = (node: XmlNode, attrs: Record<string, string>): { commands: PathCommand[]; closed: boolean }[] => {
    if (node.tag === 'path') {
      const sub = parseSvgPathD(attrs.d ?? '');
      return sub.map(cmds => ({ commands: cmds, closed: cmds.some(c => c.type === 'Z') }));
    }
    if (node.tag === 'rect') {
      const x = parseLength(attrs.x, vb.width || 100, 0);
      const y = parseLength(attrs.y, vb.height || 100, 0);
      const w = parseLength(attrs.width, vb.width || 100, 0);
      const h = parseLength(attrs.height, vb.height || 100, 0);
      if (w <= 0 || h <= 0) return [];
      const rx = parseLength(attrs.rx, w, 0);
      const ry = parseLength(attrs.ry, h, rx);
      return [{ commands: rectToPathCommands(x, y, w, h, rx, ry), closed: true }];
    }
    if (node.tag === 'circle') {
      const cx = parseLength(attrs.cx, vb.width || 100, 0);
      const cy = parseLength(attrs.cy, vb.height || 100, 0);
      const r = parseLength(attrs.r, Math.min(vb.width || 100, vb.height || 100), 0);
      if (r <= 0) return [];
      return [{ commands: ellipseToPathCommands(cx, cy, r, r), closed: true }];
    }
    if (node.tag === 'ellipse') {
      const cx = parseLength(attrs.cx, vb.width || 100, 0);
      const cy = parseLength(attrs.cy, vb.height || 100, 0);
      const rx = parseLength(attrs.rx, vb.width || 100, 0);
      const ry = parseLength(attrs.ry, vb.height || 100, 0);
      if (rx <= 0 || ry <= 0) return [];
      return [{ commands: ellipseToPathCommands(cx, cy, rx, ry), closed: true }];
    }
    if (node.tag === 'polygon' || node.tag === 'polyline') {
      const pts = parsePointsList(attrs.points);
      if (pts.length < 2) return [];
      const closed = node.tag === 'polygon';
      return [{
        commands: [
          { type: 'M', x: pts[0].x, y: pts[0].y },
          ...pts.slice(1).map(p => ({ type: 'L' as const, x: p.x, y: p.y })),
          ...(closed ? [{ type: 'Z' as const }] : []),
        ],
        closed,
      }];
    }
    if (node.tag === 'line') {
      const x1 = parseLength(attrs.x1, vb.width || 100, 0);
      const y1 = parseLength(attrs.y1, vb.height || 100, 0);
      const x2 = parseLength(attrs.x2, vb.width || 100, 0);
      const y2 = parseLength(attrs.y2, vb.height || 100, 0);
      if (Math.hypot(x2 - x1, y2 - y1) < 1e-5) return [];
      return [{ commands: [{ type: 'M', x: x1, y: y1 }, { type: 'L', x: x2, y: y2 }], closed: false }];
    }
    return [];
  };

  const resolveClipLayer = (clipAttr: string | undefined, m: Matrix2D, depth = 0): Point2D[][] | null => {
    if (!clipAttr || clipAttr === 'none') return null;
    if (depth > 6) throw new DocumentError(422, 'SVG_TOO_COMPLEX', 'SVG <clipPath> 引用层级过深');
    const match = /^url\(\s*['"]?#([a-zA-Z0-9_.:-]+)['"]?\s*\)$/i.exec(clipAttr.trim());
    if (!match) {
      throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG clip-path 仅支持本地 <clipPath id="..."> 引用`);
    }
    const def = clipPaths.get(match[1]);
    if (!def) {
      throw new DocumentError(422, 'SVG_INVALID', `SVG clip-path 引用了未定义的 #${match[1]}`);
    }

    const defAttrs = resolveNodeAttrs(def.node);
    const clipMatrix = mulMatrix(m, parseSvgTransform(defAttrs.transform));

    const extractChildRings = (ch: XmlNode, parentMat: Matrix2D, useDepth: number): Point2D[][] => {
      if (metadataTags.has(ch.tag) || ch.tag === 'defs' || ch.tag === 'style') return [];
      const cAttrs = resolveNodeAttrs(ch);
      if (cAttrs.display === 'none' || cAttrs.visibility === 'hidden') return [];
      if (ch.tag === 'text' || ch.tag === 'tspan') {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <clipPath> 内暂不支持以 <text> 文字作为裁剪蒙版，请将文字轮廓转为 <path>');
      }
      if (ch.tag === 'use') {
        if (useDepth >= 4) throw new DocumentError(422, 'SVG_TOO_COMPLEX', 'SVG <clipPath> 内 <use> 嵌套过深');
        const href = (cAttrs.href ?? cAttrs['xlink:href'] ?? '').trim();
        if (!href.startsWith('#')) throw new DocumentError(422, 'SVG_UNSAFE', 'SVG <use> 仅允许引用当前文档内 #id 元素');
        const target = defsById.get(href.slice(1));
        if (!target) throw new DocumentError(422, 'SVG_INVALID', `SVG <use> 引用了未定义的 #${href.slice(1)}`);
        const ux = parseLength(cAttrs.x, vb.width || 100, 0);
        const uy = parseLength(cAttrs.y, vb.height || 100, 0);
        const useMat = mulMatrix(mulMatrix(parentMat, parseSvgTransform(cAttrs.transform)), [1, 0, 0, 1, ux, uy]);
        let targetRings = extractChildRings(target, useMat, useDepth + 1);
        const ownSubClip = resolveClipLayer(cAttrs['clip-path'], useMat, depth + 1);
        if (ownSubClip && targetRings.length) {
          targetRings = booleanCombineRingSets(targetRings, ownSubClip, 'intersect');
        }
        return targetRings;
      }
      if (ch.tag === 'g') {
        throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <clipPath> 内不支持嵌套 <g> 容器，请直接放置基础形状或 <path>');
      }
      const cMat = mulMatrix(parentMat, parseSvgTransform(cAttrs.transform));
      const localSps = shapeSubpathsInLocal(ch, cAttrs);
      if (!localSps.length) return [];
      let shapeRings: Point2D[][] = [];
      for (const sp of localSps) {
        const worldCmds = transformPathCommands(sp.commands, cMat);
        const ring = flattenSubpathToRing(worldCmds, 14);
        if (ring.length >= 3) shapeRings.push(ring);
      }
      shapeRings = normalizeRingSetOrientations(shapeRings);
      const childOwnClip = resolveClipLayer(cAttrs['clip-path'], cMat, depth + 1);
      if (childOwnClip && shapeRings.length) {
        shapeRings = booleanCombineRingSets(shapeRings, childOwnClip, 'intersect');
      }
      return shapeRings;
    };

    // SVG spec: multiple shapes inside a single <clipPath> form a boolean UNION
    let unionedRings: Point2D[][] = [];
    for (const ch of def.node.children) {
      if (typeof ch === 'string') continue;
      const childRings = extractChildRings(ch, clipMatrix, 0);
      if (!childRings.length) continue;
      unionedRings = unionedRings.length
        ? booleanCombineRingSets(unionedRings, childRings, 'union')
        : childRings;
    }

    const parentClip = resolveClipLayer(defAttrs['clip-path'], clipMatrix, depth + 1);
    if (parentClip) {
      unionedRings = unionedRings.length ? booleanCombineRingSets(unionedRings, parentClip, 'intersect') : [];
    }
    return unionedRings;
  };

  type RawGenerated = {
    element: ElementInput;
    topGroupKey?: string;
    topGroupName?: string;
  };

  const collectStage = (worldTransform: Matrix2D): RawGenerated[] => {
    const generated: RawGenerated[] = [];
    let topGroupCounter = 0;

    const baseStyle: InheritedSvgStyle = {
      fill: options.defaultFill ?? '#17213B',
      fillOpacity: 1,
      stroke: undefined,
      strokeOpacity: 1,
      strokeWidth: 1,
      opacity: 1,
      color: '#17213B',
      fontSize: 18,
      fontFamily: 'Noto Sans CJK SC',
      fontWeight: 'normal',
      fontStyle: 'normal',
      textAnchor: 'start',
    };

    const visit = (
      node: XmlNode,
      parentMatrix: Matrix2D,
      inherited: InheritedSvgStyle,
      activeClips: Point2D[][][],
      topGroup: { key: string; name: string } | null,
      useDepth: number,
    ) => {
      if (node.tag === 'defs' || node.tag === 'symbol' || node.tag === 'clippath' || node.tag === 'lineargradient' || node.tag === 'radialgradient' || node.tag === 'marker' || node.tag === 'style' || metadataTags.has(node.tag)) {
        return;
      }

      const attrs = resolveNodeAttrs(node);
      if (attrs.display === 'none' || attrs.visibility === 'hidden') return;

      const localMatrix = node.tag === 'svg' && node !== root
        ? mulMatrix(
            [1, 0, 0, 1, parseLength(attrs.x, 100, 0), parseLength(attrs.y, 100, 0)],
            parseSvgTransform(attrs.transform),
          )
        : parseSvgTransform(attrs.transform);
      const matrix = mulMatrix(parentMatrix, localMatrix);
      const scaleFactor = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) || Math.hypot(matrix[0], matrix[1]) || 1;

      const nextStyle: InheritedSvgStyle = {
        ...inherited,
        ...(attrs.color ? (() => { const p = parseSvgPaint(attrs.color, inherited.color); return p?.kind === 'solid' ? { color: p.color } : {}; })() : {}),
        ...(attrs.fill !== undefined ? { fill: attrs.fill } : {}),
        ...(attrs['fill-opacity'] !== undefined ? { fillOpacity: clamp01(Number.parseFloat(attrs['fill-opacity'])) } : {}),
        ...(attrs.stroke !== undefined ? { stroke: attrs.stroke } : {}),
        ...(attrs['stroke-opacity'] !== undefined ? { strokeOpacity: clamp01(Number.parseFloat(attrs['stroke-opacity'])) } : {}),
        ...(attrs['stroke-width'] !== undefined ? { strokeWidth: Math.max(0, parseLength(attrs['stroke-width'], 100, 1)) } : {}),
        ...(attrs['font-size'] !== undefined ? { fontSize: Math.max(6, parseLength(attrs['font-size'], inherited.fontSize, inherited.fontSize)) } : {}),
        ...(attrs['font-weight'] !== undefined ? { fontWeight: attrs['font-weight'] } : {}),
        ...(attrs['font-style'] !== undefined ? { fontStyle: attrs['font-style'] } : {}),
        ...(attrs['text-anchor'] === 'middle' || attrs['text-anchor'] === 'end' || attrs['text-anchor'] === 'start'
          ? { textAnchor: attrs['text-anchor'] }
          : {}),
        opacity: clamp01(inherited.opacity * (attrs.opacity !== undefined ? Number.parseFloat(attrs.opacity) : 1)),
      };

      const ownClipLayer = resolveClipLayer(attrs['clip-path'], matrix);
      const nextClips = ownClipLayer ? [...activeClips, ownClipLayer] : activeClips;

      if (node.tag === 'svg' || node.tag === 'g') {
        let nextGroup = topGroup;
        if (node.tag === 'g' && !topGroup) {
          const drawableChildren = node.children.filter(c => typeof c !== 'string' && !metadataTags.has(c.tag) && c.tag !== 'defs');
          if (drawableChildren.length >= 2) {
            topGroupCounter++;
            nextGroup = {
              key: `grp_${topGroupCounter}`,
              name: (attrs.id || attrs['aria-label'] || `SVG 组合 ${topGroupCounter}`).slice(0, 80),
            };
          }
        }
        for (const ch of node.children) {
          if (typeof ch !== 'string') visit(ch, matrix, nextStyle, nextClips, nextGroup, useDepth);
        }
        return;
      }

      if (node.tag === 'use') {
        if (useDepth >= 4) throw new DocumentError(422, 'SVG_TOO_COMPLEX', 'SVG <use> 引用嵌套过深');
        const href = (attrs.href ?? attrs['xlink:href'] ?? '').trim();
        if (!href.startsWith('#')) {
          throw new DocumentError(422, 'SVG_UNSAFE', 'SVG <use> 仅允许引用当前文档内 #id 元素');
        }
        const target = defsById.get(href.slice(1));
        if (!target) return;
        const ux = parseLength(attrs.x, 100, 0);
        const uy = parseLength(attrs.y, 100, 0);
        const useMat = mulMatrix(matrix, [1, 0, 0, 1, ux, uy]);
        const clonedTarget: XmlNode = target.tag === 'symbol' ? { ...target, tag: 'g' } : target;
        visit(clonedTarget, useMat, nextStyle, nextClips, topGroup, useDepth + 1);
        return;
      }

      if (generated.length >= maxDecomposedElements) {
        throw new DocumentError(
          422,
          'SVG_TOO_COMPLEX',
          `SVG 分解后超过 ${maxDecomposedElements} 个对象上限，请简化或合并路径后导入`,
        );
      }

      if (node.tag === 'text') {
        if (nextClips.length > 0) {
          throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <text> 暂不支持应用 clip-path 裁剪，请移除文本上的裁剪或将文字转为路径');
        }
        if (
          attrs.rotate !== undefined ||
          attrs.textLength !== undefined ||
          [attrs.x, attrs.y, attrs.dx, attrs.dy].some(v => v !== undefined && /[\s,]/.test(v.trim()))
        ) {
          throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <text> 暂不支持逐字多坐标列表或字符旋转（x/y 列表、rotate、textLength）');
        }

        type SpanStyleState = {
          fill?: string;
          fillOpacity: number;
          opacity: number;
          color: string;
          fontSize: number;
          fontWeight: string;
          fontStyle: string;
          underline: boolean;
        };
        const rootTextDecoration = attrs['text-decoration']?.trim().toLowerCase();
        if (rootTextDecoration && /line-through|overline/.test(rootTextDecoration)) {
          throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <text> 暂不支持 text-decoration="${attrs['text-decoration']}"`);
        }

        const resolveSpanColor = (st: SpanStyleState): string => {
          const parsed = parseSvgPaint(st.fill, st.color);
          if (parsed?.kind === 'none' || parsed?.kind === 'solid' && parsed.opacity * st.fillOpacity * st.opacity <= 0.01) {
            throw new DocumentError(422, 'SVG_UNSUPPORTED', 'SVG <text>/<tspan> 暂不支持透明或无填充（fill="none"）文字片段');
          }
          if (parsed?.kind === 'url') {
            const grad = gradients.get(parsed.id);
            if (!grad) throw new DocumentError(422, 'SVG_INVALID', `SVG 文本引用了未定义的渐变 #${parsed.id}`);
            warningsSet.add('SVG 文本或描边的线性渐变已降级为渐变中点纯色');
            return sampleGradient(grad.stops, 0.5).color;
          }
          return parsed?.kind === 'solid' ? parsed.color : st.color;
        };

        const unsupportedTspanAttrs = [
          'x', 'y', 'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust',
          'baseline-shift', 'dominant-baseline', 'alignment-baseline',
          'letter-spacing', 'word-spacing', 'writing-mode', 'transform', 'clip-path',
        ];

        const rawRuns: {
          text: string;
          style: Required<Omit<RunStyle, 'baseline'>>;
        }[] = [];

        const collectTextRuns = (curNode: XmlNode, curStyle: SpanStyleState) => {
          for (const ch of curNode.children) {
            if (typeof ch === 'string') {
              if (!ch) continue;
              const fontPx = Math.max(8, curStyle.fontSize * scaleFactor);
              const runPt = Math.max(6, Math.min(144, Math.round((fontPx * 72) / 96)));
              const runBold = /^(?:bold|bolder|[6-9]00)$/i.test(curStyle.fontWeight.trim());
              const runItalic = /^(?:italic|oblique)$/i.test(curStyle.fontStyle.trim());
              const runColor = ch.trim() ? resolveSpanColor(curStyle) : curStyle.color;
              rawRuns.push({
                text: ch.replace(/[\r\n\t ]+/g, ' '),
                style: {
                  fontFamily: 'Noto Sans CJK SC',
                  fontSizePt: runPt,
                  bold: runBold,
                  italic: runItalic,
                  underline: curStyle.underline,
                  color: runColor,
                },
              });
              continue;
            }
            if (metadataTags.has(ch.tag)) continue;
            if (ch.tag !== 'tspan') {
              throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <text> 内不支持子标签 <${ch.rawTag}>`);
            }
            const tAttrs = resolveNodeAttrs(ch);
            if (tAttrs.display === 'none' || tAttrs.visibility === 'hidden') continue;
            for (const badKey of unsupportedTspanAttrs) {
              if (tAttrs[badKey] !== undefined && tAttrs[badKey].trim() !== '') {
                throw new DocumentError(
                  422,
                  'SVG_UNSUPPORTED',
                  `SVG <tspan> 暂不支持独立坐标偏移或排版定位属性（${badKey}），请拆分为独立 <text> 元素`,
                );
              }
            }
            const tDeco = tAttrs['text-decoration']?.trim().toLowerCase();
            if (tDeco && /line-through|overline/.test(tDeco)) {
              throw new DocumentError(422, 'SVG_UNSUPPORTED', `SVG <tspan> 暂不支持 text-decoration="${tAttrs['text-decoration']}"`);
            }
            const nextSpanStyle: SpanStyleState = {
              fill: tAttrs.fill !== undefined ? tAttrs.fill : curStyle.fill,
              fillOpacity: tAttrs['fill-opacity'] !== undefined ? clamp01(Number.parseFloat(tAttrs['fill-opacity'])) : curStyle.fillOpacity,
              opacity: clamp01(curStyle.opacity * (tAttrs.opacity !== undefined ? Number.parseFloat(tAttrs.opacity) : 1)),
              color: tAttrs.color
                ? (() => { const p = parseSvgPaint(tAttrs.color, curStyle.color); return p?.kind === 'solid' ? p.color : curStyle.color; })()
                : curStyle.color,
              fontSize: tAttrs['font-size'] !== undefined
                ? Math.max(6, parseLength(tAttrs['font-size'], curStyle.fontSize, curStyle.fontSize))
                : curStyle.fontSize,
              fontWeight: tAttrs['font-weight'] !== undefined ? tAttrs['font-weight'] : curStyle.fontWeight,
              fontStyle: tAttrs['font-style'] !== undefined ? tAttrs['font-style'] : curStyle.fontStyle,
              underline: tDeco !== undefined ? tDeco.includes('underline') : curStyle.underline,
            };
            collectTextRuns(ch, nextSpanStyle);
          }
        };

        collectTextRuns(node, {
          fill: nextStyle.fill,
          fillOpacity: nextStyle.fillOpacity,
          opacity: nextStyle.opacity,
          color: nextStyle.color,
          fontSize: nextStyle.fontSize,
          fontWeight: nextStyle.fontWeight,
          fontStyle: nextStyle.fontStyle,
          underline: Boolean(rootTextDecoration?.includes('underline')),
        });

        // Normalize whitespace across runs and merge consecutive runs with identical style
        const normalizedRuns: typeof rawRuns = [];
        for (const r of rawRuns) {
          let txt = r.text;
          if (!normalizedRuns.length) txt = txt.replace(/^ +/, '');
          else if (normalizedRuns.at(-1)!.text.endsWith(' ') && txt.startsWith(' ')) txt = txt.slice(1);
          if (!txt) continue;
          const prev = normalizedRuns.at(-1);
          if (
            prev &&
            prev.style.color === r.style.color &&
            prev.style.fontSizePt === r.style.fontSizePt &&
            prev.style.bold === r.style.bold &&
            prev.style.italic === r.style.italic &&
            prev.style.underline === r.style.underline
          ) {
            prev.text += txt;
          } else {
            normalizedRuns.push({ text: txt, style: { ...r.style } });
          }
        }
        while (normalizedRuns.length && normalizedRuns.at(-1)!.text.endsWith(' ')) {
          const lastRun = normalizedRuns.at(-1)!;
          lastRun.text = lastRun.text.replace(/ +$/, '');
          if (!lastRun.text) normalizedRuns.pop();
        }
        const content = normalizedRuns.map(r => r.text).join('');
        if (!content) return;

        const tx = parseLength(attrs.x, vb.width || 100, 0) + parseLength(attrs.dx, vb.width || 100, 0);
        const ty = parseLength(attrs.y, vb.height || 100, 0) + parseLength(attrs.dy, vb.height || 100, 0);
        const anchorPt = applyPoint(matrix, tx, ty);

        const firstStyle = normalizedRuns[0].style;
        const maxFontSizePt = Math.max(...normalizedRuns.map(r => r.style.fontSizePt));
        const maxFontPx = (maxFontSizePt * 96) / 72;
        const measuredWidth = normalizedRuns.reduce((sum, r) => sum + measureFontText(r.text, r.style), 0);
        const boxW = Math.min(1260, Math.max(32, Math.ceil(measuredWidth + maxFontPx * 0.85)));
        const boxH = Math.min(700, Math.max(24, Math.ceil(maxFontPx * 1.55)));
        const align = nextStyle.textAnchor === 'middle' ? 'center' : nextStyle.textAnchor === 'end' ? 'right' : 'left';
        const boxX = align === 'center' ? anchorPt.x - boxW / 2 : align === 'right' ? anchorPt.x - boxW : anchorPt.x;
        const boxY = anchorPt.y - maxFontPx * 0.92;

        const baseElement = makeElement({
          id: freshId('svt'),
          type: 'text',
          name: (attrs.id || content).slice(0, 60) || 'SVG 文本',
          text: content,
          geometry: {
            x: Math.round(boxX * 100) / 100,
            y: Math.round(boxY * 100) / 100,
            width: boxW,
            height: boxH,
            rotation: 0,
          },
          style: {
            ...defaultStyle,
            fill: '#FFFFFF',
            fillOpacity: 0,
            stroke: '#FFFFFF',
            strokeWidth: 0,
            color: firstStyle.color,
            fontFamily: 'Noto Sans CJK SC',
            fontSizePt: firstStyle.fontSizePt,
            bold: firstStyle.bold,
            italic: firstStyle.italic,
            underline: firstStyle.underline,
            align,
            valign: 'middle',
            opacity: nextStyle.opacity,
          },
        });
        const richParagraphs: TextParagraph[] = normalizeParagraphs(
          [{ runs: normalizedRuns.map(r => ({ text: r.text, style: r.style })) }],
          baseElement,
        );
        if (hasRichFormatting(richParagraphs)) {
          baseElement.paragraphs = richParagraphs;
        }

        const textEl = elementInputSchema.parse(baseElement);
        generated.push({ element: textEl, topGroupKey: topGroup?.key, topGroupName: topGroup?.name });
        return;
      }

      const fillPaint = parseSvgPaint(nextStyle.fill, nextStyle.color);
      const strokePaint = parseSvgPaint(nextStyle.stroke, nextStyle.color);
      const scaledStrokeW = strokePaint && strokePaint.kind !== 'none' ? Math.min(20, nextStyle.strokeWidth * scaleFactor) : 0;

      // Native connector line when unclipped <line>
      if (node.tag === 'line' && !nextClips.length) {
        const x1 = parseLength(attrs.x1, vb.width || 100, 0);
        const y1 = parseLength(attrs.y1, vb.height || 100, 0);
        const x2 = parseLength(attrs.x2, vb.width || 100, 0);
        const y2 = parseLength(attrs.y2, vb.height || 100, 0);
        const p1 = applyPoint(matrix, x1, y1);
        const p2 = applyPoint(matrix, x2, y2);
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 1) {
          if (strokePaint?.kind === 'url' && !gradients.has(strokePaint.id)) {
            throw new DocumentError(422, 'SVG_INVALID', `SVG 线段描边引用了未定义的渐变 #${strokePaint.id}`);
          }
          if (strokePaint?.kind === 'url') {
            warningsSet.add('SVG 文本或描边的线性渐变已降级为渐变中点纯色');
          }
          const strokeColor = strokePaint?.kind === 'solid'
            ? strokePaint.color
            : strokePaint?.kind === 'url' && gradients.has(strokePaint.id)
              ? sampleGradient(gradients.get(strokePaint.id)!.stops, 0.5).color
              : options.defaultStroke ?? '#17213B';
          const strokeAlpha = strokePaint?.kind === 'solid' ? strokePaint.opacity * nextStyle.strokeOpacity : nextStyle.strokeOpacity;
          const markerEnd = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)$/i.exec(attrs['marker-end'] ?? '')?.[1];
          const markerStart = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)$/i.exec(attrs['marker-start'] ?? '')?.[1];
          const endArrow = Boolean(markerEnd && markers.get(markerEnd)?.isArrow);
          const startArrow = Boolean(markerStart && markers.get(markerStart)?.isArrow);
          const width = Math.max(4, Math.hypot(p2.x - p1.x, p2.y - p1.y));
          const lineEl = elementInputSchema.parse(
            makeElement({
              id: freshId('svl'),
              type: 'line',
              name: (attrs.id || 'SVG 线段').slice(0, 80),
              text: '',
              connector: {
                start: { x: Math.round(p1.x * 100) / 100, y: Math.round(p1.y * 100) / 100 },
                end: { x: Math.round(p2.x * 100) / 100, y: Math.round(p2.y * 100) / 100 },
                endArrow,
                ...(startArrow ? { startArrow: true } : {}),
              },
              geometry: {
                x: (p1.x + p2.x - width) / 2,
                y: (p1.y + p2.y) / 2 - 2,
                width,
                height: 4,
                rotation: (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI,
              },
              style: {
                ...defaultStyle,
                fill: strokeColor,
                stroke: strokeColor,
                strokeOpacity: clamp01(strokeAlpha),
                strokeWidth: Math.max(1, scaledStrokeW || 1.5),
                opacity: nextStyle.opacity,
              },
            }),
          );
          generated.push({ element: lineEl, topGroupKey: topGroup?.key, topGroupName: topGroup?.name });
        }
        return;
      }

      // Native primitive rect / roundRect / ellipse when axis-aligned and unclipped and solid-filled
      const axis = !nextClips.length && (!fillPaint || fillPaint.kind !== 'url') ? isAxisAlignedMatrix(matrix) : null;
      if (axis && (node.tag === 'rect' || node.tag === 'circle' || node.tag === 'ellipse')) {
        let lx = 0, ly = 0, lw = 0, lh = 0, isRounded = false;
        if (node.tag === 'rect') {
          lx = parseLength(attrs.x, vb.width || 100, 0);
          ly = parseLength(attrs.y, vb.height || 100, 0);
          lw = parseLength(attrs.width, vb.width || 100, 0);
          lh = parseLength(attrs.height, vb.height || 100, 0);
          const rx = parseLength(attrs.rx, lw, 0);
          const ry = parseLength(attrs.ry, lh, rx);
          isRounded = rx > 0.5 || ry > 0.5;
        } else if (node.tag === 'circle') {
          const r = parseLength(attrs.r, 100, 0);
          lx = parseLength(attrs.cx, 100, 0) - r;
          ly = parseLength(attrs.cy, 100, 0) - r;
          lw = r * 2;
          lh = r * 2;
        } else {
          const rx = parseLength(attrs.rx, 100, 0);
          const ry = parseLength(attrs.ry, 100, 0);
          lx = parseLength(attrs.cx, 100, 0) - rx;
          ly = parseLength(attrs.cy, 100, 0) - ry;
          lw = rx * 2;
          lh = ry * 2;
        }

        const ww = lw * axis.scaleX;
        const wh = lh * axis.scaleY;
        if (ww >= 4 && wh >= 4) {
          const center = applyPoint(matrix, lx + lw / 2, ly + lh / 2);
          const hasFill = !fillPaint || fillPaint.kind !== 'none';
          const fillColor = fillPaint?.kind === 'solid' ? fillPaint.color : options.defaultFill ?? '#17213B';
          const fillAlpha = hasFill ? (fillPaint?.kind === 'solid' ? fillPaint.opacity : 1) * nextStyle.fillOpacity : 0;
          const hasStroke = Boolean(strokePaint && strokePaint.kind === 'solid' && scaledStrokeW > 0);
          const strokeColor = strokePaint?.kind === 'solid' ? strokePaint.color : fillColor;
          const strokeAlpha = hasStroke && strokePaint?.kind === 'solid' ? strokePaint.opacity * nextStyle.strokeOpacity : 1;

          if (hasFill || hasStroke) {
            const shapeType = node.tag === 'rect' ? (isRounded ? 'roundRect' : 'rect') : 'ellipse';
            const prim = elementInputSchema.parse(
              makeElement({
                id: freshId('svs'),
                type: shapeType,
                name: (attrs.id || (shapeType === 'ellipse' ? 'SVG 椭圆' : 'SVG 矩形')).slice(0, 80),
                text: '',
                geometry: {
                  x: Math.round((center.x - ww / 2) * 100) / 100,
                  y: Math.round((center.y - wh / 2) * 100) / 100,
                  width: Math.round(ww * 100) / 100,
                  height: Math.round(wh * 100) / 100,
                  rotation: Math.round(axis.rotationDeg * 100) / 100,
                },
                style: {
                  ...defaultStyle,
                  fill: fillColor,
                  fillOpacity: clamp01(fillAlpha),
                  stroke: strokeColor,
                  strokeOpacity: clamp01(strokeAlpha),
                  strokeWidth: hasStroke ? Math.round(scaledStrokeW * 100) / 100 : 0,
                  opacity: nextStyle.opacity,
                },
              }),
            );
            generated.push({ element: prim, topGroupKey: topGroup?.key, topGroupName: topGroup?.name });
          }
          return;
        }
      }

      if (fillPaint?.kind === 'url' && !gradients.has(fillPaint.id)) {
        throw new DocumentError(422, 'SVG_INVALID', `SVG 填充引用了未定义的渐变 #${fillPaint.id}`);
      }
      if (strokePaint?.kind === 'url' && !gradients.has(strokePaint.id)) {
        throw new DocumentError(422, 'SVG_INVALID', `SVG 描边引用了未定义的渐变 #${strokePaint.id}`);
      }

      const localSubpaths = shapeSubpathsInLocal(node, attrs);
      if (!localSubpaths.length) return;
      const localBounds = pathCommandsBounds(localSubpaths.map(s => s.commands));

      let worldSubpaths = localSubpaths.map(sp => ({
        commands: transformPathCommands(sp.commands, matrix),
        closed: sp.closed,
      }));

      const treatAsOpenStrokeOnly =
        (node.tag === 'line' || node.tag === 'polyline') ||
        (worldSubpaths.every(sp => !sp.closed) && fillPaint?.kind === 'none');

      const isPointInsideConvexCwRing = (pt: Point2D, ring: Point2D[]): boolean => {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len <= 1e-5) continue;
          if ((dx * (pt.y - a.y) - dy * (pt.x - a.x)) / len < -1e-3) return false;
        }
        return true;
      };

      const isConvexCwRing = (ring: Point2D[]): boolean =>
        ring.length >= 3 && signedRingArea(ring) > 1e-4 && ring.every(v => isPointInsideConvexCwRing(v, ring));

      const subpathsInsideSingleConvexClip = (
        subpaths: { commands: PathCommand[]; closed: boolean }[],
        clipLayer: Point2D[][],
      ): boolean => {
        if (clipLayer.length !== 1) return false;
        const ring = clipLayer[0];
        if (!isConvexCwRing(ring)) return false;
        for (const sp of subpaths) {
          for (const cmd of sp.commands) {
            if (cmd.type === 'Z') continue;
            if (!isPointInsideConvexCwRing({ x: cmd.x, y: cmd.y }, ring)) return false;
            if ((cmd.type === 'Q' || cmd.type === 'C') && !isPointInsideConvexCwRing({ x: cmd.x1, y: cmd.y1 }, ring)) {
              return false;
            }
            if (cmd.type === 'C' && !isPointInsideConvexCwRing({ x: cmd.x2, y: cmd.y2 }, ring)) {
              return false;
            }
          }
        }
        return true;
      };

      const effectiveClips = nextClips.length
        ? nextClips.filter(clipLayer => !subpathsInsideSingleConvexClip(worldSubpaths, clipLayer))
        : nextClips;

      if (effectiveClips.length) {
        if (treatAsOpenStrokeOnly) {
          let polylines = worldSubpaths
            .map(sp => flattenSubpathToRing(sp.commands, 14))
            .filter(pts => pts.length >= 2);
          for (const clipLayer of effectiveClips) {
            polylines = clipOpenPolylinesByRings(polylines, clipLayer);
            if (!polylines.length) break;
          }
          worldSubpaths = polylines.map(pts => ({
            commands: [
              { type: 'M' as const, x: pts[0].x, y: pts[0].y },
              ...pts.slice(1).map(p => ({ type: 'L' as const, x: p.x, y: p.y })),
            ],
            closed: false,
          }));
        } else {
          let subjectRings = normalizeRingSetOrientations(
            worldSubpaths.map(sp => flattenSubpathToRing(sp.commands, 14)).filter(r => r.length >= 3),
          );
          for (const clipLayer of effectiveClips) {
            subjectRings = booleanCombineRingSets(subjectRings, clipLayer, 'intersect');
            if (!subjectRings.length) break;
          }
          const compound = ringsToCompoundCommands(subjectRings);
          worldSubpaths = compound.length ? [{ commands: compound, closed: true }] : [];
        }
        if (!worldSubpaths.length) return;
      }

      const hasStroke = Boolean(strokePaint && strokePaint.kind !== 'none' && scaledStrokeW > 0);
      if (hasStroke && strokePaint?.kind === 'url') {
        warningsSet.add('SVG 文本或描边的线性渐变已降级为渐变中点纯色');
      }
      const strokeColor = strokePaint?.kind === 'solid'
        ? strokePaint.color
        : strokePaint?.kind === 'url' && gradients.has(strokePaint.id)
          ? sampleGradient(gradients.get(strokePaint.id)!.stops, 0.5).color
          : options.defaultStroke ?? '#17213B';
      const strokeAlpha = strokePaint?.kind === 'solid' ? strokePaint.opacity * nextStyle.strokeOpacity : nextStyle.strokeOpacity;

      // Gradient fill decomposition along true directed (x1,y1)->(x2,y2) vector into editable native vector bands
      if (fillPaint?.kind === 'url' && gradients.has(fillPaint.id)) {
        const grad = gradients.get(fillPaint.id)!;
        const bounds = pathCommandsBounds(worldSubpaths.map(s => s.commands));
        if (!bounds || !localBounds) return;
        warningsSet.add('SVG <linearGradient> 已分解为可编辑原生矢量色带组');

        const subjectRings = normalizeRingSetOrientations(
          worldSubpaths.map(s => flattenSubpathToRing(s.commands, 14)).filter(r => r.length >= 3),
        );
        if (!subjectRings.length) return;

        // Resolve gradient start/end in either objectBoundingBox [0..1]^2 or userSpaceOnUse local coordinates
        const isObb = grad.units === 'objectBoundingBox';
        const u1 = isObb ? parseLength(grad.rawX1, 1, 0) : parseLength(grad.rawX1, vb.width || 100, 0);
        const v1 = isObb ? parseLength(grad.rawY1, 1, 0) : parseLength(grad.rawY1, vb.height || 100, 0);
        const u2 = isObb ? parseLength(grad.rawX2, 1, 1) : parseLength(grad.rawX2, vb.width || 100, vb.width || 100);
        const v2 = isObb ? parseLength(grad.rawY2, 1, 0) : parseLength(grad.rawY2, vb.height || 100, 0);
        const du = u2 - u1;
        const dv = v2 - v1;
        const lenSq = du * du + dv * dv;

        const bandBudget = grad.stops.length > 1 && generated.length + 7 <= maxDecomposedElements ? 7 : 1;
        if (bandBudget === 1 || lenSq < 1e-9 || (isObb && (localBounds.width < 1e-6 || localBounds.height < 1e-6))) {
          const fallbackStop = sampleGradient(grad.stops, lenSq < 1e-9 ? 1 : 0.5);
          const el = normalizeVectorElementFromWorldPaths({
            id: freshId('svp'),
            name: attrs.id || `SVG ${node.tag}`,
            subpaths: worldSubpaths.map(s => ({ commands: s.commands, fill: true, stroke: hasStroke })),
            fillColor: fallbackStop.color,
            fillOpacity: fallbackStop.opacity * nextStyle.fillOpacity,
            strokeColor,
            strokeOpacity: strokeAlpha,
            strokeWidth: hasStroke ? scaledStrokeW : 0,
            opacity: nextStyle.opacity,
          });
          if (el) generated.push({ element: el, topGroupKey: topGroup?.key, topGroupName: topGroup?.name });
          return;
        }

        const gradGroup = topGroup ?? { key: `grp_${++topGroupCounter}`, name: (attrs.id || 'SVG 渐变图形').slice(0, 80) };

        // Map (t, s) in gradient parameter space to world coordinates
        const spanR = isObb
          ? 16
          : Math.max(localBounds.width, localBounds.height, Math.sqrt(lenSq)) * 4 + 100;
        const gradPointToWorld = (t: number, s: number): Point2D => {
          const gu = u1 + t * du - s * dv;
          const gv = v1 + t * dv + s * du;
          const lx = isObb ? localBounds.x + gu * localBounds.width : gu;
          const ly = isObb ? localBounds.y + gv * localBounds.height : gv;
          return applyPoint(matrix, lx, ly);
        };

        // Determine [tMin, tMax] over local bounding box corners so pad regions outside [0, 1] are covered
        const localCorners: Point2D[] = [
          { x: localBounds.x, y: localBounds.y },
          { x: localBounds.x + localBounds.width, y: localBounds.y },
          { x: localBounds.x + localBounds.width, y: localBounds.y + localBounds.height },
          { x: localBounds.x, y: localBounds.y + localBounds.height },
        ];
        let tMin = Infinity;
        let tMax = -Infinity;
        for (const c of localCorners) {
          const cu = isObb ? (c.x - localBounds.x) / localBounds.width : c.x;
          const cv = isObb ? (c.y - localBounds.y) / localBounds.height : c.y;
          const tVal = ((cu - u1) * du + (cv - v1) * dv) / lenSq;
          if (tVal < tMin) tMin = tVal;
          if (tVal > tMax) tMax = tVal;
        }

        const slices: { t0: number; t1: number; sampleT: number }[] = [];
        if (tMin < -1e-4) {
          slices.push({ t0: tMin - 0.05, t1: 0, sampleT: 0 });
        }
        const activeStart = Math.max(0, tMin);
        const activeEnd = Math.min(1, tMax);
        if (activeEnd - activeStart > 1e-4) {
          for (let b = 0; b < bandBudget; b++) {
            const ta = activeStart + ((activeEnd - activeStart) * b) / bandBudget;
            const tb = activeStart + ((activeEnd - activeStart) * (b + 1)) / bandBudget;
            slices.push({ t0: ta, t1: tb, sampleT: (ta + tb) / 2 });
          }
        }
        if (tMax > 1 + 1e-4) {
          slices.push({ t0: 1, t1: tMax + 0.05, sampleT: 1 });
        }

        const overlapPad = 0.01;
        slices.forEach((slice, bIdx) => {
          const s0 = slice.t0 - (bIdx > 0 ? overlapPad : 0.02);
          const s1 = slice.t1 + (bIdx < slices.length - 1 ? overlapPad : 0.02);
          const sliceQuad = ensureRingOrientation([
            gradPointToWorld(s0, -spanR),
            gradPointToWorld(s1, -spanR),
            gradPointToWorld(s1, spanR),
            gradPointToWorld(s0, spanR),
          ], true);
          if (sliceQuad.length < 3) return;
          const bandRings = booleanCombineRingSets(subjectRings, [sliceQuad], 'intersect');
          const bandCommands = ringsToCompoundCommands(bandRings);
          if (!bandCommands.length) return;
          const sampled = sampleGradient(grad.stops, slice.sampleT);
          const bandEl = normalizeVectorElementFromWorldPaths({
            id: freshId('svgb'),
            name: `${attrs.id || '渐变色带'} ${bIdx + 1}`,
            subpaths: [{ commands: bandCommands, fill: true, stroke: false }],
            fillColor: sampled.color,
            fillOpacity: sampled.opacity * nextStyle.fillOpacity,
            strokeColor: sampled.color,
            strokeOpacity: 0,
            strokeWidth: 0,
            opacity: nextStyle.opacity,
          });
          if (bandEl) generated.push({ element: bandEl, topGroupKey: gradGroup?.key, topGroupName: gradGroup?.name });
        });
        if (hasStroke) {
          const outlineEl = normalizeVectorElementFromWorldPaths({
            id: freshId('svgo'),
            name: `${attrs.id || '渐变描边'}`,
            subpaths: worldSubpaths.map(s => ({ commands: s.commands, fill: false, stroke: true })),
            fillColor: strokeColor,
            fillOpacity: 0,
            strokeColor,
            strokeOpacity: strokeAlpha,
            strokeWidth: scaledStrokeW,
            opacity: nextStyle.opacity,
          });
          if (outlineEl) generated.push({ element: outlineEl, topGroupKey: gradGroup?.key, topGroupName: gradGroup?.name });
        }
        return;
      }

      const hasFill = (!fillPaint || fillPaint.kind === 'solid') && node.tag !== 'polyline';
      const fillColor = fillPaint?.kind === 'solid' ? fillPaint.color : options.defaultFill ?? '#17213B';
      const fillAlpha = hasFill ? (fillPaint?.kind === 'solid' ? fillPaint.opacity : 1) * nextStyle.fillOpacity : 0;
      if (!hasFill && !hasStroke) return;

      const el = normalizeVectorElementFromWorldPaths({
        id: freshId('svp'),
        name: attrs.id || `SVG ${node.tag}`,
        subpaths: worldSubpaths.map(s => ({
          commands: s.commands,
          fill: hasFill && fillAlpha > 0,
          stroke: hasStroke,
        })),
        fillColor,
        fillOpacity: hasFill ? fillAlpha : 0,
        strokeColor,
        strokeOpacity: strokeAlpha,
        strokeWidth: hasStroke ? scaledStrokeW : 0,
        opacity: nextStyle.opacity,
      });
      if (el) generated.push({ element: el, topGroupKey: topGroup?.key, topGroupName: topGroup?.name });
    };

    visit(root, worldTransform, baseStyle, [], null, 0);
    return generated;
  };

  // If viewBox / dimensions were omitted, measure natural bounds first, then transform into targetBox
  if (vb.width <= 0 || vb.height <= 0) {
    const probe = collectStage([1, 0, 0, 1, 0, 0]);
    warningsSet.clear();
    if (!probe.length) {
      throw new DocumentError(422, 'SVG_EMPTY', 'SVG 中没有可导入的可见矢量图形或文本');
    }
    const minX = Math.min(...probe.map(p => p.element.geometry.x));
    const minY = Math.min(...probe.map(p => p.element.geometry.y));
    const maxX = Math.max(...probe.map(p => p.element.geometry.x + p.element.geometry.width));
    const maxY = Math.max(...probe.map(p => p.element.geometry.y + p.element.geometry.height));
    vb = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
  }

  const scale = Math.min(targetBox.width / vb.width, targetBox.height / vb.height);
  const offsetX = targetBox.x + (targetBox.width - vb.width * scale) / 2 - vb.x * scale;
  const offsetY = targetBox.y + (targetBox.height - vb.height * scale) / 2 - vb.y * scale;
  const rootMatrix: Matrix2D = [scale, 0, 0, scale, offsetX, offsetY];

  // Re-run with fresh IDs if we probed above
  const finalFactory = options.freshId ?? createLocalIdFactory();
  const prevFresh = options.freshId;
  options = { ...options, freshId: finalFactory };
  void prevFresh;

  const rawItems = collectStage(rootMatrix);
  if (!rawItems.length) {
    throw new DocumentError(422, 'SVG_EMPTY', 'SVG 中没有可导入的可见矢量图形或文本');
  }
  if (rawItems.length > maxElementsPerSlide) {
    throw new DocumentError(422, 'SVG_TOO_COMPLEX', `SVG 分解对象超过单页 ${maxElementsPerSlide} 个上限`);
  }

  const elements = rawItems.map(r => r.element);
  const groups: GroupInput[] = [];

  if (options.groupName && elements.length >= 2) {
    groups.push({
      id: finalFactory('grp'),
      name: options.groupName.slice(0, 100),
      objectIds: elements.map(e => e.id),
    });
  } else {
    // Emit contiguous, non-overlapping 1-level groups for top-level <g> clusters
    let i = 0;
    while (i < rawItems.length) {
      const key = rawItems[i].topGroupKey;
      if (!key) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < rawItems.length && rawItems[j].topGroupKey === key) j++;
      if (j - i >= 2) {
        groups.push({
          id: finalFactory('grp'),
          name: (rawItems[i].topGroupName || 'SVG 组合').slice(0, 100),
          objectIds: rawItems.slice(i, j).map(r => r.element.id),
        });
      }
      i = j;
    }
  }

  const minX = Math.min(...elements.map(e => e.geometry.x));
  const minY = Math.min(...elements.map(e => e.geometry.y));
  const maxX = Math.max(...elements.map(e => e.geometry.x + e.geometry.width));
  const maxY = Math.max(...elements.map(e => e.geometry.y + e.geometry.height));

  return {
    elements,
    groups,
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    viewBox: vb,
    warnings: [...warningsSet],
  };
}

/**
 * Detect whether clipboard text/HTML/MIME payload represents an intentional SVG document.
 */
export function extractSvgFromClipboardPayload(payload: { svg?: string; text?: string; html?: string }): string | null {
  if (payload.svg?.trim()) return payload.svg.trim();
  const trimmedText = payload.text?.trim() ?? '';
  if (trimmedText) {
    const stripped = trimmedText
      .replace(/^\uFEFF/, '')
      .replace(/^(?:<\?xml\b[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*)+/i, '');
    if (/^<svg[\s>]/i.test(stripped) && /<\/svg>\s*$/i.test(stripped)) {
      return trimmedText;
    }
  }
  const html = payload.html?.trim() ?? '';
  if (html && !/data-mappt-clipboard/i.test(html) && !/mso-|urn:schemas-microsoft-com:office/i.test(html)) {
    const svgMatch = /<svg\b[\s\S]*?<\/svg>/i.exec(html);
    if (svgMatch) {
      const outside = html
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?(?:html|head|body|meta|span|div)\b[^>]*>/gi, '')
        .replace(svgMatch[0], '')
        .trim();
      if (!outside) return svgMatch[0];
    }
  }
  return null;
}
