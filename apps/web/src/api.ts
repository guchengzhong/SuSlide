export const editorToken = import.meta.env.VITE_EDITOR_TOKEN as string;
export class ApiError extends Error {
  constructor(public status: number, message: string, public payload: any) { super(message); }
}
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(15000), ...init, headers: { Authorization: `Bearer ${editorToken}`,
    ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
  const body = await response.json();
  if (!response.ok) throw new ApiError(response.status, body.message ?? '请求失败', body);
  return body;
}
export async function assetImage(id: string): Promise<HTMLImageElement> {
  const response = await fetch(`/api/assets/${id}`, { headers: { Authorization: `Bearer ${editorToken}` } });
  if (!response.ok) throw new Error('图片加载失败');
  const url = URL.createObjectURL(await response.blob());
  const image = new window.Image();
  await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = reject; image.src = url; });
  return image;
}
