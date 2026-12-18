import { maxPptxFileBytes } from '../../../packages/pptx/src/fileFormat.ts';

type DocumentFile = Pick<File, 'name' | 'size'>;
type Transfer = {
  files: ArrayLike<DocumentFile>;
  types: readonly string[];
  items: ArrayLike<Pick<DataTransferItem, 'kind'>>;
};
const singleFileMessage = '请一次拖入一份 PPTX 文件';

export function pptxFileError(files: ArrayLike<DocumentFile>): string {
  if (files.length !== 1) return singleFileMessage;
  const file = files[0];
  if (!/\.pptx$/i.test(file.name)) return '仅支持 .pptx 格式，请先将文件另存为 PPTX';
  if (!file.size) return '文件为空，请重新选择 PPTX 文件';
  if (file.size > maxPptxFileBytes) return '请选择 25 MB 以内的 PPTX 文件';
  return '';
}

export function isFileDrag(data: Transfer): boolean {
  return data.files.length > 0 || data.types.includes('Files');
}

// Before drop, browsers often hide files and expose only the transfer types.
// Validate names and sizes again when the actual FileList becomes available.
export function pptxDragError(data: Transfer, dropping: boolean): string {
  if (dropping || data.files.length) return pptxFileError(data.files);
  const fileCount = Array.from(data.items).filter(item => item.kind === 'file').length;
  return fileCount > 1 ? singleFileMessage : '';
}
