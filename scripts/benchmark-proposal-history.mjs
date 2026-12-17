// Point both API builds at the same disposable PostgreSQL database and use its environment here.
// node --env-file=<test.env> --import tsx scripts/benchmark-proposal-history.mjs --candidate <url> [--baseline <url>] [--deck <existing-fixture-id>]
import { parseArgs } from 'node:util';
import { dependenciesFor, makeElement } from '@suslide/document';
import { createAgent, tokenAccess } from '../apps/api/src/auth.ts';
import { commit, createDeck, createProposal, decideProposal, pool } from '../apps/api/src/store.ts';

const { values } = parseArgs({ options: { candidate: { type: 'string' }, baseline: { type: 'string' }, deck: { type: 'string' } } });
if (!values.candidate || !process.env.SUSLIDE_EDITOR_TOKEN || !process.env.DATABASE_URL) {
  throw new Error('Supply --candidate and load the isolated API environment with --env-file.');
}
const headers = { Authorization: `Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}` };

async function seed() {
  const owner = await tokenAccess(process.env.SUSLIDE_EDITOR_TOKEN);
  let deck = await createDeck('提案历史 60 页 840 对象', owner.actor, owner);
  const ops = [];
  for (let page = 0; page < 60; page++) {
    const elements = Array.from({ length: 14 }, (_, j) => makeElement({
      id: `bench_${page}_${j}`, type: 'text', name: `分析项 ${j}`,
      text: `第 ${page + 1} 页第 ${j + 1} 项关于业务增长、执行复盘和指标趋势的分析。`,
      geometry: { x: 30 + (j % 4) * 300, y: 20 + Math.floor(j / 4) * 175, width: 280, height: 130, rotation: 0 },
    }));
    if (page === 0) ops.push(...elements.map(element => ({ type: 'addElement', slideId: deck.slides[0].id, element })));
    else ops.push({ type: 'addSlide', slideId: 's_' + page, name: `第 ${page + 1} 页`, elements });
  }
  deck = (await commit(deck.id, { idempotencyKey: 'seed', readSet: dependenciesFor(deck, ops), ops }, owner.actor)).deck;
  const agents = [];
  for (let i = 0; i < 4; i++) {
    const { id, name } = await createAgent(deck.id, '测试 Agent ' + i, null, owner);
    agents.push({ id, name, role: 'agent' });
  }
  for (let i = 0; i < 101; i++) {
    const slide = deck.slides[i % deck.slides.length];
    const change = { type: 'setText', slideId: slide.id, objectId: slide.elements[0].id, text: `第 ${i + 1} 轮提案独立文案` };
    const proposal = await createProposal(deck.id, `提案 ${i + 1}`, {
      idempotencyKey: 'round_' + i, ops: [change], readSet: dependenciesFor(deck, [change]),
    }, agents[i % agents.length]);
    if (i < 99) deck = (await decideProposal(proposal.id, i % 10 === 0 ? 'apply' : 'reject', 'decision_' + i, owner.actor)).deck;
  }
  return deck.id;
}

try {
  const deckId = values.deck ?? await seed();
  const path = '/api/decks/' + encodeURIComponent(deckId) + '/proposals';
  const metadata = await fetch(new URL(path + '?view=summary', values.candidate), { headers });
  if (!metadata.ok) throw new Error(`Fixture request failed (${metadata.status})`);
  const { proposals } = await metadata.json();
  if (proposals.length !== 100 || 'draft' in proposals[0]) throw new Error('Expected 100 summary rows from candidate');
  const detailPath = '/api/proposals/' + proposals[20].id;
  const baseline = values.baseline ?? values.candidate;
  const endpoints = [
    ['fullList', new URL(path, baseline)], ['summaryList', new URL(path + '?view=summary', values.candidate)],
    ['baselineDetail', new URL(detailPath, baseline)], ['candidateDetail', new URL(detailPath, values.candidate)],
  ];
  const results = Object.fromEntries(endpoints.map(([name]) => [name, { samplesMs: [], bytes: 0 }]));
  for (let round = 0; round < 6; round++) {
    for (const [name, url] of round % 2 === 0 ? endpoints : [...endpoints].reverse()) {
      const started = performance.now();
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error(`${name} failed (${response.status})`);
      const bytes = (await response.arrayBuffer()).byteLength;
      const ms = Math.round((performance.now() - started) * 10) / 10;
      if (round > 0) results[name].samplesMs.push(ms);
      results[name].bytes = bytes;
    }
  }
  for (const result of Object.values(results)) result.medianMs = [...result.samplesMs].sort((a, b) => a - b)[2];
  console.log(JSON.stringify({ deckId, slides: 60, objects: 840, proposals: 101, results }, null, 2));
} finally {
  await pool.end();
}
