import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  defaultTableOptions,
  dependenciesFor,
  DocumentError,
  makeElement,
  newDeck,
  type Deck,
  type Operation,
} from '@suslide/document';
import {
  assertAgentObjectIds,
  assertSelectionRestructure,
  buildRestructureScope,
  type Access,
} from '../apps/api/src/auth.ts';
import { promptFor, taskScopeSchema } from '../apps/api/src/tasks.ts';
import { visualDesignPrompt } from '../apps/api/src/task-governance.ts';
import {
  buildSelectionContextSignature,
  buildSemanticsGetUrl,
  computeFloatingSelectionBarPlacement,
  evaluateFrozenFloatingTaskStatus,
  evaluateFrozenSemanticFormStatus,
  normalizeSelectionKey,
  resolveLocateTargetsOnDeck,
  shouldAcceptSemanticsResponse,
  summarizeSelectionSemantics,
  validateSemanticUpsertInput,
  type FrozenFloatingTaskContext,
  type FrozenSemanticFormContext,
  type SemanticBlock,
} from '../apps/web/src/semanticsModel.ts';
import {
  buildClipboardSemanticsForSelection,
  buildDuplicatedSlideSemantics,
  buildPasteSemanticsOperation,
  clipboardFormats,
  objectMime,
  readObjects,
  validateObjectClipboard,
} from '../apps/web/src/clipboard.ts';
import {
  prepareSingleTaskSubmission,
  readStoredPanelDraft,
  resolveComposeScope,
  type PanelDraft,
} from '../apps/web/src/taskPanelModel.ts';
import { isEligibleForAutoApprove } from '../apps/web/src/proposalState.ts';
import type { ProposalSummary } from '../apps/api/src/store.ts';

function buildFixtureDeck(): Deck {
  let deck = newDeck('deck_v07', '科研进展汇报', 's1');
  const setupOps: Operation[] = [
    {
      type: 'addSlide',
      slideId: 's2',
      name: '第 2 页',
      background: '#FFFFFF',
      elements: [
        makeElement({
          id: 's2_title',
          type: 'text',
          name: '次页标题',
          text: '实验指标页',
          geometry: { x: 80, y: 60, width: 500, height: 60, rotation: 0 },
        }),
      ],
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'ext_heading',
        type: 'text',
        name: '页标题',
        text: '总体架构演进',
        geometry: { x: 80, y: 48, width: 800, height: 64, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'sel_a',
        type: 'roundRect',
        name: '指标卡 A',
        text: '吞吐率 +42%',
        geometry: { x: 120, y: 200, width: 240, height: 140, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'sel_b',
        type: 'roundRect',
        name: '指标卡 B',
        text: '延迟 -28%',
        geometry: { x: 400, y: 200, width: 240, height: 140, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'sel_pinned',
        type: 'roundRect',
        name: '被外部连线锚定卡',
        text: '锚定节点',
        geometry: { x: 400, y: 400, width: 240, height: 120, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'ext_note',
        type: 'roundRect',
        name: '外部说明框',
        text: '右侧独立说明',
        geometry: { x: 820, y: 390, width: 320, height: 140, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 's1',
      element: makeElement({
        id: 'ext_connector',
        type: 'line',
        name: '跨区连接箭头',
        connector: {
          start: { objectId: 'ext_note', anchor: 'left' },
          end: { objectId: 'sel_pinned', anchor: 'right' },
          endArrow: true,
        },
      }),
    },
  ];
  deck = applyBatch(deck, {
    idempotencyKey: 'fixture_init',
    readSet: dependenciesFor(deck, setupOps),
    ops: setupOps,
  }).deck;
  return deck;
}

describe('v0.7 Selection Restructure Authorization & Governance', () => {
  test('taskScopeSchema accepts optional restructure on objects scope and preserves legacy scopes', () => {
    assert.deepEqual(taskScopeSchema.parse({ kind: 'deck' }), { kind: 'deck' });
    assert.deepEqual(
      taskScopeSchema.parse({ kind: 'objects', slideId: 's1', objectIds: ['sel_a'] }),
      { kind: 'objects', slideId: 's1', objectIds: ['sel_a'] },
    );
    assert.deepEqual(
      taskScopeSchema.parse({ kind: 'objects', slideId: 's1', objectIds: ['sel_a', 'sel_b'], restructure: true }),
      { kind: 'objects', slideId: 's1', objectIds: ['sel_a', 'sel_b'], restructure: true },
    );
  });

  test('buildRestructureScope captures creation-time bounds and rejects locked or partial-group selections', () => {
    const deck = buildFixtureDeck();
    const scope = buildRestructureScope(deck, 's1', ['sel_b', 'sel_a']);
    assert.deepEqual(scope.objectIds, ['sel_a', 'sel_b']);
    assert.deepEqual(scope.bounds, { x: 120, y: 200, width: 520, height: 140 });
    assert.ok(scope.externalObjectIds.includes('ext_heading'));
    assert.ok(scope.externalObjectIds.includes('ext_note'));

    const lockOps: Operation[] = [{ type: 'setObjectState', slideId: 's1', objectId: 'sel_a', state: { locked: true } }];
    const lockedDeck = applyBatch(deck, {
      idempotencyKey: 'lock_a',
      readSet: dependenciesFor(deck, lockOps),
      ops: lockOps,
    }).deck;
    assert.throws(
      () => buildRestructureScope(lockedDeck, 's1', ['sel_a', 'sel_b']),
      (err: unknown) => err instanceof DocumentError && err.code === 'SELECTION_LOCKED',
    );

    const grpOps: Operation[] = [
      { type: 'groupElements', slideId: 's1', groupId: 'grp_mixed', name: '跨区组合', objectIds: ['sel_a', 'ext_note'] },
    ];
    const mixedGroupDeck = applyBatch(deck, {
      idempotencyKey: 'grp_mix',
      readSet: dependenciesFor(deck, grpOps),
      ops: grpOps,
    }).deck;
    assert.throws(
      () => buildRestructureScope(mixedGroupDeck, 's1', ['sel_a', 'sel_b']),
      (err: unknown) => err instanceof DocumentError && err.code === 'SELECTION_PARTIAL_GROUP',
    );
  });

  test('assertSelectionRestructure allows bounded add/replace/delete/group/reorder and blocks out-of-bounds or external mutations', () => {
    const deck = buildFixtureDeck();
    // Cleanly isolated selection [sel_a, sel_b] -> bounds x:120..640, y:200..340 (no cross-region connector attached)
    const scope = buildRestructureScope(deck, 's1', ['sel_a', 'sel_b']);

    const validOps: Operation[] = [
      { type: 'deleteElement', slideId: 's1', objectId: 'sel_a' },
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'new_card_1',
          type: 'roundRect',
          name: '新卡片 1',
          text: '吞吐率 142k/s',
          geometry: { x: 124, y: 204, width: 150, height: 130, rotation: 0 },
        }),
      },
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'new_card_2',
          type: 'roundRect',
          name: '新卡片 2',
          text: '峰值 QPS',
          geometry: { x: 284, y: 204, width: 110, height: 130, rotation: 0 },
        }),
      },
      {
        type: 'groupElements',
        slideId: 's1',
        groupId: 'new_grp_1',
        name: '吞吐指标组',
        objectIds: ['new_card_1', 'new_card_2'],
      },
      {
        type: 'setGeometry',
        slideId: 's1',
        objectId: 'sel_b',
        geometry: { x: 410, y: 206, width: 226, height: 128 },
      },
    ];
    assert.doesNotThrow(() => assertSelectionRestructure(deck, scope, validOps));

    // Out-of-bounds add or move MUST fail
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scope, [
          {
            type: 'addElement',
            slideId: 's1',
            element: makeElement({
              id: 'oob_el',
              type: 'rect',
              name: '越界矩形',
              geometry: { x: 120, y: 310, width: 160, height: 80, rotation: 0 },
            }),
          },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
    );
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scope, [
          { type: 'setGeometry', slideId: 's1', objectId: 'sel_a', geometry: { x: 60 } },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
    );

    // Touching external object or attaching new connector to external object MUST fail
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scope, [
          { type: 'setText', slideId: 's1', objectId: 'ext_heading', text: '篡改外部标题' },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_OBJECT_SCOPE',
    );
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scope, [
          {
            type: 'addElement',
            slideId: 's1',
            element: makeElement({
              id: 'cross_ln',
              type: 'line',
              name: '越权连线',
              connector: {
                start: { objectId: 'sel_a', anchor: 'right' },
                end: { objectId: 'ext_note', anchor: 'left' },
                endArrow: true,
              },
            }),
          },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
    );

    // External modification of selected object makes selection stale (409 SELECTION_STALE)
    const extEditOps: Operation[] = [{ type: 'setText', slideId: 's1', objectId: 'sel_a', text: '其他用户已改' }];
    const externallyEditedDeck = applyBatch(deck, {
      idempotencyKey: 'ext_edit_1',
      readSet: dependenciesFor(deck, extEditOps),
      ops: extEditOps,
    }).deck;
    assert.throws(
      () => assertSelectionRestructure(externallyEditedDeck, scope, validOps),
      (err: unknown) => err instanceof DocumentError && err.status === 409 && err.code === 'SELECTION_STALE',
    );
  });

  test('cross-region connectors (both selected L->external B and unselected L->selected A) reject setStyle(L), delete(A), and moving A altering L geometry', () => {
    const deck = buildFixtureDeck();

    // Case 1: Both `sel_pinned` (A) and `ext_connector` (L, connected to unselected `ext_note` B) are selected!
    const scopeWithSelectedLine = buildRestructureScope(deck, 's1', ['sel_a', 'sel_pinned', 'ext_connector']);

    // setStyle(L) MUST be rejected
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scopeWithSelectedLine, [
          { type: 'setStyle', slideId: 's1', objectId: 'ext_connector', style: { stroke: '#EF4444', strokeWidth: 4 } },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
    );

    // Moving `sel_pinned` (A) inside bounds changes `ext_connector` (L)'s resolvedGeometry -> MUST be rejected!
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scopeWithSelectedLine, [
          { type: 'setGeometry', slideId: 's1', objectId: 'sel_pinned', geometry: { y: 360 } },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
    );

    // Pure text edit on `sel_pinned` (A) that does NOT alter `ext_connector`'s version, endpoints, or resolvedGeometry is allowed
    assert.doesNotThrow(() =>
      assertSelectionRestructure(deck, scopeWithSelectedLine, [
        { type: 'setText', slideId: 's1', objectId: 'sel_pinned', text: '仅更新文案不动锚点' },
      ]),
    );

    // Case 2: Only `[sel_a, sel_pinned]` selected (L = `ext_connector` unselected) -> deleting or moving `sel_pinned` is rejected
    const scopePinnedOnly = buildRestructureScope(deck, 's1', ['sel_a', 'sel_pinned']);
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scopePinnedOnly, [
          { type: 'deleteElement', slideId: 's1', objectId: 'sel_pinned' },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_EXTERNAL_DEPENDENCY',
    );
    assert.throws(
      () =>
        assertSelectionRestructure(deck, scopePinnedOnly, [
          { type: 'setGeometry', slideId: 's1', objectId: 'sel_pinned', geometry: { x: 360 } },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_CROSS_CONNECTOR',
    );
  });

  test('setTableCell(s) auto-height expansion beyond bounds is rejected, while non-geometric edits on pre-existing overhanging objects are allowed', () => {
    let deck = buildFixtureDeck();
    const addTableAndOverhangOps: Operation[] = [
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'tbl_sel',
          type: 'table',
          name: '紧凑表格',
          geometry: { x: 120, y: 540, width: 240, height: 72, rotation: 0 },
          table: {
            columns: [
              { id: 'col_1', width: 120 },
              { id: 'col_2', width: 120 },
            ],
            rows: [
              {
                id: 'row_1',
                height: 36,
                cells: [
                  { id: 'c_11', text: '指标' },
                  { id: 'c_12', text: '数值' },
                ],
              },
              {
                id: 'row_2',
                height: 36,
                cells: [
                  { id: 'c_21', text: 'QPS' },
                  { id: 'c_22', text: '120k' },
                ],
              },
            ],
            options: defaultTableOptions,
          },
        }),
      },
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'overhang_box',
          type: 'roundRect',
          name: '原越界出血色块',
          text: '原文案',
          geometry: { x: -24, y: 540, width: 110, height: 70, rotation: 0 }, // x=-24 overhangs left edge 0
        }),
      },
    ];
    deck = applyBatch(deck, {
      idempotencyKey: 'add_tbl_overhang',
      readSet: dependenciesFor(deck, addTableAndOverhangOps),
      ops: addTableAndOverhangOps,
    }).deck;

    // 1. Table cell short edit that does not expand table height passes; multi-line cell edit expanding height past bounds fails
    const tblScope = buildRestructureScope(deck, 's1', ['tbl_sel']);
    assert.doesNotThrow(() =>
      assertSelectionRestructure(deck, tblScope, [
        { type: 'setTableCell', slideId: 's1', objectId: 'tbl_sel', cellId: 'c_22', text: '158k' },
      ]),
    );
    assert.throws(
      () =>
        assertSelectionRestructure(deck, tblScope, [
          {
            type: 'setTableCell',
            slideId: 's1',
            objectId: 'tbl_sel',
            cellId: 'c_22',
            text: '第一行非常长的实验说明文字导致自动换行增高\n第二行详细补充\n第三行统计显著性区间\n第四行备注说明',
          },
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
    );

    // 2. Pre-existing overhanging object (`x = -24`, clamped scope.bounds.x = 0): non-geometric edit allowed, moving while overhanging rejected
    const overhangScope = buildRestructureScope(deck, 's1', ['overhang_box']);
    assert.equal(overhangScope.bounds.x, 0);
    assert.doesNotThrow(() =>
      assertSelectionRestructure(deck, overhangScope, [
        { type: 'setText', slideId: 's1', objectId: 'overhang_box', text: '新文案' },
        { type: 'setStyle', slideId: 's1', objectId: 'overhang_box', style: { fill: '#DBEAFE' } },
      ]),
    );
    assert.throws(
      () =>
        assertSelectionRestructure(deck, overhangScope, [
          { type: 'setGeometry', slideId: 's1', objectId: 'overhang_box', geometry: { y: 545 } }, // geometry changed while x=-24 < 0
        ]),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_RESTRUCTURE_OUT_OF_BOUNDS',
    );
  });

  test('assertAgentObjectIds enforces strict object boundaries for semantic_update on ordinary and restructure scopes', () => {
    const deck = buildFixtureDeck();
    const scope = buildRestructureScope(deck, 's1', ['sel_a', 'sel_b']);

    const ordinaryAccess: Access = {
      user: { id: 'u1', username: 'editor1', name: '编辑', defaultWorkspaceId: 'w1' },
      actor: { id: 'ag_ord', name: 'Agent', role: 'agent' },
      agent: { id: 'ag_ord', deckId: deck.id, slideIds: ['s1'], objectIds: ['sel_a'] },
    };
    assert.doesNotThrow(() => assertAgentObjectIds(ordinaryAccess, 's1', ['sel_a']));
    assert.throws(
      () => assertAgentObjectIds(ordinaryAccess, 's1', ['sel_a', 'sel_b']),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_OBJECT_SCOPE',
    );

    const addInBoundsOps: Operation[] = [
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'new_in_bounds',
          type: 'rect',
          name: '区内新块',
          geometry: { x: 140, y: 210, width: 100, height: 80, rotation: 0 },
        }),
      },
    ];
    const draftDeck = applyBatch(deck, {
      idempotencyKey: 'draft_add',
      readSet: dependenciesFor(deck, addInBoundsOps),
      ops: addInBoundsOps,
    }).deck;

    const restructureAccess: Access = {
      user: ordinaryAccess.user,
      actor: { id: 'ag_res', name: 'Agent', role: 'agent' },
      agent: {
        id: 'ag_res',
        deckId: deck.id,
        slideIds: ['s1'],
        objectIds: ['sel_a', 'sel_b'],
        restructureScope: scope,
      },
    };
    assert.doesNotThrow(() =>
      assertAgentObjectIds(restructureAccess, 's1', ['sel_a', 'new_in_bounds'], { draft: draftDeck }),
    );
    assert.throws(
      () => assertAgentObjectIds(restructureAccess, 's1', ['ext_heading'], { draft: draftDeck }),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_OBJECT_SCOPE',
    );
    assert.throws(
      () => assertAgentObjectIds(restructureAccess, 's2', ['s2_title'], { draft: draftDeck }),
      (err: unknown) => err instanceof DocumentError && err.code === 'AGENT_SCOPE',
    );
  });

  test('promptFor & visualDesignPrompt inject semantic inspection guidance for existing content while preserving turn-1 blank cover design_start', () => {
    const objectRestructurePrompt = promptFor(
      {
        id: 't_1',
        deckId: 'd_1',
        agentId: 'a_1',
        actor: { id: 'u1', name: '用户', role: 'editor' },
        requestKey: 'k1',
        prompt: '将两张卡片重排为三列紧凑指标',
        scope: { kind: 'objects', slideId: 's1', objectIds: ['sel_a', 'sel_b'], restructure: true },
        targets: ['指标卡 A', '指标卡 B'],
        status: 'running',
        version: 1,
        model: 'gpt-5',
        createdAt: '2026-12-17T00:00:00Z',
        updatedAt: '2026-12-17T00:00:00Z',
      },
      {
        authorizedSlides: [{ id: 's1', blank: false, archetype: 'content' }],
        restructureBounds: { x: 120, y: 200, width: 520, height: 140 },
      },
    );
    assert.ok(objectRestructurePrompt.includes('选区内重构授权'));
    assert.ok(objectRestructurePrompt.includes('首次优先调用 semantic_inspect'));
    assert.ok(objectRestructurePrompt.includes('fieldVersions'));
    assert.ok(objectRestructurePrompt.includes('groupDependency'));
    assert.ok(objectRestructurePrompt.includes('不要遍历调用 object_get'));
    assert.ok(objectRestructurePrompt.includes('groups 依赖'));
    assert.ok(objectRestructurePrompt.includes('semantic_update'));

    const blankCanvas = {
      authorizedSlides: [{ id: 'slide_cover', blank: true }],
      singleBlankCoverSlideId: 'slide_cover',
      contextId: 'ctx_1',
    };
    const blankTask = {
      id: 't_cover',
      deckId: 'd_cover',
      agentId: 'a_cover',
      actor: { id: 'u1', name: '用户', role: 'editor' as const },
      requestKey: 'k_cover',
      prompt: '设计一页量子计算开题报告封面',
      scope: { kind: 'pages' as const, slideIds: ['slide_cover'] },
      targets: ['第 1 页'],
      status: 'running' as const,
      version: 1,
      model: 'gpt-5',
      designMode: 'studio' as const,
      blockMode: true,
      createdAt: '2026-12-17T00:00:00Z',
      updatedAt: '2026-12-17T00:00:00Z',
    };
    const coverMainPrompt = promptFor(blankTask, blankCanvas);
    const coverVisualPrompt = visualDesignPrompt(blankTask, blankCanvas);
    assert.ok(!coverMainPrompt.includes('语义检索与范围隔离'));
    assert.ok(!coverMainPrompt.includes('semantic_inspect'));
    assert.ok(coverVisualPrompt.includes('首轮第 1 个工具调用直接执行 design_start'));
    assert.ok(coverVisualPrompt.includes('不要先调 presentation_inspect、semantic_inspect'));

    // Quick-mode blank cover MUST also skip semantic_inspect
    const quickCoverPrompt = promptFor({ ...blankTask, designMode: 'quick', blockMode: undefined }, blankCanvas);
    assert.ok(!quickCoverPrompt.includes('semantic_inspect'));
  });
});

describe('v0.7 Web Selection Bar, Semantic Understanding Panel & TaskPanel Models', () => {
  test('computeFloatingSelectionBarPlacement avoids obstructing selected content and hides in preview/read-only/text-edit', () => {
    const deck = buildFixtureDeck();
    const slide = deck.slides[0];

    const normal = computeFloatingSelectionBarPlacement({
      slide,
      selectedIds: ['sel_a', 'sel_b'],
      canvasWidth: 960,
      readOnly: false,
      inPreview: false,
      showingCandidateStage: false,
      editingText: false,
      presenting: false,
    });
    assert.equal(normal.visible, true);
    assert.equal(normal.placement, 'above');
    assert.ok(normal.topPx < (200 * 960) / 1280);

    const nearTop = computeFloatingSelectionBarPlacement({
      slide,
      selectedIds: ['ext_heading'],
      canvasWidth: 960,
      readOnly: false,
      inPreview: false,
      showingCandidateStage: false,
      editingText: false,
      presenting: false,
    });
    assert.equal(nearTop.visible, true);
    assert.equal(nearTop.placement, 'below');
    assert.ok(nearTop.topPx > ((48 + 64) * 960) / 1280);

    for (const override of [
      { readOnly: true },
      { inPreview: true },
      { editingText: true },
      { showingCandidateStage: true },
      { presenting: true },
    ]) {
      const hidden = computeFloatingSelectionBarPlacement({
        slide,
        selectedIds: ['sel_a'],
        canvasWidth: 960,
        readOnly: false,
        inPreview: false,
        showingCandidateStage: false,
        editingText: false,
        presenting: false,
        ...override,
      });
      assert.equal(hidden.visible, false);
    }
  });

  test('frozen SemanticUnderstandingPanel form prevents v3->v4 silent overwrite and blocks silent Box A -> Box B drift', () => {
    const frozenForm: FrozenSemanticFormContext = {
      mode: 'create',
      frozenDeckId: 'deck_v07',
      frozenSlideId: 's1',
      frozenObjectIds: ['sel_a'],
      frozenExpectedRevision: 3,
      frozenSelectionKey: normalizeSelectionKey('s1', ['sel_a']),
      selectionDriftAcknowledged: false,
      idempotencyKey: 'sem_idem_fixed_1',
    };

    // Initial state at v3 with Box A selected -> canSubmit = true
    const clean = evaluateFrozenSemanticFormStatus(frozenForm, {
      activeDeckId: 'deck_v07',
      activeSlideId: 's1',
      activeSelectedIdsOnSlide: ['sel_a'],
      liveRevision: 3,
    });
    assert.equal(clean.canSubmit, true);

    // Dual-user bug 1: User B commits v4 while User A's v3 form is open -> revisionStale=true, canSubmit=false (no silent v4 overwrite!)
    const afterColleagueV4 = evaluateFrozenSemanticFormStatus(frozenForm, {
      activeDeckId: 'deck_v07',
      activeSlideId: 's1',
      activeSelectedIdsOnSlide: ['sel_a'],
      liveRevision: 4,
    });
    assert.equal(afterColleagueV4.revisionStale, true);
    assert.equal(afterColleagueV4.latestKnownRevision, 4);
    assert.equal(afterColleagueV4.canSubmit, false);

    // Dual-user bug 2: User A opened annotation on Box A (`sel_a`), then clicked Box B (`sel_b`) -> selectionChanged=true, canSubmit=false, frozenObjectIds stays `['sel_a']`!
    const afterClickingBoxB = evaluateFrozenSemanticFormStatus(frozenForm, {
      activeDeckId: 'deck_v07',
      activeSlideId: 's1',
      activeSelectedIdsOnSlide: ['sel_b'],
      liveRevision: 3,
    });
    assert.equal(afterClickingBoxB.selectionChanged, true);
    assert.equal(afterClickingBoxB.canSubmit, false);
    assert.deepEqual(frozenForm.frozenObjectIds, ['sel_a']);

    // Explicitly confirming "keep original locked Box A" unlocks submission for `['sel_a']` while keeping same idempotencyKey
    const keptOriginal: FrozenSemanticFormContext = {
      ...frozenForm,
      frozenSelectionKey: normalizeSelectionKey('s1', ['sel_b']),
      selectionDriftAcknowledged: true,
    };
    const afterKeepAck = evaluateFrozenSemanticFormStatus(keptOriginal, {
      activeDeckId: 'deck_v07',
      activeSlideId: 's1',
      activeSelectedIdsOnSlide: ['sel_b'],
      liveRevision: 3,
    });
    assert.equal(afterKeepAck.canSubmit, true);
    assert.deepEqual(keptOriginal.frozenObjectIds, ['sel_a']);
    assert.equal(keptOriginal.idempotencyKey, 'sem_idem_fixed_1');
  });

  test('summarizeSelectionSemantics, anti-cross-slide race guard, upsert validation & TaskPanel restructure model', () => {
    const deck = buildFixtureDeck();
    const slide = deck.slides[0];
    const blocks: SemanticBlock[] = [
      {
        id: 'sb_inferred',
        slideId: 's1',
        title: '核心性能双指标',
        intent: '对比吞吐与延迟改进幅度',
        kind: 'metrics',
        objectIds: ['sel_a', 'sel_b'],
        source: 'inferred',
        status: 'valid',
      },
    ];
    const summary = summarizeSelectionSemantics(slide, ['sel_a', 'sel_b'], blocks);
    assert.equal(summary.objectCount, 2);
    assert.equal(summary.headline, '核心性能双指标 · 待确认');
    assert.equal(summary.needsConfirm, true);

    const sigBefore = buildSelectionContextSignature(deck.id, slide, ['sel_a', 'sel_b']);
    const sigSubset = buildSelectionContextSignature(deck.id, slide, ['sel_a']);
    assert.notEqual(sigBefore, sigSubset);

    assert.equal(buildSemanticsGetUrl('deck_1', { slideId: 's1' }), '/api/decks/deck_1/semantics?slideId=s1');
    assert.equal(buildSemanticsGetUrl('deck_1', { query: '吞吐率' }), '/api/decks/deck_1/semantics?q=%E5%90%9E%E5%90%90%E7%8E%87');
    assert.equal(
      shouldAcceptSemanticsResponse({
        requestSeq: 2,
        latestAppliedSeq: 1,
        requestKey: 'deck_1:s1:',
        activeKey: 'deck_1:s2:',
      }),
      false,
    );

    // Partial loss of original objects MUST be intercepted (never quietly shrink ['sel_a', 'deleted_ghost_id'] to ['sel_a'])
    const subsetBlocked = validateSemanticUpsertInput(
      {
        slideId: 's1',
        blockId: 'inferred_blk_1',
        objectIds: ['sel_a', 'deleted_ghost_id'],
        title: '  核心吞吐指标  ',
        intent: '  展示关键性能提升  ',
        kind: 'metrics',
        expectedRevision: deck.revision,
        idempotencyKey: 'idem_subset',
      },
      deck.slides[0],
    );
    assert.equal(subsetBlocked.ok, false);

    const valid = validateSemanticUpsertInput(
      {
        slideId: 's1',
        blockId: 'inferred_blk_1',
        objectIds: ['sel_a', 'sel_b'],
        title: '  核心吞吐指标  ',
        intent: '  展示关键性能提升  ',
        kind: 'metrics',
        expectedRevision: deck.revision,
        idempotencyKey: 'idem_1',
      },
      deck.slides[0],
    );
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.deepEqual(valid.payload.objectIds, ['sel_a', 'sel_b']);
    }

    const located = resolveLocateTargetsOnDeck(deck, 's1', ['sel_b', 'non_existent']);
    assert.deepEqual(located, { slideId: 's1', validObjectIds: ['sel_b'] });

    const baseDraft: PanelDraft = {
      composeTab: 'single',
      text: '将这两张卡片重组为紧凑对比表',
      mode: 'objects',
      pages: ['s1'],
      designMode: 'quick',
      continuation: null,
    };
    assert.deepEqual(resolveComposeScope(baseDraft, 's1', ['sel_a', 'sel_b']), {
      kind: 'objects',
      slideId: 's1',
      objectIds: ['sel_a', 'sel_b'],
    });
    const restructureDraft: PanelDraft = { ...baseDraft, restructure: true };
    const sub = prepareSingleTaskSubmission(restructureDraft, 's1', ['sel_a', 'sel_b'], 2, [], () => 'k_sub');
    assert.deepEqual(sub.scope, {
      kind: 'objects',
      slideId: 's1',
      objectIds: ['sel_a', 'sel_b'],
      restructure: true,
    });
    assert.equal(readStoredPanelDraft({ getItem: () => JSON.stringify(restructureDraft) }, 'k', 's1', deck).restructure, true);

    const restructureProposal: ProposalSummary = {
      id: 'prop_restruct_1',
      deckId: deck.id,
      title: '选区内重构提案',
      actor: { id: 'ag_1', name: 'Codex', role: 'agent' },
      status: 'pending',
      version: 2,
      seq: 10,
      baseRevision: deck.revision,
      originRevision: deck.revision,
      reviewRequired: true,
      details: [],
      operationCount: 4,
      warningCount: 0,
      createdAt: '2026-12-17T06:00:00.000Z',
      updatedAt: '2026-12-17T06:00:05.000Z',
    };
    assert.equal(
      isEligibleForAutoApprove(
        restructureProposal,
        { configured: true, enabled: true, version: 1, afterSeq: 1, enabledAt: '2026-12-17T05:00:00.000Z' },
        deck.revision,
      ),
      false,
    );
  });

  test('partial object loss & floating bar target/authorization guards reject subset shrinkage and unauthorized target switching', () => {
    const deck = buildFixtureDeck();
    const slide = deck.slides[0];

    // 1. SemanticUnderstandingPanel frozen form on ['sel_a', 'sel_b'] when 'sel_b' is deleted -> cannot keep frozen subset or submit
    const multiForm: FrozenSemanticFormContext = {
      mode: 'edit',
      frozenDeckId: deck.id,
      frozenSlideId: 's1',
      frozenObjectIds: ['sel_a', 'sel_b'],
      frozenExpectedRevision: deck.revision,
      frozenSelectionKey: normalizeSelectionKey('s1', ['sel_a', 'sel_b']),
      selectionDriftAcknowledged: true,
      idempotencyKey: 'sem_multi_1',
    };
    const afterPartialDelete = evaluateFrozenSemanticFormStatus(multiForm, {
      activeDeckId: deck.id,
      activeSlideId: 's1',
      activeSelectedIdsOnSlide: ['sel_a'],
      liveRevision: deck.revision,
      presentObjectIdsOnFrozenSlide: ['ext_heading', 'sel_a'],
    });
    assert.equal(afterPartialDelete.objectsMissing, true);
    assert.deepEqual(afterPartialDelete.missingObjectIds, ['sel_b']);
    assert.equal(afterPartialDelete.canKeepFrozenObjects, false);
    assert.equal(afterPartialDelete.canSubmit, false);

    // 2. SelectionFloatingBar frozen task context on ['sel_a', 'sel_b']
    const frozenFloat: FrozenFloatingTaskContext = {
      frozenDeckId: deck.id,
      frozenSlideId: 's1',
      frozenObjectIds: ['sel_a', 'sel_b'],
      frozenSignature: buildSelectionContextSignature(deck.id, slide, ['sel_a', 'sel_b']),
    };

    const okFloat = evaluateFrozenFloatingTaskStatus(frozenFloat, {
      canRun: true,
      readOnly: false,
      inPreview: false,
      activeDeckId: deck.id,
      activeSlide: slide,
      rawSelectedIds: ['sel_a', 'sel_b'],
      scopeMode: 'objects',
    });
    assert.equal(okFloat.canSubmit, true);
    assert.equal(okFloat.targetDrifted, false);

    // Clicking external target `ext_note` outside authorized selection -> targetDrifted=true, canSubmit=false
    const switchedTarget = evaluateFrozenFloatingTaskStatus(frozenFloat, {
      canRun: true,
      readOnly: false,
      inPreview: false,
      activeDeckId: deck.id,
      activeSlide: slide,
      rawSelectedIds: ['ext_note'],
      scopeMode: 'objects',
    });
    assert.equal(switchedTarget.targetDrifted, true);
    assert.equal(switchedTarget.canSubmit, false);

    // Losing `sel_b` from slide (partial deletion) -> objectsMissing=true, targetDrifted=true, canSubmit=false
    const slideWithoutB = {
      ...slide,
      elements: slide.elements.filter(e => e.id !== 'sel_b'),
    };
    const partialLossFloat = evaluateFrozenFloatingTaskStatus(frozenFloat, {
      canRun: true,
      readOnly: false,
      inPreview: false,
      activeDeckId: deck.id,
      activeSlide: slideWithoutB,
      rawSelectedIds: ['sel_a', 'sel_b'],
      scopeMode: 'objects',
    });
    assert.equal(partialLossFloat.objectsMissing, true);
    assert.equal(partialLossFloat.targetDrifted, true);
    assert.equal(partialLossFloat.canSubmit, false);

    // Losing write authorization or entering preview -> authorized=false, canSubmit=false, canRebindToCurrentSelection=false
    const unauthorizedFloat = evaluateFrozenFloatingTaskStatus(frozenFloat, {
      canRun: false,
      readOnly: true,
      inPreview: true,
      activeDeckId: deck.id,
      activeSlide: slide,
      rawSelectedIds: ['sel_a', 'sel_b'],
      scopeMode: 'objects',
    });
    assert.equal(unauthorizedFloat.authorized, false);
    assert.equal(unauthorizedFloat.canSubmit, false);
    assert.equal(unauthorizedFloat.canRebindToCurrentSelection, false);

    // Locked object in selection blocks object-scope mutation
    const lockedSlide = {
      ...slide,
      elements: slide.elements.map(e => (e.id === 'sel_a' ? { ...e, locked: true } : e)),
    };
    const lockedFloat: FrozenFloatingTaskContext = {
      frozenDeckId: deck.id,
      frozenSlideId: 's1',
      frozenObjectIds: ['sel_a'],
      frozenSignature: buildSelectionContextSignature(deck.id, lockedSlide, ['sel_a']),
    };
    const lockedEval = evaluateFrozenFloatingTaskStatus(lockedFloat, {
      canRun: true,
      readOnly: false,
      inPreview: false,
      activeDeckId: deck.id,
      activeSlide: lockedSlide,
      rawSelectedIds: ['sel_a'],
      scopeMode: 'objects',
    });
    assert.equal(lockedEval.hasLockedObject, true);
    assert.equal(lockedEval.canSubmit, false);
  });

  test('clipboard semantics copy/paste/duplicateSlide remap complete refs with unique IDs, atomic undo, drag preservation, and untrusted clipboard rejection', () => {
    let deck = buildFixtureDeck();
    // Add an internal connector line `sel_line` between `sel_a` and `sel_b`, plus persisted slide semantics
    const addLineAndSemOps: Operation[] = [
      {
        type: 'addElement',
        slideId: 's1',
        element: makeElement({
          id: 'sel_line',
          type: 'line',
          name: '推导箭头',
          connector: {
            start: { objectId: 'sel_a', anchor: 'right' },
            end: { objectId: 'sel_b', anchor: 'left' },
            endArrow: true,
          },
        }),
      },
      {
        type: 'setSlideSemantics',
        slideId: 's1',
        semantics: {
          intent: '核心性能指标与对照推导',
          upsertBlocks: [
            {
              id: 'sem_metrics_pair',
              title: '核心双指标模块',
              intent: '展示吞吐与延迟推导关系 <A -> B>',
              kind: 'diagram',
              objectIds: ['sel_a', 'sel_b'],
              source: 'human',
              status: 'valid',
              roles: [
                { objectId: 'sel_a', role: 'node' },
                { objectId: 'sel_b', role: 'node' },
              ],
              relations: [
                { from: 'sel_a', to: 'sel_b', meaning: '吞吐决定延迟 -> 推导', connectorId: 'sel_line' },
              ],
            },
            {
              id: 'sem_unselected_ext',
              title: '未选外部标题块',
              intent: '不应随局部复制被带出',
              kind: 'header',
              objectIds: ['ext_heading'],
              source: 'human',
              status: 'valid',
            },
          ],
        },
      },
    ];
    deck = applyBatch(deck, {
      idempotencyKey: 'setup_sem_clip',
      readSet: dependenciesFor(deck, addLineAndSemOps),
      ops: addLineAndSemOps,
    }).deck;

    const slide1 = deck.slides[0];

    // 1. Partial selection WITHOUT `sel_line` omits the uncopied `connectorId` relation instead of leaking `sel_line`
    const withoutLineSem = buildClipboardSemanticsForSelection(slide1, ['sel_a', 'sel_b']);
    assert.equal(withoutLineSem.length, 1);
    assert.equal(withoutLineSem[0].id, 'sem_metrics_pair');
    assert.equal(withoutLineSem[0].relations, undefined);

    // 2. Full selection `['sel_a', 'sel_b', 'sel_line']` carries the block + roles + complete connector relation, and NEVER carries `sem_unselected_ext`
    const fullSem = buildClipboardSemanticsForSelection(slide1, ['sel_a', 'sel_b', 'sel_line']);
    assert.equal(fullSem.length, 1);
    assert.equal(fullSem[0].relations?.length, 1);
    assert.equal(fullSem[0].relations?.[0].connectorId, 'sel_line');

    const copiedElements = ['sel_a', 'sel_b', 'sel_line'].map(id => {
      const el = slide1.elements.find(e => e.id === id)!;
      const { version: _v, fieldVersions: _fv, ...input } = el;
      return structuredClone(input);
    });
    const formats = clipboardFormats({ elements: copiedElements, groups: [], semantics: fullSem });

    // Round-trip both via custom MIME (`objects`) and `text/html` (`data-mappt-clipboard`, including `<` and `>` escaping)
    const parsedFromMime = readObjects({ objects: formats[objectMime], html: '', text: formats['text/plain'], files: [] });
    const parsedFromHtml = readObjects({ objects: '', html: formats['text/html'], text: formats['text/plain'], files: [] });
    assert.ok(parsedFromMime?.semantics?.length === 1);
    assert.deepEqual(parsedFromHtml, parsedFromMime);

    // 3. Reject untrusted / tampered clipboard payloads (Proxy, __proto__, unknown field, external objectIds/roles/relations/connectorId)
    assert.throws(() => validateObjectClipboard(new Proxy({ elements: copiedElements, groups: [] }, {})));
    assert.throws(() =>
      readObjects({
        objects: '{"version":1,"__proto__":{"polluted":true},"elements":[],"groups":[]}',
        html: '',
        text: '',
        files: [],
      }),
    );
    assert.throws(() =>
      readObjects({
        objects: JSON.stringify({
          version: 1,
          elements: copiedElements,
          groups: [],
          extraField: 'forbidden',
        }),
        html: '',
        text: '',
        files: [],
      }),
    );
    assert.throws(() =>
      readObjects({
        objects: JSON.stringify({
          version: 1,
          elements: copiedElements,
          groups: [],
          semantics: [
            {
              ...fullSem[0],
              objectIds: ['sel_a', 'ext_heading'], // `ext_heading` not in copied elements!
            },
          ],
        }),
        html: '',
        text: '',
        files: [],
      }),
    );
    assert.throws(() =>
      readObjects({
        objects: JSON.stringify({
          version: 1,
          elements: copiedElements.filter(e => e.id !== 'sel_line'),
          groups: [],
          semantics: fullSem, // `connectorId: 'sel_line'` missing from elements!
        }),
        html: '',
        text: '',
        files: [],
      }),
    );

    // 4. Paste into same slide AND into a completely separate deck: unique block IDs, zero old refs, atomic undo, drag preservation!
    let seq = 0;
    const pasteCopies = parsedFromHtml!.elements.map(item =>
      makeElement({
        ...structuredClone(item),
        id: `pasted_obj_${++seq}`,
        geometry: { ...item.geometry, x: item.geometry.x + 24, y: item.geometry.y + 24 },
      }),
    );
    const idMap = new Map(parsedFromHtml!.elements.map((item, idx) => [item.id, pasteCopies[idx].id]));
    pasteCopies[2].connector = {
      start: { objectId: idMap.get('sel_a')!, anchor: 'right' },
      end: { objectId: idMap.get('sel_b')!, anchor: 'left' },
      endArrow: true,
    };
    // Intentionally return colliding ID `'sem_metrics_pair'` on first try to verify unique ID collision guard!
    let idTries = 0;
    const semOp = buildPasteSemanticsOperation({
      source: parsedFromHtml!,
      idMap,
      targetDeck: deck,
      targetSlideId: 's1',
      makeBlockId: () => (idTries++ === 0 ? 'sem_metrics_pair' : 'sem_pasted_unique_1'),
    });
    assert.ok(semOp && semOp.type === 'setSlideSemantics');
    const pasteOps: Operation[] = [
      ...pasteCopies.map(element => ({ type: 'addElement' as const, slideId: 's1', element })),
      semOp!,
    ];
    const pastedBatch = applyBatch(deck, {
      idempotencyKey: 'paste_atomic_1',
      readSet: dependenciesFor(deck, pasteOps),
      ops: pasteOps,
    });
    const afterPasteSlide = pastedBatch.deck.slides[0];
    const pastedBlock = afterPasteSlide.semantics?.blocks?.find(b => b.id === 'sem_pasted_unique_1');
    assert.ok(pastedBlock);
    assert.deepEqual(pastedBlock!.objectIds, [idMap.get('sel_a'), idMap.get('sel_b')]);
    assert.equal(pastedBlock!.relations?.[0].from, idMap.get('sel_a'));
    assert.equal(pastedBlock!.relations?.[0].to, idMap.get('sel_b'));
    assert.equal(pastedBlock!.relations?.[0].connectorId, idMap.get('sel_line'));
    assert.equal(pastedBlock!.status, 'valid');

    // Dragging pasted objects (`setGeometry`) MUST preserve `'valid'` semantic block without corruption
    const dragOps: Operation[] = [
      { type: 'setGeometry', slideId: 's1', objectId: idMap.get('sel_a')!, geometry: { x: 180, y: 260 } },
      { type: 'setGeometry', slideId: 's1', objectId: idMap.get('sel_b')!, geometry: { x: 460, y: 260 } },
    ];
    const afterDragDeck = applyBatch(pastedBatch.deck, {
      idempotencyKey: 'drag_pasted_1',
      readSet: dependenciesFor(pastedBatch.deck, dragOps),
      ops: dragOps,
    }).deck;
    const draggedBlock = afterDragDeck.slides[0].semantics?.blocks?.find(b => b.id === 'sem_pasted_unique_1');
    assert.equal(draggedBlock?.status, 'valid');
    assert.equal(draggedBlock?.relations?.[0].connectorId, idMap.get('sel_line'));

    // Atomic 1-step Undo of `pastedBatch` removes BOTH pasted elements and `sem_pasted_unique_1`
    const undonePaste = applyBatch(
      pastedBatch.deck,
      {
        idempotencyKey: 'undo_paste_1',
        readSet: dependenciesFor(pastedBatch.deck, pastedBatch.inverse),
        ops: pastedBatch.inverse,
      },
      { restore: true },
    ).deck;
    assert.ok(!undonePaste.slides[0].elements.some(e => e.id === idMap.get('sel_a')));
    assert.ok(!undonePaste.slides[0].semantics?.blocks?.some(b => b.id === 'sem_pasted_unique_1'));
    assert.ok(undonePaste.slides[0].semantics?.blocks?.some(b => b.id === 'sem_metrics_pair'));

    // Cross-deck paste into `otherDeck` never leaks `sem_unselected_ext` or source deck intent
    const otherDeck = newDeck('other_deck', '另一份独立文稿', 'os1');
    const crossCopies = parsedFromHtml!.elements.map((item, i) =>
      makeElement({ ...structuredClone(item), id: `cross_${i}` }),
    );
    const crossMap = new Map(parsedFromHtml!.elements.map((item, i) => [item.id, crossCopies[i].id]));
    crossCopies[2].connector = {
      start: { objectId: crossMap.get('sel_a')!, anchor: 'right' },
      end: { objectId: crossMap.get('sel_b')!, anchor: 'left' },
      endArrow: true,
    };
    const crossSemOp = buildPasteSemanticsOperation({
      source: parsedFromHtml!,
      idMap: crossMap,
      targetDeck: otherDeck,
      targetSlideId: 'os1',
      makeBlockId: () => 'sem_cross_1',
    });
    const crossOps: Operation[] = [
      ...crossCopies.map(element => ({ type: 'addElement' as const, slideId: 'os1', element })),
      crossSemOp!,
    ];
    const afterCrossPaste = applyBatch(otherDeck, {
      idempotencyKey: 'cross_paste_1',
      readSet: dependenciesFor(otherDeck, crossOps),
      ops: crossOps,
    }).deck;
    assert.equal(afterCrossPaste.semantics, undefined);
    assert.equal(afterCrossPaste.slides[0].semantics?.intent, undefined);
    assert.equal(afterCrossPaste.slides[0].semantics?.blocks?.length, 1);
    assert.deepEqual(afterCrossPaste.slides[0].semantics?.blocks?.[0].objectIds, ['cross_0', 'cross_1']);

    // 5. Duplicate slide `addSlide(true)` remaps slide semantics with unique block IDs and supports atomic 1-step undo
    const dupElements = slide1.elements.map((el, idx) => {
      const { version: _v, fieldVersions: _fv, ...input } = el;
      return makeElement({ ...structuredClone(input), locked: false, id: `dup_el_${idx}` });
    });
    const dupMap = new Map(slide1.elements.map((el, idx) => [el.id, dupElements[idx].id]));
    dupElements.forEach((el, idx) => {
      const orig = slide1.elements[idx];
      if (orig.connector) {
        el.connector = {
          ...orig.connector,
          start: 'objectId' in orig.connector.start ? { ...orig.connector.start, objectId: dupMap.get(orig.connector.start.objectId)! } : orig.connector.start,
          end: 'objectId' in orig.connector.end ? { ...orig.connector.end, objectId: dupMap.get(orig.connector.end.objectId)! } : orig.connector.end,
        };
      }
    });
    let dupBlkSeq = 0;
    const dupSemantics = buildDuplicatedSlideSemantics({
      sourceSlide: slide1,
      idMap: dupMap,
      targetDeck: deck,
      makeBlockId: () => `sem_dup_${++dupBlkSeq}`,
    });
    assert.ok(dupSemantics);
    assert.equal(dupSemantics!.intent, '核心性能指标与对照推导');
    assert.equal(dupSemantics!.blocks?.length, 2);
    assert.ok(dupSemantics!.blocks!.every(b => b.id !== 'sem_metrics_pair' && b.id !== 'sem_unselected_ext'));
    const dupOp: Operation = {
      type: 'addSlide',
      slideId: 's1_copy',
      name: '第 1 页 副本',
      background: slide1.background,
      elements: dupElements,
      semantics: dupSemantics,
      index: 1,
    };
    const dupBatch = applyBatch(deck, {
      idempotencyKey: 'dup_slide_1',
      readSet: dependenciesFor(deck, [dupOp]),
      ops: [dupOp],
    });
    const copiedSlide = dupBatch.deck.slides.find(s => s.id === 's1_copy')!;
    assert.equal(copiedSlide.semantics?.blocks?.length, 2);
    const copiedPairBlk = copiedSlide.semantics?.blocks?.find(b => b.title === '核心双指标模块')!;
    assert.deepEqual(copiedPairBlk.objectIds, [dupMap.get('sel_a'), dupMap.get('sel_b')]);
    assert.equal(copiedPairBlk.relations?.[0].connectorId, dupMap.get('sel_line'));

    const undoneDup = applyBatch(
      dupBatch.deck,
      {
        idempotencyKey: 'undo_dup_slide_1',
        readSet: dependenciesFor(dupBatch.deck, dupBatch.inverse),
        ops: dupBatch.inverse,
      },
      { restore: true },
    ).deck;
    assert.ok(!undoneDup.slides.some(s => s.id === 's1_copy'));
  });
});
