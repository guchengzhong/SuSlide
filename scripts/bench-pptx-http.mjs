import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import { dependenciesFor } from '@suslide/document';

// Point both API versions at the same disposable database. This creates a test account and document.
const [baseline, candidate, file] = process.argv.slice(2);
if (!file) throw new Error('Usage: node --import tsx scripts/bench-pptx-http.mjs BASE_URL CANDIDATE_URL FILE.pptx');
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' };
async function json(path, body) {
  const response = await fetch(baseline + path, {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
  });
  assert.equal(response.status, 200, path + ' returned ' + response.status);
  const cookie = response.headers.get('set-cookie');
  if (cookie) headers.Cookie = cookie.split(';')[0];
  return response.json();
}

const profile = await json('/api/auth/register', {
  username: 'bench_' + randomUUID(), password: randomUUID(), name: 'PPTX 性能验收',
});
const bytes = await readFile(file);
const { deck } = await json('/api/imports/pptx', {
  name: basename(file), data: bytes.toString('base64'), idempotencyKey: randomUUID(),
  workspaceId: profile.user.defaultWorkspaceId,
});
const path = '/api/decks/' + deck.id;
const original = (await json(path + '/versions')).versions[0];
const slide = deck.slides[0];
const title = slide.elements.find(e => e.type === 'text' && e.text.trim() && !e.locked);
assert.ok(title, 'Select a presentation with an editable text object on page one.');
const ops = [{ type: 'setRichText', slideId: slide.id, objectId: title.id,
  paragraphs: [{ runs: [{ text: 'SuSlide Goal baseline edit' }] }] }];
await json(path + '/operations', { ops, readSet: dependenciesFor(deck, ops), idempotencyKey: randomUUID() });

const endpoints = { check: '/export-check', untouched: '/export.pptx?versionId=' + original.id,
  edited: '/export.pptx', standard: '/export.pptx?mode=standard' };
const result = [];
const originalHash = createHash('sha256').update(bytes).digest('hex');
for (let round = -1; round < 7; round++) {
  const servers = round % 2 === 0 ? [baseline, candidate] : [candidate, baseline];
  for (const server of servers) for (const [action, endpoint] of Object.entries(endpoints)) {
    const start = performance.now();
    const response = await fetch(server + path + endpoint, { headers });
    const body = Buffer.from(await response.arrayBuffer());
    const ms = Math.round(performance.now() - start);
    assert.equal(response.status, 200, action + ' returned ' + response.status);
    if (action === 'check') assert.deepEqual(JSON.parse(body).issues, []);
    if (action === 'untouched') assert.equal(createHash('sha256').update(body).digest('hex'), originalHash);
    if (round >= 0) result.push({ round, server: server === baseline ? 'baseline' : 'candidate', action, ms, bytes: body.length });
  }
}
console.log(JSON.stringify({ slides: deck.slides.length, objects: deck.slides.reduce((n, s) => n + s.elements.length, 0), result }));
