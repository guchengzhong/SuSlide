import type { Deck } from '@suslide/document';

export type ExportFormat = 'pptx' | 'pdf';
export type ExportMode = 'preserve' | 'standard';

export type ExportChoice = {
  deck: Deck;
  format: ExportFormat;
  kind: 'preservation' | 'missingPreview';
  issues: string[];
};

type ExportErrorDetail = {
  message?: string;
  slideId?: string;
  slideNumber?: number;
  objectId?: string;
  objectName?: string;
};

type ExportErrorBody = {
  code?: string;
  message?: string;
  details?: unknown;
};

export function exportDownloadUrl(
  deck: Pick<Deck, 'id' | 'revision'>,
  format: ExportFormat = 'pptx',
  mode: ExportMode = 'preserve',
  confirmMissingPreview = false,
): string {
  const query = new URLSearchParams({ revision: String(deck.revision) });
  if (format === 'pptx') query.set('mode', mode);
  if (confirmMissingPreview) query.set('confirmMissingPreview', 'true');
  return `/api/decks/${deck.id}/export.${format}?${query.toString()}`;
}

export function resolveExportFailure(
  target: Deck,
  format: ExportFormat,
  mode: ExportMode,
  confirmMissingPreview: boolean,
  status: number,
  body: ExportErrorBody,
): { choice?: ExportChoice; error?: string } {
  if (status === 422 && body.code === 'EXPORT_MISSING_PREVIEW' && !confirmMissingPreview) {
    const details = Array.isArray(body.details) ? (body.details as ExportErrorDetail[]) : [];
    const issues = details.length
      ? details.map(d => {
          const page = target.slides.find(s => s.id === d.slideId);
          const pageNumber = typeof d.slideNumber === 'number' ? d.slideNumber : page ? target.slides.indexOf(page) + 1 : undefined;
          const objectName = typeof d.objectName === 'string' ? d.objectName : page?.elements.find(e => e.id === d.objectId)?.name;
          const prefix = pageNumber ? `第 ${pageNumber} 页${objectName ? ' · ' + objectName : ''}：` : '';
          const message = d.message ?? body.message ?? '缺少原生预览';
          return pageNumber && !message.startsWith(`第 ${pageNumber} 页`) ? prefix + message : message;
        })
      : [body.message ?? '文稿包含缺少原生预览的对象'];
    return { choice: { deck: target, format, kind: 'missingPreview', issues } };
  }
  if (format === 'pptx' && mode === 'preserve' && target.pptxSource && status === 422) {
    const issues = Array.isArray(body.details)
      ? (body.details as ExportErrorDetail[]).map(d => {
          const page = target.slides.find(s => s.id === d.slideId);
          const object = page?.elements.find(e => e.id === d.objectId);
          return `${page ? `第 ${target.slides.indexOf(page) + 1} 页${object ? ' · ' + object.name : ''}：` : ''}${d.message ?? body.message ?? '部分修改需要标准导出'}`;
        })
      : [body.message ?? '部分修改需要标准导出'];
    return { choice: { deck: target, format: 'pptx', kind: 'preservation', issues } };
  }
  return { error: body.message || '导出失败' };
}

export function exportChoiceDialog(choice: ExportChoice) {
  if (choice.kind === 'missingPreview') {
    return {
      title: '部分对象缺少原生预览',
      description: choice.format === 'pdf'
        ? '上述对象在导入时未生成原生预览，导出 PDF 会显示占位图，不包含原始 Office 内容。如需保留完整原生内容，可返回文稿使用“导出 PPTX”保真导出。'
        : '上述对象在导入时未生成原生预览，标准导出会用占位图替代原始 Office 结构。也可以返回文稿撤销不支持保真回写的修改，再使用保真导出。',
      confirmLabel: choice.format === 'pdf' ? '确认导出 PDF' : '确认导出标准 PPTX',
      nextFormat: choice.format,
      nextMode: (choice.format === 'pptx' ? 'standard' : 'preserve') as ExportMode,
      confirmMissingPreview: true,
    };
  }
  return {
    title: '部分修改需要标准导出',
    description: '标准导出使用 SuSlide 当前可编辑内容与图片预览，复杂原生对象和未支持的 Office 特性可能无法保留。也可以返回文稿撤销这些修改，再使用保真导出。',
    confirmLabel: '按当前效果标准导出',
    nextFormat: 'pptx' as ExportFormat,
    nextMode: 'standard' as ExportMode,
    confirmMissingPreview: false,
  };
}
