import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { DocumentError } from '@mappt/document';
import { z } from 'zod';
import type { Access } from './auth.ts';

const inputSchema = z.object({ text: z.string().max(10000).default(''), empty: z.boolean().default(false), preview: z.object({ width: z.number().int().positive().max(40000000), height: z.number().int().positive().max(40000000), pixels: z.array(z.number().int().min(0).max(255)).length(100) }).optional() });
const script = Buffer.from(readFileSync(new URL('./clipboard.ps1', import.meta.url), 'utf8'), 'utf16le').toString('base64');
export async function nativeClipboard(value: unknown, access: Access) {
  if (access.user.id !== 'local-editor') throw new DocumentError(403, 'FORBIDDEN', '仅本机所有者可读取宿主剪贴板');
  const input = inputSchema.parse(value);
  const executable = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
  if (!existsSync(executable)) return {};
  const child = execFile(executable, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',script], { timeout: 8000, maxBuffer: 15 * 1024 * 1024, encoding: 'utf8' });
  child.stdin!.on('error', () => {}); // An unavailable host can close its pipe before reading.
  child.stdin!.end(JSON.stringify(input));
  try {
    const output = await new Promise<string>((resolve, reject) => { let text = ''; child.stdout!.on('data', data => text += data); child.on('error', reject); child.on('close', code => code === 0 ? resolve(text) : reject(new Error('Clipboard unavailable'))); });
    return JSON.parse(output.replace(/^\uFEFF/, '').trim());
  } catch { return {}; }
}
