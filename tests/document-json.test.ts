import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import Fastify from 'fastify';
import { documentJson } from '../apps/api/src/document-json.ts';

const app = Fastify();
const doc = { title: '固定版本', text: '中文内容'.repeat(3000) };
const precompressed = gzipSync(JSON.stringify(doc));
let writes = 0;
app.get('/doc', documentJson, async (_request, reply) => { reply.header('Vary', 'Origin, Cookie'); return doc; });
app.post('/write', documentJson, async () => { writes++; return doc; });
app.get('/small', documentJson, async () => ({ revision: 1 }));
app.get('/not-modified', documentJson, async (_request, reply) => reply.code(304).header('ETag', '"sample"').send());
app.get('/encoded', documentJson, async (_request, reply) => reply.header('Vary', 'Origin')
  .header('Content-Encoding', 'gzip').type('application/json').send(precompressed));
app.get('/varies', documentJson, async (_request, reply) => { reply.header('Vary', 'Origin, ACCEPT-ENCODING'); return doc; });
app.get('/star', documentJson, async (_request, reply) => { reply.header('Vary', '*'); return doc; });
app.get('/conflict', documentJson, async (_request, reply) => reply.code(409).send({ code: 'VERSION_CONFLICT', doc }));
app.get('/binary', async (_request, reply) => reply.type('image/png').send(Buffer.alloc(5000, 7)));
after(() => app.close());

test('大文稿协商 gzip 或 identity，遵守权重、通配符和精确排除', async () => {
  for (const [accept, expected] of [
    [undefined, 'identity'], ['', 'identity'], ['br', 'identity'], ['GZip', 'gzip'],
    ['gzip;q=0, *;q=1', 'identity'], ['gzip;q=0.2, identity;q=0.9', 'identity'], ['*;q=1', 'gzip'],
  ] as const) {
    const r = await app.inject({ method: 'GET', url: '/doc', headers: accept === undefined ? {} : { 'accept-encoding': accept } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['content-encoding'] ?? 'identity', expected, String(accept));
    assert.equal(r.headers.vary, 'Origin, Cookie, Accept-Encoding');
    assert.equal(Number(r.headers['content-length']), r.rawPayload.length);
    assert.deepEqual(JSON.parse((expected === 'gzip' ? gunzipSync(r.rawPayload) : r.rawPayload).toString()), doc);
  }
});
test('小响应可使用 identity，无法提供可接受编码时在执行写入前拒绝', async () => {
  for (const [accept, expected] of [['gzip', 'identity'], ['gzip, identity;q=0', 'gzip']]) {
    const r = await app.inject({ url: '/small', headers: { 'accept-encoding': accept } });
    assert.equal(r.headers['content-encoding'] ?? 'identity', expected);
  }
  const r = await app.inject({ method: 'POST', url: '/write', headers: { 'accept-encoding': 'br, identity;q=0' } });
  assert.equal(r.statusCode, 406); assert.equal(r.json().code, 'NOT_ACCEPTABLE'); assert.equal(writes, 0);
  const get = await app.inject({ url: '/doc', headers: { 'accept-encoding': '*;q=0' } });
  assert.equal(get.statusCode, 406); assert.equal(get.json().code, 'NOT_ACCEPTABLE');
});
test('HEAD 返回协商后的长度，304 保留缓存信息，既有编码和 Vary 不重复', async () => {
  const headers = { 'accept-encoding': 'gzip' };
  const get = await app.inject({ url: '/doc', headers });
  const head = await app.inject({ method: 'HEAD', url: '/doc', headers });
  assert.equal(head.rawPayload.length, 0); assert.equal(head.headers['content-length'], get.headers['content-length']);
  assert.equal(head.headers['content-encoding'], 'gzip'); assert.equal(head.headers.vary, get.headers.vary);
  const cached = await app.inject({ url: '/not-modified', headers });
  assert.equal(cached.statusCode, 304); assert.equal(cached.rawPayload.length, 0); assert.equal(cached.headers.etag, '"sample"');
  assert.equal(cached.headers.vary, 'Accept-Encoding');
  const already = await app.inject({ url: '/encoded', headers });
  assert.deepEqual(already.rawPayload, precompressed); assert.equal(already.headers['content-encoding'], 'gzip');
  assert.equal(already.headers.vary, 'Origin, Accept-Encoding');
  assert.equal((await app.inject({ url: '/varies', headers })).headers.vary, 'Origin, ACCEPT-ENCODING');
  assert.equal((await app.inject({ url: '/star', headers })).headers.vary, '*');
  const conflict = await app.inject({ url: '/conflict', headers });
  assert.equal(conflict.statusCode, 409); assert.equal(conflict.headers['content-encoding'], undefined); assert.equal(conflict.json().code, 'VERSION_CONFLICT');
  const binary = await app.inject({ url: '/binary', headers });
  assert.equal(binary.headers['content-encoding'], undefined); assert.equal(binary.rawPayload.length, 5000);
});
