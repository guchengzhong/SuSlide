import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  compareSlideObjects,
  dependenciesFor,
  makeElement,
  newDeck,
  resolvedSlide,
  type Operation,
} from '@suslide/document';
import type { EventRecord, Proposal } from '../apps/api/src/store.ts';
import type { VisualWorkflowSummary } from '../apps/web/src/VisualDesignPanel.tsx';
import {
  buildBlockWorkbenchScopeKey,
  buildVariantImageCacheKey,
  buildVariantPreviewUrl,
  canAdoptCandidateFromSlots,
  classifyBlockActionError,
  computeCanvasBlockOverlay,
  deriveUnifiedDraftProgress,
  evaluateBlockPermissions,
  evaluateProposalApprovalGate,
  formatProposalProgressEventLabel,
  getCopyableVariantSources,
  HIGHLIGHT_FADE_MS,
  prepareIdempotentBlockRequest,
  reconcileVisualWorkflowsResponse,
  resolveActivePlanAndBlock,
  resolveBlockTaskScopeOnFormalDeck,
  resolveEffectiveBlocks,
  resolveExplicitSlideAdoption,
  resolveRecentAgentEventInsight,
  resolveSlideCandidates,
  shouldAutoFollowDraft,
  shouldCommitVariantImageLoad,
  shouldRetainPreviousDecodedVariantFrame,
  stepCandidateId,
  type BlockState,
  type ProposalSummaryWithBlocks,
  type VariantImageSlotState,
} from '../apps/web/src/designBlocks.ts';

function createBaseSlideAndDraft(elementCount: number) {
  const formal = newDeck('deck_cover_1', '开题封面测试', 'slide_cover_1');
  const slideId = formal.slides[0].id;

  const ops: Operation[] = Array.from({ length: elementCount }, (_, i) => ({
    type: 'addElement',
    slideId,
    element: makeElement({
      id: `el_${i + 1}`,
      type: i % 3 === 0 ? 'rect' : 'text',
      name: `封面元素 ${i + 1}`,
      text: i % 3 === 0 ? '' : `文本块 ${i + 1}`,
      geometry: {
        x: 60 + (i % 5) * 220,
        y: 50 + Math.floor(i / 5) * 120,
        width: 190,
        height: 90,
        rotation: 0,
      },
    }),
  }));

  const draft =
    ops.length > 0
      ? applyBatch(
          formal,
          {
            idempotencyKey: 'init_draft',
            readSet: dependenciesFor(formal, ops),
            ops,
          },
          { actorRole: 'agent' },
        ).deck
      : structuredClone(formal);

  const diffObjects = compareSlideObjects(formal, draft, formal.slides[0], draft.slides[0]);

  return {
    formalDeck: formal,
    draftDeck: draft,
    slideId,
    formalSlide: resolvedSlide(formal.slides[0]),
    draftSlide: resolvedSlide(draft.slides[0]),
    diffObjects,
  };
}

function makeLegacyProposal(overrides: Partial<ProposalSummaryWithBlocks> = {}): ProposalSummaryWithBlocks {
  return {
    id: 'prop_cover_1',
    deckId: 'deck_cover_1',
    title: '制作专业工作室开题封面',
    actor: { id: 'agent_1', name: '设计工作室 Agent', role: 'agent' },
    status: 'building',
    version: 1,
    operationCount: 0,
    warningCount: 0,
    details: [],
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:05.000Z',
    stream: {
      ownerId: 'user_owner',
      phase: 'planning',
      label: '分析开题报告主题与受众定位',
      groups: 0,
      baseRevision: 1,
      lastDetails: [],
      startedAt: '2026-12-17T00:00:00.000Z',
    },
    ...overrides,
  };
}

describe('SuSlide v0.4 Web Semantic Content Blocks & Candidate Preview Model', () => {
  test('1. 空 draft_update、无计划与最近工具事件区分：绝不显示“已更新 0 组”或谎称“已更新一组”，无假思考文案', () => {
    const emptyProposal = makeLegacyProposal();
    const progress = deriveUnifiedDraftProgress({ proposal: emptyProposal });

    assert.equal(progress.isEmptyDraftUpdate, true);
    assert.equal(progress.lastStepHadChanges, false);
    assert.ok(!progress.headline.includes('已更新 0 组'), `Unexpected headline: ${progress.headline}`);
    assert.ok(!progress.headline.includes('已更新 1 组'), `Unexpected headline: ${progress.headline}`);
    assert.ok(!progress.detailLabel.includes('思考'), `Must not fabricate thinking text: ${progress.detailLabel}`);
    assert.equal(progress.detailLabel, '分析开题报告主题与受众定位');

    const emptyProgressEvent: EventRecord = {
      id: '101',
      deckId: 'deck_cover_1',
      kind: 'proposal.progress',
      actor: { id: 'agent_1', name: 'Agent', role: 'agent' },
      at: '2026-12-17T00:00:02.000Z',
      data: { proposalId: 'prop_cover_1', status: 'building', version: 2 },
    };
    const evLabel = formatProposalProgressEventLabel(emptyProgressEvent);
    assert.notEqual(evLabel, '一组修改已进入草稿');
    assert.equal(evLabel, '草稿状态同步（无画布改动）');

    // 已有 1 组写入后收到一次空 draft_update（lastDetails: []），应诚实区分“当前步无新增改动”且不在画布重触发高亮
    const afterOneGroupEmptyStep = makeLegacyProposal({
      version: 3,
      operationCount: 3,
      updatedAt: '2026-12-17T00:00:08.000Z',
      stream: {
        ...emptyProposal.stream!,
        phase: 'editing',
        groups: 1,
        label: '核对封面配色比例',
        lastDetails: [],
      },
    });
    const emptyAfterGroupProgress = deriveUnifiedDraftProgress({ proposal: afterOneGroupEmptyStep });
    assert.equal(emptyAfterGroupProgress.isEmptyDraftUpdate, true);
    assert.equal(emptyAfterGroupProgress.lastStepHadChanges, false);
    assert.ok(emptyAfterGroupProgress.headline.includes('当前步无新增改动'));

    const { formalSlide, draftSlide, diffObjects } = createBaseSlideAndDraft(3);
    const emptyStepOverlay = computeCanvasBlockOverlay({
      mode: 'follow',
      proposalId: afterOneGroupEmptyStep.id,
      proposalVersion: 3,
      proposalStatus: 'building',
      hasStream: true,
      slide: formalSlide,
      draftSlide,
      inPreview: true,
      diffObjects,
      activeObjectIds: [],
    });
    assert.equal(emptyStepOverlay.highlights.length, 0, '空 draft_update 不得重新闪烁画布更新高亮');

    // 最近工具事件：区分执行中 vs 已完成工具调用
    const toolStartedEvents: EventRecord[] = [
      {
        id: '103',
        deckId: 'deck_cover_1',
        kind: 'agent.tool.started',
        actor: { id: 'agent_1', name: 'Agent', role: 'agent' },
        at: '2026-12-17T00:00:10.000Z',
        data: { callId: 'call_v1', tool: 'slide_variant_create', draftId: 'prop_cover_1' },
      },
    ];
    const startedInsight = resolveRecentAgentEventInsight(toolStartedEvents, 'prop_cover_1', 'agent_1');
    assert.equal(startedInsight?.kind, 'tool_running');
    assert.ok(startedInsight?.label.includes('生成页面多候选方案'));

    const toolFinishedEvents: EventRecord[] = [
      {
        id: '104',
        deckId: 'deck_cover_1',
        kind: 'agent.tool.completed',
        actor: { id: 'agent_1', name: 'Agent', role: 'agent' },
        at: '2026-12-17T00:00:12.000Z',
        data: { callId: 'call_v1', tool: 'slide_variant_create', draftId: 'prop_cover_1' },
      },
      ...toolStartedEvents,
    ];
    const completedInsight = resolveRecentAgentEventInsight(toolFinishedEvents, 'prop_cover_1', 'agent_1');
    assert.equal(completedInsight?.kind, 'tool_completed');
    const toolProgress = deriveUnifiedDraftProgress({
      proposal: afterOneGroupEmptyStep,
      events: toolFinishedEvents,
    });
    assert.equal(toolProgress.recentEventKind, 'tool_completed');
    assert.ok(toolProgress.detailLabel.includes('已完成：生成页面多候选方案'));
  });

  test('2. 旧版 25 项一齐抵达拥挤场景：默认创作跟随后至多 1 个高亮与短标签且屏蔽 Canvas 紫框与单对象选框；纯净预览 0 遮挡；详细审阅保留 25 项', () => {
    const { formalSlide, draftSlide, diffObjects, slideId } = createBaseSlideAndDraft(25);
    assert.equal(diffObjects.length, 25);
    const activeIds = diffObjects.slice(0, 23).map(d => d.id);
    const rawKonvaIds = activeIds.slice();

    // 默认：创作跟随 ('follow')
    const followOverlay = computeCanvasBlockOverlay({
      mode: 'follow',
      proposalId: 'prop_crowded',
      proposalVersion: 3,
      slide: formalSlide,
      draftSlide,
      inPreview: true,
      diffObjects,
      activeObjectIds: activeIds,
      rawKonvaTargetIds: rawKonvaIds,
    });
    assert.equal(followOverlay.highlights.length, 1, '创作跟随模式画布上最多只允许 1 个高亮框与短标签');
    assert.equal(followOverlay.highlights[0].badgeLabel, '更新 23 项');
    assert.equal(followOverlay.konvaAgentTargetIds.length, 0, '创作跟随必须关闭 SlideCanvas 内部重复紫框');
    assert.equal(followOverlay.konvaSelectedIdsAllowed, false, '默认创作跟随预览不得显示逐对象 Konva 选择框');
    assert.equal(followOverlay.showBottomCapsule, false, '创作跟随不在画布内叠加底部大胶囊遮挡设计');
    assert.ok(HIGHLIGHT_FADE_MS >= 1500 && HIGHLIGHT_FADE_MS <= 6000);

    // 纯净预览 ('clean')
    const cleanOverlay = computeCanvasBlockOverlay({
      mode: 'clean',
      proposalId: 'prop_crowded',
      proposalVersion: 3,
      slide: formalSlide,
      draftSlide,
      inPreview: true,
      diffObjects,
      activeObjectIds: activeIds,
      rawKonvaTargetIds: rawKonvaIds,
    });
    assert.equal(cleanOverlay.highlights.length, 0);
    assert.equal(cleanOverlay.plannedRegions.length, 0);
    assert.equal(cleanOverlay.konvaAgentTargetIds.length, 0);
    assert.equal(cleanOverlay.konvaSelectedIdsAllowed, false, '纯净预览不得显示逐对象 Konva 选择框');
    assert.equal(cleanOverlay.showGuidesAndGrid, false);
    assert.equal(cleanOverlay.showBottomCapsule, false);

    // 详细审阅 ('detailed')
    const detailedOverlay = computeCanvasBlockOverlay({
      mode: 'detailed',
      proposalId: 'prop_crowded',
      proposalVersion: 3,
      slide: formalSlide,
      draftSlide,
      inPreview: true,
      diffObjects,
      activeObjectIds: activeIds,
      rawKonvaTargetIds: [slideId],
    });
    assert.equal(detailedOverlay.highlights.length, 25, '详细审阅模式完整保留 25 项逐对象差异');
    assert.equal(detailedOverlay.showBottomCapsule, true);
    assert.equal(detailedOverlay.konvaSelectedIdsAllowed, true);
    assert.deepEqual(detailedOverlay.konvaAgentTargetIds, [slideId]);
  });

  test('3. 有计划无内容时显示轻量虚线参考区（不写正式稿），随真实内容块推进自动切换高亮签名与统一进度', () => {
    const { formalDeck, formalSlide, draftSlide, diffObjects, slideId } = createBaseSlideAndDraft(3);

    const plannedBlocks: BlockState = {
      version: 1,
      activeSlideId: slideId,
      activeBlockId: 'blk_hero',
      plans: [
        {
          slideId,
          blocks: [
            {
              id: 'blk_hero',
              title: '主标题视觉区',
              intent: '确立研究课题核心主张与视觉锚点',
              status: 'planned',
              bounds: { x: 80, y: 140, width: 720, height: 220 },
              objectIds: [],
            },
            {
              id: 'blk_meta',
              title: '汇报人信息栏',
              intent: '交代导师、学院与答辩日期',
              status: 'planned',
              bounds: { x: 80, y: 460, width: 520, height: 110 },
              objectIds: [],
            },
          ],
        },
      ],
      updatedAt: '2026-12-17T00:01:00.000Z',
    };

    const proposalPlanOnly = makeLegacyProposal({
      stream: {
        ...makeLegacyProposal().stream!,
        blocks: plannedBlocks,
      },
    });

    const planProgress = deriveUnifiedDraftProgress({
      proposal: proposalPlanOnly,
      currentSlideId: slideId,
    });
    assert.equal(planProgress.headline, '已规划 2 个内容块');
    assert.equal(planProgress.hasPlanWithoutContent, true);
    assert.equal(planProgress.activeBlockTitle, '主标题视觉区');
    assert.equal(planProgress.activeBlockIntent, '确立研究课题核心主张与视觉锚点');

    const planOverlay = computeCanvasBlockOverlay({
      mode: 'follow',
      proposalId: proposalPlanOnly.id,
      slide: formalSlide,
      inPreview: false,
      diffObjects: [],
      blocks: plannedBlocks,
    });
    assert.equal(planOverlay.plannedRegions.length, 2, '有计划无内容时应展示 2 个轻量虚线计划区域');
    assert.equal(planOverlay.highlights.length, 0, '尚未开始落稿时不额外堆叠紫色更新标签');
    assert.equal(formalDeck.slides[0].elements.length, 0, '正式文稿绝不能被写入任何计划占位对象');

    // 第 1 块制作完成，第 2 块进入 building
    const progressedBlocks: BlockState = {
      ...plannedBlocks,
      version: 2,
      activeBlockId: 'blk_meta',
      plans: [
        {
          slideId,
          blocks: [
            {
              ...plannedBlocks.plans[0].blocks[0],
              status: 'done',
              objectIds: ['el_1', 'el_2', 'el_3'],
            },
            {
              ...plannedBlocks.plans[0].blocks[1],
              status: 'building',
              objectIds: [],
            },
          ],
        },
      ],
      updatedAt: '2026-12-17T00:01:12.000Z',
    };

    const nextProgress = deriveUnifiedDraftProgress({
      proposal: proposalPlanOnly,
      blocks: progressedBlocks,
      currentSlideId: slideId,
    });
    assert.equal(nextProgress.headline, '已完成 1/2 块 · 1 块推进中');
    assert.equal(nextProgress.activeBlockTitle, '汇报人信息栏');

    const nextOverlay = computeCanvasBlockOverlay({
      mode: 'follow',
      proposalId: proposalPlanOnly.id,
      slide: formalSlide,
      draftSlide,
      inPreview: true,
      diffObjects,
      blocks: progressedBlocks,
    });
    assert.equal(nextOverlay.highlights.length, 1, '仍严格保持最多 1 个活动块高亮');
    assert.equal(nextOverlay.highlights[0].badgeLabel, '汇报人信息栏');
    assert.notEqual(nextOverlay.highlightSignature, planOverlay.highlightSignature, '块推进时高亮签名更新以触发新一轮短暂展示后淡出');
  });

  test('4. 平行候选（v0.4 BlockState 与 v0.3 variantsBySlide）：首块即显 PNG、双缓冲迟到旧图拦截、Agent 采纳 A 后清退已放弃的手动候选 B', () => {
    const slideId = 'slide_cover';
    const deckId = 'deck_studio';
    const draftId = 'prop_studio';

    // 阶段 A：v0.4 仅规划尚未有块抵达 -> 不展示未就绪 PNG
    const plannedVariants: BlockState = {
      version: 2,
      activeSlideId: slideId,
      activeVariantId: 'var_a',
      plans: [
        {
          slideId,
          variantId: 'var_a',
          variantLabel: '方案 A · 左对齐学术风',
          blocks: [{ id: 'b_a1', title: '标题块', intent: '学术稳重', status: 'planned', objectIds: [] }],
        },
        {
          slideId,
          variantId: 'var_b',
          variantLabel: '方案 B · 几何焦点风',
          blocks: [{ id: 'b_b1', title: '标题块', intent: '现代高对比', status: 'planned', objectIds: [] }],
        },
      ],
      updatedAt: '2026-12-17T00:02:00.000Z',
    };

    const beforeArrive = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 0,
      blocks: plannedVariants,
    });
    assert.equal(beforeArrive.readyCandidates.length, 0);
    assert.equal(beforeArrive.showMainCanvasCandidatePreview, false);

    // 阶段 B：方案 A 第一块抵达 -> 主画布立即展示真实分支 preview.png?v=BlockState.version
    const firstBlockArrived: BlockState = {
      ...plannedVariants,
      version: 3,
      plans: [
        {
          ...plannedVariants.plans[0],
          blocks: [{ id: 'b_a1', title: '标题块', intent: '学术稳重', status: 'done', objectIds: ['obj_a1'] }],
        },
        plannedVariants.plans[1],
      ],
    };

    const afterFirstBlock = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 0,
      blocks: firstBlockArrived,
    });
    assert.equal(afterFirstBlock.readyCandidates.length, 1);
    assert.equal(afterFirstBlock.showMainCanvasCandidatePreview, true);
    assert.equal(
      afterFirstBlock.activeCandidate?.previewUrl,
      buildVariantPreviewUrl(deckId, draftId, 'var_a', 3),
    );

    // 阶段 C：方案 B 第一块也抵达 -> 左右切换与手动锁定不被 activeVariantId 强行拉回
    const bothArrived: BlockState = {
      ...firstBlockArrived,
      version: 4,
      activeVariantId: 'var_b',
      plans: [
        firstBlockArrived.plans[0],
        {
          ...plannedVariants.plans[1],
          blocks: [{ id: 'b_b1', title: '标题块', intent: '现代高对比', status: 'review', objectIds: ['obj_b1'] }],
        },
      ],
    };

    const manualPinned = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 0,
      blocks: bothArrived,
      manualVariantId: 'var_a',
    });
    assert.equal(manualPinned.readyCandidates.length, 2);
    assert.equal(manualPinned.activeCandidate?.variantId, 'var_a', '用户手动选看方案 A 时不能被后台切换到方案 B 强行拉回');
    assert.equal(stepCandidateId(manualPinned.readyCandidates, 'var_a', 1), 'var_b');
    assert.equal(stepCandidateId(manualPinned.readyCandidates, 'var_a', -1), 'var_b');

    // 阶段 C2：手动看 B 后 Agent 采纳了 A（方案 B 被 retired），必须立即清退已放弃的 B！
    const agentAdoptedAWhileViewingB: BlockState = {
      ...bothArrived,
      version: 5,
      activeVariantId: 'var_a',
      plans: [
        bothArrived.plans[0],
        { ...bothArrived.plans[1], retired: true },
      ],
    };
    const evictedB = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 2,
      blocks: agentAdoptedAWhileViewingB,
      manualLock: { variantId: 'var_b', seenSelectedVariantId: null },
    });
    assert.equal(evictedB.manualVariantEvicted, true, 'Agent 采纳 A 后必须清退已放弃的手动候选 B');
    assert.equal(evictedB.activeCandidate?.variantId, 'var_a');
    assert.equal(evictedB.showMainCanvasCandidatePreview, false, '清退已放弃候选且真实草稿已落稿后回到真实草稿画布');

    // 阶段 D：用户主动采用方案 B 后，其他候选 retired 且真实草稿版本更新并落入元素 -> 主画布自动衔接到真实草稿画布
    const afterAdoptBlocks: BlockState = {
      ...bothArrived,
      version: 5,
      activeVariantId: 'var_b',
      plans: [
        { ...bothArrived.plans[0], retired: true },
        bothArrived.plans[1],
      ],
    };
    const connectedState = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      proposalDetailVersion: 6,
      draftSlideElementCount: 4,
      blocks: afterAdoptBlocks,
      adoptedHandoff: {
        draftId,
        slideId,
        variantId: 'var_b',
        preAdoptProposalVersion: 5,
      },
    });
    assert.equal(connectedState.adoptedAndConnected, true);
    assert.equal(connectedState.showMainCanvasCandidatePreview, false, '草稿真实版本就绪后自动交还给主画布真实渲染');

    // 阶段 E：v0.3 兼容（无 blocks，仅有 visual.workflow.changed 的 variantsBySlide）及 Agent 选定 A 后清退 B
    const v03Workflow = {
      draftId,
      deckId,
      ownerId: 'user_owner',
      actorId: 'agent_1',
      designMode: 'studio',
      version: 7,
      stage: 'illustration',
      activeSlideIndex: 0,
      control: { state: 'active', updatedAt: '2026-12-17T00:03:00.000Z' },
      plan: null,
      citedPreferences: [],
      citedPreferenceCount: 0,
      citedPreferencesRedacted: false,
      slides: [
        {
          planIndex: 0,
          boundSlideId: slideId,
          planned: { title: '封面', intent: '开场', composition: '左右分栏', evidence: '', assets: [], notesRequirement: '', keySlide: true, candidates: [] },
          status: 'drafted',
          reworkCount: 0,
          visualAccepted: false,
          reviews: [],
          redesignHistory: [],
          updatedAt: '2026-12-17T00:03:00.000Z',
        },
      ],
      variantsBySlide: {
        [slideId]: [
          {
            variantId: 'v03_cand_1',
            slideId,
            label: 'v0.3 首个候选',
            rationale: '不等选定即可在主画布看到',
            sourceKind: 'compact',
            contentFingerprint: 'fp_1',
            compared: false,
            elementCount: 6,
            hardCheck: { passed: true, hardScoreCap: 100, findings: [], metrics: {} as any },
            createdAt: '2026-12-17T00:03:00.000Z',
          },
          {
            variantId: 'v03_cand_2',
            slideId,
            label: 'v0.3 第二候选',
            rationale: '对比分支',
            sourceKind: 'compact',
            contentFingerprint: 'fp_2',
            compared: false,
            elementCount: 5,
            hardCheck: { passed: true, hardScoreCap: 100, findings: [], metrics: {} as any },
            createdAt: '2026-12-17T00:03:02.000Z',
          },
        ],
      },
      overviewReview: null,
      feedback: [],
      stageHistory: [],
      visionUnavailableDetected: false,
      humanReviewRequired: false,
      createdAt: '2026-12-17T00:03:00.000Z',
      updatedAt: '2026-12-17T00:03:00.000Z',
    } as unknown as VisualWorkflowSummary;

    const v03State = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 0,
      workflow: v03Workflow,
    });
    assert.equal(v03State.showMainCanvasCandidatePreview, true, 'v0.3 首个候选生成后不等选用即可在主画布看到');
    assert.equal(v03State.activeCandidate?.variantId, 'v03_cand_1');
    assert.ok(v03State.activeCandidate?.previewUrl.endsWith('/variants/v03_cand_1/preview.png?v=7'));

    const v03SelectedAWorkflow = {
      ...v03Workflow,
      version: 8,
      slides: [{ ...v03Workflow.slides[0], selectedVariantId: 'v03_cand_1' }],
    } as unknown as VisualWorkflowSummary;
    const v03EvictedB = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 6,
      workflow: v03SelectedAWorkflow,
      manualLock: { variantId: 'v03_cand_2', seenSelectedVariantId: null },
    });
    assert.equal(v03EvictedB.manualVariantEvicted, true, 'v0.3 手动看 B 后 Agent 选定 A 必须清退 B');
    assert.equal(v03EvictedB.activeCandidate?.variantId, 'v03_cand_1');

    // 阶段 F：候选 PNG 双缓冲防乱序与防旧版本覆盖
    assert.equal(
      shouldCommitVariantImageLoad({
        targetVariantId: 'var_b',
        targetVersion: 5,
        displayedVariantId: 'var_a',
        displayedVersion: 4,
        loadedVariantId: 'var_a',
        loadedVersion: 5,
      }),
      false,
      '切换至候选 B 后迟到的候选 A 图片不得覆盖当前视图',
    );
    assert.equal(
      shouldCommitVariantImageLoad({
        targetVariantId: 'var_b',
        targetVersion: 5,
        displayedVariantId: 'var_b',
        displayedVersion: 5,
        loadedVariantId: 'var_b',
        loadedVersion: 4,
      }),
      false,
      '迟到的旧版本 v4 图片不得覆盖已显示的 v5 图片',
    );
    assert.equal(
      shouldCommitVariantImageLoad({
        targetVariantId: 'var_b',
        targetVersion: 5,
        displayedVariantId: 'var_a',
        displayedVersion: 4,
        loadedVariantId: 'var_b',
        loadedVersion: 5,
      }),
      true,
    );
  });

  test('5. 手动切出跟随永不强制拉回、同页跨候选复制边界、权限、幂等与陈旧版本恢复', () => {
    // 手动退出跟随
    assert.equal(
      shouldAutoFollowDraft({
        follow: true,
        proposalId: 'prop_1',
        followKey: 'prop_1:b3',
        lastFollowedKey: 'prop_1:b2',
        userExitedFollowDraftId: 'prop_1',
        hasActiveUserObstruction: false,
      }),
      'skip',
    );
    assert.equal(
      shouldAutoFollowDraft({
        follow: true,
        proposalId: 'prop_1',
        followKey: 'prop_1:b3',
        lastFollowedKey: 'prop_1:b2',
        userExitedFollowDraftId: null,
        hasActiveUserObstruction: true,
      }),
      'pause_for_obstruction',
    );

    // copyFromVariant 仅限同一页不同且未 retired 的候选
    const multiSlideBlocks: BlockState = {
      version: 5,
      plans: [
        {
          slideId: 's1',
          variantId: 'va',
          variantLabel: '方案 A',
          blocks: [
            { id: 'ba1', title: 'A 标题', intent: 'i', status: 'done', objectIds: ['1'] },
            { id: 'ba2', title: 'A 未落稿计划', intent: 'i', status: 'planned', objectIds: [] },
          ],
        },
        {
          slideId: 's1',
          variantId: 'vb',
          variantLabel: '方案 B',
          blocks: [{ id: 'bb1', title: 'B 数据卡', intent: 'i', status: 'done', objectIds: ['2'] }],
        },
        {
          slideId: 's1',
          variantId: 'vc_retired',
          variantLabel: '已淘汰方案 C',
          retired: true,
          blocks: [{ id: 'bc1', title: 'C 块', intent: 'i', status: 'done', objectIds: ['3'] }],
        },
        {
          slideId: 's2',
          variantId: 'vd_other_page',
          variantLabel: '第 2 页方案',
          blocks: [{ id: 'bd1', title: '跨页块', intent: 'i', status: 'done', objectIds: ['4'] }],
        },
      ],
      updatedAt: '2026-12-17T00:05:00.000Z',
    };

    const copySourcesForVa = getCopyableVariantSources(multiSlideBlocks, 's1', 'va');
    assert.equal(copySourcesForVa.length, 1);
    assert.equal(copySourcesForVa[0].sourceVariantId, 'vb');
    assert.equal(copySourcesForVa[0].sourceBlockId, 'bb1');

    // 权限模型：viewer 只读、非发起人协作者可反馈不可篡改控制、发起人/管理者可完整操作、已结束提案只读
    assert.deepEqual(
      evaluateBlockPermissions({ canEdit: false, canManage: false, userId: 'u_view', ownerId: 'u_owner', proposalStatus: 'building' }),
      {
        canFeedback: false,
        canMutateBlocks: false,
        reason: '当前为只读或评论权限，可查看内容块进度与候选预览，无权更改草稿块。',
      },
    );
    const peerPerm = evaluateBlockPermissions({
      canEdit: true,
      canManage: false,
      userId: 'u_peer',
      ownerId: 'u_owner',
      proposalStatus: 'building',
    });
    assert.equal(peerPerm.canFeedback, true);
    assert.equal(peerPerm.canMutateBlocks, false);
    assert.deepEqual(
      evaluateBlockPermissions({ canEdit: true, canManage: false, userId: 'u_owner', ownerId: 'u_owner', proposalStatus: 'building' }),
      { canFeedback: true, canMutateBlocks: true },
    );

    // 幂等请求编号：网络异常重试复用同一 idempotencyKey；409 刷新版本后自动轮换新 idempotencyKey
    let counter = 0;
    const makeKey = (prefix: string) => `${prefix}_${++counter}`;
    const firstAttempt = prepareIdempotentBlockRequest(
      { slideId: 's1', variantId: 'va', blockId: 'ba1', expectedVersion: 5, action: 'lock' },
      null,
      makeKey,
    );
    const networkRetryAttempt = prepareIdempotentBlockRequest(
      { slideId: 's1', variantId: 'va', blockId: 'ba1', expectedVersion: 5, action: 'lock' },
      firstAttempt,
      makeKey,
    );
    assert.equal(networkRetryAttempt.idempotencyKey, firstAttempt.idempotencyKey, '相同载荷网络重试必须复用同一幂等键');

    const refreshedVersionAttempt = prepareIdempotentBlockRequest(
      { slideId: 's1', variantId: 'va', blockId: 'ba1', expectedVersion: 6, action: 'lock' },
      firstAttempt,
      makeKey,
    );
    assert.notEqual(refreshedVersionAttempt.idempotencyKey, firstAttempt.idempotencyKey, '陈旧版本刷新后 expectedVersion 变化须使用新幂等键');

    // 错误分类与版本合并
    const netErr = classifyBlockActionError(new TypeError('Failed to fetch'));
    assert.equal(netErr.kind, 'network');
    assert.equal(netErr.canRetrySameKey, true);

    const staleErr = classifyBlockActionError({
      status: 409,
      message: '内容块版本已变化',
      payload: { code: 'BLOCK_VERSION_CONFLICT', blocks: { ...multiSlideBlocks, version: 8 } },
    });
    assert.equal(staleErr.kind, 'stale_version');
    assert.equal(staleErr.canRetrySameKey, false);
    assert.equal(staleErr.latestBlocks?.version, 8);

    const effective = resolveEffectiveBlocks(
      makeLegacyProposal({ stream: { ...makeLegacyProposal().stream!, blocks: multiSlideBlocks } }),
      staleErr.latestBlocks,
    );
    assert.equal(effective?.version, 8);
  });

  test('6. 返回正式稿彻底清屏、审批一致性门禁（禁止看着候选 B 批草稿 A、保留 reviewRequired 人工复核）与草稿对象任务范围防越权', () => {
    const { formalDeck, draftDeck, formalSlide, draftSlide, diffObjects, slideId } = createBaseSlideAndDraft(2);

    // 1) 手动“返回正式稿”：任何候选图、辅助虚线框、高亮标签均不得残留显示
    const dismissedOverlay = computeCanvasBlockOverlay({
      mode: 'follow',
      proposalId: 'prop_dismissed',
      proposalVersion: 4,
      slide: formalSlide,
      draftSlide,
      inPreview: false,
      diffObjects,
      activeObjectIds: ['el_1'],
      dismissedToFormal: true,
    });
    assert.equal(dismissedOverlay.highlights.length, 0);
    assert.equal(dismissedOverlay.plannedRegions.length, 0);
    assert.equal(dismissedOverlay.showBottomCapsule, false);
    assert.equal(dismissedOverlay.konvaAgentTargetIds.length, 0);

    const dismissedCandidates = resolveSlideCandidates({
      deckId: formalDeck.id,
      draftId: 'prop_dismissed',
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 0,
      dismissedToFormal: true,
      blocks: {
        version: 2,
        plans: [
          {
            slideId,
            variantId: 'var_a',
            blocks: [{ id: 'b1', title: '标题', intent: 'i', status: 'done', objectIds: ['el_1'] }],
          },
        ],
        updatedAt: '2026-12-17T00:06:00.000Z',
      },
    });
    assert.equal(dismissedCandidates.showMainCanvasCandidatePreview, false);
    assert.equal(dismissedCandidates.readyCandidates.length, 0);

    // 2) 审批一致性门禁
    const summary = makeLegacyProposal({
      id: 'prop_approve_1',
      deckId: formalDeck.id,
      status: 'pending',
      version: 4,
      operationCount: 2,
      baseRevision: 1,
      originRevision: 1,
    });
    const exactDetail: Proposal = {
      id: summary.id,
      deckId: formalDeck.id,
      title: summary.title,
      actor: summary.actor,
      status: 'pending',
      version: 4,
      baseRevision: 1,
      originRevision: 1,
      ops: [],
      readSet: [],
      draft: draftDeck,
      details: [],
      warnings: [],
      createdAt: summary.createdAt,
      updatedAt: summary.updatedAt,
    };

    const baseGateInput = {
      proposal: summary,
      exactDetail,
      previewId: summary.id,
      dismissedToFormal: false,
      deckRevision: 1,
      canEdit: true,
      loading: false,
      processingId: null,
      proposalDetailUpdating: false,
      isRefreshingThisProposal: false,
      showingCandidateOverlay: false,
      comparingCandidates: false,
      adoptingCandidate: false,
      hasActiveUnadoptedVariants: false,
      confirmedReviewKey: null,
    };

    // 未打开当前草稿预览或已返回正式稿 -> 禁止盲批
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, previewId: null }).canApprove, false);
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, dismissedToFormal: true }).canApprove, false);

    // 保留旧帧加载新版本期间（detail 暂缺或版本落后） -> 禁用批准
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, proposalDetailUpdating: true }).canApprove, false);
    assert.equal(
      evaluateProposalApprovalGate({ ...baseGateInput, exactDetail: { ...exactDetail, version: 3 } }).canApprove,
      false,
    );

    // 正在看候选 PNG、并排比较或仍有未决候选（防止看着 B 批了 A） -> 禁用批准
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, showingCandidateOverlay: true }).canApprove, false);
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, comparingCandidates: true }).canApprove, false);
    assert.equal(evaluateProposalApprovalGate({ ...baseGateInput, hasActiveUnadoptedVariants: true }).canApprove, false);

    // 一致的最新草稿画布且无需人工重审 -> 允许批准，且不伪造 reviewedRevision
    const normalReadyGate = evaluateProposalApprovalGate(baseGateInput);
    assert.equal(normalReadyGate.canApprove, true);
    assert.equal(normalReadyGate.reviewedRevisionToSubmit, undefined);

    // reviewRequired: true 时必须保留人工复核，未显式勾选确认前严禁自动补 reviewedRevision 跳过复核
    const reviewReqSummary = { ...summary, reviewRequired: true, baseRevision: 2, originRevision: 1 };
    const reviewReqDetail = { ...exactDetail, reviewRequired: true, baseRevision: 2, originRevision: 1 };
    const unconfirmedReviewGate = evaluateProposalApprovalGate({
      ...baseGateInput,
      proposal: reviewReqSummary,
      exactDetail: reviewReqDetail,
      deckRevision: 2,
      confirmedReviewKey: null,
    });
    assert.equal(unconfirmedReviewGate.canApprove, false);
    assert.equal(unconfirmedReviewGate.needsExplicitReviewConfirm, true);
    assert.equal(unconfirmedReviewGate.reviewedRevisionToSubmit, undefined);

    const confirmedReviewGate = evaluateProposalApprovalGate({
      ...baseGateInput,
      proposal: reviewReqSummary,
      exactDetail: reviewReqDetail,
      deckRevision: 2,
      confirmedReviewKey: unconfirmedReviewGate.reviewConfirmKey,
    });
    assert.equal(confirmedReviewGate.canApprove, true);
    assert.equal(confirmedReviewGate.reviewedRevisionToSubmit, 2);

    // 3) 候选/草稿对象不在正式稿时，绝不静默扩大为整页 ('current') 任务权限
    const blockedDraftOnlyScope = resolveBlockTaskScopeOnFormalDeck(formalDeck, slideId, ['el_1', 'el_2']);
    assert.equal(blockedDraftOnlyScope.ok, false);
    if (!blockedDraftOnlyScope.ok) {
      assert.ok(blockedDraftOnlyScope.reason.includes('意见'));
    }

    // 只有当对象真实存在于正式文稿当前页时，才允许按精确 objects 范围接入任务（且不扩大为整页）
    const formalWithTwoElements = draftDeck;
    const partialScope = resolveBlockTaskScopeOnFormalDeck(formalWithTwoElements, slideId, ['el_1', 'draft_only_99']);
    assert.equal(partialScope.ok, false);

    const exactFormalScope = resolveBlockTaskScopeOnFormalDeck(formalWithTwoElements, slideId, ['el_1', 'el_2']);
    assert.deepEqual(exactFormalScope, {
      ok: true,
      slideId,
      objectIds: ['el_1', 'el_2'],
      mode: 'objects',
    });
  });

  test('7. 真实复现回归：先写公共标题(主计划 1/4)再建多候选(同名块、A 2/4 → B)、空白候选禁画、大图&width=1280、解码帧保留/清退、用户退出与采用、0操作与多任务审批隔离', () => {
    const deckId = 'deck_codex_live';
    const draftId = 'prop_codex_live';
    const slideId = 'slide_cover_live';

    // 复现真实服务器 stream.blocks v5：
    // - 主计划（无 variantId）：公共 title 已完成 1/4，其余 identity/visual/footer 为 planned，草稿已有 1 个公共标题元素
    // - 候选 editorial：复用同名块 title/identity/visual/footer，其中 title 与 identity 已完成 2/4
    // - 候选 formal：复用同名块，0/4 均为 planned（即便 workflow 存在空白 wfMeta 也绝不可当作可画候选）
    // - activeVariantId = 'editorial', activeBlockId = 'identity'（且兼容 activeSlideId 未传以及 preferredVariant 传 null）
    const blocksV5: BlockState = {
      version: 5,
      activeVariantId: 'editorial',
      activeBlockId: 'identity',
      updatedAt: '2026-12-17T01:30:00.000Z',
      plans: [
        {
          slideId,
          blocks: [
            { id: 'title', title: '开题主标题', intent: '公共主标题锚点', status: 'done', objectIds: ['shared_title_1'] },
            { id: 'identity', title: '答辩人身份栏', intent: '院系导师与汇报人', status: 'planned', objectIds: [] },
            { id: 'visual', title: '核心视觉图形', intent: '课题结构主视觉', status: 'planned', objectIds: [] },
            { id: 'footer', title: '日期与编号栏', intent: '学术答辩元信息', status: 'planned', objectIds: [] },
          ],
        },
        {
          slideId,
          variantId: 'editorial',
          variantLabel: 'Editorial 杂志留白风',
          blocks: [
            { id: 'title', title: '开题主标题', intent: '左置大字号衬线锚点', status: 'done', objectIds: ['ed_title_1'] },
            { id: 'identity', title: '答辩人身份栏', intent: '双栏细线学术署名', status: 'done', objectIds: ['ed_id_1', 'ed_id_2'] },
            { id: 'visual', title: '核心视觉图形', intent: '非对称几何焦点', status: 'planned', objectIds: [] },
            { id: 'footer', title: '日期与编号栏', intent: '底部留白页脚', status: 'planned', objectIds: [] },
          ],
        },
        {
          slideId,
          variantId: 'formal',
          variantLabel: 'Formal 庄重学术风',
          blocks: [
            { id: 'title', title: '开题主标题', intent: '居中对称标题', status: 'planned', objectIds: [] },
            { id: 'identity', title: '答辩人身份栏', intent: '居中导师组信息', status: 'planned', objectIds: [] },
            { id: 'visual', title: '核心视觉图形', intent: '院徽色带结构', status: 'planned', objectIds: [] },
            { id: 'footer', title: '日期与编号栏', intent: '标准学术底栏', status: 'planned', objectIds: [] },
          ],
        },
      ],
    };

    // workflow 中带有 formal 的空白 wfMeta（elementCount: 0）且早于 blocksV5
    const wfWithBlankFormal = {
      draftId,
      deckId,
      ownerId: 'user_owner',
      actorId: 'agent_1',
      designMode: 'studio',
      version: 5,
      stage: 'illustration',
      activeSlideIndex: 0,
      control: { state: 'active', updatedAt: '2026-12-17T01:29:50.000Z' },
      plan: null,
      citedPreferences: [],
      citedPreferenceCount: 0,
      citedPreferencesRedacted: false,
      slides: [
        {
          planIndex: 0,
          boundSlideId: slideId,
          planned: { title: '封面', intent: '开题', composition: '双方案', evidence: '', assets: [], notesRequirement: '', keySlide: true, candidates: [] },
          status: 'drafted',
          reworkCount: 0,
          visualAccepted: false,
          reviews: [],
          redesignHistory: [],
          updatedAt: '2026-12-17T01:29:50.000Z',
        },
      ],
      variantsBySlide: {
        [slideId]: [
          { variantId: 'editorial', slideId, label: 'Editorial', rationale: 'r1', elementCount: 3 },
          { variantId: 'formal', slideId, label: 'Formal', rationale: 'r2', elementCount: 0 },
        ],
      },
      overviewReview: null,
      feedback: [],
      stageHistory: [],
      visionUnavailableDetected: false,
      humanReviewRequired: false,
      createdAt: '2026-12-17T01:29:00.000Z',
      updatedAt: '2026-12-17T01:29:50.000Z',
    } as unknown as VisualWorkflowSummary;

    // 1) 主计划有 1/4 公共标题绝不等于“已采用候选”！
    const adoptionAtV5 = resolveExplicitSlideAdoption({ slideId, blocks: blocksV5, workflow: wfWithBlankFormal });
    assert.equal(adoptionAtV5.adopted, false, '公共标题先写入主计划时绝不能误判为已采用');

    // 2) preferredVariantId 传 null 时必须回退到 activeVariantId='editorial'，绝不能因同名块 identity 落入无 variantId 的主计划
    const resolvedV5 = resolveActivePlanAndBlock(blocksV5, slideId, null);
    assert.equal(resolvedV5.plan?.variantId, 'editorial', 'preferredVariant=null 必须回退定位到 activeVariantId 分支');
    assert.equal(resolvedV5.block?.id, 'identity');
    assert.equal(resolvedV5.block?.status, 'done', '应读取 editorial 分支已完成的 identity，而非主计划的 planned');

    const proposalV5 = makeLegacyProposal({
      id: draftId,
      deckId,
      version: 5,
      operationCount: 1,
      stream: {
        ...makeLegacyProposal().stream!,
        phase: 'editing',
        groups: 1,
        blocks: blocksV5,
      },
    });
    const progressV5 = deriveUnifiedDraftProgress({
      proposal: proposalV5,
      blocks: blocksV5,
      workflow: wfWithBlankFormal,
      currentSlideId: slideId,
      selectedVariantId: null,
    });
    assert.equal(progressV5.doneBlocks, 2);
    assert.equal(progressV5.totalBlocks, 4);
    assert.equal(progressV5.headline, '已完成 2/4 块 · 2 套候选');
    assert.ok(progressV5.detailLabel.includes('答辩人身份栏（已完成）'), `Unexpected detailLabel: ${progressV5.detailLabel}`);

    // 3) 候选可见性、空白候选禁画与主画布大图 &width=1280 / 小图保持原尺寸
    const candV5 = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      proposalSummaryVersion: 5,
      proposalDetailVersion: 5,
      draftSlideElementCount: 1, // 主稿中已有 1 个公共标题元素
      blocks: blocksV5,
      workflow: wfWithBlankFormal,
      manualVariantId: null,
    });
    assert.equal(candV5.showMainCanvasCandidatePreview, true, '公共标题存在时主画布必须展示已就绪的 editorial 候选图');
    assert.deepEqual(candV5.readyCandidates.map(c => c.variantId), ['editorial'], '空白候选 formal 不能仅凭 wfMeta 判定为可画');
    assert.equal(candV5.activeCandidate?.variantId, 'editorial');
    assert.equal(
      candV5.activeCandidate?.canvasPreviewUrl,
      `/api/decks/${deckId}/visual-workflows/${draftId}/variants/editorial/preview.png?v=5&width=1280`,
      '主画布大图必须请求 &width=1280',
    );
    assert.equal(
      candV5.activeCandidate?.previewUrl,
      `/api/decks/${deckId}/visual-workflows/${draftId}/variants/editorial/preview.png?v=5`,
      '右侧与对比卡片预览小图仍保持无 width=1280 的小图请求',
    );

    // 4) A → B 推进：当 activeVariantId 切到 formal 但 formal 首块尚在 building 且 0 对象未准备好时，保留 editorial 已解码帧
    const blocksV6PreparingB: BlockState = {
      ...blocksV5,
      version: 6,
      activeVariantId: 'formal',
      activeBlockId: 'title',
      plans: [
        blocksV5.plans[0],
        {
          ...blocksV5.plans[1],
          blocks: blocksV5.plans[1].blocks.map((b, i) => ({ ...b, status: 'done', objectIds: [`ed_${i}`] })),
        },
        {
          ...blocksV5.plans[2],
          blocks: [
            { ...blocksV5.plans[2].blocks[0], status: 'building', objectIds: [] },
            ...blocksV5.plans[2].blocks.slice(1),
          ],
        },
      ],
      updatedAt: '2026-12-17T01:30:10.000Z',
    };
    const candV6 = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 1,
      blocks: blocksV6PreparingB,
      workflow: wfWithBlankFormal,
    });
    assert.equal(candV6.showMainCanvasCandidatePreview, true);
    assert.equal(candV6.activeCandidate?.variantId, 'editorial', 'B 尚未产出可画内容时主画布保留 A 的已解码候选');
    assert.equal(
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: 'editorial',
        retiredVariantIds: candV6.retiredVariantIds,
        dismissedToFormal: false,
      }),
      true,
    );

    // 当 formal 首块完成后（1/4），进行中的多候选自动卡住 activeVariantId='formal'（A → B）
    const blocksV7ArrivedB: BlockState = {
      ...blocksV6PreparingB,
      version: 7,
      activeVariantId: 'formal',
      activeBlockId: 'identity',
      plans: [
        blocksV6PreparingB.plans[0],
        blocksV6PreparingB.plans[1],
        {
          ...blocksV6PreparingB.plans[2],
          blocks: [
            { ...blocksV6PreparingB.plans[2].blocks[0], status: 'done', objectIds: ['fm_title_1'] },
            { ...blocksV6PreparingB.plans[2].blocks[1], status: 'building', objectIds: [] },
            ...blocksV6PreparingB.plans[2].blocks.slice(2),
          ],
        },
      ],
      updatedAt: '2026-12-17T01:30:20.000Z',
    };
    const candV7 = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 1,
      blocks: blocksV7ArrivedB,
    });
    assert.equal(candV7.readyCandidates.length, 2);
    assert.equal(candV7.activeCandidate?.variantId, 'formal', 'B 首块就绪后应跟随卡住 activeVariantId=formal');
    assert.ok(candV7.activeCandidate?.canvasPreviewUrl.endsWith('/variants/formal/preview.png?v=7&width=1280'));

    // 5) 用户明确退出候选预览（查看底稿画布）后不再被后续块更新强行拉回；返回正式稿或分支放弃后绝不保留/覆盖旧图
    const userExitedStage = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      draftSlideElementCount: 1,
      blocks: { ...blocksV7ArrivedB, version: 8 },
      bypassCanvasPreview: true,
    });
    assert.equal(userExitedStage.showMainCanvasCandidatePreview, false, '用户明确退出候选层后不被版本递增拉回');

    assert.equal(
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: 'formal',
        retiredVariantIds: [],
        dismissedToFormal: true,
      }),
      false,
      '返回正式稿时绝不保留任何候选解码帧',
    );
    assert.equal(
      shouldCommitVariantImageLoad({
        targetVariantId: 'formal',
        targetVersion: 8,
        loadedVariantId: 'formal',
        loadedVersion: 8,
        dismissedToFormal: true,
      }),
      false,
      '返回正式稿后迟到的候选图绝不能继续覆盖',
    );

    // 6) 之后明确采用 editorial（后端 adopted: true 且 formal retired: true）-> 立即清退已放弃的 formal 并衔接真实草稿
    const blocksV9AdoptedEditorial: BlockState = {
      ...blocksV7ArrivedB,
      version: 9,
      activeVariantId: 'editorial',
      plans: [
        blocksV7ArrivedB.plans[0],
        { ...blocksV7ArrivedB.plans[1], adopted: true },
        { ...blocksV7ArrivedB.plans[2], retired: true },
      ],
      updatedAt: '2026-12-17T01:30:40.000Z',
    };
    const explicitAdopted = resolveExplicitSlideAdoption({ slideId, blocks: blocksV9AdoptedEditorial });
    assert.equal(explicitAdopted.adopted, true);
    assert.equal(explicitAdopted.adoptedVariantId, 'editorial');
    assert.equal(explicitAdopted.reason, 'plan_flag');

    const candV9 = resolveSlideCandidates({
      deckId,
      draftId,
      slideId,
      proposalStatus: 'building',
      proposalSummaryVersion: 9,
      proposalDetailVersion: 9,
      draftSlideElementCount: 5,
      blocks: blocksV9AdoptedEditorial,
      manualLock: { draftId, variantId: 'formal', seenSelectedVariantId: null },
    });
    assert.equal(candV9.manualVariantEvicted, true, '采用 editorial 后必须立即清退手动停留的已放弃分支 formal');
    assert.equal(candV9.adoptedAndConnected, true);
    assert.equal(candV9.showMainCanvasCandidatePreview, false, '明确采用且草稿就绪后自动交还真实草稿画布');
    assert.deepEqual(candV9.retiredVariantIds, ['formal']);
    assert.equal(
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: 'formal',
        retiredVariantIds: candV9.retiredVariantIds,
        dismissedToFormal: false,
      }),
      false,
      '已放弃分支的旧帧绝不能继续保留',
    );
    assert.equal(
      shouldCommitVariantImageLoad({
        targetVariantId: 'editorial',
        targetVersion: 9,
        loadedVariantId: 'formal',
        loadedVersion: 9,
        retiredVariantIds: candV9.retiredVariantIds,
      }),
      false,
      '已放弃分支的迟到图片绝不能覆盖当前视图',
    );

    // 7) 0 操作的 draft_update 伴随 agent.tool.completed(draft_update) 时，绝不叫做“完成一组”或覆盖真实状态；多任务手选锁互不污染
    const zeroOpProposal = makeLegacyProposal({
      id: 'prop_zero_op',
      version: 2,
      operationCount: 0,
      updatedAt: '2026-12-17T01:31:00.000Z',
      stream: {
        ...makeLegacyProposal().stream!,
        phase: 'planning',
        groups: 0,
        label: '核对封面学术规范要素',
        lastDetails: [],
      },
    });
    const zeroOpEvents: EventRecord[] = [
      {
        id: 'ev_2',
        deckId: zeroOpProposal.deckId,
        kind: 'agent.tool.completed',
        actor: zeroOpProposal.actor,
        at: '2026-12-17T01:31:01.000Z',
        data: { callId: 'c_zero', tool: 'draft_update', draftId: 'prop_zero_op' },
      },
      {
        id: 'ev_1',
        deckId: zeroOpProposal.deckId,
        kind: 'proposal.progress',
        actor: zeroOpProposal.actor,
        at: '2026-12-17T01:31:00.000Z',
        data: { proposalId: 'prop_zero_op', status: 'building', version: 2, label: '核对封面学术规范要素' },
      },
    ];
    const zeroOpProgress = deriveUnifiedDraftProgress({ proposal: zeroOpProposal, events: zeroOpEvents });
    assert.ok(!zeroOpProgress.headline.includes('组'), `0 操作不得称作完成一组: ${zeroOpProgress.headline}`);
    assert.ok(!zeroOpProgress.detailLabel.includes('一组'), `0 操作详情不得称作一组: ${zeroOpProgress.detailLabel}`);
    assert.equal(zeroOpProgress.detailLabel, '核对封面学术规范要素');

    // 另一提案 prop_other 的 manualLock 不得污染当前提案 draftId
    const crossProposalCandidates = resolveSlideCandidates({
      deckId,
      draftId: 'prop_legacy_task_1',
      slideId,
      proposalStatus: 'pending',
      draftSlideElementCount: 3,
      manualLock: { draftId: 'prop_other_studio_2', variantId: 'formal', seenSelectedVariantId: null },
    });
    assert.equal(crossProposalCandidates.showMainCanvasCandidatePreview, false);
    assert.equal(crossProposalCandidates.manualVariantEvicted, false);
  });

  test('8. 防危险误选与状态隔离回归：五维图像缓存键、A→B 延迟加载禁用全部采用按钮、工作流请求去旧防乱序、三源块版本取最新与同名块作用域隔离', () => {
    const deckId = 'deck_guard_1';
    const draftId = 'draft_guard_1';
    const slideId = 'slide_guard_1';

    // 1) 图像缓存键必须同时区分 deckId / draftId / slideId / variantId / 尺寸
    const keyCanvasA = buildVariantImageCacheKey({
      deckId,
      draftId,
      slideId,
      variantId: 'cand_alpha',
      size: 'canvas_1280',
    });
    const keyThumbA = buildVariantImageCacheKey({
      deckId,
      draftId,
      slideId,
      variantId: 'cand_alpha',
      size: 'thumb',
    });
    const keyOtherDraftA = buildVariantImageCacheKey({
      deckId,
      draftId: 'draft_guard_2',
      slideId,
      variantId: 'cand_alpha',
      size: 'canvas_1280',
    });
    const keyOtherSlideA = buildVariantImageCacheKey({
      deckId,
      draftId,
      slideId: 'slide_guard_2',
      variantId: 'cand_alpha',
      size: 'canvas_1280',
    });
    assert.equal(new Set([keyCanvasA, keyThumbA, keyOtherDraftA, keyOtherSlideA]).size, 4);

    // 跨提案/跨页/跨尺寸绝不保留旧像素，仅同 deck/draft/slide/size 允许在遮罩下保留上一解码帧
    assert.equal(
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: 'cand_alpha',
        displayedDeckId: deckId,
        displayedDraftId: draftId,
        displayedSlideId: slideId,
        displayedSize: 'canvas_1280',
        targetDeckId: deckId,
        targetDraftId: 'draft_guard_2',
        targetSlideId: slideId,
        targetSize: 'canvas_1280',
      }),
      false,
    );
    assert.equal(
      shouldRetainPreviousDecodedVariantFrame({
        displayedVariantId: 'cand_alpha',
        displayedDeckId: deckId,
        displayedDraftId: draftId,
        displayedSlideId: slideId,
        displayedSize: 'canvas_1280',
        targetDeckId: deckId,
        targetDraftId: draftId,
        targetSlideId: slideId,
        targetSize: 'canvas_1280',
      }),
      true,
    );

    // 2) 实测复现场景：cand_beta v5 已成为活动候选，但两路 PNG 延迟 2.7s 尚未返回，区内仍显示 cand_alpha v4 -> 所有采用按钮必须禁用！
    const candBeta = {
      slideId,
      variantId: 'cand_beta',
      version: 5,
      retired: false,
      readyForPreview: true,
    };
    const delayedCanvasSlot: VariantImageSlotState = {
      slotId: 'canvas_main',
      cacheKey: buildVariantImageCacheKey({ deckId, draftId, slideId, variantId: 'cand_beta', size: 'canvas_1280' }),
      deckId,
      draftId,
      slideId,
      size: 'canvas_1280',
      targetVariantId: 'cand_beta',
      targetVersion: 5,
      displayedVariantId: 'cand_alpha',
      displayedVersion: 4,
      loading: true,
      failed: false,
    };
    const delayedWbSlot: VariantImageSlotState = {
      slotId: 'workbench_thumb',
      cacheKey: buildVariantImageCacheKey({ deckId, draftId, slideId, variantId: 'cand_beta', size: 'thumb' }),
      deckId,
      draftId,
      slideId,
      size: 'thumb',
      targetVariantId: 'cand_beta',
      targetVersion: 5,
      displayedVariantId: 'cand_alpha',
      displayedVersion: 4,
      loading: true,
      failed: false,
    };

    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [delayedCanvasSlot],
      }),
      false,
      '主画布仍显示 cand_alpha v4 时严禁启用采用 cand_beta 按钮（防止看着 A 选 B）',
    );
    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [delayedWbSlot, delayedCanvasSlot],
      }),
      false,
      '右侧工作台在任一路 cand_beta v5 图像未加载完成前严禁启用采用按钮',
    );

    // 同分支版本落后（cand_beta v4 显示中，v5 仍在加载或失败）同样禁用采用按钮
    const staleVersionSlot: VariantImageSlotState = {
      ...delayedCanvasSlot,
      displayedVariantId: 'cand_beta',
      displayedVersion: 4,
      loading: true,
      failed: false,
    };
    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [staleVersionSlot],
      }),
      false,
    );
    const failedSlot: VariantImageSlotState = {
      ...delayedCanvasSlot,
      displayedVariantId: 'cand_beta',
      displayedVersion: 5,
      loading: false,
      failed: true,
    };
    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [failedSlot],
      }),
      false,
    );

    // 当两路 cand_beta v5 图像均解码就绪后，主画布与右栏采用按钮同步可用
    const readyCanvasSlot: VariantImageSlotState = {
      ...delayedCanvasSlot,
      displayedVariantId: 'cand_beta',
      displayedVersion: 5,
      loading: false,
      failed: false,
    };
    const readyWbSlot: VariantImageSlotState = {
      ...delayedWbSlot,
      displayedVariantId: 'cand_beta',
      displayedVersion: 5,
      loading: false,
      failed: false,
    };
    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [readyCanvasSlot],
      }),
      true,
    );
    assert.equal(
      canAdoptCandidateFromSlots({
        canAdopt: true,
        adoptingVariantId: null,
        deckId,
        draftId,
        candidate: candBeta,
        requiredSlots: [readyWbSlot, readyCanvasSlot],
      }),
      true,
    );

    // 3) 工作流请求去旧防响应乱序：较早发出的 reqSeq=1 迟到返回时绝不覆盖已应用的 reqSeq=2，也绝不跨文稿写入
    const wfV3 = { draftId, deckId, version: 3 } as unknown as VisualWorkflowSummary;
    const wfV2Stale = { draftId, deckId, version: 2 } as unknown as VisualWorkflowSummary;
    const stepNew = reconcileVisualWorkflowsResponse({
      requestSeq: 2,
      latestAppliedSeq: 0,
      activeDeckId: deckId,
      responseDeckId: deckId,
      previous: [],
      incoming: [wfV3],
    });
    assert.equal(stepNew.accepted, true);
    assert.equal(stepNew.workflows[0].version, 3);

    const stepLateOld = reconcileVisualWorkflowsResponse({
      requestSeq: 1,
      latestAppliedSeq: stepNew.nextAppliedSeq,
      activeDeckId: deckId,
      responseDeckId: deckId,
      previous: stepNew.workflows,
      incoming: [wfV2Stale],
    });
    assert.equal(stepLateOld.accepted, false, '乱序迟到的旧请求响应必须被丢弃');
    assert.equal(stepLateOld.workflows[0].version, 3);

    // 4) 块状态从 summary / detail / override 三源取同一提案最新版本，且不串读其他提案 detail
    const blocksV4: BlockState = { version: 4, plans: [], updatedAt: '2026-12-17T02:00:00.000Z' };
    const blocksV6: BlockState = { version: 6, plans: [], updatedAt: '2026-12-17T02:00:05.000Z' };
    const blocksOtherV99: BlockState = { version: 99, plans: [], updatedAt: '2026-12-17T02:00:09.000Z' };
    const summaryV6 = makeLegacyProposal({
      id: draftId,
      version: 6,
      stream: { ...makeLegacyProposal().stream!, blocks: blocksV6 },
    });
    const retainedDetailV4 = makeLegacyProposal({
      id: draftId,
      version: 4,
      stream: { ...makeLegacyProposal().stream!, blocks: blocksV4 },
    });
    const otherProposalDetail = makeLegacyProposal({
      id: 'prop_other_different',
      version: 99,
      stream: { ...makeLegacyProposal().stream!, blocks: blocksOtherV99 },
    });
    assert.equal(
      resolveEffectiveBlocks(summaryV6, undefined, retainedDetailV4)?.version,
      6,
      '保留旧帧 detail(v4) 不得掩盖同提案最新 summary(v6) 的块状态',
    );
    assert.equal(
      resolveEffectiveBlocks(retainedDetailV4, undefined, otherProposalDetail)?.version,
      4,
      '不同提案的 detail 绝不能混入当前提案块状态',
    );

    // 5) BlockWorkbenchPanel 内未发意见、复制来源与重试作用域键按 提案/页/候选/块 严格隔离
    const scopeEditorialTitle = buildBlockWorkbenchScopeKey({
      proposalId: draftId,
      slideId,
      variantId: 'editorial',
      blockId: 'title',
    });
    const scopeFormalTitle = buildBlockWorkbenchScopeKey({
      proposalId: draftId,
      slideId,
      variantId: 'formal',
      blockId: 'title',
    });
    const scopeMainTitle = buildBlockWorkbenchScopeKey({
      proposalId: draftId,
      slideId,
      variantId: undefined,
      blockId: 'title',
    });
    const scopeOtherDraftTitle = buildBlockWorkbenchScopeKey({
      proposalId: 'draft_guard_2',
      slideId,
      variantId: 'editorial',
      blockId: 'title',
    });
    assert.equal(
      new Set([scopeEditorialTitle, scopeFormalTitle, scopeMainTitle, scopeOtherDraftTitle]).size,
      4,
      '同名块 title 在不同提案、不同候选或主计划之间必须拥有完全独立的作用域键',
    );
  });
});
