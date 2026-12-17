import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixedOutput, fixedPptxOutput } from '../apps/api/src/render-cache.ts';

function renderGate() {
  let resolve!: (bytes: Buffer) => void;
  const promise = new Promise<Buffer>(done => { resolve = done; });
  return { promise, resolve };
}

test('one canceled consumer leaves a shared artifact available to the other consumer and the cache', async () => {
  const first = new AbortController(), second = new AbortController();
  const gate = renderGate();
  let renders = 0, rendering!: AbortSignal;
  const render = (signal: AbortSignal) => { renders++; rendering = signal; return gate.promise; };
  const a = fixedOutput('shared-one-left', render, first.signal);
  const b = fixedOutput('shared-one-left', render, second.signal);
  await Promise.resolve();
  first.abort();
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(rendering.aborted, false);
  const bytes = Buffer.from('shared result'); gate.resolve(bytes);
  assert.equal(await b, bytes);
  assert.equal(await fixedOutput('shared-one-left', render), bytes);
  assert.equal(renders, 1);
});

test('abandoning the last waiter cancels work and a late result cannot replace a fresh render', async () => {
  const a = new AbortController(), b = new AbortController(), late = renderGate();
  let signal!: AbortSignal;
  const old = (s: AbortSignal) => { signal = s; return late.promise; };
  const oldA = fixedOutput('all-left', old, a.signal), oldB = fixedOutput('all-left', old, b.signal);
  await Promise.resolve(); a.abort(); b.abort();
  await Promise.all([assert.rejects(oldA, { name: 'AbortError' }), assert.rejects(oldB, { name: 'AbortError' })]);
  assert.ok(signal.aborted);
  const replacement = renderGate();
  let renders = 0;
  const fresh = () => { renders++; return replacement.promise; };
  const current = fixedOutput('all-left', fresh); late.resolve(Buffer.from('stale'));
  await new Promise<void>(resolve => setImmediate(resolve));
  const joined = fixedOutput('all-left', fresh); const bytes = Buffer.from('current'); replacement.resolve(bytes);
  assert.deepEqual(await Promise.all([current, joined]), [bytes, bytes]); assert.equal(renders, 1);
});

test('an already canceled consumer never starts work and errors release a key for retry', async () => {
  let count = 0;
  const failed = async () => { count++; throw Error('temporary error'); };
  await assert.rejects(fixedOutput('failed-key', failed, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(count, 0);
  await assert.rejects(fixedOutput('failed-key', failed), /temporary error/);
  assert.equal(await fixedOutput('failed-key', async () => Buffer.from('retry')).then(b => b.toString()), 'retry');
});


test('historical PPTX downloads preserve the preview budget and skip oversized files', async () => {
  const mib = 1024 * 1024;
  const preview = Buffer.alloc(30 * mib), presentation = Buffer.alloc(8 * mib);
  await fixedOutput('preview-budget', async () => preview);
  await fixedPptxOutput('presentation-budget', async () => presentation);

  let oversizedRenders = 0;
  const oversized = async () => { oversizedRenders++; return Buffer.alloc(8 * mib + 1); };
  await fixedPptxOutput('oversized-presentation', oversized);
  await fixedPptxOutput('oversized-presentation', oversized);
  assert.equal(oversizedRenders, 2);

  const unexpected = async (): Promise<Buffer> => { throw new Error('Expected an existing cached output'); };
  assert.equal(await fixedOutput('preview-budget', unexpected), preview);
  assert.equal(await fixedPptxOutput('presentation-budget', unexpected), presentation);
});
