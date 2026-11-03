import { z } from 'zod';
import { elementInputSchema, groupInputSchema, maxElementsPerSlide, type ElementInput, type GroupInput } from '@mappt/document';

export type ObjectClipboard = { elements: ElementInput[]; groups: GroupInput[] };
export const objectMime = 'application/x-mappt-elements+json';
const schema = z.object({ version: z.literal(1), elements: z.array(elementInputSchema).min(1).max(maxElementsPerSlide), groups: z.array(groupInputSchema).max(150) }).superRefine((v, ctx) => {
  const ids = new Set(v.elements.map(e => e.id));
  if (ids.size !== v.elements.length || v.groups.some(g => g.objectIds.some(id => !ids.has(id)))) ctx.addIssue({ code: 'custom', message: '剪贴板对象引用无效' });
});
export function clipboardFormats(source: ObjectClipboard) {
  const json = JSON.stringify({ version: 1, ...source });
  const escaped = json.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const text = source.elements.map(e => e.text || e.name).join('\n');
  return { [objectMime]: json, 'text/html': `<span data-mappt-clipboard="${escaped}">${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`, 'text/plain': text };
}
export type PasteData = { objects: string; html: string; text: string; files: File[] };
export function snapshotClipboard(data: DataTransfer): PasteData {
  return { objects: data.getData(objectMime), html: data.getData('text/html'), text: data.getData('text/plain'), files: Array.from(data.files) };
}
export function readObjects(data: PasteData): ObjectClipboard | null {
  let json = data.objects;
  if (!json && data.html) json = new DOMParser().parseFromString(data.html, 'text/html').querySelector('[data-mappt-clipboard]')?.getAttribute('data-mappt-clipboard') ?? '';
  if (!json) return null;
  if (json.length > 2_000_000) throw new Error('复制内容过大，请减少所选对象');
  try { return schema.parse(JSON.parse(json)); }
  catch { throw new Error('剪贴板内容无效，请重新复制对象'); }
}
export async function readSystemClipboard(): Promise<PasteData> {
  const result: PasteData = { objects: '', html: '', text: '', files: [] };
  for (const item of await navigator.clipboard.read()) for (const type of item.types) {
    if (['image/png', 'image/jpeg'].includes(type)) result.files.push(new File([await item.getType(type)], '剪贴板图片.png', { type }));
    if (type === 'text/html') result.html = await (await item.getType(type)).text();
    if (type === 'text/plain') result.text = await (await item.getType(type)).text();
  }
  return result;
}
export const nativeTextTarget = (target: EventTarget | null) => target instanceof HTMLElement && Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]'));
export async function imageUpload(file: File) {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('请选择 5 MB 以内的 PNG 或 JPEG 图片');
  const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
  return { name: (file.name || '剪贴板图片').slice(0, 200), mime: file.type, data };
}
// Compare the browser image with the host preview before using host-native objects.
export async function previewSignature(file: File) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas'); canvas.width = 5; canvas.height = 5;
    const context = canvas.getContext('2d', { willReadFrequently: true })!; context.imageSmoothingEnabled = false;
    for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) context.drawImage(image, Math.floor(image.width*x/6), Math.floor(image.height*y/6), 1, 1, x-1, y-1, 1, 1);
    return { width: image.width, height: image.height, pixels: Array.from(context.getImageData(0,0,5,5).data) };
  } finally { image.close(); }
}
