import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { dependenciesFor, type Deck, type Operation } from '@suslide/document';
import { createProposal, nextProposalSlot, pool, type Proposal, type ProposalFeed, type ProposalSummary } from '../apps/api/src/store.ts';
import { mergeProposals, proposalSummary, reconcileProposalFeed } from '../apps/web/src/proposalState.ts';
import { apiBase } from './api-base.ts';

const editor = { Authorization: `Bearer ${process.env.SUSLIDE_EDITOR_TOKEN}` };
after(() => pool.end());

test('proposal list exposes card metadata while legacy list and individual history retain complete drafts', async () => {
  const response = await fetch(apiBase + '/api/decks', {
    method: 'POST', headers: { ...editor, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Proposal list integration' }),
  });
  assert.equal(response.status, 200);
  const deck: Deck = await response.json();
  try {
    const op: Operation = { type: 'setNotes', slideId: deck.slides[0].id, notes: 'Reviewed speaker note' };
    const full = await createProposal(deck.id, 'Review notes', {
      idempotencyKey: randomUUID(), readSet: dependenciesFor(deck, [op]), ops: [op],
    }, { id: 'codex', role: 'agent', name: 'Codex' });
    // Older non-streaming proposals have no version counter.
    await pool.query("UPDATE proposals SET record=record - 'version' WHERE id=$1", [full.id]);
    const list = apiBase + '/api/decks/' + deck.id + '/proposals';
    const original = await (await fetch(list, { headers: editor })).json() as { proposals: Proposal[] };
    const compact = await (await fetch(list + '?view=summary', { headers: editor })).json() as { proposals: ProposalSummary[] };
    assert.equal(original.proposals[0].draft.slides[0].notes, op.notes);
    assert.deepEqual(compact.proposals, original.proposals.map(proposalSummary));
    assert.equal(compact.proposals[0].operationCount, 1);
    assert.equal(compact.proposals[0].details[0].after, op.notes);
    const detail = await (await fetch(apiBase + '/api/proposals/' + full.id, { headers: editor })).json();
    assert.deepEqual(detail, original.proposals[0]);
    assert.equal((await fetch(list + '?view=summary')).status, 401);
    assert.equal((await fetch(list + '?view=invalid', { headers: editor })).status, 422);
    assert.equal((await fetch(apiBase + '/api/proposals/missing', { headers: editor })).status, 404);
    const newer: Proposal = { ...full, status: 'rejected', version: 2 };
    const merged = mergeProposals([newer], compact.proposals);
    assert.equal(merged[0].status, 'rejected');
    assert.ok(!('draft' in merged[0]));
    const history = Array.from({ length: 100 }, (_, i) => ({
      ...compact.proposals[0], id: String(i), createdAt: '2100-01-01T00:00:00Z',
    }));
    assert.equal(mergeProposals(history, [newer], newer.id).at(-1)?.id, newer.id);
    assert.equal(mergeProposals(history, [newer]).length, 100);
  } finally {
    await pool.query('DELETE FROM events WHERE deck_id=$1', [deck.id]);
    await pool.query('DELETE FROM proposals WHERE deck_id=$1', [deck.id]);
    await pool.query('DELETE FROM decks WHERE id=$1', [deck.id]);
  }
});

test('active queue retains >100 pending/building/stopped drafts ahead of closed history and cursor pagination neither duplicates nor skips across concurrent writes', async () => {
  const response = await fetch(apiBase + '/api/decks', {
    method: 'POST', headers: { ...editor, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Proposal queue and cursor pagination' }),
  });
  assert.equal(response.status, 200);
  const deck: Deck = await response.json();
  const actor = { id: 'codex', role: 'agent' as const, name: 'Codex' };
  const slideId = deck.slides[0].id;
  const op: Operation = { type: 'setNotes', slideId, notes: 'Note candidate' };
  const readSet = dependenciesFor(deck, [op]);

  async function seedProposal(id: string, status: Proposal['status'], createdAt: string, version = 1) {
    const slot = await nextProposalSlot(pool);
    const record: Proposal = {
      id,
      deckId: deck.id,
      title: `Proposal ${id}`,
      actor,
      status,
      version,
      seq: slot.seq,
      baseRevision: deck.revision,
      originRevision: deck.revision,
      ops: [op],
      readSet,
      draft: deck,
      details: [{ type: 'setNotes', slideId, label: '修改演讲者备注', after: 'Note candidate' }],
      warnings: [],
      createdAt,
      updatedAt: createdAt,
      ...(status === 'building' || status === 'stopped'
        ? {
            stream: {
              ownerId: 'local-editor',
              phase: status === 'building' ? 'editing' : 'stopped',
              label: status,
              groups: 1,
              baseRevision: deck.revision,
              lastDetails: [],
              startedAt: createdAt,
            },
          }
        : {}),
    };
    await pool.query(
      'INSERT INTO proposals(id,deck_id,actor_id,idempotency_key,request_hash,record,seq,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)',
      [id, deck.id, actor.id, `key_${id}`, `hash_${id}`, record, slot.seq, createdAt],
    );
    return record;
  }

  try {
    // 1. Seed 3 very old active items (pending, building, stopped), followed by 112 newer closed items.
    const oldPending = await seedProposal(`old_pending_${randomUUID().slice(0, 8)}`, 'pending', '2026-01-01T00:00:01.000000Z');
    const oldBuilding = await seedProposal(`old_building_${randomUUID().slice(0, 8)}`, 'building', '2026-01-01T00:00:02.000000Z');
    const oldStopped = await seedProposal(`old_stopped_${randomUUID().slice(0, 8)}`, 'stopped', '2026-01-01T00:00:03.000000Z');

    const closedStatuses: Proposal['status'][] = ['applied', 'rejected', 'conflict'];
    const expectedClosedIds: string[] = [];
    for (let i = 0; i < 112; i++) {
      // Share identical timestamps every 4 items to verify (created_at, id) tie-breaking.
      const sec = Math.floor(i / 4);
      const ts = new Date(Date.UTC(2026, 1, 1, 0, Math.floor(sec / 60), sec % 60, 500)).toISOString();
      const id = `closed_${String(i).padStart(4, '0')}_${randomUUID().slice(0, 6)}`;
      await seedProposal(id, closedStatuses[i % 3], ts, 2);
      expectedClosedIds.push(id);
    }

    // Legacy endpoints preserve 100-item constraint.
    const legacySummary = await (await fetch(`${apiBase}/api/decks/${deck.id}/proposals?view=summary`, { headers: editor })).json() as { proposals: ProposalSummary[] };
    assert.equal(legacySummary.proposals.length, 100);

    // Separated feed returns all 3 old active drafts despite 112 newer closed records.
    const page1Resp = await fetch(`${apiBase}/api/decks/${deck.id}/proposals/feed?view=summary&limit=35`, { headers: editor });
    assert.equal(page1Resp.status, 200);
    const page1 = await page1Resp.json() as ProposalFeed<ProposalSummary>;
    assert.deepEqual(
      new Set(page1.active.map(p => p.id)),
      new Set([oldPending.id, oldBuilding.id, oldStopped.id]),
    );
    assert.ok(page1.active.every(p => !('draft' in p)));
    assert.equal(page1.history.length, 35);
    assert.ok(page1.nextCursor);

    // Concurrent top insertions while paginating closed history must not shift or duplicate earlier pages.
    for (let k = 0; k < 5; k++) {
      await seedProposal(`concurrent_${k}_${randomUUID().slice(0, 6)}`, 'applied', `2026-03-01T00:00:0${k}.000000Z`, 2);
    }

    const collectedHistory: ProposalSummary[] = [...page1.history];
    let cursor: string | null = page1.nextCursor;
    while (cursor) {
      const nextResp: Response = await fetch(
        `${apiBase}/api/decks/${deck.id}/proposals/feed?view=summary&includeActive=false&limit=35&cursor=${encodeURIComponent(cursor)}`,
        { headers: editor },
      );
      assert.equal(nextResp.status, 200);
      const nextPage: ProposalFeed<ProposalSummary> = await nextResp.json() as ProposalFeed<ProposalSummary>;
      assert.equal(nextPage.active.length, 0);
      collectedHistory.push(...nextPage.history);
      cursor = nextPage.nextCursor;
    }

    assert.equal(collectedHistory.length, expectedClosedIds.length);
    assert.equal(new Set(collectedHistory.map(p => p.id)).size, expectedClosedIds.length);
    assert.deepEqual(new Set(collectedHistory.map(p => p.id)), new Set(expectedClosedIds));

    // Invalid cursor returns 422.
    assert.equal((await fetch(`${apiBase}/api/decks/${deck.id}/proposals/feed?cursor=not_valid_cursor`, { headers: editor })).status, 422);

    // 2. Seed 105 more pending proposals (>100 active proposals) and verify none are dropped.
    for (let i = 0; i < 105; i++) {
      const ts = new Date(Date.UTC(2026, 0, 2, 0, Math.floor(i / 60), i % 60)).toISOString();
      await seedProposal(`extra_pending_${String(i).padStart(3, '0')}_${randomUUID().slice(0, 6)}`, 'pending', ts);
    }

    const largeFeed = await (await fetch(`${apiBase}/api/decks/${deck.id}/proposals/feed?view=summary&limit=25`, { headers: editor })).json() as ProposalFeed<ProposalSummary>;
    assert.equal(largeFeed.active.length, 108);
    assert.equal(largeFeed.history.length, 25);

    const reconciled = reconcileProposalFeed([], largeFeed, null, 25);
    assert.equal(reconciled.length, 133);
    assert.equal(reconciled.slice(0, 108).every(p => p.status === 'pending' || p.status === 'building' || p.status === 'stopped'), true);

    // Reconcile evicts offline-closed stale active item (seq <= asOfSeq) while keeping newer live arrival (seq > asOfSeq) and monotonic versions.
    const staleOfflineActive: ProposalSummary = { ...proposalSummary(oldPending), id: 'offline_closed_old', seq: 1, status: 'pending', version: 1 };
    const liveNewActive: ProposalSummary = { ...proposalSummary(oldPending), id: 'live_ws_new', seq: largeFeed.asOfSeq + 10, status: 'pending', version: 1 };
    const localApplied: ProposalSummary = { ...largeFeed.active[0], status: 'applied', version: (largeFeed.active[0].version ?? 1) + 5 };
    const afterReconnect = reconcileProposalFeed([staleOfflineActive, liveNewActive, localApplied], largeFeed, null, 25);
    assert.equal(afterReconnect.some(p => p.id === 'offline_closed_old'), false);
    assert.equal(afterReconnect.some(p => p.id === 'live_ws_new'), true);
    assert.equal(afterReconnect.find(p => p.id === localApplied.id)?.status, 'applied');
  } finally {
    await pool.query('DELETE FROM events WHERE deck_id=$1', [deck.id]);
    await pool.query('DELETE FROM proposals WHERE deck_id=$1', [deck.id]);
    await pool.query('DELETE FROM decks WHERE id=$1', [deck.id]);
  }
});
