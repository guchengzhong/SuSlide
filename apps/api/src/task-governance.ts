import { z } from 'zod';
import { designModeSchema, DocumentError, idSchema, nativeIconIds, nativeResearchDiagramIds, type Deck, type DesignMode, type ReferenceLayoutProfile, type VisualWorkflowStage } from '@suslide/document';
import type { Actor, Proposal } from './store.ts';
import type { DraftProgress } from './drafts.ts';
import type { TaskBudgetMinutes } from './codex.ts';

export { designModeSchema, type DesignMode };

export const taskBudgetSchema = z.union([
  z.literal(5),
  z.literal(12),
  z.literal(20),
  z.literal(30),
  z.literal(60),
  z.literal(120),
]);
export const designModeLabels: Record<DesignMode, string> = {
  quick: '快速模式',
  fine: '精细逐页',
  studio: '专业工作室',
};
export const designModeAllowedBudgets: Record<DesignMode, readonly TaskBudgetMinutes[]> = {
  quick: [5, 12, 20],
  fine: [12, 20, 30, 60],
  studio: [30, 60, 120],
};
export const taskRoleSchema = z.enum(['content', 'design', 'data', 'general']);
export type TaskRole = z.infer<typeof taskRoleSchema>;
export const reviewPolicySchema = z.enum(['unified', 'per_task']);
export type ReviewPolicy = z.infer<typeof reviewPolicySchema>;

export const taskRoleLabels: Record<TaskRole, string> = {
  content: '内容撰写',
  design: '视觉设计',
  data: '数据图表',
  general: '综合编辑',
};

export type TaskScopeShape =
  | { kind: 'deck' }
  | { kind: 'pages'; slideIds: string[]; objectIds?: string[] }
  | { kind: 'objects'; slideId: string; objectIds: string[]; restructure?: boolean };

export const taskCoordinationInputSchema = z.object({
  groupId: idSchema,
  groupTitle: z.string().trim().min(1).max(120).optional(),
  parallel: z.boolean().default(true),
  role: taskRoleSchema.default('general'),
  reviewPolicy: reviewPolicySchema.default('unified'),
  sharedStyle: z.string().trim().max(1000).optional(),
  dependsOnTaskIds: z.array(idSchema).max(12).optional(),
  stepOrder: z.number().int().min(0).max(99).optional(),
});

export type TaskCoordination = {
  groupId: string;
  groupTitle?: string;
  parallel: boolean;
  role: TaskRole;
  agentLabel: string;
  reviewPolicy: ReviewPolicy;
  sharedStyle?: string;
  dependsOnTaskIds?: string[];
  stepOrder?: number;
};

export type TaskContinuation = {
  mode: 'adopt_and_continue';
  sourceTaskId: string;
  sourceProposalId: string;
  adoptedProposalVersion: number;
  adoptedOperationId: string;
  fromRevision: number;
  adoptedRevision: number;
  completedGroups: number;
  completedOpCount: number;
  completedSlideIds: string[];
  completedItems: string[];
  confirmedBy: Actor;
  confirmedAt: string;
};

export type TaskProposalBrief = {
  id: string;
  title: string;
  status: Proposal['status'];
  version: number;
  operationCount: number;
  groups: number;
  phase?: DraftProgress['phase'];
  label?: string;
  baseRevision?: number;
  originRevision?: number;
  reviewRequired?: boolean;
  overlapCount?: number;
  hasReplayConflict?: boolean;
  touchedSlideIds: string[];
  completedItems: string[];
};

export type TaskPageProgress = {
  slideId: string;
  slideName: string;
  status:
    | 'queued'
    | 'waiting_approval'
    | 'running'
    | 'ready_for_review'
    | 'approved'
    | 'no_changes'
    | 'stopped'
    | 'failed';
  operationCount: number;
  groups: number;
  role?: TaskRole;
};

export type TaskVisualWorkflowBrief = {
  draftId: string;
  designMode: 'fine' | 'studio';
  blockMode?: boolean;
  version: number;
  stage: VisualWorkflowStage;
  activeSlideIndex: number;
  plannedSlides: number;
  goal?: string;
  controlState: 'active' | 'paused' | 'human_takeover';
  visionUnavailable: boolean;
  humanReviewRequired: boolean;
};

export type DependencyStatus = 'ready' | 'waiting_tasks' | 'waiting_approval' | 'blocked';

export const maxParallelPageTasks = 3;

const chineseDigits: Record<string, number> = {
  二十: 20, 十九: 19, 十八: 18, 十七: 17, 十六: 16, 十五: 15, 十四: 14, 十三: 13, 十二: 12, 十一: 11,
  十: 10, 九: 9, 八: 8, 七: 7, 六: 6, 五: 5, 四: 4, 三: 3, 二: 2, 两: 2,
};

function stripOrdinalSlideRefs(prompt: string): { stripped: string; rangeSpan: number; distinctOrdinals: number } {
  let rangeSpan = 0;
  const ordinals = new Set<string>();

  for (const m of prompt.matchAll(/第\s*(\d{1,3})\s*[~～\-—至到]\s*第?\s*(\d{1,3})\s*[页张]/g)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (end >= start && end <= 100) {
      rangeSpan = Math.max(rangeSpan, end - start + 1);
    }
  }

  const cnOrdinalRe =
    /第\s*([一二三四五六七八九十百零两\d]+)(?:\s*[、,，/／~～\-—至到和与及]\s*第?\s*([一二三四五六七八九十百零两\d]+))*\s*[页张]/g;
  let stripped = prompt.replace(cnOrdinalRe, match => {
    for (const token of match.matchAll(/[一二三四五六七八九十百零两\d]+/g)) {
      ordinals.add(token[0]);
    }
    return ' ';
  });

  stripped = stripped
    .replace(/\b(?:slides?|pages?)\s*#?(\d{1,3})(?:\s*(?:,|\/|and|&)\s*#?(\d{1,3}))*\b/gi, match => {
      for (const token of match.matchAll(/\d{1,3}/g)) ordinals.add(token[0]);
      return ' ';
    })
    .replace(/\b(\d{1,3})(?:st|nd|rd|th)\s+(?:slide|page)\b/gi, (_m, n) => {
      ordinals.add(String(n));
      return ' ';
    });

  return { stripped, rangeSpan, distinctOrdinals: ordinals.size };
}

function requestedSlideCount(prompt: string): number {
  const { stripped, rangeSpan, distinctOrdinals } = stripOrdinalSlideRefs(prompt);
  let maxCount = Math.max(rangeSpan, distinctOrdinals >= 3 ? distinctOrdinals : 0);
  for (const match of stripped.matchAll(/(\d{1,3})\s*(?:页|slides?|pages?|张(?:\s*(?:幻灯片|PPT|演示|页面)|(?![\s]*(?:图|照片|配图|插图|素材|卡片|表|画|海报|截图))))/gi)) {
    const value = Number(match[1]);
    if (value >= 2 && value <= 100) maxCount = Math.max(maxCount, value);
  }
  for (const match of stripped.matchAll(/(二十|十九|十八|十七|十六|十五|十四|十三|十二|十一|十|[两二三四五六七八九])\s*(?:页|张(?:\s*(?:幻灯片|PPT|演示|页面)|(?![\s]*(?:图|照片|配图|插图|素材|卡片|表|画|海报|截图))))/g)) {
    const count = chineseDigits[match[1]];
    if (count && count >= 2) maxCount = Math.max(maxCount, count);
  }
  return maxCount;
}

const openEndedDeckCreationPattern =
  /页数(?:和|与|及|、)?(?:结构|版式|内容|框架|章节)?(?:你定|自定|自行决定|自己定|由你决定|不限|自由|均可|合适即可)|(?:结构|章节|框架)(?:和|与|及|、)?页数(?:你定|自定|自行决定|自己定|由你决定|不限|自由)|(?:不限|自定|自行决定|自行规划|自由规划|自主规划|合理安排)页数|(?:you\s+decide|up\s+to\s+you).{0,24}(?:page|slide)s?|(?:page|slide)\s+count.{0,20}(?:you\s+decide|up\s+to\s+you|flexible|open)/i;

const wholeDeckCreationPattern =
  /(?:新建|创建|生成|制作|起草|搭建|编写|准备|策划|构思|从零(?:开始)?(?:新建|创建|生成|制作|搭建|设计)?)(?:[^。；\n]{0,20})(?:整套|全套|整份|全稿|多页|一套|完整(?:的)?(?:PPT|演示|文稿|课件|模板|模版|短讲|演讲|汇报|报告)|PPT|演示文稿|幻灯片|课件|模板|模版|商业计划书?|路演(?:PPT|文稿|演示|方案)?|年度汇报|季度汇报|培训课程|短讲|演讲(?:稿)?|讲稿|主题分享|学术汇报)|(?:做|写|设计|出|来|压缩为)(?:[^。；\n]{0,8}?)(?:一份|一套|一整套|一整份|一篇)(?:[^。；\n]{0,24}?)(?:PPT|演示(?:文稿)?|文稿|幻灯片|课件|模板|模版|短讲|演讲(?:稿)?|讲稿|汇报|报告|路演|分享|宣讲|答辩|介绍|方案|课程|培训)|(?:整套|全套|多页)(?:[^。；\n]{0,12})(?:PPT|演示|文稿|幻灯片|课件|模板|模版|大纲|方案|汇报|报告|短讲|演讲)|(?:PPT|演示文稿|文稿|幻灯片)\s*(?:模板|模版)|create\s+(?:a\s+)?(?:new\s+|full\s+|complete\s+|short\s+)?(?:multi-?page\s+)?(?:deck|presentation|slide\s+deck|template|talk)|(?:make|build|design|prepare)\s+(?:a\s+)?(?:full\s+|complete\s+|short\s+|multi-?page\s+)(?:deck|presentation|slide\s+deck|talk)|multi-?page\s+(?:deck|presentation|template)|full\s+deck/i;
const heavyArtifactPattern =
  /图表.*表格|表格.*图表|数据.*图表|封面.*目录|章节.*总结|完整.*大纲|架构图|路线图|对比表|里程碑/s;
const multiPageScopeCuePattern =
  /多页|整套|全套|整份|全稿|一套|各页|每页|所有页|全部页|从零|封面.*目录|各章节|全章节|整份大纲|完整大纲|multi-?page|full\s+deck|all\s+slides/i;
const explicitLocalCuePattern =
  /(?:^|[^\d])1\s*(?:页|张)|[一单本这该]\s*(?:页|张)|当前页|这一页|第\s*(?:[一二三四五六七八九十百零两]+|\d{1,3})(?:\s*[、,，/／和与及]\s*第?\s*(?:[一二三四五六七八九十百零两]+|\d{1,3}))?\s*(?:页|张)|(?:只|仅)\s*(?:修改|调整|润色|优化|更新|替换|编辑|重排)|single[- ]?(?:slide|page)|\b(?:this|current)\s+(?:slide|page)\b|\b(?:slide|page)\s*#?\d{1,3}\b/i;

function recommendQuickBudgetMinutes(prompt: string, scope: TaskScopeShape, deckSlideCount = 1): 5 | 12 | 20 {
  const text = prompt.trim();
  if (!text || scope.kind === 'objects') return 5;
  if (scope.kind === 'pages') {
    if (scope.objectIds?.length) return 5;
    if (scope.slideIds.length >= 10) return 20;
    if (scope.slideIds.length >= 5) return 12;
    return 5;
  }
  const { distinctOrdinals } = stripOrdinalSlideRefs(text);
  const requestedPages = requestedSlideCount(text);
  if (
    requestedPages < 2 &&
    distinctOrdinals <= 2 &&
    explicitLocalCuePattern.test(text) &&
    !multiPageScopeCuePattern.test(text) &&
    !openEndedDeckCreationPattern.test(text)
  ) {
    return 5;
  }
  if (requestedPages >= 10) return 20;
  // Whole-deck scope: distinguish open-ended / multi-page deck creation from quick/local tweaks.
  const isCreationOrTemplate =
    openEndedDeckCreationPattern.test(text) ||
    wholeDeckCreationPattern.test(text) ||
    requestedPages >= 4;
  if (!isCreationOrTemplate) {
    return deckSlideCount >= 12 && text.length >= 120 && multiPageScopeCuePattern.test(text) ? 12 : 5;
  }
  if (
    requestedPages >= 8 ||
    text.length >= 240 ||
    heavyArtifactPattern.test(text) ||
    /模板|模版|整套|全套|商业计划|路演|年度汇报|完整文稿|full\s+deck|template/i.test(text) && (deckSlideCount <= 2 || deckSlideCount >= 8 || text.length >= 90)
  ) {
    return 20;
  }
  return 12;
}

/**
 * Estimate execution time budget:
 * - `quick` (default): 5 / 12 / 20 minutes (exact v0.2 contract).
 * - `fine`: 12 / 20 / 30 / 60 minutes for page-by-page rendering & 8-dimension visual review.
 * - `studio`: 30 / 60 / 120 minutes for full multi-stage art direction, variants, and visual review.
 */
export function recommendBudgetMinutes(
  prompt: string,
  scope: TaskScopeShape,
  deckSlideCount = 1,
  designMode: DesignMode = 'quick',
): TaskBudgetMinutes {
  const quick = recommendQuickBudgetMinutes(prompt, scope, deckSlideCount);
  if (designMode === 'quick') return quick;
  if (scope.kind === 'objects') return 5;

  const pageSpan =
    scope.kind === 'pages'
      ? scope.slideIds.length
      : Math.max(requestedSlideCount(prompt.trim()), deckSlideCount);

  if (designMode === 'fine') {
    if (quick === 20 || pageSpan >= 8) return 60;
    if (quick === 12 || pageSpan >= 3) return 30;
    return scope.kind === 'deck' ? 20 : 12;
  }

  // studio mode
  if (quick === 20 && (pageSpan >= 8 || prompt.trim().length >= 200)) return 120;
  if (quick >= 12 || pageSpan >= 4) return 60;
  return 30;
}

export function validateDesignModeBudget(
  designMode: DesignMode,
  budgetMinutes: TaskBudgetMinutes,
  scope: TaskScopeShape,
) {
  if ((designMode === 'fine' || designMode === 'studio') && (scope.kind === 'objects' || (scope.kind === 'pages' && scope.objectIds?.length))) {
    throw new DocumentError(
      422,
      'OBJECT_SCOPE_REQUIRES_QUICK_MODE',
      '局部对象编辑/修复任务请使用快速模式 (quick)；精细与专业视觉设计模式适用于单页或整稿范围',
    );
  }
  if (designMode === 'quick' && budgetMinutes > 20) {
    throw new DocumentError(
      422,
      'BUDGET_REQUIRES_VISUAL_MODE',
      '30/60/120 分钟长任务预算仅适用于精细 (fine) 或专业 (studio) 视觉设计模式；快速模式预算为 5/12/20 分钟',
    );
  }
}

export function timeoutErrorMessage(budgetMinutes?: number): string {
  const minutes = budgetMinutes && [5, 12, 20, 30, 60, 120].includes(budgetMinutes) ? budgetMinutes : 5;
  return `任务超过 ${minutes} 分钟，已停止执行。`;
}

export function scopeSlideIds(scope: TaskScopeShape): string[] | null {
  if (scope.kind === 'deck') return null;
  return scope.kind === 'pages' ? scope.slideIds : [scope.slideId];
}

export function scopesConflict(a: TaskScopeShape, b: TaskScopeShape): boolean {
  const slidesA = scopeSlideIds(a);
  const slidesB = scopeSlideIds(b);
  if (!slidesA || !slidesB) return true;
  const setA = new Set(slidesA);
  return slidesB.some(id => setA.has(id));
}

export function workerCoversScope(workerSlideIds: readonly string[] | null | undefined, scope: TaskScopeShape): boolean {
  if (!workerSlideIds) return true;
  const targetSlides = scopeSlideIds(scope);
  if (!targetSlides) return false;
  const allowed = new Set(workerSlideIds);
  return targetSlides.every(id => allowed.has(id));
}

export function externalScopesConflict(a: TaskScopeShape, b: TaskScopeShape): boolean {
  const slidesA = scopeSlideIds(a);
  const slidesB = scopeSlideIds(b);
  if (!slidesA || !slidesB) return true;
  const setA = new Set(slidesA);
  const sharedSlides = slidesB.filter(id => setA.has(id));
  if (sharedSlides.length === 0) return false;

  const isInPlaceObjectsA =
    (a.kind === 'objects' && !a.restructure) || (a.kind === 'pages' && Boolean(a.objectIds?.length));
  const isInPlaceObjectsB =
    (b.kind === 'objects' && !b.restructure) || (b.kind === 'pages' && Boolean(b.objectIds?.length));
  if (isInPlaceObjectsA && isInPlaceObjectsB) {
    const objsA = new Set(a.kind === 'objects' ? a.objectIds : (a.objectIds ?? []));
    const objsB = b.kind === 'objects' ? b.objectIds : (b.objectIds ?? []);
    return objsB.some(id => objsA.has(id));
  }
  return true;
}

export function buildCoordination(
  input: z.infer<typeof taskCoordinationInputSchema>,
  scope: TaskScopeShape,
): TaskCoordination {
  const role = input.role ?? 'general';
  const roleText = taskRoleLabels[role];
  const dependsOnTaskIds = input.dependsOnTaskIds?.length ? [...new Set(input.dependsOnTaskIds)] : undefined;
  return {
    groupId: input.groupId,
    ...(input.groupTitle ? { groupTitle: input.groupTitle } : {}),
    // Whole-deck tasks participate in group coordination/dependencies, but never overlap concurrently.
    parallel: Boolean(input.parallel && scope.kind !== 'deck'),
    role,
    agentLabel: `Codex · ${roleText}`,
    reviewPolicy: input.reviewPolicy ?? 'unified',
    ...(input.sharedStyle ? { sharedStyle: input.sharedStyle } : {}),
    ...(dependsOnTaskIds ? { dependsOnTaskIds } : {}),
    ...(input.stepOrder !== undefined ? { stepOrder: input.stepOrder } : {}),
  };
}

export function assertAcyclicDependencies(
  taskId: string,
  directDeps: string[],
  existingEdges: ReadonlyMap<string, string[]>,
) {
  const graph = new Map(existingEdges);
  graph.set(taskId, directDeps);
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function dfs(node: string) {
    if (visiting.has(node)) {
      throw new DocumentError(422, 'TASK_DEPENDENCY_CYCLE', '任务依赖存在循环，请按先后阶段设置依赖');
    }
    if (visited.has(node)) return;
    visiting.add(node);
    for (const next of graph.get(node) ?? []) dfs(next);
    visiting.delete(node);
    visited.add(node);
  }
  dfs(taskId);
}

export type UpstreamTaskSnapshot = {
  id: string;
  agentId: string;
  status: string;
  proposals: { status: string; operationCount: number }[];
};

/**
 * Enforce approved-result dependency semantics:
 * - Upstream task must be finished (not queued/running).
 * - Upstream proposals must have no undecided draft (building/pending/stopped).
 * - At least one upstream proposal must be human-approved ('applied').
 *   Unapproved results NEVER trigger downstream work or auto-write formal content.
 */
export function evaluateTaskDependencies(
  dependsOnTaskIds: string[] | undefined,
  upstreamMap: ReadonlyMap<string, UpstreamTaskSnapshot>,
): { status: DependencyStatus; failedReason?: string } {
  if (!dependsOnTaskIds?.length) return { status: 'ready' };
  let waitingTasks = false;
  let waitingApproval = false;
  for (const depId of dependsOnTaskIds) {
    const upstream = upstreamMap.get(depId);
    if (!upstream) {
      return { status: 'blocked', failedReason: '前置依赖任务不存在或已移除，后续依赖任务已停止。' };
    }
    if (upstream.status === 'queued' || upstream.status === 'running') {
      waitingTasks = true;
      continue;
    }
    const openProposals = upstream.proposals.filter(p =>
      p.status === 'building' || p.status === 'pending' || p.status === 'stopped',
    );
    const appliedProposals = upstream.proposals.filter(p => p.status === 'applied');
    if (openProposals.length > 0) {
      waitingApproval = true;
      continue;
    }
    if (appliedProposals.length === 0) {
      return {
        status: 'blocked',
        failedReason: '前置依赖任务未产生获批合入的正式结果，后续依赖任务已停止。',
      };
    }
  }
  if (waitingTasks) return { status: 'waiting_tasks' };
  if (waitingApproval) return { status: 'waiting_approval' };
  return { status: 'ready' };
}

const roleDirectives: Record<TaskRole, string> = {
  content: '【角色分工：内容撰写】聚焦授权页面的标题提炼、核心观点层级、正文措辞与演讲者备注，保持结构清晰，不越权改动其他页面。',
  design: '【角色分工：视觉设计】聚焦授权页面的版式布局、对齐留白、字体字号层级、配色对比与图形视觉呈现，保留既有核心事实与数值。',
  data: '【角色分工：数据图表】聚焦授权页面的原生图表结构、系列数据、坐标轴格式、表格单元格与关键指标呈现，确保数据准确清晰。',
  general: '【角色分工：综合编辑】在授权页面范围内协同完成内容、结构与版面质量调整。',
};

export function governancePrompt(task: {
  budgetMinutes?: TaskBudgetMinutes;
  coordination?: TaskCoordination;
  continuation?: TaskContinuation;
}): string {
  const lines: string[] = [];
  if (task.budgetMinutes && task.budgetMinutes >= 12) {
    lines.push(
      `【执行预算：${task.budgetMinutes} 分钟】多页或复杂文稿请分阶段增量推进：先完成大纲与页面骨架并立即 draft_update，再按页或语义组稳步填充内容、图表与样式，最后集中做预览检查与 draft_finish，避免单步堆积导致超时。`,
    );
  }
  if (task.coordination) {
    lines.push(roleDirectives[task.coordination.role]);
    if (task.coordination.sharedStyle) {
      lines.push(`【共享风格规范】全组统一遵循以下风格要求：${task.coordination.sharedStyle}`);
    }
    if (task.coordination.dependsOnTaskIds?.length) {
      lines.push(
        `【前置依赖说明】前置任务（${task.coordination.dependsOnTaskIds.join('、')}）已由用户审批合入当前正式稿；请直接基于当前正式稿最新内容开展本阶段工作，禁止假设或读取未获批草稿。`,
      );
    }
    lines.push(
      task.coordination.reviewPolicy === 'unified'
        ? '【审阅策略：统一审阅】你的修改只提交到自己的待审草稿并 draft_finish，等待用户在网页统一审阅批准，绝不会自动写入正式稿。'
        : '【审阅策略：逐项审阅】你的修改只提交到自己的待审草稿并 draft_finish，由用户逐项审阅决定是否合入正式稿。',
    );
  }
  if (task.continuation) {
    const c = task.continuation;
    lines.push(
      '【续写上下文：基于已显式采纳的正式稿继续】',
      `来源任务=${c.sourceTaskId}；已采纳草稿=${c.sourceProposalId}@v${c.adoptedProposalVersion}；正式稿基线版本=v${c.adoptedRevision}（操作=${c.adoptedOperationId}）。`,
      `已完成页面ID=${JSON.stringify(c.completedSlideIds)}；已完成组数=${c.completedGroups}；已完成操作数=${c.completedOpCount}。`,
      `已合入正式稿的完成项清单（禁止重复执行或重写）：${JSON.stringify(c.completedItems)}`,
      '请先用 presentation_inspect 读取当前正式稿，核对上述已在正式稿生效的部分，仅针对原任务尚未完成的剩余页面/对象开启新草稿续写，已有完成项不重复。',
    );
  }
  return lines.length ? '\n' + lines.join('\n') : '';
}

export type TaskCanvasHint = {
  authorizedSlides: { id: string; blank: boolean; archetype?: string }[];
  singleBlankCoverSlideId?: string;
  contextId?: string;
  restructureBounds?: { x: number; y: number; width: number; height: number };
  deckStyleNorm?: {
    background: string;
    heading: string;
    text: string;
    accent: string;
    headingFont: string;
    bodyFont: string;
  };
};

const readOnlyAdviceOnlyPattern =
  /(?:^|[，。；\s])(?:请\s*)?(?:只|仅)\s*(?:分析|诊断|检查|评估|评审|点评|总结|解释|看看|查看|给出建议|提点建议|提供建议|回答)|(?:不要|无需|不用|别|禁止)\s*(?:修改|改稿|新建|创建|生成|建提案|创建提案|动文稿)/i;
const questionAdviceCuePattern = /(?:怎么看|如何评价|有什么问题|分析一下|给点建议|有哪些不足|优缺点)/i;
const creationActionCuePattern =
  /(?:设计|制作|生成|创建|绘制|排版|打造|构建|起草|做|写|出|重做|封面|扉页|开场|标题页|首页|\b(?:design|create|build|make|cover|title\s*(?:slide|page)|opening\s*(?:slide|page))\b)/i;
const coverOrSinglePageCuePattern =
  /封面|扉页|开场页?|标题页|首屏|(?:^|[^\d])1\s*(?:页|张)|单页|一页|\b(?:cover|title\s*(?:slide|page)|opening\s*(?:slide|page)|single\s*(?:slide|page))\b/i;

export function isAnalysisOnlyTaskPrompt(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  if (readOnlyAdviceOnlyPattern.test(text)) return true;
  return questionAdviceCuePattern.test(text) && !creationActionCuePattern.test(text);
}

export function shouldRecommendDesignStart(
  task: {
    prompt?: string;
    designMode?: DesignMode;
    blockMode?: boolean;
    continuation?: unknown;
    quality?: unknown;
  },
  canvas?: TaskCanvasHint,
): boolean {
  const mode = task.designMode ?? 'quick';
  if ((mode !== 'fine' && mode !== 'studio') || task.blockMode === false) return false;
  if (task.continuation || task.quality || !canvas?.singleBlankCoverSlideId) return false;
  const text = (task.prompt ?? '').trim();
  if (!text || isAnalysisOnlyTaskPrompt(text)) return false;
  if (
    requestedSlideCount(text) >= 2 ||
    multiPageScopeCuePattern.test(text) ||
    openEndedDeckCreationPattern.test(text)
  ) {
    return false;
  }
  if (!coverOrSinglePageCuePattern.test(text) && wholeDeckCreationPattern.test(text)) {
    return false;
  }
  return creationActionCuePattern.test(text);
}

export function visualDesignPrompt(
  task: {
    deckId?: string;
    prompt?: string;
    designMode?: DesignMode;
    blockMode?: boolean;
    continuation?: unknown;
    quality?: unknown;
    referenceDeckId?: string;
    referenceProfile?: ReferenceLayoutProfile;
    citedExperienceIds?: string[];
  },
  canvas?: TaskCanvasHint,
): string {
  const mode = task.designMode ?? 'quick';
  if (mode === 'quick') return '';
  const useBlocks = task.blockMode !== false;
  const fastCoverSlideId = shouldRecommendDesignStart(task, canvas) ? canvas?.singleBlankCoverSlideId : undefined;
  const ctxHint = canvas?.contextId ? `,"contextId":"${canvas.contextId}"` : '';
  const deckEx = task.deckId ?? 'd1';
  const slideEx = fastCoverSlideId ?? canvas?.authorizedSlides[0]?.id ?? 's1';

  const lines: string[] = [
    `【视觉设计模式：${designModeLabels[mode]} (${mode}) · 严格服务端逐页门禁${useBlocks ? ' · 边画边提交语义内容块' : ''}】`,
    useBlocks
      ? '启用逐页视觉工作流与实时语义分块（禁用 proposal_create、整页 slide_create/slide_variant_create/slide_redesign 或直接 draft_update 绕过分块；若用户仅要求分析建议则只读回复不建稿）：'
      : '本任务启用持久化逐页视觉设计工作流（严禁使用 proposal_create 或多页批量 slide_create 跳过逐页审阅，服务端事务会直接拦截）：',
    useBlocks
      ? fastCoverSlideId
        ? `1. 空白单页封面首轮一步启动：已知当前为单页空白封面 (slideId="${fastCoverSlideId}") 且下方已注入技能上下文，首轮第 1 个工具调用直接执行 design_start({"deckId":"${deckEx}","slideId":"${fastCoverSlideId}","idempotencyKey":"ds_1"${ctxHint},"title":"<提取自用户真实主题，支持\\n换行>","direction":"left-hero"})（可选传真实 subtitle/eyebrow/palette；不要先调 presentation_inspect、semantic_inspect、task_context、draft_begin 或 design_plan；严禁编造数字、姓名或虚构标志）！design_start 一次完成建稿、首块标题上屏、单页计划${mode === 'studio' ? '及 var_a/var_b 两套差异化构图候选与可用 zones' : '与可用 availableZones'}。`
        : `1. 极速首屏启动：下方已注入 contextId 时无需重调 task_context；若授权页非空白须先读取（可按需调用 semantic_inspect / semantic_search / semantic_block_get 了解既有语义块意图、元素角色与用户已确认标注，或 presentation_inspect）并保留未指定修改的已有内容。调用 draft_begin(designMode="${mode}") 后用简短 design_plan 快速立定整体意图（studio 至少 1 页 keySlide=true），随即调用 block_update 同传本页 2~4 个逻辑块 plan 与首个真实标题块 items 让首屏标题尽早出现。`
      : `1. 整稿构思：调用 draft_begin（传 designMode="${mode}"），紧接着调用 design_plan 保存整稿目标 (goal)、受众 (audience)、故事线 (storyline)、配色 (palette)、字体层级 (typography)，以及按 slide 顺序排列的逐页计划（含 intent/composition/evidence/assets/notesRequirement，可选显式指定每页 rhythm:"focus"|"information"|"whitespace"、compositionType、primaryMessage 主信息与 visualRole 视觉分工；未提供时服务端自动编排整稿节奏，单页无需额外回合；含至少 2 个构图候选 candidates + selectedCandidateId，专业模式至少将 1 页标为 keySlide=true）。`,
    useBlocks
      ? `2. 焦点审美、整稿规范节奏、graphic 矢量主视觉、illustration 原生设计资源与逐块推进：多页文稿须兼顾“焦点 / 信息 / 留白”交替节奏与构图差异化（如中文科研报告按“研究问题焦点页 → 机理/算法拓扑页 → 实验对照组定量图表/消融表 chart_create / table_create → 留白结论页”推进；数据汇报按“核心指标结论锚点 → 趋势/结构原生图表或对比表 → 留白决策行动”推进），严禁相邻正文页同构骨架或连续多页堆砌带框方卡，字体与色彩须统一收敛于 designSpec 规范（同类数据图表正常连续展示实验/指标时保持规范配色字号一致）。每页围绕单一焦点建立主次层级与留白，拒绝等面积色块、均分方卡或遮挡堆叠卡片；借鉴编辑级构图（如 visualStyle:"editorial" 的 editorial-cover / hero-spotlight / thesis-bars / asymmetric-figure / curve-architecture 与 65:35 主舞台），每次调用一次 block_update（推荐传 compact:true 减少回显，禁止无意义纯状态轮询或多区域整页塞单块）。主视觉块可用单条 graphic 指令生成纯可编辑几何视觉（无自动标题或来源，避免多次补错自动标签），示例：{"deckId":"${deckEx}","draftId":"<draftId>","slideId":"${slideEx}"${mode === 'studio' ? ',"variantId":"var_a"' : ''},"blockId":"visual","idempotencyKey":"vis_1","compact":true,"graphic":{"kind":"orbit","x":744,"y":96,"width":448,"height":460,"color":"#2F5BEA","accent":"#17213B","density":3,"seed":7}}（kind 支持 "flow"|"orbit"|"contour"|"network"）；科研体系结构与图标块也可用单条 illustration:{id,x,y,width,height,color?,accent?,labels?} 插入可解组原生对象与锚定连接线（与 graphic/items/elements/ops/copyFrom 互斥，区域在 1280×720 内；科研图示 ID>=360×175：${nativeResearchDiagramIds.join('/')}，支持 labels 定制真实中文标注且禁编造数值；原生图标 ID>=32×32：${nativeIconIds.join('/')}），亦可配合简洁 items 或 diagram_create/chart_create/table_create/vector_create。每次提交后按返回的本地 slideMetrics.findings 与 specHints 优先就地修复真实溢出/重叠/低对比及配色字号或节奏偏差，响应 pendingFeedback 并严守 locked 块。`
      : '2. 版式焦点、整稿规范节奏与去方卡片审美建议：多页文稿须规划“焦点 / 信息 / 留白”呼吸节奏（中文科研报告交替安排研究命题焦点、机理拓扑图、实验对照组图表与结论留白；数据汇报交替安排核心结论聚光、趋势/结构图表表格与行动建议），避免相邻正文页骨架同构与连续方卡页面，严格统一整稿配色与字体层级。每页（尤其是首页与关键论点页）必须围绕单一明确表达焦点构建主次层级与呼吸留白，严禁用“两个同面积色块+文字”或千篇一律的均分方卡片、互相遮挡堆叠卡片充当版面；当 slide_create 工具支持可选的 visualStyle:"editorial" 及 composition 版式（如 editorial-cover / editorial-section / hero-spotlight / thesis-bars / asymmetric-figure / curve-architecture）时，优先按页面叙事角色选用，或结合 65:35 非对称主舞台、几何图形、原生连接图 (diagram_create) 与图表塑造差异化版面节奏。',
    useBlocks
      ? '3. 逐页看图与审美复核：本页计划块均完成后（无候选主稿可在最后一块 block_update 传 nextImage:"review" 一次联取本页 slide_render 真实 PNG，候选采用后由 slide_variant_select 传 renderForReview:true 一次联取，或单独调 slide_render）读取右上角校验图形与 4 位字符，在 slide_design_review（末页可传 contactSheet:true 在通过后一次联取 slides_contact_sheet 总览图）提交八维评分（表达20/层级15/构图15/图形15/字体10/色彩10/创意10/协调5）、像素证据与具体审美批评意见；已取得最新真实图像且未再改稿时直接沿用，切勿重复调用取图工具，联取失败时勿重放写入而改用原取图工具单独获取；需返工则设 decision="rework" 并用 block_update({ action:"redesign", blockId, ... }) 局部重绘未锁定块（修改后须重渲）。无法读图须诚实传 visionAvailable=false（不自动合入）。上一页未审完禁止写下一页。'
      : '3. 逐页绘制、真实看图与严苛审美复核：严格按 design_plan 页面顺序一次只绘制 1 页（slide_create 的 pages 长度只能为 1，或 draft_update / slide_redesign 操作当前单页）。每写完一页必须立即调用 slide_render 获取该页真实 PNG，观察右上角校验角标的几何图形 (circle/triangle/square/diamond) 与 4 位字符，并在 slide_design_review 中连同八维评分（表达20/层级15/构图15/图形15/字体10/色彩10/创意10/协调5）、具体视觉证据及有针对性的审美批评意见（指出主焦点强弱、留白均衡度、字体对比度、图形/卡片呆板与否及改进方向，禁止空泛套话）一并提交。若页面呈现等面积色块平铺、方卡片堆叠倾向高或缺乏创意，必须客观给低创意/图形分（如 creativity<=5）并设 decision="rework" 按返工建议用 slide_redesign 重构，严禁发现缺乏创意却给高分放行！若当前环境无法读取图像像素，必须诚实传 visionAvailable=false 标记视觉不可用，绝不猜测或伪造校验码；视觉证据未通过时不会自动批准。单页最多 2 次返工后自动转人工复核；上一页未完成审查前服务端禁止写入下一页。',
    '4. 整稿缩略图总览：全部单页完成审查后，必须调用 slides_contact_sheet 按完整授权计划顺序获取真实多页缩略图网格 PNG，回读校验角标并调用 presentation_visual_review 提出跨页视觉节奏审美评价、审查重复构图与内容数据一致性，通过后才允许 draft_finish。所有修改仅进入待审草稿，绝不直接提交正式稿。',
  ];

  if (mode === 'studio') {
    lines.push(
      '【专业工作室五阶段协同指令（单执行器内依次执行）】',
      useBlocks
        ? '· 阶段 A 艺术指导与差异化双候选：两套候选构图必须有真实空间骨架与语义视觉形态差异，严禁仅更换配色或保持相同主视觉坐标与标题层级的“同骨架伪双方案”（例如封面用 var_a 左文右景配纵向 orbit/network 主视觉 vs var_b 顶栏宽幅配横向 flow/contour 舞台并拉开 >=15% 留白差；中文科研报告关键页可用机理拓扑图对比实验定量图表，数据汇报关键页可用核心结论聚光趋势图对比多维结构拆解表；空白单页封面由 design_start 直接派生两套候选与各自 zones，多页关键页先提交标题共享块再用 slide_block_plan({ variants }) 派生）。随后用 block_update({ variantId, compact:true }) 逐块完成各分支；若用户人工提前早选某候选或返回冲突 details，无需额外调用 block_get，直接按 details 中的最新 expectedBlockVersion 在不传 variantId 的主草稿上继续完成剩余未锁定块（末块传 nextImage:"review"）并进入看图审查；未早选则在最后一支候选的末块传 nextImage:"compare" 一次联取 slide_variant_compare 双候选真实对比图与 skeletonComparison 骨架差异分析，观察比较后调用 slide_variant_select 传 renderForReview:true 一次采用并联取 slide_render 单页审查图，再提交 slide_design_review（末页传 contactSheet:true 一次联取 slides_contact_sheet 总览图）；沿用最新图像直至改稿才重渲，勿重复调用取图，联取提示失败则用原取图工具重新获取，全程保留完整双候选比较与真实单页及总览审核。'
        : '· 阶段 A 艺术指导 (Art Direction)：在 design_plan 中至少指定 1 个关键页 (keySlide=true，如封面、核心架构或核心论点页)；对每个关键页调用 slide_variant_create 生成至少 2 个版式骨架、主视觉位置与标题层级实质可区分的真实可渲染候选方案（禁止仅换色或同坐标微调，科研/数据汇报页鼓励机理拓扑 vs 定量图表/对比表等语义视觉差异），必须先调用 slide_variant_compare 并排看图及核对 skeletonComparison 比较视觉焦点、版式张力与留白并形成审美判断后，再调用 slide_variant_select 择优落稿。',
      '· 阶段 B 内容精炼 (Content)：每页聚焦单一核心结论，标题凝练有力，严禁编造数字、姓名或虚构标志，演讲备注与真实来源口径完整对应。',
      '· 阶段 C 图形与插画 (Illustration)：优先采用编辑级构图焦点、非对称主视觉、block_update 的 graphic 可编辑矢量、原生 diagram 连接关系与 vector_create，彻底避免千篇一律的方卡片网格。',
      '· 阶段 D 数据与图表 (Chart & Table)：定量信息采用原生 chart/table，必要时用 block_preview 或 slide_render_region 局部放大核对坐标轴标签与单元格对齐。',
      useBlocks
        ? '· 阶段 E 严苛视觉审查 (Critique & Overview)：结合本地 slideMetrics 与真实渲染看图给出具体审美批评意见与像素级缺陷证据，发现拥挤、方卡片堆砌、低对比或跨页构图雷同主动用 block_update({ action:"redesign" }) 重构问题内容块（保护用户锁定块）。'
        : '· 阶段 E 严苛视觉审查 (Critique & Overview)：每次看图后必须给出具体审美批评意见与像素级缺陷证据，发现拥挤、方卡片堆砌、低对比或跨页构图雷同主动用 slide_redesign 重设计。',
    );
  }

  if (canvas?.deckStyleNorm) {
    const n = canvas.deckStyleNorm;
    lines.push(
      `【当前文稿既有主题规范基线（仅授权范围样式）】底色=${n.background}，标题色=${n.heading}，正文色=${n.text}，强调色=${n.accent}；标题字体=${n.headingFont}，正文字体=${n.bodyFont}（用户未要求换肤时 design_plan 请沿用或平滑演进）。`,
    );
  }
  if (task.referenceProfile) {
    lines.push(
      `【已授权参考稿可解释布局特征（ref=${task.referenceProfile.referenceDeckId}，仅版式几何特征，不含原文内容）】`,
      ...task.referenceProfile.explanations.map(e => `- ${e}`),
    );
  }
  if (task.citedExperienceIds?.length) {
    lines.push(`【用户按需指定优先引用的个人风格偏好 ID】${JSON.stringify(task.citedExperienceIds)}`);
  }
  return '\n' + lines.join('\n');
}

export function computePageProgress(
  deck: Deck | undefined,
  scope: TaskScopeShape,
  taskStatus: string,
  dependencyStatus: DependencyStatus | undefined,
  proposals: TaskProposalBrief[],
  role?: TaskRole,
  alreadyApprovedSlideIds?: readonly string[],
): TaskPageProgress[] {
  const slideIds = scopeSlideIds(scope);
  const targetSlides = slideIds
    ? slideIds.map(id => ({ id, name: deck?.slides.find(s => s.id === id)?.name ?? id }))
    : (deck?.slides.map(s => ({ id: s.id, name: s.name })) ?? []);
  if (!targetSlides.length) return [];
  const deckWide = proposals.filter(p => p.touchedSlideIds.length === 0 && p.operationCount > 0);
  const alreadyApproved = new Set(alreadyApprovedSlideIds ?? []);
  return targetSlides.map(({ id, name }) => {
    const direct = proposals.filter(
      p => p.touchedSlideIds.includes(id) || (slideIds?.length === 1 && slideIds[0] === id && p.operationCount > 0),
    );
    const touching = direct.length > 0 ? direct : scope.kind === 'deck' ? deckWide : [];
    const ops = touching.reduce((sum, p) => sum + p.operationCount, 0);
    const groups = touching.reduce((sum, p) => sum + p.groups, 0);
    let status: TaskPageProgress['status'];
    if (touching.some(p => p.status === 'applied')) status = 'approved';
    else if (touching.some(p => p.status === 'pending')) status = 'ready_for_review';
    else if (taskStatus === 'running') status = 'running';
    else if (taskStatus === 'queued') status = dependencyStatus === 'waiting_approval' ? 'waiting_approval' : 'queued';
    else if (touching.some(p => p.status === 'stopped')) status = 'stopped';
    else if (touching.some(p => p.status === 'conflict')) status = 'failed';
    else if (taskStatus === 'completed') status = alreadyApproved.has(id) ? 'approved' : 'no_changes';
    else status = 'failed';
    return { slideId: id, slideName: name, status, operationCount: ops, groups, ...(role ? { role } : {}) };
  });
}
