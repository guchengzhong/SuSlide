import type { MemberRole, User } from '../../api/src/auth.ts';
export type Session = { user: User; workspaces: { id: string; name: string; role: MemberRole }[] };
let activeUserId: string | null = null;
export function setApiUser(id: string | null) { activeUserId = id; }
export class ApiError extends Error {
  constructor(public status: number, message: string, public payload: any) { super(message); }
}
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', signal: AbortSignal.timeout(15000), ...init, headers: { ...(activeUserId ? { 'X-Mappt-User': activeUserId } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
  const body = await response.json();
  if (!response.ok) { if (response.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('mappt.auth.expired')); throw new ApiError(response.status, body.message ?? '请求失败', body); }
  return body;
}
const images = new Map<string, Promise<HTMLImageElement>>();
export function clearAssetCache() { images.clear(); }
export function assetImage(id: string): Promise<HTMLImageElement> {
  const existing = images.get(id);
  if (existing) return existing;
  const promise = (async () => {
    const response = await fetch(`/api/assets/${id}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error('图片加载失败');
    const url = URL.createObjectURL(await response.blob());
    const image = new window.Image();
    try { await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = reject; image.src = url; }); }
    finally { URL.revokeObjectURL(url); }
    return image;
  })();
  images.set(id, promise); void promise.catch(() => images.delete(id));
  return promise;
}
