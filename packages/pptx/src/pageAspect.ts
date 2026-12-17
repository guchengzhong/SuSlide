import { DocumentError, geometryBounds, resolveEndpoint, resolveGeometry, type Bounds, type Element as DeckElement, type Slide } from '@suslide/document';
import { OfficeMatrix } from './officeXml.ts';
import type { PreservationIssue } from './roundtrip.ts';

export type PptxAspectRatio = '16:9' | '16:10' | '4:3';
export type PptxPageLayout = {
  aspect: PptxAspectRatio;
  matrix: OfficeMatrix;
  pageScale: number;
  physicalScale: number;
  bounds: Bounds;
  warning?: string;
};

const canvasWidth = 1280;
const canvasHeight = 720;
const emuPerPx = 9525;
const ratioTolerance = 0.01;
const boundsTolerance = 0.05;
const close = (a: number, b: number) => Math.abs(a - b) < 0.001;
const closeAngle = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180) < 0.001;

const supportedRatios: readonly [PptxAspectRatio, number][] = [
  ['16:9', 16 / 9],
  ['16:10', 16 / 10],
  ['4:3', 4 / 3],
];

export function detectPptxAspect(width: number, height: number): PptxAspectRatio | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  for (const [aspect, target] of supportedRatios) {
    if (Math.abs(ratio - target) <= ratioTolerance) return aspect;
  }
  return null;
}

export function pptxPageLayout(width: number, height: number): PptxPageLayout {
  const aspect = detectPptxAspect(width, height);
  if (!aspect) throw new DocumentError(422, 'PPTX_PAGE_SIZE', '当前直接导入支持 16:9、16:10 和 4:3 演示文稿');
  if (aspect === '16:9') {
    const pageScale = (canvasWidth * emuPerPx) / width;
    return {
      aspect,
      pageScale,
      physicalScale: width / (canvasWidth * emuPerPx),
      matrix: new OfficeMatrix().scale((canvasWidth * emuPerPx) / width, (canvasHeight * emuPerPx) / height),
      bounds: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
    };
  }
  const pageScale = (canvasHeight * emuPerPx) / height;
  const physicalScale = height / (canvasHeight * emuPerPx);
  const visibleWidth = (canvasHeight * width) / height;
  const x = (canvasWidth - visibleWidth) / 2;
  return {
    aspect,
    pageScale,
    physicalScale,
    matrix: new OfficeMatrix().translate(x, 0).scale(pageScale, pageScale),
    bounds: { x, y: 0, width: visibleWidth, height: canvasHeight },
    warning: `原稿页面比例为 ${aspect}；编辑器中内容已等比缩放并水平居中（左右留白），PDF 与标准导出为 16:9，保真导出保持原始 ${aspect} 比例`,
  };
}

function visualBounds(slide: Pick<Slide, 'elements'>, element: DeckElement): Bounds {
  if (element.type === 'line' && element.connector) {
    const start = resolveEndpoint(slide, element.connector.start);
    const end = resolveEndpoint(slide, element.connector.end);
    const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
    return { x, y, width: Math.max(start.x, end.x) - x, height: Math.max(start.y, end.y) - y };
  }
  return geometryBounds(resolveGeometry(slide, element));
}

function geometryChanged(oldSlide: Slide, before: DeckElement, slide: Slide, after: DeckElement): boolean {
  if (after.type === 'line' && after.connector && before.type === 'line' && before.connector) {
    const oldStart = resolveEndpoint(oldSlide, before.connector.start);
    const oldEnd = resolveEndpoint(oldSlide, before.connector.end);
    const nextStart = resolveEndpoint(slide, after.connector.start);
    const nextEnd = resolveEndpoint(slide, after.connector.end);
    return !close(oldStart.x, nextStart.x) || !close(oldStart.y, nextStart.y)
      || !close(oldEnd.x, nextEnd.x) || !close(oldEnd.y, nextEnd.y);
  }
  const prev = resolveGeometry(oldSlide, before), next = resolveGeometry(slide, after);
  return !close(prev.x, next.x) || !close(prev.y, next.y)
    || !close(prev.width, next.width) || !close(prev.height, next.height)
    || !closeAngle(prev.rotation, next.rotation);
}

export function sourceBoundsIssue(
  layout: PptxPageLayout,
  slide: Slide,
  element: DeckElement,
  oldSlide: Slide | undefined,
  before: DeckElement | undefined,
): PreservationIssue | undefined {
  if (layout.aspect === '16:9') return undefined;
  if (oldSlide && before && !geometryChanged(oldSlide, before, slide, element)) return undefined;
  const box = visualBounds(slide, element), page = layout.bounds;
  if (
    box.x < page.x - boundsTolerance ||
    box.y < page.y - boundsTolerance ||
    box.x + box.width > page.x + page.width + boundsTolerance ||
    box.y + box.height > page.y + page.height + boundsTolerance
  ) {
    return {
      slideId: slide.id,
      objectId: element.id,
      message: `此对象超出原稿 ${layout.aspect} 页面可视边界，保真导出会裁切留白区内容；请移回原页面范围或选择 SuSlide 标准导出`,
    };
  }
  return undefined;
}
