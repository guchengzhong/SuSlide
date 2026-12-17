import { DocumentError, type Deck } from '@suslide/document';

export const missingOfficePreviewPrefix = '预览暂不可用 · ';

export function markMissingOfficePreview(reason: string): string {
  return reason.startsWith(missingOfficePreviewPrefix)
    ? reason.slice(0, 300)
    : (missingOfficePreviewPrefix + reason).slice(0, 300);
}

export function isMissingOfficePreview(officeFallback: string | undefined): boolean {
  return Boolean(officeFallback?.startsWith(missingOfficePreviewPrefix));
}

export function officeFallbackReason(officeFallback: string): string {
  return officeFallback.startsWith(missingOfficePreviewPrefix)
    ? officeFallback.slice(missingOfficePreviewPrefix.length) || '原生对象预览暂不可用'
    : officeFallback;
}

export type MissingPreviewIssue = {
  slideId: string;
  slideNumber: number;
  slideName: string;
  objectId: string;
  objectName: string;
  reason: string;
  message: string;
};

const legacyMissingPreviewWarningPattern = /^第\s*(\d+)\s*页[：:](.+)的预览暂不可用[，,]已显示占位符(?:[；;].*)?$/;

export function sourcePlaceholderAssetIds(
  baseline: Deck,
  warnings: readonly string[] | null | undefined = [],
): Set<string> {
  const ids = new Set<string>();
  for (const slide of baseline.slides) {
    for (const element of slide.elements) {
      if (element.assetId && isMissingOfficePreview(element.officeFallback)) {
        ids.add(element.assetId);
      }
    }
  }
  if (ids.size > 0) return ids;

  const missingBySlide = new Map<number, Set<string>>();
  for (const warning of warnings ?? []) {
    if (typeof warning !== 'string') continue;
    const match = legacyMissingPreviewWarningPattern.exec(warning.trim());
    if (!match) continue;
    const slideNumber = Number(match[1]);
    const nativeName = match[2];
    if (!Number.isInteger(slideNumber) || slideNumber < 1 || !nativeName) continue;
    let names = missingBySlide.get(slideNumber);
    if (!names) {
      names = new Set<string>();
      missingBySlide.set(slideNumber, names);
    }
    names.add(`${nativeName} · 图片预览`);
    names.add(`${nativeName.trim()} · 图片预览`);
  }

  for (const [slideNumber, names] of missingBySlide) {
    const slide = baseline.slides[slideNumber - 1];
    if (!slide) continue;
    for (const element of slide.elements) {
      if (element.assetId && element.officeFallback && names.has(element.name)) {
        ids.add(element.assetId);
      }
    }
  }
  return ids;
}

export function missingPreviewIssues(
  deck: Deck,
  options: { includeHidden?: boolean; placeholderAssetIds?: ReadonlySet<string> } = {},
): MissingPreviewIssue[] {
  const includeHidden = options.includeHidden ?? true;
  const placeholderAssetIds = options.placeholderAssetIds;
  const issues: MissingPreviewIssue[] = [];
  for (const [index, slide] of deck.slides.entries()) {
    const slideNumber = index + 1;
    for (const element of slide.elements) {
      if (!includeHidden && element.hidden) continue;
      if (!element.assetId || !element.officeFallback) continue;
      const missing = placeholderAssetIds
        ? placeholderAssetIds.has(element.assetId)
        : isMissingOfficePreview(element.officeFallback);
      if (!missing) continue;
      const reason = officeFallbackReason(element.officeFallback);
      issues.push({
        slideId: slide.id,
        slideNumber,
        slideName: slide.name,
        objectId: element.id,
        objectName: element.name,
        reason,
        message: `第 ${slideNumber} 页 · ${element.name}：缺少原生预览（${reason}），导出将显示占位图`,
      });
    }
  }
  return issues;
}

export function countOfficePreviews(deck: Deck): { previewObjects: number; placeholderObjects: number } {
  let previewObjects = 0;
  let placeholderObjects = 0;
  for (const slide of deck.slides) {
    for (const element of slide.elements) {
      if (!element.officeFallback || !element.assetId) continue;
      if (isMissingOfficePreview(element.officeFallback)) placeholderObjects++;
      else previewObjects++;
    }
  }
  return { previewObjects, placeholderObjects };
}

export function assertExportPreviews(issues: MissingPreviewIssue[], format: 'pdf' | 'pptx'): void {
  if (!issues.length) return;
  const listed = issues.slice(0, 5).map(issue => `第 ${issue.slideNumber} 页“${issue.objectName}”`).join('、');
  const targets = issues.length > 5 ? `${listed}等 ${issues.length} 个对象` : listed;
  const consequence = format === 'pdf'
    ? '导出 PDF 会显示占位图'
    : '标准 PPTX 导出会丢失原生结构并显示占位图';
  throw new DocumentError(
    422,
    'EXPORT_MISSING_PREVIEW',
    `文稿包含缺少原生预览的对象（${targets}），${consequence}，请确认后再下载`,
    issues,
  );
}
