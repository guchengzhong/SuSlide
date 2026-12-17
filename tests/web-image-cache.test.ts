import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { assetImage, clearAssetCache } from '../apps/web/src/api.ts';

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
class TestImage {
  naturalWidth = 2048;
  naturalHeight = 2048;
  onload?: () => void;
  set src(_url: string) { queueMicrotask(() => this.onload?.()); }
}
function prepare() {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { Image: TestImage } });
}
afterEach(() => {
  clearAssetCache();
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('decoded image budget retains recent images and refetches an evicted image', async () => {
  prepare();
  const calls: string[] = [];
  globalThis.fetch = async url => { calls.push(String(url)); return new Response(new Uint8Array([1])); };
  for (const id of ['a', 'b', 'c', 'd', 'a', 'e', 'a', 'b']) await assetImage(id);
  assert.deepEqual(calls, ['a','b','c','d','e','b'].map(id => '/api/assets/' + id));
});

test('a request from the previous session cannot replace or remove the new session request', async () => {
  prepare();
  const requests: Array<(r: Response) => void> = [];
  globalThis.fetch = () => new Promise(resolve => requests.push(resolve));
  const old = assetImage('same');
  clearAssetCache();
  const current = assetImage('same');
  requests[0](new Response(null, { status: 403 }));
  await assert.rejects(old);
  assert.equal(assetImage('same'), current);
  requests[1](new Response(new Uint8Array([1])));
  const decoded = await current;
  assert.equal(await assetImage('same'), decoded);
  assert.equal(requests.length, 2);
});

test('the same original has independent Office and camera decoded-cache entries', async () => {
  prepare();
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; return new Response(new Uint8Array([1])); };
  const photo = await assetImage('same');
  const office = await assetImage('same', false);
  assert.notEqual(photo, office);
  assert.equal(await assetImage('same', true), photo);
  assert.equal(await assetImage('same', false), office);
  assert.equal(fetches, 2);
});
