import { RenderCache, type Deck } from '@suslide/document';
export { RenderCache };
// Public share handlers authorize the version first, then load its document only
// on a render cache miss. The ordinary editor can pass its already-loaded deck.
export type RenderSource = Deck | (Pick<Deck, 'id' | 'title' | 'revision'> & { loadDeck: () => Promise<Deck> });
export const resolveRenderSource = (source: RenderSource) => 'loadDeck' in source ? source.loadDeck() : source;

const previews = new RenderCache<Buffer>(32 * 1024 * 1024, value => value.length);
// Large presentation downloads must not evict the page previews and PDFs.
const presentations = new RenderCache<Buffer>(8 * 1024 * 1024, value => value.length);
type Render = (signal: AbortSignal) => Promise<Buffer>;
type RenderJob = { controller: AbortController; result: Promise<Buffer>; subscribers: number };
const rendering = new Map<string, RenderJob>();

// Call after checking access to this immutable version. Abort the shared work
// only when the last consumer has abandoned it.
export function fixedOutput(key: string, render: Render, signal?: AbortSignal) {
  return renderOutput(previews, key, render, signal);
}

export function fixedPptxOutput(key: string, render: () => Promise<Buffer>) {
  return renderOutput(presentations, key, render);
}

async function renderOutput(outputs: RenderCache<Buffer>, key: string, render: Render, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const cached = outputs.get(key);
  if (cached) return cached;

  let job = rendering.get(key);
  if (!job) {
    const controller = new AbortController();
    const result = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return render(controller.signal);
    }).then(value => {
      controller.signal.throwIfAborted();
      outputs.set(key, value);
      return value;
    }).finally(() => {
      if (rendering.get(key)?.controller === controller) rendering.delete(key);
    });
    job = { controller, result, subscribers: 0 };
    rendering.set(key, job);
  }
  const shared = job;
  shared.subscribers++;
  if (!signal) return shared.result;
  return new Promise<Buffer>((resolve, reject) => {
    const abort = () => {
      if (--shared.subscribers === 0) {
        if (rendering.get(key) === shared) rendering.delete(key);
        shared.controller.abort(signal.reason);
      }
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    shared.result.then(value => {
      signal.removeEventListener('abort', abort);
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
  });
}
