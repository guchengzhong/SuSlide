import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  dependenciesFor,
  diagnoseDeck,
  makeElement,
  newDeck,
  type Deck,
  type Operation,
} from '@suslide/document';
import type { ProposalSummary } from '../apps/api/src/store.ts';
import type { QualityReport } from '../apps/api/src/quality.ts';
import type { AgentTask } from '../apps/api/src/tasks.ts';
import {
  areTaskScopesEquivalent,
  buildConnectAgentCommand,
  buildExternalTaskPayload,
  buildJoinTicketCommand,
  buildQualityExternalTaskPayload,
  buildSelectionExternalTaskPayload,
  canSwitchThreadWorker,
  classifyWorkerVisualStatus,
  collectThreadProposals,
  computeThreadContentSignature,
  countNonDefaultComposerSettings,
  createEmptyThreadComposerDraft,
  decideThreadScrollAction,
  describeQueuedTurnRecovery,
  describeWorkerQueueHint,
  DIRECT_SESSION_RESUME_COMMAND,
  evaluateThreadComposerScope,
  extractLegacyBuiltinTasks,
  filterAndSortThreads,
  filterSelectableWorkersForThread,
  formatComposerSendButtonLabel,
  formatTaskScopeBadge,
  formatWorkerCli,
  formatWorkerStatusText,
  isAgyWorker,
  isLegacyAgyParkedWorker,
  isNearScrollBottom,
  isTicketExpiredAt,
  isWorkerBoundToOtherThread,
  isWorkerEffectivelyOnline,
  isWorkerSelectableForThread,
  matchProposalsForTurn,
  resolveDefaultConversationThread,
  resolveFocusedWorkspaceProposal,
  resolveTurnActivityTimeline,
  sanitizeAgentCliName,
  sanitizeWorkerDisplayName,
  shouldAcceptHubPollResponse,
  shouldAcceptTicketResponse,
  summarizeLeftThreadRowStatus,
  threadHasActiveTurn,
  threadNeedsReview,
  validatePendingTicketSession,
  workerCoversTaskScope,
  workerNeedsDirectResume,
  type HubThread,
  type HubTurn,
  type HubWorker,
} from '../apps/web/src/agentHubModel.ts';
import { ChatImageDrafts } from '../apps/web/src/chatImages.ts';
import { buildSelectionContextSignature } from '../apps/web/src/semanticsModel.ts';

function buildFixtureDeck(): Deck {
  let deck = newDeck('deck_v08', 'SuSlide v0.8 演示文稿', 's1');
  const ops: Operation[] = [
    {
      type: 'addSlide',
      slideId: 's2',
      name: '第 2 页',
      background: '#FFFFFF',
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'el_title',
        type: 'text',
        name: '标题',
        text: '季度产品规划',
        geometry: { x: 80, y: 72, width: 520, height: 84, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'el_card',
        type: 'rect',
        name: '要点卡片',
        text: '核心目标与里程碑',
        geometry: { x: 80, y: 200, width: 420, height: 180, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'el_out',
        type: 'text',
        name: '页脚版权',
        text: 'Confidential 2026',
        geometry: { x: 1320, y: 690, width: 200, height: 48, rotation: 0 },
      }),
    },
  ];
  deck = applyBatch(deck, {
    idempotencyKey: 'hub_fixture_init',
    readSet: dependenciesFor(deck, ops),
    ops,
  }).deck;
  return deck;
}

function makeTurn(overrides: Partial<HubTurn> & Pick<HubTurn, 'id'>): HubTurn {
  return {
    id: overrides.id,
    seq: overrides.seq ?? '1',
    deckId: overrides.deckId ?? 'deck_v08',
    agentId: overrides.agentId ?? 'worker_1',
    actor: overrides.actor ?? { id: 'u_alice', name: 'Alice', role: 'editor' },
    requestKey: overrides.requestKey ?? `req_${overrides.id}`,
    prompt: overrides.prompt ?? '优化当前页版式',
    scope: overrides.scope ?? { kind: 'pages', slideIds: ['s1'] },
    targets: overrides.targets ?? ['第 1 页'],
    status: overrides.status ?? 'completed',
    version: overrides.version ?? 1,
    model: overrides.model ?? 'external',
    createdAt: overrides.createdAt ?? '2026-12-17T09:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-17T09:01:00.000Z',
    proposalIds: overrides.proposalIds ?? [],
    canStop: overrides.canStop ?? false,
    execution: 'execution' in overrides ? overrides.execution : 'external',
    threadId: overrides.threadId,
    workerId: 'workerId' in overrides ? overrides.workerId : 'worker_1',
    progressText: overrides.progressText,
    activity: overrides.activity,
    summary: overrides.summary,
    error: overrides.error,
    proposalSummaries: overrides.proposalSummaries,
    designMode: overrides.designMode ?? 'quick',
    budgetMinutes: overrides.budgetMinutes ?? 5,
    quality: overrides.quality,
  };
}

function makeProposal(
  overrides: Partial<ProposalSummary> & Pick<ProposalSummary, 'id'>,
): ProposalSummary {
  return {
    id: overrides.id,
    deckId: overrides.deckId ?? 'deck_v08',
    title: overrides.title ?? `草稿 ${overrides.id}`,
    actor: overrides.actor ?? { id: 'worker_1', name: '我的助理', role: 'agent' },
    status: overrides.status ?? 'pending',
    version: overrides.version ?? 2,
    baseRevision: overrides.baseRevision ?? 2,
    originRevision: overrides.originRevision ?? 2,
    details: overrides.details ?? [],
    operationCount: overrides.operationCount ?? 3,
    warningCount: overrides.warningCount ?? 0,
    createdAt: overrides.createdAt ?? '2026-12-17T09:00:30.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-17T09:01:00.000Z',
    stream: overrides.stream,
  };
}

describe('SuSlide v0.8 Agent Hub web pure model', () => {
  test('connect command builder defaults to auto-detect and supports explicit --cli with sanitized name', () => {
    assert.equal(
      buildConnectAgentCommand('deck_v08'),
      'node scripts/connect-agent.mjs --deck deck_v08 --name "我的助理"',
    );
    assert.equal(
      buildConnectAgentCommand('deck_v08', '设计助理', 'auto'),
      'node scripts/connect-agent.mjs --deck deck_v08 --name "设计助理"',
    );
    assert.equal(
      buildConnectAgentCommand('deck_v08', '我的 Codex', 'codex'),
      'node scripts/connect-agent.mjs --deck deck_v08 --name "我的 Codex" --cli codex',
    );
    assert.equal(
      buildConnectAgentCommand('deck_v08', 'OpenCode 终端', 'opencode'),
      'node scripts/connect-agent.mjs --deck deck_v08 --name "OpenCode 终端" --cli opencode',
    );
    assert.equal(
      buildConnectAgentCommand('deck_v08', 'AGY 助手', 'agy'),
      'node scripts/connect-agent.mjs --deck deck_v08 --name "AGY 助手" --cli agy',
    );
    assert.equal(sanitizeAgentCliName('  助理"$`\\测试\n  '), '助理 测试');
    assert.equal(sanitizeAgentCliName('"\n$`'), '我的助理');
    assert.equal(formatWorkerCli('codex'), 'Codex');
    assert.equal(formatWorkerCli('agy'), 'AGY');
    assert.equal(formatWorkerCli(undefined), '自动识别');
  });

  test('hub poll guard rejects out-of-order, cross-deck, cross-user, and unauthorized responses', () => {
    assert.equal(
      shouldAcceptHubPollResponse({
        requestSeq: 4,
        latestAppliedSeq: 3,
        requestDeckId: 'deck_a',
        activeDeckId: 'deck_a',
        requestUserId: 'u_1',
        activeUserId: 'u_1',
        canRead: true,
      }),
      true,
    );
    // Out-of-order older response must not overwrite newer state
    assert.equal(
      shouldAcceptHubPollResponse({
        requestSeq: 3,
        latestAppliedSeq: 4,
        requestDeckId: 'deck_a',
        activeDeckId: 'deck_a',
        requestUserId: 'u_1',
        activeUserId: 'u_1',
        canRead: true,
      }),
      false,
    );
    // Switched to another deck before response arrived
    assert.equal(
      shouldAcceptHubPollResponse({
        requestSeq: 5,
        latestAppliedSeq: 4,
        requestDeckId: 'deck_a',
        activeDeckId: 'deck_b',
        requestUserId: 'u_1',
        activeUserId: 'u_1',
        canRead: true,
      }),
      false,
    );
    // Switched account or lost read access
    assert.equal(
      shouldAcceptHubPollResponse({
        requestSeq: 5,
        latestAppliedSeq: 4,
        requestDeckId: 'deck_a',
        activeDeckId: 'deck_a',
        requestUserId: 'u_1',
        activeUserId: 'u_2',
        canRead: true,
      }),
      false,
    );
    assert.equal(
      shouldAcceptHubPollResponse({
        requestSeq: 5,
        latestAppliedSeq: 4,
        requestDeckId: 'deck_a',
        activeDeckId: 'deck_a',
        requestUserId: 'u_1',
        activeUserId: 'u_1',
        canRead: false,
      }),
      false,
    );
  });

  test('worker handoff locks during queued/running turns and reports honest offline queueing without builtin fallback', () => {
    const runningThread: HubThread = {
      id: 'thr_run',
      deckId: 'deck_v08',
      title: '正在生成的任务',
      workerId: 'w1',
      archived: false,
      createdAt: '2026-12-17T09:00:00.000Z',
      updatedAt: '2026-12-17T09:01:00.000Z',
      turns: [makeTurn({ id: 't_run', threadId: 'thr_run', status: 'running' })],
    };
    const queuedThread: HubThread = {
      ...runningThread,
      id: 'thr_queue',
      turns: [makeTurn({ id: 't_q', threadId: 'thr_queue', status: 'queued' })],
    };
    const idleThread: HubThread = {
      ...runningThread,
      id: 'thr_idle',
      turns: [makeTurn({ id: 't_done', threadId: 'thr_idle', status: 'completed' })],
    };

    assert.equal(threadHasActiveTurn(runningThread), true);
    assert.equal(threadHasActiveTurn(queuedThread), true);
    assert.equal(threadHasActiveTurn(idleThread), false);

    assert.equal(canSwitchThreadWorker(runningThread, true), false);
    assert.equal(canSwitchThreadWorker(queuedThread, true), false);
    assert.equal(canSwitchThreadWorker(idleThread, true), true);
    assert.equal(canSwitchThreadWorker(idleThread, false), false);

    assert.equal(describeWorkerQueueHint([], null).willQueue, true);

    const workers: HubWorker[] = [
      { id: 'w_off', name: '离线助理', cli: 'codex', online: false, busy: false, slideIds: null },
      { id: 'w_busy', name: '忙碌助理', cli: 'opencode', online: true, busy: true, slideIds: null, activeTaskId: 't1' },
      { id: 'w_idle', name: '空闲助理', cli: 'agy', online: true, busy: false, slideIds: null },
    ];

    assert.equal(describeWorkerQueueHint([workers[0]], null).willQueue, true);
    assert.equal(describeWorkerQueueHint(workers, 'w_off').willQueue, true);
    assert.equal(describeWorkerQueueHint(workers, 'w_busy').willQueue, true);
    assert.equal(describeWorkerQueueHint(workers, 'w_idle').willQueue, false);
    assert.equal(describeWorkerQueueHint(workers, null).willQueue, false);
  });

  test('concurrent threads on the same worker never leak proposals, follow state, or auto-adopt prior unapproved drafts', () => {
    const turnA1 = makeTurn({
      id: 'task_a1',
      threadId: 'thr_a',
      agentId: 'worker_shared',
      workerId: 'worker_shared',
      status: 'completed',
      proposalIds: ['prop_a1'],
    });
    // Ordinary follow-up question in thread A with no draft generated: must NOT inherit or adopt prop_a1
    const turnA2 = makeTurn({
      id: 'task_a2',
      threadId: 'thr_a',
      agentId: 'worker_shared',
      workerId: 'worker_shared',
      status: 'completed',
      prompt: '解释一下刚才封面的配色思路',
      summary: '采用了深蓝主色配合高对比标题。',
      proposalIds: [],
    });
    const turnB1 = makeTurn({
      id: 'task_b1',
      threadId: 'thr_b',
      agentId: 'worker_shared',
      workerId: 'worker_shared',
      status: 'running',
      progressText: '正在排版第 2 页数据卡片',
      proposalIds: [],
    });

    const propA1 = makeProposal({
      id: 'prop_a1',
      actor: { id: 'worker_shared', name: '共享助理', role: 'agent' },
      status: 'pending',
      stream: {
        ownerId: 'u_alice',
        taskId: 'task_a1',
        phase: 'ready',
        label: '封面已完成',
        groups: 3,
        baseRevision: 2,
        lastDetails: [],
        startedAt: '2026-12-17T09:00:10.000Z',
      },
    });
    const propB1 = makeProposal({
      id: 'prop_b1',
      actor: { id: 'worker_shared', name: '共享助理', role: 'agent' },
      status: 'building',
      stream: {
        ownerId: 'u_alice',
        taskId: 'task_b1',
        phase: 'editing',
        label: '正在写入第 2 页',
        groups: 1,
        baseRevision: 2,
        lastDetails: [],
        startedAt: '2026-12-17T09:02:00.000Z',
      },
    });

    const threadA: HubThread = {
      id: 'thr_a',
      deckId: 'deck_v08',
      title: '封面设计',
      workerId: 'worker_shared',
      archived: false,
      createdAt: '2026-12-17T09:00:00.000Z',
      updatedAt: '2026-12-17T09:01:30.000Z',
      turns: [turnA1, turnA2],
    };
    const threadB: HubThread = {
      id: 'thr_b',
      deckId: 'deck_v08',
      title: '第二页数据排版',
      workerId: 'worker_shared',
      archived: false,
      createdAt: '2026-12-17T09:02:00.000Z',
      updatedAt: '2026-12-17T09:02:20.000Z',
      turns: [turnB1],
    };

    const proposals = [propB1, propA1];
    const allTurns = [turnA1, turnA2, turnB1];

    assert.deepEqual(
      matchProposalsForTurn(turnA1, proposals, allTurns).map(p => p.id),
      ['prop_a1'],
    );
    assert.deepEqual(matchProposalsForTurn(turnA2, proposals, allTurns), []);
    assert.deepEqual(
      matchProposalsForTurn(turnB1, proposals, allTurns).map(p => p.id),
      ['prop_b1'],
    );
    assert.deepEqual(
      collectThreadProposals(threadA, proposals, allTurns).map(p => p.id),
      ['prop_a1'],
    );

    // When following task_b1, workbench and auto-follow stay strictly on prop_b1
    const focusedOnB = resolveFocusedWorkspaceProposal({
      proposals,
      previewId: null,
      followTaskId: 'task_b1',
      followAgentId: 'worker_shared',
      activeThreadId: 'thr_a',
      threads: [threadA, threadB],
    });
    assert.equal(focusedOnB.followProposal?.id, 'prop_b1');
    assert.equal(focusedOnB.activeProposal?.id, 'prop_b1');

    // When not following a specific task and user switches to thread A, workbench focuses thread A's pending prop_a1
    const focusedOnThreadA = resolveFocusedWorkspaceProposal({
      proposals,
      previewId: null,
      followTaskId: null,
      followAgentId: null,
      activeThreadId: 'thr_a',
      threads: [threadA, threadB],
    });
    assert.equal(focusedOnThreadA.activeProposal?.id, 'prop_a1');
  });

  test('thread filters, search, and legacy built-in task compatibility separation', () => {
    const workers: HubWorker[] = [
      { id: 'w1', name: '封面工坊', cli: 'codex', online: true, busy: true, slideIds: null },
    ];
    const propReview = makeProposal({
      id: 'p_rev',
      status: 'pending',
      stream: {
        ownerId: 'u_alice',
        taskId: 't_rev',
        phase: 'ready',
        label: '完成',
        groups: 2,
        baseRevision: 2,
        lastDetails: [],
        startedAt: '2026-12-17T08:00:00.000Z',
      },
    });

    const thrActive: HubThread = {
      id: 'thr_active',
      deckId: 'deck_v08',
      title: '重排核心架构图',
      workerId: 'w1',
      archived: false,
      createdAt: '2026-12-17T09:00:00.000Z',
      updatedAt: '2026-12-17T09:05:00.000Z',
      turns: [makeTurn({ id: 't_act', threadId: 'thr_active', status: 'running', progressText: '绘制连接箭头' })],
    };
    const thrReview: HubThread = {
      id: 'thr_review',
      deckId: 'deck_v08',
      title: '封面主视觉润色',
      workerId: 'w1',
      archived: false,
      createdAt: '2026-12-17T08:00:00.000Z',
      updatedAt: '2026-12-17T09:10:00.000Z',
      turns: [makeTurn({ id: 't_rev', threadId: 'thr_review', status: 'completed', proposalIds: ['p_rev'] })],
    };
    const thrHistory: HubThread = {
      id: 'thr_done',
      deckId: 'deck_v08',
      title: '大纲咨询问答',
      workerId: null,
      archived: false,
      createdAt: '2026-12-17T07:00:00.000Z',
      updatedAt: '2026-12-17T07:10:00.000Z',
      turns: [makeTurn({ id: 't_done', threadId: 'thr_done', status: 'completed', summary: '建议分为四个章节' })],
    };
    const thrArchived: HubThread = {
      id: 'thr_arch',
      deckId: 'deck_v08',
      title: '早期归档草稿',
      workerId: null,
      archived: true,
      createdAt: '2026-12-16T07:00:00.000Z',
      updatedAt: '2026-12-16T07:10:00.000Z',
      turns: [makeTurn({ id: 't_arch', threadId: 'thr_arch', status: 'completed' })],
    };

    const threads = [thrHistory, thrReview, thrActive, thrArchived];
    const proposals = [propReview];

    assert.equal(threadNeedsReview(thrReview, proposals, threads.flatMap(t => t.turns)), true);
    assert.deepEqual(
      filterAndSortThreads(threads, { filter: 'all', query: '', workers, proposals }).map(t => t.id),
      ['thr_active', 'thr_review', 'thr_done'],
    );
    assert.deepEqual(
      filterAndSortThreads(threads, { filter: 'active', query: '', workers, proposals }).map(t => t.id),
      ['thr_active'],
    );
    assert.deepEqual(
      filterAndSortThreads(threads, { filter: 'review', query: '', workers, proposals }).map(t => t.id),
      ['thr_review'],
    );
    assert.deepEqual(
      filterAndSortThreads(threads, { filter: 'history', query: '', workers, proposals }).map(t => t.id),
      ['thr_done', 'thr_arch'],
    );
    assert.deepEqual(
      filterAndSortThreads(threads, { filter: 'all', query: '连接箭头', workers, proposals }).map(t => t.id),
      ['thr_active'],
    );

    const legacyBuiltin: AgentTask = {
      ...makeTurn({ id: 'legacy_v07_1', execution: undefined, threadId: undefined }),
    };
    const externalOrphan: HubTurn = makeTurn({ id: 'ext_new_1', execution: 'external', threadId: 'thr_pending' });
    const extracted = extractLegacyBuiltinTasks(
      [legacyBuiltin, thrActive.turns[0], externalOrphan],
      threads,
    );
    assert.deepEqual(extracted.map(t => t.id), ['legacy_v07_1']);
  });

  test('per-thread composer auto-attaches canvas selection, supports clearing, isolates threads, and blocks drifted selections', () => {
    const deck = buildFixtureDeck();
    const s1 = deck.slides[0];

    const draftThread1 = createEmptyThreadComposerDraft('s1', 'w1');
    draftThread1.text = '把这两个元素改成深蓝商务风';
    const draftThread2 = createEmptyThreadComposerDraft('s2', null);
    draftThread2.text = '单独规划第二页时间轴';
    draftThread2.scopeChoice = 'current';

    // 1. Thread 1 automatically attaches selected elements on s1
    const autoAttached = evaluateThreadComposerScope(draftThread1, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_card', 'el_title'],
    });
    assert.equal(autoAttached.usingSelectionAttachment, true);
    assert.equal(autoAttached.scopeValid, true);
    assert.deepEqual(autoAttached.effectiveScope, {
      kind: 'objects',
      slideId: 's1',
      objectIds: ['el_card', 'el_title'],
    });

    // Thread 2 draft remains isolated on s2 whole-slide scope
    const evalThread2 = evaluateThreadComposerScope(draftThread2, {
      deck,
      slide: deck.slides[1],
      slideId: 's2',
      rawSelectedIds: [],
    });
    assert.equal(evalThread2.usingSelectionAttachment, false);
    assert.deepEqual(evalThread2.effectiveScope, { kind: 'pages', slideIds: ['s2'] });
    assert.equal(draftThread1.text, '把这两个元素改成深蓝商务风');

    // 2. Clearing the selection attachment suppresses re-attaching the exact same selection signature
    const sigPair = buildSelectionContextSignature(deck.id, s1, ['el_card', 'el_title']);
    const clearedDraft = {
      ...draftThread1,
      dismissedSelectionSignature: sigPair,
    };
    const afterClear = evaluateThreadComposerScope(clearedDraft, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_card', 'el_title'],
    });
    assert.equal(afterClear.usingSelectionAttachment, false);
    assert.deepEqual(afterClear.effectiveScope, { kind: 'pages', slideIds: ['s1'] });

    // Selecting a different object re-enables selection attachment automatically
    const newSelectionEval = evaluateThreadComposerScope(clearedDraft, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_card'],
    });
    assert.equal(newSelectionEval.usingSelectionAttachment, true);
    assert.deepEqual(newSelectionEval.effectiveScope, {
      kind: 'objects',
      slideId: 's1',
      objectIds: ['el_card'],
    });

    // 3. Frozen/bound selection with restructure: true works when valid, and blocks submission on drift or partial deletion
    const boundDraft = {
      ...draftThread1,
      restructure: true,
      boundSelection: {
        slideId: 's1',
        objectIds: ['el_title', 'el_card'],
        signature: sigPair,
      },
    };
    const validRestructure = evaluateThreadComposerScope(boundDraft, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_title', 'el_card'],
    });
    assert.equal(validRestructure.scopeValid, true);
    assert.equal(validRestructure.selectionDrifted, false);
    assert.deepEqual(validRestructure.effectiveScope, {
      kind: 'objects',
      slideId: 's1',
      objectIds: ['el_card', 'el_title'],
      restructure: true,
    });
    assert.equal(formatTaskScopeBadge(validRestructure.effectiveScope, deck), '第 1 页 · 选区重构 2 项');

    // Canvas selection changed to single element -> must NOT silently shrink bound target!
    const shrunkEval = evaluateThreadComposerScope(boundDraft, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_title'],
    });
    assert.equal(shrunkEval.selectionDrifted, true);
    assert.equal(shrunkEval.scopeValid, false);

    // Underlying element text changed externally while composer had bound selection -> drift detected
    const mutateOps: Operation[] = [
      { type: 'setText', slideId: 's1', objectId: 'el_title', text: '被外部协作者改过的标题' },
    ];
    const mutatedDeck = applyBatch(deck, {
      idempotencyKey: 'hub_fixture_mutate',
      readSet: dependenciesFor(deck, mutateOps),
      ops: mutateOps,
    }).deck;
    const mutatedEval = evaluateThreadComposerScope(boundDraft, {
      deck: mutatedDeck,
      slide: mutatedDeck.slides[0],
      slideId: 's1',
      rawSelectedIds: ['el_title', 'el_card'],
    });
    assert.equal(mutatedEval.selectionDrifted, true);
    assert.equal(mutatedEval.scopeValid, false);

    // 4. Preview mode follow-up guard: unmerged draft objects must never auto-become formal object authorization
    const previewFollowUpEval = evaluateThreadComposerScope(createEmptyThreadComposerDraft('s1', 'w1'), {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['draft_only_obj_1', 'el_title'],
      inPreview: true,
    });
    assert.equal(previewFollowUpEval.usingSelectionAttachment, false);
    assert.equal(previewFollowUpEval.scopeValid, true);
    assert.deepEqual(previewFollowUpEval.effectiveScope, { kind: 'pages', slideIds: ['s1'] });

    // Pre-existing bound selection is paused/blocked while in draft preview until switched to page/deck scope
    const previewBoundEval = evaluateThreadComposerScope(boundDraft, {
      deck,
      slide: s1,
      slideId: 's1',
      rawSelectedIds: ['el_title', 'el_card'],
      inPreview: true,
    });
    assert.equal(previewBoundEval.selectionDrifted, true);
    assert.equal(previewBoundEval.scopeValid, false);

    // Previewing a newly added unmerged draft slide safely falls back to formal deck scope for follow-up questions
    const previewNewDraftSlideEval = evaluateThreadComposerScope(
      createEmptyThreadComposerDraft('s3_unmerged_draft', 'w1'),
      {
        deck,
        slide: undefined,
        slideId: 's3_unmerged_draft',
        rawSelectedIds: ['draft_only_obj_2'],
        inPreview: true,
      },
    );
    assert.equal(previewNewDraftSlideEval.usingSelectionAttachment, false);
    assert.equal(previewNewDraftSlideEval.scopeValid, true);
    assert.deepEqual(previewNewDraftSlideEval.effectiveScope, { kind: 'deck' });
  });

  test('all external task payload builders enforce execution: external and preserve modes & quality metadata', () => {
    const taskPayload = buildExternalTaskPayload({
      idempotencyKey: 'idem_turn_1',
      threadId: 'thr_1',
      workerId: 'w_1',
      rawPrompt: '使用专业工作室模式设计整套开题封面',
      scope: { kind: 'pages', slideIds: ['s1'] },
      designMode: 'studio',
      budgetMinutes: 60,
      deckSlideCount: 2,
    });
    assert.equal(taskPayload.execution, 'external');
    assert.equal(taskPayload.threadId, 'thr_1');
    assert.equal(taskPayload.workerId, 'w_1');
    assert.equal(taskPayload.designMode, 'studio');
    assert.equal(taskPayload.budgetMinutes, 60);
    assert.deepEqual(taskPayload.scope, { kind: 'pages', slideIds: ['s1'] });

    // Invalid budget for 'fine' falls back to recommended valid budget in [12, 20, 30, 60]
    const finePayload = buildExternalTaskPayload({
      idempotencyKey: 'idem_turn_2',
      rawPrompt: '精细美化整份文稿',
      scope: { kind: 'deck' },
      designMode: 'fine',
      budgetMinutes: 5,
      deckSlideCount: 2,
    });
    assert.equal(finePayload.execution, 'external');
    assert.equal('threadId' in finePayload, false);
    assert.ok([12, 20, 30, 60].includes(finePayload.budgetMinutes!));

    // Quality diagnosis repair also dispatches through POST /tasks with execution: 'external'
    const deck = buildFixtureDeck();
    const analysis = diagnoseDeck(deck, { profile: 'general' });
    const repairable = analysis.issues.find(i => i.repairable) ?? analysis.issues[0];
    assert.ok(repairable, 'fixture deck with out-of-bounds element el_out should produce a quality issue');

    const report: QualityReport = {
      id: 'qrep_v08',
      deckId: deck.id,
      source: { revision: deck.revision },
      scope: { slideIds: ['s1', 's2'] },
      analysis,
      contentHash: 'hash_v08',
      createdAt: '2026-12-17T09:00:00.000Z',
    };
    const qualityPayload = buildQualityExternalTaskPayload({
      report,
      selectedIssueIds: [repairable.id],
      idempotencyKey: 'idem_q_1',
    });
    assert.equal(qualityPayload.execution, 'external');
    assert.deepEqual(qualityPayload.quality, {
      reportId: 'qrep_v08',
      issueIds: [repairable.id],
    });
    assert.equal(qualityPayload.scope.kind, 'pages');
  });

  test('v0.9 join ticket command, pending confirmation guard, expiry, and race isolation without exposing bindingCode', () => {
    const cmd = buildJoinTicketCommand('deck_v09', 'tkt_AbC123_-xyz987');
    assert.equal(cmd, 'node scripts/connect-agent.mjs --deck deck_v09 --join tkt_AbC123_-xyz987');
    assert.equal(cmd.includes('--name'), false);
    assert.equal(cmd.includes('--cli'), false);

    assert.equal(sanitizeWorkerDisplayName('  设计主力\n\tAgent  '), '设计主力 Agent');
    assert.equal(sanitizeWorkerDisplayName('   \n\t '), '');

    // Ticket response race & authorization guard
    assert.equal(
      shouldAcceptTicketResponse({
        requestEpoch: 2,
        currentEpoch: 2,
        requestDeckId: 'deck_v09',
        activeDeckId: 'deck_v09',
        requestTicketId: 'tid_1',
        activeTicketId: 'tid_1',
        canEdit: true,
      }),
      true,
    );
    assert.equal(
      shouldAcceptTicketResponse({
        requestEpoch: 1,
        currentEpoch: 2,
        requestDeckId: 'deck_v09',
        activeDeckId: 'deck_v09',
        requestTicketId: 'tid_1',
        activeTicketId: 'tid_1',
        canEdit: true,
      }),
      false,
    );
    assert.equal(
      shouldAcceptTicketResponse({
        requestEpoch: 2,
        currentEpoch: 2,
        requestDeckId: 'deck_v09',
        activeDeckId: 'deck_other',
        requestTicketId: 'tid_1',
        activeTicketId: 'tid_1',
        canEdit: true,
      }),
      false,
    );
    assert.equal(
      shouldAcceptTicketResponse({
        requestEpoch: 2,
        currentEpoch: 2,
        requestDeckId: 'deck_v09',
        activeDeckId: 'deck_v09',
        requestTicketId: 'tid_old',
        activeTicketId: 'tid_new',
        canEdit: true,
      }),
      false,
    );
    assert.equal(
      shouldAcceptTicketResponse({
        requestEpoch: 2,
        currentEpoch: 2,
        requestDeckId: 'deck_v09',
        activeDeckId: 'deck_v09',
        canEdit: false,
      }),
      false,
    );

    // Expiry check
    assert.equal(isTicketExpiredAt('2026-12-17T10:00:00.000Z', Date.parse('2026-12-17T10:00:00.000Z')), true);
    assert.equal(isTicketExpiredAt('2026-12-17T10:05:00.000Z', Date.parse('2026-12-17T10:00:00.000Z')), false);

    // Pending session source & deck check (must never surface secret bindingCode in display label)
    const validSession = validatePendingTicketSession(
      {
        id: 'cs_1',
        bindingCode: '9X8Y7Z',
        agentName: '当前对话助理',
        deckId: 'deck_v09',
        deckTitle: '年度规划汇报',
        status: 'PENDING',
        slideIds: null,
        expiresAt: '2026-12-17T10:15:00.000Z',
        purpose: 'worker',
        cli: 'codex',
      },
      'deck_v09',
      '年度规划汇报',
    );
    assert.equal(validSession.ok, true);
    if (validSession.ok) {
      assert.equal(validSession.agentLabel.includes('9X8Y7Z'), false);
      assert.equal(validSession.deckTitle, '年度规划汇报');
    }

    const crossDeckSession = validatePendingTicketSession(
      {
        id: 'cs_2',
        bindingCode: '1A2B3C',
        agentName: '串稿请求',
        deckId: 'deck_wrong',
        deckTitle: '另一份文稿',
        status: 'PENDING',
        slideIds: null,
        expiresAt: '2026-12-17T10:15:00.000Z',
        purpose: 'worker',
      },
      'deck_v09',
      '年度规划汇报',
    );
    assert.equal(crossDeckSession.ok, false);
  });

  test('v0.9 direct worker single-thread binding filters out other threads connections and reports accurate auto-assign queueing', () => {
    const boundToAIdle: HubWorker = {
      id: 'w_direct_a',
      name: '直连 A（空闲但已绑 A）',
      cli: 'codex',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: 'thr_a',
    };
    const boundToBBusy: HubWorker = {
      id: 'w_direct_b',
      name: '直连 B（忙碌已绑 B）',
      cli: 'agy',
      online: true,
      busy: true,
      slideIds: null,
      activeTaskId: 'task_b1',
      sessionMode: 'direct',
      boundThreadId: 'thr_b',
    };
    const unboundDirectOnline: HubWorker = {
      id: 'w_direct_free',
      name: '新直连（尚未领首单）',
      cli: 'opencode',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: null,
    };

    assert.equal(formatWorkerStatusText(boundToAIdle), '空闲');
    assert.equal(formatWorkerStatusText(boundToBBusy), '忙碌');
    assert.equal(formatWorkerStatusText({ online: false, busy: false }), '离线');

    // Bound direct worker is ONLY selectable for its own bound thread
    assert.equal(isWorkerBoundToOtherThread(boundToAIdle, 'thr_a'), false);
    assert.equal(isWorkerBoundToOtherThread(boundToAIdle, 'thr_b'), true);
    assert.equal(isWorkerBoundToOtherThread(boundToAIdle, null), true);
    assert.equal(isWorkerSelectableForThread(unboundDirectOnline, null), true);
    assert.equal(isWorkerSelectableForThread(unboundDirectOnline, 'thr_b'), true);

    const onlyBoundWorkers = [boundToAIdle, boundToBBusy];

    // New task (targetThreadId = null): neither bound direct worker is selectable, and auto-assign MUST queue!
    assert.deepEqual(filterSelectableWorkersForThread(onlyBoundWorkers, null), []);
    const hintForNewWhenAllBound = describeWorkerQueueHint(onlyBoundWorkers, null, null);
    assert.equal(hintForNewWhenAllBound.willQueue, true);
    assert.equal(hintForNewWhenAllBound.idleOnlineCount, 0);
    assert.equal(hintForNewWhenAllBound.selectableCount, 0);
    assert.equal(hintForNewWhenAllBound.boundElsewhereCount, 2);

    // Thread C (unbound to A or B): even though boundToAIdle is online & idle, auto-assign MUST NOT claim it is available!
    assert.deepEqual(filterSelectableWorkersForThread(onlyBoundWorkers, 'thr_c'), []);
    const hintForThreadC = describeWorkerQueueHint(onlyBoundWorkers, null, 'thr_c');
    assert.equal(hintForThreadC.willQueue, true);
    assert.equal(hintForThreadC.idleOnlineCount, 0);

    // Stale explicit selection of boundToAIdle on Thread C must warn and queue
    const staleExplicitOnC = describeWorkerQueueHint(onlyBoundWorkers, 'w_direct_a', 'thr_c');
    assert.equal(staleExplicitOnC.willQueue, true);

    // Thread A itself CAN use its own bound idle direct worker w_direct_a
    assert.deepEqual(
      filterSelectableWorkersForThread(onlyBoundWorkers, 'thr_a').map(w => w.id),
      ['w_direct_a'],
    );
    const hintForThreadA = describeWorkerQueueHint(onlyBoundWorkers, null, 'thr_a');
    assert.equal(hintForThreadA.willQueue, false);
    assert.equal(hintForThreadA.idleOnlineCount, 1);

    // Once a fresh unbound direct worker connects, new tasks see it as selectable and ready
    const withFreshDirect = [...onlyBoundWorkers, unboundDirectOnline];
    assert.deepEqual(
      filterSelectableWorkersForThread(withFreshDirect, null).map(w => w.id),
      ['w_direct_free'],
    );
    const hintWithFresh = describeWorkerQueueHint(withFreshDirect, null, null);
    assert.equal(hintWithFresh.willQueue, false);
    assert.equal(hintWithFresh.idleOnlineCount, 1);
    assert.equal(hintWithFresh.boundElsewhereCount, 2);
  });

  test('v0.10 standby delivery states: waiting/notified/resume, disconnected direct resume command, and non-blocking resume', () => {
    assert.equal(DIRECT_SESSION_RESUME_COMMAND, 'node scripts/direct-session.mjs next');

    const standbyWaiting: HubWorker = {
      id: 'w_standby',
      name: '直连待命',
      cli: 'codex',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: 'thr_1',
      delivery: 'waiting',
    };
    const standbyNotified: HubWorker = {
      ...standbyWaiting,
      id: 'w_notified',
      name: '直连已通知',
      delivery: 'notified',
    };
    // Even if raw `online` were true, delivery='resume' MUST NOT count as online and MUST NOT block other connections
    const resumeRequired: HubWorker = {
      ...standbyWaiting,
      id: 'w_resume',
      name: '直连需恢复',
      online: true,
      delivery: 'resume',
    };
    const lostDirect: HubWorker = {
      ...standbyWaiting,
      id: 'w_lost',
      name: '直连失联',
      online: false,
      delivery: undefined,
    };

    assert.equal(isWorkerEffectivelyOnline(standbyWaiting), true);
    assert.equal(isWorkerEffectivelyOnline(standbyNotified), true);
    assert.equal(isWorkerEffectivelyOnline(resumeRequired), false);
    assert.equal(isWorkerEffectivelyOnline(lostDirect), false);

    assert.equal(workerNeedsDirectResume(standbyWaiting), false);
    assert.equal(workerNeedsDirectResume(standbyNotified), false);
    assert.equal(workerNeedsDirectResume(resumeRequired), true);
    assert.equal(workerNeedsDirectResume(lostDirect), true);

    assert.equal(classifyWorkerVisualStatus(standbyWaiting).label, '后台待命');
    assert.equal(classifyWorkerVisualStatus(standbyNotified).label, '已通知待接单');
    assert.equal(classifyWorkerVisualStatus(resumeRequired).label, '请恢复原会话');
    assert.equal(classifyWorkerVisualStatus(lostDirect).label, '需恢复原会话');

    // Waiting standby hint
    const waitingHint = describeWorkerQueueHint([standbyWaiting], 'w_standby', 'thr_1');
    assert.equal(waitingHint.willQueue, false);
    assert.equal(waitingHint.needsResume, false);
    assert.equal(waitingHint.message.includes('自动唤醒'), false);

    // Notified standby hint offers next command fallback without claiming auto-wakeup
    const notifiedHint = describeWorkerQueueHint([standbyNotified], 'w_notified', 'thr_1');
    assert.equal(notifiedHint.hasNotifiedStandby, true);
    assert.equal(notifiedHint.resumeCommand, 'node scripts/direct-session.mjs next');
    assert.equal(notifiedHint.message.includes('自动唤醒'), false);

    // Resume required on bound thread surfaces exact direct-session next command and onlineCount=0
    const resumeHint = describeWorkerQueueHint([resumeRequired], null, 'thr_1');
    assert.equal(resumeHint.onlineCount, 0);
    assert.equal(resumeHint.willQueue, true);
    assert.equal(resumeHint.needsResume, true);
    assert.equal(resumeHint.resumeCommand, 'node scripts/direct-session.mjs next');

    // Disconnected direct worker also surfaces resume command
    const lostHint = describeWorkerQueueHint([lostDirect], 'w_lost', 'thr_1');
    assert.equal(lostHint.onlineCount, 0);
    assert.equal(lostHint.willQueue, true);
    assert.equal(lostHint.needsResume, true);
    assert.equal(lostHint.resumeCommand, 'node scripts/direct-session.mjs next');

    // `resume` worker must NOT block another fresh unbound online connection under auto-assign
    const freshUnbound: HubWorker = {
      id: 'w_fresh',
      name: '新接入直连',
      cli: 'codex',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: null,
      delivery: 'waiting',
    };
    const unblockedHint = describeWorkerQueueHint([resumeRequired, freshUnbound], null, 'thr_1');
    assert.equal(unblockedHint.willQueue, false);
    assert.equal(unblockedHint.onlineCount, 1);
    assert.equal(unblockedHint.idleOnlineCount, 1);
    assert.equal(unblockedHint.needsResume, false);
  });

  test('v0.10 turn activity timeline shows up to 6 real steps inline while active or awaiting review, and collapses after completion', () => {
    // Missing or empty activity never fabricates fake steps
    const emptyTurn = makeTurn({ id: 't_no_act', status: 'running' });
    assert.deepEqual(resolveTurnActivityTimeline(emptyTurn, []), {
      mode: 'hidden',
      items: [],
    });

    const sevenSteps = Array.from({ length: 7 }, (_, i) => ({
      label: `  真实步骤 ${i + 1}  `,
      at: `2026-12-17T10:0${i}:00.000Z`,
    }));

    // 1. Running turn -> inline, capped to latest 6 steps
    const runningTurn = makeTurn({
      id: 't_running_act',
      status: 'running',
      activity: sevenSteps,
    });
    const runningView = resolveTurnActivityTimeline(runningTurn, []);
    assert.equal(runningView.mode, 'inline');
    assert.equal(runningView.items.length, 6);
    assert.equal(runningView.items[0].label, '真实步骤 2');
    assert.equal(runningView.items[5].label, '真实步骤 7');

    // 2. Completed turn with a pending review proposal -> still inline during review
    const reviewTurn = makeTurn({
      id: 't_review_act',
      status: 'completed',
      activity: sevenSteps.slice(0, 3),
    });
    const pendingProp = makeProposal({ id: 'p_pending_act', status: 'pending' });
    const reviewView = resolveTurnActivityTimeline(reviewTurn, [pendingProp]);
    assert.equal(reviewView.mode, 'inline');
    assert.equal(reviewView.items.length, 3);

    // 3. Completed turn after proposal is applied (or pure Q&A with no pending proposal) -> collapsible
    const appliedProp = makeProposal({ id: 'p_applied_act', status: 'applied' });
    const doneView = resolveTurnActivityTimeline(reviewTurn, [appliedProp]);
    assert.equal(doneView.mode, 'collapsible');
    assert.equal(doneView.items.length, 3);

    const qaDoneView = resolveTurnActivityTimeline(reviewTurn, []);
    assert.equal(qaDoneView.mode, 'collapsible');
  });

  test('v0.10.1 auto-assign task payloads add reuseIdle:true only when workerId is unassigned across TaskPanel, Selection, and Quality', () => {
    const autoTaskPanel = buildExternalTaskPayload({
      idempotencyKey: 'idem_auto_tp',
      workerId: null,
      rawPrompt: '优化第 1 页标题层次',
      scope: { kind: 'pages', slideIds: ['s1'] },
      designMode: 'quick',
      deckSlideCount: 2,
    });
    assert.equal(autoTaskPanel.reuseIdle, true);
    assert.equal(autoTaskPanel.workerId, null);

    const explicitTaskPanel = buildExternalTaskPayload({
      idempotencyKey: 'idem_exp_tp',
      threadId: 'thr_1',
      workerId: 'w_explicit',
      rawPrompt: '继续微调配色',
      scope: { kind: 'pages', slideIds: ['s1'] },
      designMode: 'quick',
      deckSlideCount: 2,
    });
    assert.equal('reuseIdle' in explicitTaskPanel, false);
    assert.equal(explicitTaskPanel.workerId, 'w_explicit');

    const autoSelection = buildSelectionExternalTaskPayload({
      idempotencyKey: 'idem_auto_sel',
      prompt: '对齐所选卡片',
      scope: { kind: 'objects', slideId: 's1', objectIds: ['el_card', 'el_title'] },
    });
    assert.equal(autoSelection.execution, 'external');
    assert.equal(autoSelection.reuseIdle, true);

    const explicitSelection = buildSelectionExternalTaskPayload({
      idempotencyKey: 'idem_exp_sel',
      threadId: 'thr_empty',
      workerId: 'w_explicit',
      prompt: '对齐所选卡片',
      scope: { kind: 'objects', slideId: 's1', objectIds: ['el_card'] },
    });
    assert.equal('reuseIdle' in explicitSelection, false);
    assert.equal(explicitSelection.workerId, 'w_explicit');

    const deck = buildFixtureDeck();
    const analysis = diagnoseDeck(deck, { profile: 'general' });
    const issue = analysis.issues[0];
    const report: QualityReport = {
      id: 'qrep_v101',
      deckId: deck.id,
      source: { revision: deck.revision },
      scope: { slideIds: ['s1'] },
      analysis,
      contentHash: 'hash_v101',
      createdAt: '2026-12-17T11:00:00.000Z',
    };
    const autoQuality = buildQualityExternalTaskPayload({
      report,
      selectedIssueIds: [issue.id],
      idempotencyKey: 'idem_auto_q',
    });
    assert.equal(autoQuality.reuseIdle, true);

    const explicitQuality = buildQualityExternalTaskPayload({
      report,
      selectedIssueIds: [issue.id],
      idempotencyKey: 'idem_exp_q',
      workerId: 'w_explicit',
    });
    assert.equal('reuseIdle' in explicitQuality, false);
  });

  test('v0.10.1 single idle direct worker reuse conditions, separate web history vs preserved CLI chat hint, and real blocker guidance', () => {
    const agyDirectOnA: HubWorker = {
      id: 'w_agy_1',
      name: 'AGY 直连',
      cli: 'agy',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: 'thr_a',
    };
    const deadResumeOld: HubWorker = {
      id: 'w_dead_old',
      name: '旧失联会话',
      cli: 'codex',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: 'thr_old',
      delivery: 'resume',
    };

    const threadADonePage1: HubThread = {
      id: 'thr_a',
      deckId: 'deck_v08',
      title: '任务 A：封面初稿',
      workerId: 'w_agy_1',
      archived: false,
      createdAt: '2026-12-17T10:00:00.000Z',
      updatedAt: '2026-12-17T10:05:00.000Z',
      turns: [
        makeTurn({
          id: 'turn_a1',
          threadId: 'thr_a',
          workerId: 'w_agy_1',
          agentId: 'w_agy_1',
          status: 'completed',
          scope: { kind: 'pages', slideIds: ['s1'] },
          proposalIds: ['prop_a1'],
        }),
      ],
    };
    const appliedProposalA = makeProposal({
      id: 'prop_a1',
      status: 'applied',
    });

    assert.equal(
      areTaskScopesEquivalent(
        { kind: 'pages', slideIds: ['s1'] },
        { kind: 'pages', slideIds: ['s1'] },
      ),
      true,
    );
    assert.equal(
      areTaskScopesEquivalent(
        { kind: 'pages', slideIds: ['s1'] },
        { kind: 'pages', slideIds: ['s2'] },
      ),
      false,
    );
    assert.equal(workerCoversTaskScope(['s1'], { kind: 'deck' }), false);
    assert.equal(workerCoversTaskScope(['s1', 's2'], { kind: 'objects', slideId: 's1', objectIds: ['el_1'] }), true);

    // 1. Incident resolved: Task A on Page 1 completed & proposal reviewed -> New Task B on Page 1 auto-assign can reuse w_agy_1!
    // Dead `resume` worker must not block unique live idle direct worker.
    const readyReuseHint = describeWorkerQueueHint(
      [agyDirectOnA, deadResumeOld],
      null,
      null,
      {
        threads: [threadADonePage1],
        proposals: [appliedProposalA],
        scope: { kind: 'pages', slideIds: ['s1'] },
      },
    );
    assert.equal(readyReuseHint.willQueue, false);
    assert.equal(readyReuseHint.canReuseIdleDirect, true);
    assert.equal(readyReuseHint.reusableIdleWorkerId, 'w_agy_1');
    assert.ok(readyReuseHint.message.includes('无需重连'));
    assert.ok(readyReuseHint.message.includes('历史分开'));
    assert.ok(readyReuseHint.message.includes('保留原聊天'));
    assert.ok(readyReuseHint.message.includes('等待收件'));
    assert.equal(readyReuseHint.message.includes('自动唤醒'), false);

    // 2. Unreviewed pending proposal on Task A blocks reuse and states real post-review condition
    const pendingProposalA = makeProposal({
      id: 'prop_a1',
      status: 'pending',
    });
    const blockedByReviewHint = describeWorkerQueueHint([agyDirectOnA], null, null, {
      threads: [threadADonePage1],
      proposals: [pendingProposalA],
      scope: { kind: 'pages', slideIds: ['s1'] },
    });
    assert.equal(blockedByReviewHint.willQueue, true);
    assert.equal(blockedByReviewHint.canReuseIdleDirect, false);
    assert.ok(blockedByReviewHint.message.includes('同范围的任务完成并审核后'));
    assert.ok(blockedByReviewHint.message.includes('历史分开'));
    assert.ok(blockedByReviewHint.message.includes('保留原聊天'));

    // 3. Different scope (Page 2 vs Page 1) blocks reuse and explains same-scope requirement
    const blockedByScopeHint = describeWorkerQueueHint([agyDirectOnA], null, null, {
      threads: [threadADonePage1],
      proposals: [appliedProposalA],
      scope: { kind: 'pages', slideIds: ['s2'] },
    });
    assert.equal(blockedByScopeHint.willQueue, true);
    assert.equal(blockedByScopeHint.canReuseIdleDirect, false);
    assert.ok(blockedByScopeHint.message.includes('同范围的任务完成并审核后'));

    // 4. Multiple live idle direct workers (ambiguous session) cannot auto-reuse
    const secondIdleDirect: HubWorker = {
      ...agyDirectOnA,
      id: 'w_codex_2',
      name: 'Codex 直连 2',
      cli: 'codex',
      boundThreadId: 'thr_other',
    };
    const multiDirectHint = describeWorkerQueueHint([agyDirectOnA, secondIdleDirect], null, null, {
      threads: [threadADonePage1],
      proposals: [appliedProposalA],
      scope: { kind: 'pages', slideIds: ['s1'] },
    });
    assert.equal(multiDirectHint.willQueue, true);
    assert.equal(multiDirectHint.canReuseIdleDirect, false);
  });

  test('v0.10.1 AGY waiting/parked states, one-click next command, queued button label, and queued turn actionable recovery', () => {
    const agyOnlineWaiting: HubWorker = {
      id: 'w_agy_live',
      name: 'AGY 在线长等候',
      cli: 'agy',
      online: true,
      busy: false,
      slideIds: null,
      sessionMode: 'direct',
      boundThreadId: 'thr_a',
    };
    const agyLegacyWaiting: HubWorker = {
      ...agyOnlineWaiting,
      id: 'w_agy_legacy',
      name: '旧版 AGY 停等',
      delivery: 'waiting',
    };
    const agyResume: HubWorker = {
      ...agyOnlineWaiting,
      id: 'w_agy_resume',
      name: 'AGY 需恢复',
      delivery: 'resume',
    };

    assert.equal(isAgyWorker(agyOnlineWaiting), true);
    assert.equal(isLegacyAgyParkedWorker(agyOnlineWaiting), false);
    assert.equal(isLegacyAgyParkedWorker(agyLegacyWaiting), true);

    // Online AGY shows "等待收件" (never promises auto-wakeup)
    const liveVisual = classifyWorkerVisualStatus(agyOnlineWaiting);
    assert.equal(liveVisual.label, '等待收件');
    assert.equal(liveVisual.effectivelyOnline, true);
    assert.equal(liveVisual.needsResume, false);

    // Legacy AGY `delivery: 'waiting'` and `delivery: 'resume'` both require manual `next` resume
    const legacyVisual = classifyWorkerVisualStatus(agyLegacyWaiting);
    assert.equal(legacyVisual.needsResume, true);
    assert.equal(legacyVisual.effectivelyOnline, false);
    assert.equal(workerNeedsDirectResume(agyLegacyWaiting), true);
    assert.equal(isWorkerEffectivelyOnline(agyLegacyWaiting), false);

    const resumeVisual = classifyWorkerVisualStatus(agyResume);
    assert.equal(resumeVisual.needsResume, true);
    assert.equal(resumeVisual.effectivelyOnline, false);

    // New task B composer with parked legacy AGY bound to A immediately surfaces copyable `next` command
    const parkedNewTaskHint = describeWorkerQueueHint([agyLegacyWaiting], null, null);
    assert.equal(parkedNewTaskHint.willQueue, true);
    assert.equal(parkedNewTaskHint.needsResume, true);
    assert.equal(parkedNewTaskHint.resumeCommand, 'node scripts/direct-session.mjs next');
    assert.equal(parkedNewTaskHint.message.includes('自动唤醒'), false);
    assert.ok(parkedNewTaskHint.message.includes('不会后台通知'));

    // Queued turn button MUST NOT say "本轮执行中"
    assert.equal(
      formatComposerSendButtonLabel({
        isSubmitting: false,
        activeTurnStatus: 'queued',
        isExistingThread: true,
      }),
      '本轮排队中',
    );
    assert.notEqual(
      formatComposerSendButtonLabel({
        isSubmitting: false,
        activeTurnStatus: 'queued',
        isExistingThread: true,
      }),
      '本轮执行中',
    );
    assert.equal(
      formatComposerSendButtonLabel({
        isSubmitting: false,
        activeTurnStatus: 'running',
        isExistingThread: true,
      }),
      '本轮执行中',
    );
    assert.equal(
      formatComposerSendButtonLabel({
        isSubmitting: true,
        activeTurnStatus: 'queued',
        isExistingThread: false,
      }),
      '发送中…',
    );

    // Queued turn recovery provides actionable guidance when stuck
    const threadA: HubThread = {
      id: 'thr_a',
      deckId: 'deck_v08',
      title: '任务 A',
      workerId: 'w_agy_legacy',
      archived: false,
      createdAt: '2026-12-17T10:00:00.000Z',
      updatedAt: '2026-12-17T10:02:00.000Z',
      turns: [makeTurn({ id: 't_a', threadId: 'thr_a', status: 'completed', scope: { kind: 'pages', slideIds: ['s1'] } })],
    };
    const threadB: HubThread = {
      id: 'thr_b',
      deckId: 'deck_v08',
      title: '任务 B',
      workerId: null,
      archived: false,
      createdAt: '2026-12-17T10:03:00.000Z',
      updatedAt: '2026-12-17T10:03:00.000Z',
      turns: [
        makeTurn({
          id: 't_b_queued',
          threadId: 'thr_b',
          workerId: null,
          status: 'queued',
          scope: { kind: 'pages', slideIds: ['s1'] },
        }),
      ],
    };

    const recoveryLegacyAgy = describeQueuedTurnRecovery({
      turn: threadB.turns[0],
      thread: threadB,
      workers: [agyLegacyWaiting],
      threads: [threadA, threadB],
      allTurns: [...threadA.turns, ...threadB.turns],
      proposals: [],
    });
    assert.ok(recoveryLegacyAgy);
    assert.equal(recoveryLegacyAgy?.blocked, true);
    assert.equal(recoveryLegacyAgy?.resumeCommand, 'node scripts/direct-session.mjs next');

    const recoveryPendingReview = describeQueuedTurnRecovery({
      turn: threadB.turns[0],
      thread: threadB,
      workers: [agyOnlineWaiting],
      threads: [threadA, threadB],
      allTurns: [...threadA.turns, ...threadB.turns],
      proposals: [makeProposal({ id: 'p_unrev', status: 'pending' })],
    });
    assert.ok(recoveryPendingReview);
    assert.equal(recoveryPendingReview?.blocked, true);
    assert.ok(recoveryPendingReview?.message.includes('未审阅草稿'));
  });

  test('v0.11 default conversation entry, compact left-list row status, per-thread scroll memory without poll jump, and image isolation', async () => {
    // 1. Default empty history enters direct new-task input (`null`), while existing history enters active/latest thread
    assert.equal(resolveDefaultConversationThread([], null, false), null);

    const thrOld: HubThread = {
      id: 'thr_old',
      deckId: 'deck_v08',
      title: '旧讨论',
      workerId: null,
      archived: false,
      createdAt: '2026-12-17T08:00:00.000Z',
      updatedAt: '2026-12-17T08:10:00.000Z',
      turns: [makeTurn({ id: 't_old', threadId: 'thr_old', status: 'completed' })],
    };
    const thrRecent: HubThread = {
      id: 'thr_recent',
      deckId: 'deck_v08',
      title: '最近封面精修',
      workerId: null,
      archived: false,
      createdAt: '2026-12-17T09:00:00.000Z',
      updatedAt: '2026-12-17T09:30:00.000Z',
      turns: [makeTurn({ id: 't_rec', threadId: 'thr_recent', status: 'completed' })],
    };
    const thrRunning: HubThread = {
      id: 'thr_running',
      deckId: 'deck_v08',
      title: '执行中任务',
      workerId: null,
      archived: false,
      createdAt: '2026-12-17T08:30:00.000Z',
      updatedAt: '2026-12-17T09:00:00.000Z',
      turns: [makeTurn({ id: 't_run', threadId: 'thr_running', status: 'running' })],
    };

    assert.equal(resolveDefaultConversationThread([thrOld, thrRecent], null, false)?.id, 'thr_recent');
    assert.equal(resolveDefaultConversationThread([thrOld, thrRecent, thrRunning], null, false)?.id, 'thr_running');
    assert.equal(resolveDefaultConversationThread([thrOld, thrRecent], 'thr_old', false)?.id, 'thr_old');
    // Clicking "+ 新建" (`creatingNewView = true`) keeps right panel on fresh new composer
    assert.equal(resolveDefaultConversationThread([thrOld, thrRecent], null, true), null);

    // 2. Left sidebar compact row visual indicators
    const allTurns = [thrOld, thrRecent, thrRunning].flatMap(t => t.turns);
    assert.deepEqual(summarizeLeftThreadRowStatus(thrRunning, [], allTurns), {
      dot: 'running',
      shortText: '执行中',
    });
    assert.deepEqual(summarizeLeftThreadRowStatus(thrOld, [], allTurns, '未发送草稿'), {
      dot: 'draft',
      shortText: '草稿',
    });
    assert.deepEqual(summarizeLeftThreadRowStatus({ ...thrOld, archived: true }, [], allTurns), {
      dot: 'archived',
      shortText: '归档',
    });

    // 3. Per-thread scroll memory & anti-jump polling
    assert.equal(isNearScrollBottom({ scrollTop: 465, scrollHeight: 800, clientHeight: 300 }), true);
    assert.equal(isNearScrollBottom({ scrollTop: 180, scrollHeight: 800, clientHeight: 300 }), false);

    const sig1 = computeThreadContentSignature(thrRecent.turns, [], allTurns);
    const sig2 = computeThreadContentSignature(
      [{ ...thrRecent.turns[0], summary: '新增的完整回复段落' }],
      [],
      allTurns,
    );
    assert.notEqual(sig1, sig2);

    // First visit -> bottom
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: true,
        forceBottom: false,
        previous: undefined,
        nextSignature: sig1,
      }),
      { action: 'bottom' },
    );

    // User scrolled up to scrollTop=140 (`stickToBottom: false`): polling MUST NOT jump back to bottom!
    const scrolledUpSnap = { scrollTop: 140, stickToBottom: false, signature: sig1 };
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: false,
        forceBottom: false,
        previous: scrolledUpSnap,
        nextSignature: sig1,
      }),
      { action: 'preserve' },
    );
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: false,
        forceBottom: false,
        previous: scrolledUpSnap,
        nextSignature: sig2,
      }),
      { action: 'preserve' },
    );

    // Switching back to Thread A restores exact scrollTop=140
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: true,
        forceBottom: false,
        previous: scrolledUpSnap,
        nextSignature: sig2,
      }),
      { action: 'restore', restoreTop: 140 },
    );

    // At bottom (`stickToBottom: true`): no-op poll preserves, new content or explicit send scrolls to bottom
    const atBottomSnap = { scrollTop: 500, stickToBottom: true, signature: sig1 };
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: false,
        forceBottom: false,
        previous: atBottomSnap,
        nextSignature: sig1,
      }),
      { action: 'preserve' },
    );
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: false,
        forceBottom: false,
        previous: atBottomSnap,
        nextSignature: sig2,
      }),
      { action: 'bottom' },
    );
    assert.deepEqual(
      decideThreadScrollAction({
        switchedThread: false,
        forceBottom: true,
        previous: scrolledUpSnap,
        nextSignature: sig2,
      }),
      { action: 'bottom' },
    );

    // 4. Advanced settings counter & per-thread image attachment isolation
    const baseDraft = createEmptyThreadComposerDraft('s1', null);
    assert.equal(
      countNonDefaultComposerSettings({ draft: baseDraft, effectiveWorkerId: null, activeMethodCount: 0 }),
      0,
    );
    assert.equal(
      countNonDefaultComposerSettings({
        draft: { ...baseDraft, budgetCustom: true, referenceDeckId: 'deck_ref' },
        effectiveWorkerId: 'w_1',
        activeMethodCount: 2,
      }),
      4,
    );

    const imageDrafts = new ChatImageDrafts(
      async file => ({ name: file.name, mime: 'image/png', data: 'iVBORw0KGgo=' }),
      () => {},
    );
    const pngA = new File([new Uint8Array([1, 2, 3, 4])], 'a.png', { type: 'image/png' });
    const pngB = new File([new Uint8Array([5, 6, 7, 8])], 'b.png', { type: 'image/png' });
    await imageDrafts.add('["u1","d1","__new__"]', [pngA]);
    await imageDrafts.add('["u1","d1","thr_old"]', [pngB]);
    assert.equal(imageDrafts.get('["u1","d1","__new__"]').images[0]?.name, 'a.png');
    assert.equal(imageDrafts.get('["u1","d1","thr_old"]').images[0]?.name, 'b.png');
    imageDrafts.move('["u1","d1","__new__"]', '["u1","d1","thr_created"]');
    assert.equal(imageDrafts.get('["u1","d1","__new__"]').images.length, 0);
    assert.equal(imageDrafts.get('["u1","d1","thr_created"]').images[0]?.name, 'a.png');
  });
});
