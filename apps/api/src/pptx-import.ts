import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DocumentError, idSchema, type Deck } from '@suslide/document';
import { maxPptxFileBytes } from '../../../packages/pptx/src/fileFormat.ts';
import { importPptx } from '../../../packages/pptx/src/import.ts';
import { countOfficePreviews } from '../../../packages/pptx/src/officePreview.ts';
import { assertWorkspace, type Access } from './auth.ts';
import { pptxPreview } from './pptx-preview.ts';
import { findPptxImport, getPptxImportWarnings, pool, savePptxImport } from './store.ts';

const metadata = z.object({
  name: z.string().min(1).max(200).regex(/\.pptx$/i),
  workspaceId: idSchema,
  idempotencyKey: idSchema,
});
const jsonRequest = metadata.extend({ data: z.string().max(35_000_000).regex(/^[A-Za-z0-9+/]*={0,2}$/) });
type ImportInput = z.infer<typeof metadata> & { data: string | Buffer };
export function readImportRequest(body: unknown, headers: Record<string, string | string[] | undefined>): ImportInput {
  if (!Buffer.isBuffer(body)) return jsonRequest.parse(body);
  if (body.length > maxPptxFileBytes) throw new DocumentError(422, 'INVALID_PPTX', '请选择 25 MB 以内的 PPTX 文件');
  let name = headers['x-mappt-filename'];
  if (typeof name === 'string') {
    try { name = decodeURIComponent(name); }
    catch { throw new DocumentError(422, 'INVALID_INPUT', '文件名格式不正确'); }
  }
  return { ...metadata.parse({ name, workspaceId: headers['x-mappt-workspace'], idempotencyKey: headers['idempotency-key'] }), data: body };
}

async function prepare(data: Buffer, name: string, native: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  const preview = pptxPreview(data, native);
  let closing: Promise<void> | undefined;
  const close = () => closing ??= preview.close();
  const disconnected = () => { void close().catch(() => {}); };
  signal.addEventListener('abort', disconnected, { once: true });
  try {
    const id = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20);
    const parsed = await importPptx(data, {
      deckId: id('deck'), sourceId: id('source'), title: name.replace(/\.pptx$/i, '').slice(0, 150) || '导入的演示',
      name, render: preview.render, cancelled: () => signal.aborted,
    });
    parsed.source.warnings.push(...preview.placeholders.map(label => label + '的预览暂不可用，已显示占位符；原生内容保留'));
    return { ...parsed, ...countOfficePreviews(parsed.deck) };
  } finally {
    signal.removeEventListener('abort', disconnected);
    await close();
  }
}

type ImportWork = { ready: ReturnType<typeof prepare>; controller: AbortController; users: number };
const preparing = new Map<string, ImportWork>();

async function duplicateResult(deck: Deck) {
  const warnings = deck.pptxSource ? await getPptxImportWarnings(deck.pptxSource.id) : [];
  return { deck, warnings, ...countOfficePreviews(deck), duplicate: true };
}
export async function importPresentation(input: ImportInput, access: Access, signal: AbortSignal) {
  await assertWorkspace(pool, input.workspaceId, access, 'edit');
  const data = typeof input.data === 'string' ? Buffer.from(input.data, 'base64') : input.data;
  const hash = createHash('sha256').update(data).update(JSON.stringify([input.name, input.workspaceId])).digest('hex');
  const previous = await findPptxImport(access, input.idempotencyKey, hash);
  if (previous) return duplicateResult(previous);
  signal.throwIfAborted();
  const key = JSON.stringify([access.actor.id, input.idempotencyKey, hash]);
  let work = preparing.get(key);
  if (!work) {
    const controller = new AbortController();
    work = { controller, users: 0, ready: prepare(data, input.name, access.user.id === 'local-editor', controller.signal) };
    preparing.set(key, work);
  }
  const shared = work;
  shared.users++;
  let attached = true;
  const release = () => {
    if (!attached) return;
    attached = false;
    if (--shared.users === 0) {
      preparing.delete(key);
      shared.controller.abort();
    }
  };
  let disconnect!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    disconnect = () => { release(); reject(signal.reason); };
    signal.addEventListener('abort', disconnect, { once: true });
  });
  try {
    const parsed = await Promise.race([shared.ready, aborted]);
    signal.throwIfAborted();
    // Each connection keeps its own session and transaction cancellation checks.
    const { deck, duplicate } = await savePptxImport(parsed.deck, parsed.assets, data, parsed.source,
      input.workspaceId, input.idempotencyKey, hash, access, () => signal.aborted);
    if (duplicate) return duplicateResult(deck);
    return { deck, warnings: parsed.source.warnings, previewObjects: parsed.previewObjects,
      placeholderObjects: parsed.placeholderObjects };
  } finally {
    signal.removeEventListener('abort', disconnect);
    release();
  }
}
