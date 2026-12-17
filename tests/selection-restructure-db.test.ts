import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  dependenciesFor,
  DocumentError,
  makeElement,
  type Deck,
  type Operation,
} from '@suslide/document';

const baseDbUrl = process.env.DATABASE_URL;
const uid = () => randomUUID().replaceAll('-', '');
const tempDbName = 'suslide_restruct_' + uid().slice(0, 20);

if (!baseDbUrl) {
  test('selection restructure DB integration skipped when DATABASE_URL is unset', { skip: true }, () => {});
} else {
  const adminUrl = new URL(baseDbUrl);
  const isolatedUrl = new URL(baseDbUrl);
  isolatedUrl.pathname = '/' + tempDbName;
  process.env.DATABASE_URL = isolatedUrl.toString();
  process.env.SUSLIDE_OWNER_PASSWORD ||= 'test-owner-password-12345';

  let admin: pg.Client;
  let storeMod: typeof import('../apps/api/src/store.ts');
  let authMod: typeof import('../apps/api/src/auth.ts');
  let learningMod: typeof import('../apps/api/src/learning.ts');
  let qualityMod: typeof import('../apps/api/src/quality.ts');
  let commentsMod: typeof import('../apps/api/src/comments.ts');
  let sharingMod: typeof import('../apps/api/src/sharing.ts');
  let tasksMod: typeof import('../apps/api/src/tasks.ts');
  let visualMod: typeof import('../apps/api/src/visual-workflow.ts');
  let assetLibMod: typeof import('../apps/api/src/asset-library.ts');
  let draftsMod: typeof import('../apps/api/src/drafts.ts');

  before(async () => {
    admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${tempDbName}`);

    storeMod = await import('../apps/api/src/store.ts');
    authMod = await import('../apps/api/src/auth.ts');
    learningMod = await import('../apps/api/src/learning.ts');
    qualityMod = await import('../apps/api/src/quality.ts');
    commentsMod = await import('../apps/api/src/comments.ts');
    sharingMod = await import('../apps/api/src/sharing.ts');
    tasksMod = await import('../apps/api/src/tasks.ts');
    visualMod = await import('../apps/api/src/visual-workflow.ts');
    assetLibMod = await import('../apps/api/src/asset-library.ts');
    draftsMod = await import('../apps/api/src/drafts.ts');

    // Initialize full production schema (including learning_effects, visual_workflows, etc.)
    await storeMod.initializeStore(
      authMod.initializeAuth,
      learningMod.initializeLearning,
      qualityMod.initializeQuality,
      commentsMod.initializeComments,
      sharingMod.initializeSharing,
      tasksMod.initializeTasks,
      visualMod.initializeVisualWorkflows,
      assetLibMod.initializeAssetLibrary,
    );
  });

  after(async () => {
    try {
      if (tasksMod) await tasksMod.stopTasks();
      if (storeMod) await storeMod.pool.end();
    } finally {
      if (admin) {
        await admin.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`).catch(() => {});
        await admin.end().catch(() => {});
      }
    }
  });

  test('transactional draft submission, merge re-validation, auto-approve blocking, 1-step undo, stale interception, and revocation lock ordering', async () => {
    const editorUser = {
      id: 'local-editor',
      username: 'local-owner',
      name: '本地用户',
      defaultWorkspaceId: authMod.defaultWorkspaceId,
    };
    const humanAccess: import('../apps/api/src/auth.ts').Access = {
      user: editorUser,
      actor: { id: editorUser.id, name: editorUser.name, role: 'editor' },
    };

    let deck: Deck = await storeMod.createDeck('v0.7 选区内重构事务测试', humanAccess.actor, humanAccess);
    const slideId = deck.slides[0].id;

    const initOps: Operation[] = [
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'ext_header',
          type: 'text',
          name: '外部页标题',
          text: '不可触碰的顶部标题',
          geometry: { x: 80, y: 40, width: 700, height: 60, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'card_1',
          type: 'roundRect',
          name: '旧卡 1',
          text: '阶段一',
          geometry: { x: 100, y: 180, width: 220, height: 150, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'card_2',
          type: 'roundRect',
          name: '旧卡 2',
          text: '阶段二',
          geometry: { x: 360, y: 180, width: 220, height: 150, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'ext_side',
          type: 'roundRect',
          name: '外部侧栏',
          text: '外部依赖源',
          geometry: { x: 760, y: 180, width: 240, height: 150, rotation: 0 },
        }),
      },
    ];
    deck = (
      await storeMod.commit(
        deck.id,
        { idempotencyKey: 'init_1', readSet: dependenciesFor(deck, initOps), ops: initOps },
        humanAccess.actor,
        humanAccess,
      )
    ).deck;

    // 0. Legacy / ordinary object-scoped credential MUST retain exact old permissions (in-place only, no add/delete)
    const ordToken = 'tok_ord_' + uid();
    const ordAgentId = 'agent_ord_' + uid();
    await storeMod.pool.query(
      'INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids,object_ids) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [
        ordAgentId,
        'Codex · 普通选区任务',
        createHash('sha256').update(ordToken).digest('hex'),
        deck.id,
        editorUser.id,
        JSON.stringify([slideId]),
        JSON.stringify(['card_1']),
      ],
    );
    const ordAccess = await authMod.tokenAccess(ordToken);
    assert.equal(ordAccess.agent?.restructureScope, null);
    const ordBegun = await draftsMod.beginDraft(deck.id, { title: '普通对象修改', idempotencyKey: 'beg_ord' }, ordAccess);
    await assert.rejects(
      () =>
        draftsMod.updateDraft(
          deck.id,
          ordBegun.draftId,
          {
            expectedVersion: ordBegun.version!,
            idempotencyKey: 'ord_add_forbidden',
            label: '尝试新增',
            readSet: [],
            ops: [
              {
                type: 'addElement',
                slideId,
                element: makeElement({ id: 'ord_new', type: 'rect', geometry: { x: 110, y: 190, width: 80, height: 60, rotation: 0 } }),
              },
            ],
          },
          ordAccess,
        ),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_OBJECT_SCOPE',
    );

    // Enable Auto-Approve BEFORE creating the restructure agent & draft to prove auto-approve is blocked
    await storeMod.setAutoApprove(deck.id, { enabled: true }, humanAccess);

    // 1. Mint a server-trusted restructure credential (mirroring createTask)
    const restructureScope = authMod.buildRestructureScope(deck, slideId, ['card_1', 'card_2']);
    const rawToken = 'tok_restruct_' + uid();
    const agentId = 'agent_restruct_' + uid();
    await storeMod.pool.query(
      'INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids,object_ids,restructure_scope) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        agentId,
        'Codex · 选区重构',
        createHash('sha256').update(rawToken).digest('hex'),
        deck.id,
        editorUser.id,
        JSON.stringify([slideId]),
        JSON.stringify(['card_1', 'card_2']),
        JSON.stringify(restructureScope),
      ],
    );
    const agentAccess = await authMod.tokenAccess(rawToken);
    assert.deepEqual(agentAccess.agent?.restructureScope?.bounds, { x: 100, y: 180, width: 480, height: 150 });
    const propOriginAccess = await authMod.proposalAgentAccess(storeMod.pool, agentAccess.actor);
    assert.deepEqual(propOriginAccess?.agent?.restructureScope?.bounds, { x: 100, y: 180, width: 480, height: 150 });

    // Single-batch proposal_create bypass MUST be rejected
    const bypassOps: Operation[] = [{ type: 'setText', slideId, objectId: 'card_1', text: '绕过草稿' }];
    await assert.rejects(
      () =>
        storeMod.createProposal(
          deck.id,
          '尝试绕过草稿',
          { idempotencyKey: 'byp_1', readSet: dependenciesFor(deck, bypassOps), ops: bypassOps },
          agentAccess.actor,
          agentAccess,
        ),
      (err: unknown) => err instanceof DocumentError && err.code === 'DRAFT_PROTOCOL_REQUIRED',
    );

    // Incremental draft workflow: begin -> out-of-bounds rejected -> valid in-bounds restructure -> finish
    const begun = await draftsMod.beginDraft(
      deck.id,
      { title: '选区内三卡重排', idempotencyKey: 'beg_r1' },
      agentAccess,
    );

    await assert.rejects(
      () =>
        draftsMod.updateDraft(
          deck.id,
          begun.draftId,
          {
            expectedVersion: begun.version!,
            idempotencyKey: 'oob_step',
            label: '越界尝试',
            readSet: [],
            ops: [
              {
                type: 'addElement',
                slideId,
                element: makeElement({
                  id: 'oob_item',
                  type: 'rect',
                  name: '越界块',
                  geometry: { x: 90, y: 180, width: 200, height: 150, rotation: 0 },
                }),
              },
            ],
          },
          agentAccess,
        ),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
    );

    const step1Ops: Operation[] = [
      { type: 'deleteElement', slideId, objectId: 'card_1' },
      { type: 'deleteElement', slideId, objectId: 'card_2' },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'new_a',
          type: 'roundRect',
          name: '新节点 A',
          text: '输入层',
          geometry: { x: 102, y: 186, width: 140, height: 136, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'new_b',
          type: 'roundRect',
          name: '新节点 B',
          text: '特征层',
          geometry: { x: 266, y: 186, width: 140, height: 136, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId,
        element: makeElement({
          id: 'new_c',
          type: 'roundRect',
          name: '新节点 C',
          text: '输出层',
          geometry: { x: 432, y: 186, width: 144, height: 136, rotation: 0 },
        }),
      },
    ];
    const afterStep1 = await draftsMod.updateDraft(
      deck.id,
      begun.draftId,
      {
        expectedVersion: begun.version!,
        idempotencyKey: 'valid_step_1',
        label: '替换为三列紧凑节点',
        readSet: dependenciesFor(deck, step1Ops),
        ops: step1Ops,
      },
      agentAccess,
    );

    const draftMid = await storeMod.getProposal(begun.draftId, humanAccess);
    const step2Ops: Operation[] = [
      { type: 'setText', slideId, objectId: 'new_b', text: '注意力特征层' },
      {
        type: 'groupElements',
        slideId,
        groupId: 'grp_restruct_3',
        name: '三阶段结构组',
        objectIds: ['new_a', 'new_b', 'new_c'],
      },
    ];
    const afterStep2 = await draftsMod.updateDraft(
      deck.id,
      begun.draftId,
      {
        expectedVersion: afterStep1.version!,
        idempotencyKey: 'valid_step_2',
        label: '组合三阶段节点',
        readSet: dependenciesFor(draftMid.draft, step2Ops),
        ops: step2Ops,
      },
      agentAccess,
    );

    const finished = await draftsMod.finishDraft(
      deck.id,
      begun.draftId,
      { expectedVersion: afterStep2.version!, idempotencyKey: 'fin_r1' },
      agentAccess,
    );
    assert.equal(finished.status, 'pending');

    const readyProp = await storeMod.getProposal(begun.draftId, humanAccess);
    assert.equal(readyProp.reviewRequired, true, 'Restructure proposal must require explicit human review');

    // Auto-Approve attempt MUST be blocked and must NOT mutate formal deck
    const autoAttempt = await storeMod.decideProposal(
      begun.draftId,
      'apply',
      'auto_try_1',
      humanAccess.actor,
      humanAccess,
      readyProp.version,
      { autoApproved: true },
    );
    assert.equal(autoAttempt.reviewRequired, true);
    assert.equal(autoAttempt.proposal.status, 'pending');
    const formalStillUnchanged = await storeMod.getDeck(deck.id, humanAccess);
    assert.equal(formalStillUnchanged.revision, deck.revision);

    // Explicit human review with reviewedRevision merges cleanly
    const humanApproved = await storeMod.decideProposal(
      begun.draftId,
      'apply',
      'human_apply_1',
      humanAccess.actor,
      humanAccess,
      autoAttempt.proposal.version,
      { reviewedRevision: deck.revision },
    );
    assert.equal(humanApproved.proposal.status, 'applied');
    assert.ok(humanApproved.operation?.id);
    const mergedSlide = humanApproved.deck.slides[0];
    assert.ok(!mergedSlide.elements.some(e => e.id === 'card_1' || e.id === 'card_2'));
    assert.ok(mergedSlide.elements.some(e => e.id === 'new_b' && e.text === '注意力特征层'));
    assert.ok(mergedSlide.elements.some(e => e.id === 'ext_header' && e.text === '不可触碰的顶部标题'));
    assert.equal(mergedSlide.groups?.length, 1);

    // 1-step Undo cleanly restores formal deck back to original card_1 & card_2
    const undone = await storeMod.undo(
      deck.id,
      humanApproved.operation!.id,
      'undo_restruct_1',
      humanAccess.actor,
      humanAccess,
    );
    const restoredSlide = undone.deck.slides[0];
    assert.ok(restoredSlide.elements.some(e => e.id === 'card_1' && e.text === '阶段一'));
    assert.ok(restoredSlide.elements.some(e => e.id === 'card_2' && e.text === '阶段二'));
    assert.ok(!restoredSlide.elements.some(e => e.id === 'new_a'));

    // 2. Merge-time stale interception: finish a second restructure draft, then externally edit card_2 BEFORE merge
    const scope2 = authMod.buildRestructureScope(undone.deck, slideId, ['card_1', 'card_2']);
    const rawToken2 = 'tok_restruct2_' + uid();
    const agentId2 = 'agent_restruct2_' + uid();
    await storeMod.pool.query(
      'INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids,object_ids,restructure_scope) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        agentId2,
        'Codex · 选区重构 2',
        createHash('sha256').update(rawToken2).digest('hex'),
        deck.id,
        editorUser.id,
        JSON.stringify([slideId]),
        JSON.stringify(['card_1', 'card_2']),
        JSON.stringify(scope2),
      ],
    );
    const agentAccess2 = await authMod.tokenAccess(rawToken2);
    const begun2 = await draftsMod.beginDraft(deck.id, { title: '待过期重构草稿', idempotencyKey: 'beg_r2' }, agentAccess2);
    const staleTestOps: Operation[] = [{ type: 'setText', slideId, objectId: 'card_1', text: '草稿改写' }];
    const upd2 = await draftsMod.updateDraft(
      deck.id,
      begun2.draftId,
      {
        expectedVersion: begun2.version!,
        idempotencyKey: 'upd_r2',
        label: '改写卡片',
        readSet: dependenciesFor(undone.deck, staleTestOps),
        ops: staleTestOps,
      },
      agentAccess2,
    );
    await draftsMod.finishDraft(deck.id, begun2.draftId, { expectedVersion: upd2.version!, idempotencyKey: 'fin_r2' }, agentAccess2);

    const concurrentHumanOps: Operation[] = [{ type: 'setText', slideId, objectId: 'card_2', text: '人工并发修改卡 2' }];
    const afterConcurrent = (
      await storeMod.commit(
        deck.id,
        { idempotencyKey: 'conc_h1', readSet: dependenciesFor(undone.deck, concurrentHumanOps), ops: concurrentHumanOps },
        humanAccess.actor,
        humanAccess,
      )
    ).deck;

    const inspectedStale = await storeMod.getProposal(begun2.draftId, humanAccess);
    assert.equal(inspectedStale.replayConflict?.code, 'SELECTION_STALE');

    const mergeStale = await storeMod.decideProposal(
      begun2.draftId,
      'apply',
      'apply_stale_r2',
      humanAccess.actor,
      humanAccess,
      inspectedStale.version,
      { reviewedRevision: afterConcurrent.revision },
    );
    assert.equal(mergeStale.proposal.status, 'conflict');

    // 3. Revocation & member-demotion lock ordering: once revokeAgent or setDeckMember succeeds, old permissions CANNOT land
    const collab = await authMod.registerAccount({
      username: 'collab_' + uid().slice(0, 8),
      name: '协作成员',
      password: 'collab-password-12345',
    });
    const invite = await authMod.createInvite(authMod.defaultWorkspaceId, 'editor', humanAccess);
    const collabAccess: import('../apps/api/src/auth.ts').Access = {
      user: collab,
      actor: { id: collab.id, name: collab.name, role: 'editor' },
    };
    await authMod.acceptInvite(invite.token, collabAccess);

    const scope3 = authMod.buildRestructureScope(afterConcurrent, slideId, ['card_1']);
    const rawToken3 = 'tok_restruct3_' + uid();
    const agentId3 = 'agent_restruct3_' + uid();
    await storeMod.pool.query(
      'INSERT INTO agent_credentials(id,name,token_hash,deck_id,created_by,slide_ids,object_ids,restructure_scope) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        agentId3,
        'Codex · 待撤销凭证',
        createHash('sha256').update(rawToken3).digest('hex'),
        deck.id,
        collab.id,
        JSON.stringify([slideId]),
        JSON.stringify(['card_1']),
        JSON.stringify(scope3),
      ],
    );
    const agentAccess3 = await authMod.tokenAccess(rawToken3);
    const begun3 = await draftsMod.beginDraft(deck.id, { title: '撤权前草稿', idempotencyKey: 'beg_r3' }, agentAccess3);
    const revOps: Operation[] = [{ type: 'setText', slideId, objectId: 'card_1', text: '撤权后不应落库' }];
    const upd3 = await draftsMod.updateDraft(
      deck.id,
      begun3.draftId,
      {
        expectedVersion: begun3.version!,
        idempotencyKey: 'upd_r3',
        label: '草稿步骤',
        readSet: dependenciesFor(afterConcurrent, revOps),
        ops: revOps,
      },
      agentAccess3,
    );
    const fin3 = await draftsMod.finishDraft(
      deck.id,
      begun3.draftId,
      { expectedVersion: upd3.version!, idempotencyKey: 'fin_r3' },
      agentAccess3,
    );

    // Demote collaborator to viewer via setDeckMember -> collaborator cannot approve, and agent created by viewer cannot be merged!
    await authMod.setDeckMember(deck.id, collab.id, 'viewer', humanAccess);
    await assert.rejects(
      () =>
        storeMod.decideProposal(begun3.draftId, 'apply', 'demoted_apply', collabAccess.actor, collabAccess, fin3.version, {
          reviewedRevision: afterConcurrent.revision,
        }),
      (err: unknown) => err instanceof DocumentError && err.status === 403,
    );
    await assert.rejects(
      () =>
        storeMod.decideProposal(begun3.draftId, 'apply', 'owner_apply_demoted_agent', humanAccess.actor, humanAccess, fin3.version, {
          reviewedRevision: afterConcurrent.revision,
        }),
      (err: unknown) => err instanceof DocumentError && err.status === 403,
    );

    // Restore collaborator to editor, then revokeAgent -> revokeAgent commits under decks FOR UPDATE, subsequent merge MUST fail with AGENT_REVOKED
    await authMod.setDeckMember(deck.id, collab.id, 'editor', humanAccess);
    await authMod.revokeAgent(deck.id, agentId3, humanAccess);
    await assert.rejects(
      () =>
        storeMod.decideProposal(begun3.draftId, 'apply', 'revoked_apply', humanAccess.actor, humanAccess, fin3.version, {
          reviewedRevision: afterConcurrent.revision,
        }),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_REVOKED',
    );

    const finalDeck = await storeMod.getDeck(deck.id, humanAccess);
    assert.equal(finalDeck.revision, afterConcurrent.revision);
    assert.equal(finalDeck.slides[0].elements.find(e => e.id === 'card_1')?.text, '阶段一');
  });
}
