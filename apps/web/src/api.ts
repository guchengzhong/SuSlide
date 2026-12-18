import type { ExternalTaskRequestBody, HubTurn } from './agentHubModel.ts';
import { officeImageBlob } from './image.ts';
import type { MemberRole, User } from '../../api/src/auth.ts';
import { RenderCache } from '../../../packages/document/src/renderCache.ts';
export type Session = { user: User; capabilities?: { binaryPptxImport?: boolean }; workspaces: { id: string; name: string; role: MemberRole }[] };
let activeUserId: string | null = null;
export function setApiUser(id: string | null) { activeUserId = id; }
export class ApiError extends Error {
  constructor(public status: number, message: string, public payload: any) { super(message); }
}
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', signal: AbortSignal.timeout(15000), ...init, headers: { ...(activeUserId ? { 'X-Mappt-User': activeUserId } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
  if (response.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('mappt.auth.expired'));
  let body;
  try {
    body = await response.json();
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError(response.status, `服务响应不完整（HTTP ${response.status}），请稍后重试。`, { code: 'INVALID_RESPONSE' });
  }
  if (!response.ok) throw new ApiError(response.status, body?.message ?? '请求失败', body);
  return body;
}

// Until the server acknowledges this exact request, keep the draft, attachments
// and original idempotency key available for a safe manual retry.
export async function submitHubTurn<T extends ExternalTaskRequestBody>(deckId: string, payload: T, userId?: string): Promise<HubTurn> {
  const uncertain = '未能确认任务是否已提交。请先查看任务列表，未收到时可保留原内容重试。';
  let turn: HubTurn;
  try {
    turn = await api<HubTurn>(`/api/decks/${deckId}/tasks`, {
      method: 'POST',
      headers: userId ? { 'X-Mappt-User': userId } : undefined,
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (error instanceof ApiError && error.payload?.code !== 'INVALID_RESPONSE') throw error;
    throw new Error(uncertain, { cause: error });
  }
  if (!turn?.id || !turn.threadId || turn.deckId !== deckId || turn.requestKey !== payload.idempotencyKey ||
      (payload.threadId && payload.threadId !== turn.threadId)) throw new Error(uncertain);
  return turn;
}
const images = new RenderCache<HTMLImageElement>(64 * 1024 * 1024, image => 4 * image.naturalWidth * image.naturalHeight);
const loadingImages = new Map<string, Promise<HTMLImageElement>>();
export function clearAssetCache() { images.clear(); loadingImages.clear(); }
export function assetImage(id: string, cameraExif = true): Promise<HTMLImageElement> {
  const key = (cameraExif ? 'camera:' : 'office:') + id;
  const existing = images.get(key);
  if (existing) return Promise.resolve(existing);
  const loading = loadingImages.get(key);
  if (loading) return loading;
  const promise = (async () => {
    const response = await fetch(`/api/assets/${id}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error('图片加载失败');
    const blob = await response.blob();
    const url = URL.createObjectURL(cameraExif ? blob : await officeImageBlob(blob));
    const image = new window.Image();
    try { await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = reject; image.src = url; }); }
    finally { URL.revokeObjectURL(url); }
    return image;
  })();
  loadingImages.set(key, promise);
  void promise.then(image => {
    if (loadingImages.get(key) !== promise) return;
    loadingImages.delete(key);
    images.set(key, image);
  }, () => {
    if (loadingImages.get(key) === promise) loadingImages.delete(key);
  });
  return promise;
}
