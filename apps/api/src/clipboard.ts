import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { DocumentError } from '@suslide/document';
import { z } from 'zod';
import type { Access } from './auth.ts';

const inputSchema = z.object({ text: z.string().max(10000).default(''), empty: z.boolean().default(false), image: z.boolean().default(true), preview: z.object({ width: z.number().int().positive().max(40000000), height: z.number().int().positive().max(40000000), pixels: z.array(z.number().int().min(0).max(255)).length(100) }).optional(),
  render: z.object({ snapshot: z.string().regex(/^[a-f0-9]{64}$/), count: z.number().int().min(1).max(300), objects: z.array(z.object({ path: z.array(z.number().int().min(0).max(299)).min(1).max(8), hideText: z.boolean() })).min(1).max(100) }).optional() });
const script = Buffer.from(readFileSync(new URL('./office-preview.ps1', import.meta.url), 'utf8') + readFileSync(new URL('./clipboard.ps1', import.meta.url), 'utf8'), 'utf16le').toString('base64');
const executable = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
type Host = { child: ChildProcessWithoutNullStreams; buffer: string; idle?: NodeJS.Timeout; pending?: { resolve: (value: any) => void; timer: NodeJS.Timeout } };
let host: Host | undefined, queue = Promise.resolve();
export function stopNativeClipboard() {
  if (!host) return;
  const old = host; host = undefined;
  clearTimeout(old.idle);
  if (old.pending) { clearTimeout(old.pending.timer); old.pending.resolve({}); old.pending = undefined; }
  old.child.stdin.end(); old.child.kill();
}
// Keep the runtime warm, but read the clipboard only for an authorized paste request.
export function prepareNativeClipboard() {
  if (host || !existsSync(executable)) return;
  const child = spawn(executable, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',script], { stdio: ['pipe','pipe','pipe'] });
  const current: Host = { child, buffer: '' }; host = current;
  const idle = () => { current.idle = setTimeout(() => { if (host === current) stopNativeClipboard(); }, 60000); current.idle.unref(); };
  idle();
  const failed = () => { if (host === current) stopNativeClipboard(); };
  child.stdin.on('error', failed); child.on('error', failed); child.on('close', failed);
  child.stderr.resume(); child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    current.buffer += chunk;
    if (current.buffer.length > 15 * 1024 * 1024) { failed(); return; }
    const newline = current.buffer.indexOf('\n');
    if (newline < 0 || !current.pending) return;
    const { resolve, timer } = current.pending; current.pending = undefined; clearTimeout(timer);
    const line = current.buffer.slice(0, newline); current.buffer = current.buffer.slice(newline + 1);
    try { resolve(JSON.parse(line.replace(/^\uFEFF/, ''))); } catch { resolve({}); }
    idle();
  });
}
export async function nativeClipboard(value: unknown, access: Access) {
  if (access.user.id !== 'local-editor') throw new DocumentError(403, 'FORBIDDEN', '仅本机所有者可读取宿主剪贴板');
  const input = inputSchema.parse(value);
  const result = queue.then(() => new Promise<any>(resolve => {
    prepareNativeClipboard();
    if (!host) { resolve({}); return; }
    const current = host; clearTimeout(current.idle);
    const timer = setTimeout(() => { if (host === current) stopNativeClipboard(); }, input.render ? 20000 : 10000);
    current.pending = { resolve, timer };
    current.child.stdin.write(JSON.stringify(input) + '\n');
  }));
  queue = result.then(() => {}, () => {});
  const response = await result;
  if (input.render && !response.objects) throw new DocumentError(response.error === 'CLIPBOARD_CHANGED' ? 409 : 502, response.error ?? 'CLIPBOARD_RENDER_FAILED', response.error === 'CLIPBOARD_CHANGED' ? '剪贴板已变化，请重新复制后粘贴' : '复杂对象预览未完成，请重新粘贴；已有文稿未改变');
  return response;
}
