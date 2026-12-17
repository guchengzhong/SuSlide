import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  createChart,
  createTable,
  dependenciesFor,
  extractReferenceLayoutProfile,
  makeElement,
  newDeck,
  type Operation,
  type ReferenceLayoutProfile,
} from '@suslide/document';
import {
  classifyVisionVerificationBadge,
  composePromptWithDesignMethods,
  createSavedDesignMethod,
  designMethodBrowserNotice,
  extractDesignMethodFromProfile,
  loadDesignMethods,
  maxAppliedDesignMethods,
  maxDesignMethodInjectionChars,
  maxTaskPromptLength,
  removeSavedDesignMethod,
  reviseSavedDesignMethod,
  saveDesignMethods,
  type VisionVerificationWorkflowLike,
} from './designMethodLibrary.ts';
import {
  createDefaultMultiPlan,
  effectiveComposeBudget,
  prepareSingleTaskSubmission,
  readStoredPanelDraft,
  summarizeTaskGroups,
  type PanelDraft,
} from './taskPanelModel.ts';
import type { AgentTask } from '../../api/src/tasks.ts';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('参考稿提炼设计方法：仅提取可解释版式特征，绝不保留原稿文字、备注、图表标签或敏感标识', () => {
  let deck = newDeck('ref_confidential_9981', '内部绝密并购报价2026Q4', 'slide_secret_1');
  let seq = 0;
  const table = createTable('tbl_1', 2, 2, () => `cell_s_${++seq}`);
  table.table!.rows[0].cells[0].text = 'ProjectAurora机密代号';
  table.table!.rows[1].cells[1].text = '营收¥98765万';
  const chart = createChart('cht_1', 'bar', () => `ser_s_${++seq}`);
  chart.chart!.categories = ['核心客户Alpha', '未公开渠道Beta'];
  chart.chart!.series[0].name = '机密毛利率';
  chart.chart!.series[0].values = [48, 72];

  const ops: Operation[] = [
    {
      type: 'setBackground',
      slideId: 'slide_secret_1',
      background: '#0F172A',
      followTheme: false,
    },
    {
      type: 'addElement',
      slideId: 'slide_secret_1',
      element: makeElement({
        id: 'h1',
        type: 'text',
        name: '机密主标题框',
        text: '绝密客户名单与底价策略',
        geometry: { x: 96, y: 64, width: 760, height: 72, rotation: 0 },
        style: { ...makeElement({ id: 'tmp1', type: 'text' }).style, fontSizePt: 40, bold: true, color: '#F8FAFC' },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide_secret_1',
      element: makeElement({
        id: 'b1',
        type: 'text',
        name: '机密正文框',
        text: '联系人张总 13800138000 内部协议号 ZX-7749',
        geometry: { x: 96, y: 168, width: 520, height: 120, rotation: 0 },
        style: { ...makeElement({ id: 'tmp2', type: 'text' }).style, fontSizePt: 18, color: '#E2E8F0' },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide_secret_1',
      element: { ...table, geometry: { x: 96, y: 340, width: 480, height: 220, rotation: 0 } },
    },
    {
      type: 'addElement',
      slideId: 'slide_secret_1',
      element: { ...chart, geometry: { x: 640, y: 180, width: 520, height: 380, rotation: 0 } },
    },
    {
      type: 'setNotes',
      slideId: 'slide_secret_1',
      notes: '演讲备注：切勿对外透露底价 4200 万',
    },
  ];
  deck = applyBatch(deck, { idempotencyKey: 'seed_secret', ops, readSet: dependenciesFor(deck, ops) }).deck;

  const profile = extractReferenceLayoutProfile(deck);
  const methodDraft = extractDesignMethodFromProfile(profile);
  const serialized = JSON.stringify(methodDraft);

  const forbiddenTokens = [
    'ref_confidential_9981',
    '内部绝密',
    '并购报价',
    'slide_secret_1',
    'ProjectAurora',
    '98765',
    'Alpha',
    'Beta',
    '机密毛利率',
    '绝密客户名单',
    '底价策略',
    '13800138000',
    'ZX-7749',
    '4200',
  ];
  for (const token of forbiddenTokens) {
    assert.equal(serialized.includes(token), false, `提炼结果不应泄露敏感词: ${token}`);
  }

  assert.match(methodDraft.name, /深色高对比版式/);
  assert.match(methodDraft.summary, /版心安全边距左96/);
  assert.match(methodDraft.summary, /字号层级主标题/);
  assert.ok(methodDraft.tags.length >= 3);

  // Even if an explanation or archetype field were polluted with arbitrary strings, structured extractor ignores them
  const pollutedProfile: ReferenceLayoutProfile = {
    ...profile,
    referenceDeckId: 'secret_deck_id_leak',
    explanations: ['不应直接拼接原explanations: SECRET_TOKEN_123'],
    gridAndRhythm: {
      ...profile.gridAndRhythm,
      archetypeSequence: ['SECRET_ARCHETYPE_TEXT', 'data-chart'],
    },
  };
  const safeFromPolluted = JSON.stringify(extractDesignMethodFromProfile(pollutedProfile));
  assert.equal(safeFromPolluted.includes('SECRET_TOKEN_123'), false);
  assert.equal(safeFromPolluted.includes('SECRET_ARCHETYPE_TEXT'), false);
  assert.equal(safeFromPolluted.includes('secret_deck_id_leak'), false);
  assert.equal(safeFromPolluted.includes('数据图表'), true);
});

test('设计方法库本地持久化：支持起名、修订、禁用/启用、移除，并按当前用户严格隔离', () => {
  assert.equal(designMethodBrowserNotice.includes('仅保存在此浏览器'), true);
  const storage = createMemoryStorage();

  let aliceMethods = loadDesignMethods(storage, 'user_alice');
  assert.deepEqual(aliceMethods, []);

  aliceMethods = createSavedDesignMethod(
    aliceMethods,
    {
      id: 'dm_1',
      name: '科技发布浅色留白',
      summary: '版心边距左96/右96px，保持60%留白，主标题38pt配18pt正文。',
      tags: ['留白 60%', '字号比 2.1:1'],
    },
    '2026-12-16T10:00:00.000Z',
  );
  aliceMethods = createSavedDesignMethod(
    aliceMethods,
    {
      id: 'dm_2',
      name: '高管复盘紧凑图表',
      summary: '每页单一核心图表占60%画幅，左对齐结论标题32pt。',
      tags: ['图表主叙事'],
    },
    '2026-12-16T10:05:00.000Z',
  );
  saveDesignMethods(storage, 'user_alice', aliceMethods);

  // Another user in the same browser cannot see Alice's saved methods
  assert.deepEqual(loadDesignMethods(storage, 'user_bob'), []);
  assert.deepEqual(loadDesignMethods(storage, ''), []);

  let bobMethods = createSavedDesignMethod(
    [],
    {
      id: 'dm_bob_1',
      name: 'Bob专属学术风',
      summary: '高对比白底黑字，左对齐编号层级。',
    },
    '2026-12-16T10:06:00.000Z',
  );
  saveDesignMethods(storage, 'user_bob', bobMethods);

  // Revise name, summary, and enabled flag for Alice without affecting Bob
  let reloadedAlice = loadDesignMethods(storage, 'user_alice');
  assert.equal(reloadedAlice.length, 2);
  reloadedAlice = reviseSavedDesignMethod(
    reloadedAlice,
    'dm_1',
    {
      name: '科技发布浅色高留白 v2',
      summary: '版心边距左100/右100px，留白62%，单页不超过5个元素。',
      enabled: false,
    },
    '2026-12-16T10:10:00.000Z',
  );
  saveDesignMethods(storage, 'user_alice', reloadedAlice);

  const afterRevise = loadDesignMethods(storage, 'user_alice');
  const dm1 = afterRevise.find(m => m.id === 'dm_1')!;
  assert.equal(dm1.name, '科技发布浅色高留白 v2');
  assert.equal(dm1.enabled, false);
  assert.match(dm1.summary, /留白62%/);

  // Remove dm_2 from Alice
  saveDesignMethods(storage, 'user_alice', removeSavedDesignMethod(afterRevise, 'dm_2'));
  assert.deepEqual(
    loadDesignMethods(storage, 'user_alice').map(m => m.id),
    ['dm_1'],
  );
  assert.deepEqual(
    loadDesignMethods(storage, 'user_bob').map(m => m.id),
    ['dm_bob_1'],
  );
});

test('提示注入与幂等保护：明确选用才注入、限长且不覆盖直接要求，重复提交幂等且不修改计划与已完成任务', () => {
  const deck = newDeck('deck_compose_1', '测试文稿', 'slide_1');
  const methods = createSavedDesignMethod(
    createSavedDesignMethod(
      [],
      {
        id: 'dm_a',
        name: '极简留白法',
        summary: '左92/右92px边距，保持58%以上留白，标题36pt/正文18pt，避免堆叠等大色块。'.repeat(3),
      },
      '2026-12-16T11:00:00.000Z',
    ),
    {
      id: 'dm_b',
      name: '深色舞台法',
      summary: '深蓝底色#0F172A配高对比白字#F8FAFC，单页聚焦一个视觉中心。'.repeat(3),
    },
    '2026-12-16T11:01:00.000Z',
  );

  const directPrompt = '请把第 1 页改成白底红字促销封面，必须保留原有副标题文案。';

  // 1) Not selected -> 100% unchanged
  assert.equal(composePromptWithDesignMethods(directPrompt, methods, []), directPrompt);
  assert.equal(composePromptWithDesignMethods(directPrompt, methods, undefined), directPrompt);

  // 2) Selected but library disabled -> 100% unchanged
  assert.equal(
    composePromptWithDesignMethods(directPrompt, methods, ['dm_a'], { disabled: true }),
    directPrompt,
  );

  // 3) Selected in object micro-edit scope -> 100% unchanged
  assert.equal(
    composePromptWithDesignMethods(directPrompt, methods, ['dm_a'], { scopeKind: 'objects' }),
    directPrompt,
  );

  // 4) Selected method individually disabled -> 100% unchanged
  const withDisabledA = reviseSavedDesignMethod(methods, 'dm_a', { enabled: false });
  assert.equal(composePromptWithDesignMethods(directPrompt, withDisabledA, ['dm_a']), directPrompt);

  // 5) Explicitly opted-in -> preserves user prompt first, subordinate framing, respects maxDesignMethodInjectionChars
  const composed = composePromptWithDesignMethods(directPrompt, methods, ['dm_b', 'dm_a']);
  assert.equal(composed.startsWith(directPrompt), true);
  assert.match(composed, /绝不覆盖上方用户本次直接要求/);
  assert.match(composed, /《深色舞台法》/);
  assert.match(composed, /《极简留白法》/);
  assert.ok(
    composed.length - directPrompt.length <= maxDesignMethodInjectionChars,
    `附加块长度 ${composed.length - directPrompt.length} 超过上限 ${maxDesignMethodInjectionChars}`,
  );
  // Idempotent when called again on an already-composed prompt
  assert.equal(composePromptWithDesignMethods(composed, methods, ['dm_b', 'dm_a']), composed);

  // 6) Near-4000-char direct prompt -> never truncates user's direct request and never exceeds 4000 chars
  const nearMaxPrompt = `用户核心要求：${'务请保留全部精确财务数字与条款。'.repeat(245)}`.slice(0, 3985);
  const nearMaxComposed = composePromptWithDesignMethods(nearMaxPrompt, methods, ['dm_a']);
  assert.equal(nearMaxComposed, nearMaxPrompt);
  assert.ok(nearMaxComposed.length <= maxTaskPromptLength);

  const partialBudgetPrompt = `用户核心要求：${'请严格按季度拆分图表。'.repeat(320)}`.slice(0, 3760);
  const partialBudgetComposed = composePromptWithDesignMethods(partialBudgetPrompt, methods, ['dm_a', 'dm_b']);
  assert.equal(partialBudgetComposed.startsWith(partialBudgetPrompt), true);
  assert.ok(partialBudgetComposed.length <= maxTaskPromptLength);

  // 7) PendingSubmission idempotency, PanelDraft persistence, and immutability of multiPlan & completed tasks
  const storage = createMemoryStorage();
  const initialMultiPlan = createDefaultMultiPlan(deck);
  const multiPlanSnapshot = structuredClone(initialMultiPlan);
  const completedTask: AgentTask = {
    id: 'task_done_1',
    seq: '1',
    deckId: deck.id,
    agentId: 'agent_1',
    actor: { id: 'user_alice', name: 'Alice', role: 'editor' },
    requestKey: 'req_done_1',
    prompt: '历史已完成任务原始提示词',
    scope: { kind: 'pages', slideIds: ['slide_1'] },
    targets: ['第 1 页'],
    status: 'completed',
    proposalIds: ['prop_1'],
    canStop: false,
    version: 3,
    model: 'codex',
    createdAt: '2026-12-16T09:00:00.000Z',
    updatedAt: '2026-12-16T09:05:00.000Z',
  };
  const completedTaskSnapshot = structuredClone(completedTask);

  const draft: PanelDraft = {
    composeTab: 'single',
    text: directPrompt,
    mode: 'current',
    pages: ['slide_1'],
    designMode: 'fine',
    selectedDesignMethodIds: ['dm_b', 'dm_a', 'dm_b', 'extra_3', 'extra_4'],
    designMethodsDisabled: false,
    continuation: null,
    multiPlan: initialMultiPlan,
  };
  storage.setItem('panel_key', JSON.stringify(draft));
  const restored = readStoredPanelDraft(storage, 'panel_key', 'slide_1', deck);
  assert.equal(restored.selectedDesignMethodIds?.length, maxAppliedDesignMethods);

  // Budget recommendation evaluates raw draft.text, not inflated by method library
  const draftWithoutMethods: PanelDraft = { ...restored, selectedDesignMethodIds: [] };
  const budgetWithoutMethods = effectiveComposeBudget(draftWithoutMethods, 'slide_1', [], 1);
  const budgetWithMethods = effectiveComposeBudget(restored, 'slide_1', [], 1);
  assert.equal(budgetWithMethods.recommended, budgetWithoutMethods.recommended);

  let keyCounter = 0;
  const firstSubmission = prepareSingleTaskSubmission(
    restored,
    'slide_1',
    [],
    1,
    methods,
    () => `idem_key_${++keyCounter}`,
  );
  assert.equal(firstSubmission.key, 'idem_key_1');
  assert.equal(firstSubmission.prompt, composed);
  // Raw draft text, multiPlan, and completed task are untouched
  assert.equal(restored.text, directPrompt);
  assert.deepEqual(restored.multiPlan, multiPlanSnapshot);
  assert.deepEqual(completedTask, completedTaskSnapshot);
  const grouped = summarizeTaskGroups([completedTask]);
  assert.equal(grouped.orderedEntries.length, 1);
  assert.equal(
    grouped.orderedEntries[0].kind === 'single' ? grouped.orderedEntries[0].task.prompt : '',
    '历史已完成任务原始提示词',
  );

  // Retry after library is edited/deleted MUST reuse exact same idempotency key and prompt
  const lockedDraft: PanelDraft = { ...restored, submission: firstSubmission, designMethodsDisabled: true };
  const mutatedMethods = removeSavedDesignMethod(
    reviseSavedDesignMethod(methods, 'dm_b', { summary: '事后修改的新内容不应篡改重试请求' }),
    'dm_a',
  );
  const retrySubmission = prepareSingleTaskSubmission(
    lockedDraft,
    'slide_1',
    [],
    1,
    mutatedMethods,
    () => `idem_key_${++keyCounter}`,
  );
  assert.equal(retrySubmission.key, 'idem_key_1');
  assert.equal(retrySubmission.prompt, firstSubmission.prompt);
});

test('VisualDesignPanel 真实看图校验徽章：准确区分 未验证、部分、已验证、需人工 四种状态，杜绝未看图假通过', () => {
  const baseWf: VisionVerificationWorkflowLike = {
    stage: 'art_direction',
    visionUnavailableDetected: false,
    humanReviewRequired: false,
    control: { state: 'active' },
    slides: [],
    overviewReview: null,
  };

  // 1) Newly started workflow / planned / rendered before any challenge verification -> 未验证 (not green verified!)
  const initialBadge = classifyVisionVerificationBadge(baseWf);
  assert.equal(initialBadge.state, 'unverified');
  assert.equal(initialBadge.shortLabel, '未验证');
  assert.equal(initialBadge.label, '真实看图校验：未验证');

  const renderedNotReviewed = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'page_render',
    slides: [
      { status: 'rendered', visualAccepted: false },
      { status: 'planned', visualAccepted: false },
    ],
  });
  assert.equal(renderedNotReviewed.state, 'unverified');
  assert.equal(renderedNotReviewed.shortLabel, '未验证');

  // 2) Slide 1 verified & passed while Slide 2 is still planned -> 部分
  const firstPageVerified = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'visual_review',
    slides: [
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
      { status: 'planned', visualAccepted: false },
    ],
  });
  assert.equal(firstPageVerified.state, 'partial');
  assert.equal(firstPageVerified.shortLabel, '部分');
  assert.match(firstPageVerified.label, /部分（1\/2 页）/);

  // All slides verified individually, waiting for contact-sheet overview review -> 部分
  const waitingOverview = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'overview',
    slides: [
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
    ],
    overviewReview: null,
  });
  assert.equal(waitingOverview.state, 'partial');
  assert.equal(waitingOverview.shortLabel, '部分');
  assert.match(waitingOverview.label, /待总览/);

  // Slide 1 read real image (`visionStatus: 'verified'`) and triggered rework -> 部分
  const verifiedInRework = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'rework',
    slides: [{ status: 'rework_required', visionStatus: 'verified', visualAccepted: false }],
  });
  assert.equal(verifiedInRework.state, 'partial');
  assert.equal(verifiedInRework.shortLabel, '部分');

  // 3) Every planned slide verified & accepted AND overview verified & accepted -> 已验证
  const fullyVerified = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'ready',
    slides: [
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
    ],
    overviewReview: {
      completed: true,
      visionStatus: 'verified',
      visualAccepted: true,
    },
  });
  assert.equal(fullyVerified.state, 'verified');
  assert.equal(fullyVerified.shortLabel, '已验证');
  assert.equal(fullyVerified.label, '真实看图校验：已验证');

  // 4) Vision unavailable, rework cap reached, human takeover, or overview lacking automatic visualAccepted -> 需人工
  const visionUnavailable = classifyVisionVerificationBadge({
    ...baseWf,
    visionUnavailableDetected: true,
    humanReviewRequired: true,
    slides: [{ status: 'needs_human_review', visionStatus: 'unavailable', visualAccepted: false }],
  });
  assert.equal(visionUnavailable.state, 'needs_human');
  assert.equal(visionUnavailable.shortLabel, '需人工');
  assert.match(visionUnavailable.label, /需人工/);

  const reworkEscalated = classifyVisionVerificationBadge({
    ...baseWf,
    stage: 'human_review',
    humanReviewRequired: true,
    slides: [
      { status: 'passed', visionStatus: 'verified', visualAccepted: true },
      { status: 'needs_human_review', visionStatus: 'verified', visualAccepted: false },
    ],
  });
  assert.equal(reworkEscalated.state, 'needs_human');
  assert.equal(reworkEscalated.shortLabel, '需人工');

  const takeoverBadge = classifyVisionVerificationBadge({
    ...baseWf,
    control: { state: 'human_takeover' },
    slides: [{ status: 'passed', visionStatus: 'verified', visualAccepted: true }],
  });
  assert.equal(takeoverBadge.state, 'needs_human');
  assert.equal(takeoverBadge.shortLabel, '需人工');
});
