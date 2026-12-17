import { maxPptxFileBytes } from './fileFormat.ts';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import JSZip, { type JSZipObject } from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { DocumentError } from '@suslide/document';
import { readOfficeEntry, xmlElements } from './officeXml.ts';

export const ns = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
};
export function parseXml(text: string): Document {
  if (text.length > 5_000_000 || /<!DOCTYPE|<!ENTITY/i.test(text)) throw new DocumentError(422, 'INVALID_PPTX_XML', 'PPTX XML 过大或包含不支持的实体声明');
  try {
    return new DOMParser({ onError: level => { if (level !== 'warning') throw new Error('Invalid XML'); } }).parseFromString(text, 'application/xml') as unknown as Document;
  } catch { throw new DocumentError(422, 'INVALID_PPTX_XML', 'PPTX 中的 XML 已损坏'); }
}
export const serializeXml = (node: Node) => new XMLSerializer().serializeToString(node as never);
export async function readXml(zip: JSZip, name: string): Promise<Document> {
  const entry = zip.file(name);
  if (!entry) throw new DocumentError(422, 'PPTX_PART_MISSING', 'PPTX 缺少必要部件', { part: name });
  const bytes=await readOfficeEntry(entry,5_000_000);
  return parseXml(new TextDecoder(bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8').decode(bytes));
}
export function relationshipPath(part: string) { return part ? path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels') : '_rels/.rels'; }
export function resolvePart(part: string, target: string) {
  if (/^[a-z][a-z\d+.-]*:|[?#\\]/i.test(target)) throw new DocumentError(422, 'INVALID_PPTX_RELATION', 'PPTX 内部资源关系无效');
  let decoded: string;
  try { decoded = decodeURIComponent(target); } catch { throw new DocumentError(422, 'INVALID_PPTX_RELATION', 'PPTX 资源路径编码无效'); }
  const resolved = path.posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(part), decoded));
  if (resolved.startsWith('../') || resolved === '..' || resolved.includes('\\') || resolved.includes('\0')) throw new DocumentError(422, 'INVALID_PPTX_RELATION', 'PPTX 资源路径超出文稿');
  return resolved;
}
export type Relationship = { id: string; type: string; target: string; external: boolean };
export async function relationships(zip: JSZip, part: string): Promise<Relationship[]> {
  const name = relationshipPath(part);
  if (!zip.file(name)) return [];
  const doc = await readXml(zip, name);
  const result=xmlElements(doc.documentElement).map(e => ({ id: e.getAttribute('Id')!, type: e.getAttribute('Type')!, target: e.getAttribute('Target')!, external: e.getAttribute('TargetMode') === 'External' }));
  if(result.some(r=>!r.id||!r.type||!r.target)||new Set(result.map(r=>r.id)).size!==result.length)throw new DocumentError(422,'INVALID_PPTX_RELATION','PPTX 资源关系缺失字段或编号重复');
  return result;
}
export async function loadPptx(data: Uint8Array) {
  if (data.byteLength > maxPptxFileBytes || data[0] !== 80 || data[1] !== 75) throw new DocumentError(422, 'INVALID_PPTX', '请选择 25 MB 以内的 PPTX 文件');
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(data); } catch { throw new DocumentError(422, 'INVALID_PPTX', '文件不是有效的 PPTX 压缩包'); }
  const entries = Object.values(zip.files);
  if (entries.length > 5000 || entries.reduce((sum, f) => sum + ((f as any)._data?.uncompressedSize ?? 0), 0) > 100 * 1024 * 1024) throw new DocumentError(422, 'PPTX_LIMIT', 'PPTX 解压后的内容超出支持范围');
  if (entries.some(f => f.name.startsWith('/') || f.name.includes('\\') || f.name.includes('\0') || (f as any).unsafeOriginalName && (f as any).unsafeOriginalName !== f.name)) throw new DocumentError(422, 'INVALID_PPTX', 'PPTX 包含无效资源路径');
  if (entries.some(f => /(?:vbaProject|activeX)/i.test(f.name))) throw new DocumentError(422, 'PPTX_ACTIVE_CONTENT', '暂不支持带宏或 ActiveX 控件的演示文稿');
  for(const entry of entries)if(!entry.dir){
    try{const info=(entry as any)._data,bytes=await readOfficeEntry(entry,info.uncompressedSize);if(bytes.byteLength!==info.uncompressedSize||(crc32(bytes)>>>0)!==(info.crc32>>>0))throw new Error('Invalid ZIP checksum')}
    catch(error){if(error instanceof DocumentError)throw error;throw new DocumentError(422,'INVALID_PPTX','PPTX 部件的长度或校验和无效')}
  }
  for(const entry of entries.filter(e=>!e.dir&&e.name.endsWith('.rels'))){
    const owner=entry.name==='_rels/.rels'?'':path.posix.join(path.posix.dirname(path.posix.dirname(entry.name)),path.posix.basename(entry.name).slice(0,-5));
    for(const relationship of await relationships(zip,owner))if(!relationship.external){const target=resolvePart(owner,relationship.target);if(!zip.file(target))throw new DocumentError(422,'PPTX_PART_MISSING','PPTX 缺少关联资源',{part:target})}
  }
  await readXml(zip, '[Content_Types].xml');
  return zip;
}

export async function referenceCount(zip: JSZip, target: string, known: WeakMap<JSZipObject, string[]>) {
  let count = 0;
  for (const entry of zip.file(/\.rels$/)) {
    let targets = known.get(entry);
    if (!targets) {
      const name = entry.name;
      const owner = name === '_rels/.rels' ? '' : path.posix.join(path.posix.dirname(path.posix.dirname(name)), path.posix.basename(name).slice(0, -5));
      targets = (await relationships(zip, owner)).filter(r => !r.external).map(r => resolvePart(owner, r.target));
      known.set(entry, targets);
    }
    for (const part of targets) if (part === target) count++;
  }
  return count;
}
