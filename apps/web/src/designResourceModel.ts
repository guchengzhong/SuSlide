import {
  compileNativeIllustration,
  nativeIllustrationCatalog,
  nativeIllustrationCategoryLabels,
  resolveEndpoint,
  searchNativeIllustrations,
  type Deck,
  type Element,
  type ElementInput,
  type GroupInput,
  type NativeIllustrationCategory,
  type NativeIllustrationMeta,
  type Slide,
} from '@suslide/document';

export type DesignResourceKindFilter = 'all' | NativeIllustrationMeta['kind'];
export type DesignResourceCategoryFilter = 'all' | NativeIllustrationCategory;

export const DESIGN_RESOURCE_KIND_TABS: ReadonlyArray<{ id: DesignResourceKindFilter; label: string }> = [
  { id: 'all', label: '全部资源' },
  { id: 'diagram', label: '科研图示' },
  { id: 'icon', label: '原生图标' },
];

export const DESIGN_RESOURCE_CATEGORY_TABS: ReadonlyArray<{ id: DesignResourceCategoryFilter; label: string }> = [
  { id: 'all', label: '全部分类' },
  { id: 'research', label: nativeIllustrationCategoryLabels.research },
  { id: 'system', label: nativeIllustrationCategoryLabels.system },
  { id: 'data', label: nativeIllustrationCategoryLabels.data },
  { id: 'general', label: nativeIllustrationCategoryLabels.general },
];

export const DESIGN_RESOURCE_CATEGORY_LABELS: Record<NativeIllustrationCategory, string> =
  nativeIllustrationCategoryLabels;

export type ResourceColorPreset = {
  id: string;
  label: string;
  color: string;
  accent: string;
};

export const RESOURCE_COLOR_PRESETS: ReadonlyArray<ResourceColorPreset> = [
  { id: 'academic-blue', label: '学术蓝青', color: '#1D4ED8', accent: '#0D9488' },
  { id: 'indigo-amber', label: '靛蓝琥珀', color: '#4338CA', accent: '#D97706' },
  { id: 'teal-coral', label: '青绿朱砂', color: '#0F766E', accent: '#EA580C' },
  { id: 'slate-crimson', label: '石墨绯红', color: '#334155', accent: '#DC2626' },
];

function normalizeHex(input: string | undefined, fallback: string): string {
  if (!input) return fallback;
  const trimmed = input.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  return fallback;
}

function deriveHarmoniousAccent(primaryHex: string): string {
  const hex = normalizeHex(primaryHex, '#2563EB').slice(1);
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  // Cool blue/indigo -> teal-emerald or warm amber contrast; warm/red -> royal blue; teal/green -> indigo/orange.
  if (b >= r + 35 && b >= g) return '#0D9488';
  if (g >= r + 20 && g >= b) return '#D97706';
  if (r >= b + 35) return '#2563EB';
  return '#0EA5E9';
}

export function resolveDefaultResourceColors(deck?: Pick<Deck, 'theme'>): { color: string; accent: string } {
  const themeAccent = normalizeHex(deck?.theme?.colors.accent, '#1D4ED8');
  return {
    color: themeAccent,
    accent: deriveHarmoniousAccent(themeAccent),
  };
}

export function filterDesignResources(options: {
  query?: string;
  kind?: DesignResourceKindFilter;
  category?: DesignResourceCategoryFilter;
}): NativeIllustrationMeta[] {
  const kind = options.kind && options.kind !== 'all' ? options.kind : undefined;
  const category = options.category && options.category !== 'all' ? options.category : undefined;
  const query = options.query?.trim() ?? '';
  if (!query && !kind && !category) {
    return [...nativeIllustrationCatalog];
  }
  return searchNativeIllustrations(query, { kind, category });
}

export function computeIllustrationInsertPlacement(
  meta: NativeIllustrationMeta,
  slide: Pick<Slide, 'elements'>,
): { x: number; y: number; width: number; height: number } {
  const marginX = 36;
  const marginY = 40;
  const maxWidth = 1280 - marginX * 2;
  const maxHeight = 720 - marginY * 2;
  const width = Math.min(maxWidth, Math.max(meta.minSize.width, meta.defaultSize.width));
  const height = Math.min(maxHeight, Math.max(meta.minSize.height, meta.defaultSize.height));

  const baseX = Math.round((1280 - width) / 2);
  const baseY = meta.kind === 'diagram'
    ? Math.round((720 - height) / 2 + 18)
    : Math.round((720 - height) / 2);

  const clampX = (v: number) => Math.max(marginX, Math.min(1280 - marginX - width, Math.round(v)));
  const clampY = (v: number) => Math.max(marginY, Math.min(720 - marginY - height, Math.round(v)));

  for (let step = 0; step < 7; step += 1) {
    const candidateX = clampX(baseX + step * 24);
    const candidateY = clampY(baseY + step * 24);
    const collidesOrigin = slide.elements.some(
      el => Math.abs(el.geometry.x - candidateX) < 12 && Math.abs(el.geometry.y - candidateY) < 12,
    );
    if (!collidesOrigin) {
      return { x: candidateX, y: candidateY, width, height };
    }
  }

  return { x: clampX(baseX), y: clampY(baseY), width, height };
}

export function buildDesignResourceClipboardPayload(
  meta: NativeIllustrationMeta,
  deck: Pick<Deck, 'theme'>,
  slide: Pick<Slide, 'background' | 'elements'>,
  options?: { color?: string; accent?: string; labels?: string[] },
): {
  elements: ElementInput[];
  groups: GroupInput[];
  placement: { x: number; y: number; width: number; height: number };
} {
  const placement = computeIllustrationInsertPlacement(meta, slide);
  const defaults = resolveDefaultResourceColors(deck);
  const color = normalizeHex(options?.color, defaults.color);
  const accent = normalizeHex(options?.accent, defaults.accent);
  const compiled = compileNativeIllustration(
    {
      id: meta.id,
      ...placement,
      color,
      accent,
      ...(options?.labels && options.labels.length > 0 ? { labels: options.labels } : {}),
    },
    {
      theme: deck.theme,
      slideBackground: slide.background,
    },
  );
  return {
    elements: compiled.elements,
    groups: compiled.groups,
    placement,
  };
}

export type ThumbBoxPrimitive = {
  kind: 'box';
  id: string;
  shape: 'rect' | 'roundRect' | 'ellipse' | 'text';
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  rotation: number;
  fill: string;
  fillOpacity: number;
  stroke: string;
  strokeOpacity: number;
  strokeWidthPx: number;
  opacity: number;
  text: string;
  textColor: string;
  fontSizePx: number;
  bold: boolean;
  align: 'left' | 'center' | 'right';
  valign: 'top' | 'middle' | 'bottom';
  borderRadiusPx: string;
};

export type ThumbLinePrimitive = {
  kind: 'line';
  id: string;
  leftPct: number;
  topPct: number;
  lengthPct: number;
  angleDeg: number;
  stroke: string;
  opacity: number;
  strokeWidthPx: number;
  startArrow: boolean;
  endArrow: boolean;
};

export type ThumbPrimitive = ThumbBoxPrimitive | ThumbLinePrimitive;

export type CompiledResourceThumbnail = {
  aspectWidth: number;
  aspectHeight: number;
  background: string;
  primitives: ThumbPrimitive[];
};

export function compileResourceThumbnailModel(
  meta: NativeIllustrationMeta,
  deck: Pick<Deck, 'theme'>,
  slide: Pick<Slide, 'background'>,
  colors: { color: string; accent: string },
  displayWidthPx?: number,
): CompiledResourceThumbnail {
  const W = meta.defaultSize.width;
  const H = meta.defaultSize.height;
  const targetPx = displayWidthPx ?? (meta.kind === 'diagram' ? 280 : 84);
  const scale = targetPx / W;

  const compiled = compileNativeIllustration(
    {
      id: meta.id,
      x: 0,
      y: 0,
      width: W,
      height: H,
      color: normalizeHex(colors.color, '#1D4ED8'),
      accent: normalizeHex(colors.accent, '#0D9488'),
    },
    {
      theme: deck.theme,
      slideBackground: slide.background,
    },
  );

  const virtualSlide: Pick<Slide, 'elements'> = {
    elements: compiled.elements as Element[],
  };

  const primitives: ThumbPrimitive[] = compiled.elements.map(el => {
    const g = el.geometry;
    const s = el.style;
    if (el.type === 'line') {
      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      if (el.connector) {
        const p1 = resolveEndpoint(virtualSlide, el.connector.start);
        const p2 = resolveEndpoint(virtualSlide, el.connector.end);
        x1 = p1.x;
        y1 = p1.y;
        x2 = p2.x;
        y2 = p2.y;
      } else {
        const cx = g.x + g.width / 2;
        const cy = g.y + g.height / 2;
        const rad = ((g.rotation ?? 0) * Math.PI) / 180;
        const half = g.width / 2;
        x1 = cx - Math.cos(rad) * half;
        y1 = cy - Math.sin(rad) * half;
        x2 = cx + Math.cos(rad) * half;
        y2 = cy + Math.sin(rad) * half;
      }
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      return {
        kind: 'line',
        id: el.id,
        leftPct: (x1 / W) * 100,
        topPct: (y1 / H) * 100,
        lengthPct: (len / W) * 100,
        angleDeg,
        stroke: s.stroke,
        opacity: (s.opacity ?? 1) * (s.strokeOpacity ?? 1),
        strokeWidthPx: Math.max(1.25, Math.min(3.2, (s.strokeWidth || 1.8) * scale * 1.15)),
        startArrow: Boolean(el.connector?.startArrow),
        endArrow: Boolean(el.connector?.endArrow),
      };
    }

    const borderRadiusPx =
      el.type === 'ellipse'
        ? '999px'
        : el.type === 'roundRect'
          ? `${Math.max(2, Math.round(Math.min(g.width, g.height) * scale * 0.18))}px`
          : '0px';

    return {
      kind: 'box',
      id: el.id,
      shape: el.type === 'ellipse' || el.type === 'roundRect' || el.type === 'text' ? el.type : 'rect',
      leftPct: (g.x / W) * 100,
      topPct: (g.y / H) * 100,
      widthPct: (g.width / W) * 100,
      heightPct: (g.height / H) * 100,
      rotation: g.rotation ?? 0,
      fill: s.fill,
      fillOpacity: s.fillOpacity ?? (el.type === 'text' ? 0 : 1),
      stroke: s.stroke,
      strokeOpacity: s.strokeOpacity ?? 1,
      strokeWidthPx: s.strokeWidth > 0 ? Math.max(1, Math.min(2.6, s.strokeWidth * scale * 1.1)) : 0,
      opacity: s.opacity ?? 1,
      text: el.text ?? '',
      textColor: s.color,
      fontSizePx: Math.max(7, Math.round((s.fontSizePt || 12) * 1.333 * scale)),
      bold: Boolean(s.bold),
      align: s.align ?? 'center',
      valign: s.valign ?? 'middle',
      borderRadiusPx,
    };
  });

  return {
    aspectWidth: W,
    aspectHeight: H,
    background: slide.background || '#FFFFFF',
    primitives,
  };
}
