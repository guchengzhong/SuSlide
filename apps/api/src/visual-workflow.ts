import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  applyBatch,
  buildDeckDesignSpec,
  compareSlideObjects,
  compareVariantSkeletons,
  deckContentSignature,
  dependenciesFor,
  designModeSchema,
  designPlanContentSchema,
  detectStackedCards,
  DocumentError,
  elementInputSchema,
  evaluateDeckDesignSpec,
  evaluateDeckVisualHardCheck,
  evaluateSlideDesignSpec,
  evaluateSlideHardCheck,
  extractReferenceLayoutProfile,
  groupInputSchema,
  idSchema,
  layoutWarnings,
  maxElementsPerSlide,
  maxSlideReworks,
  newDeck,
  notesSchema,
  parseDeck,
  renderVerificationBadgeSvg,
  replaceSlideContentOps,
  slideContentSignature,
  slideLayoutSchema,
  slidePassScoreThreshold,
  slideReviewScoresSchema,
  slideVisualContentFingerprint,
  sumSlideReviewScores,
  verificationShapeSchema,
  visualWorkflowStageSchema,
  type Deck,
  type DeckDesignSpec,
  type DeckSpecEvaluation,
  type DeckVisualHardCheckResult,
  type Dependency,
  type DesignMode,
  type DesignPlanContent,
  type Operation,
  type PlannedSlideSpec,
  type ReferenceLayoutProfile,
  type Slide,
  type SlideDesignSpec,
  type SlideHardCheckResult,
  type SlideReviewScores,
  type SlideSpecCheckResult,
  type VariantSkeletonComparison,
  type VerificationShape,
  type VisualWorkflowStage,
} from '@suslide/document';
import {
  compactPageSchema,
  compositionDomainSchema,
  planSlideCreate,
  reviewPresentation,
} from '../../../packages/document/src/composition.ts';
import {
  assertAgentOps,
  assertAgentReadSet,
  assertDeck,
  assertSlide,
  deckAccess,
  proposalAgentAccess,
  scopedDeck,
  type Access,
  type DB,
} from './auth.ts';
import * as drafts from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { guardQualityTask } from './quality.ts';
import { appendEvent, checkAssets, getDeck, getProposal, getVersion, pool, transaction, type Actor, type Proposal } from './store.ts';
import { renderParallelComparisonPng, renderParallelContactSheetPng } from './preview.ts';
import {
  generateVisualChallenge,
  renderSlideRegionPng,
  renderVerifiedSlidePng,
} from './visual-render.ts';
import {
  assertOpsRespectLockedBlocks,
  assertSlideBlocksReadyForReview,
  assertSlideHasNoLockedBlocksForReplacement,
  assertVariantBlocksComplete,
  assertVariantFormalBaselineFresh,
  assertVariantHasVisibleContent,
  captureFormalSlideBaselineDeps,
  createEmptyBlockState,
  guardComponentToolInBlockMode,
  readBlockStorage,
  saveBlockStorage,
  syncBlocksOnVariantMaterialized,
} from './design-blocks-core.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter(k => rec[k] !== undefined)
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableJson(rec[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex');
const uid = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

export type VisionStatus = 'verified' | 'unavailable' | 'unverified';

export type SlideDesignReviewRecord = {
  reviewId: string;
  renderId: string;
  slideId: string;
  slideSignature: string;
  attempt: number;
  reworkCountAfter: number;
  visionStatus: VisionStatus;
  visualAccepted: boolean;
  selfScores: SlideReviewScores;
  selfScoreTotal: number;
  hardCheck: SlideHardCheckResult;
  specCheck?: SlideSpecCheckResult;
  calibratedScore: number;
  evidence: string[];
  critique: string;
  decision: 'pass' | 'rework';
  reworkPlan?: string;
  reworkSuggestions?: string[];
  outcome: 'passed' | 'rework_required' | 'needs_human_review';
  createdAt: string;
};

export type SlideVariantRecord = {
  variantId: string;
  slideId: string;
  label: string;
  rationale: string;
  sourceKind: 'compact' | 'freeform';
  contentFingerprint?: string;
  slideSnapshot: Slide;
  hardCheck: SlideHardCheckResult;
  formalBaseReadSet?: Dependency[];
  createdAt: string;
};

export type VisualFeedbackEntry = {
  id: string;
  slideId?: string;
  comment: string;
  requestRework: boolean;
  actor: Actor;
  createdAt: string;
};

export type VisualSlideStatus =
  | 'planned'
  | 'drafted'
  | 'rendered'
  | 'rework_required'
  | 'rework_in_progress'
  | 'passed'
  | 'needs_human_review';

export type VisualSlideState = {
  planIndex: number;
  boundSlideId?: string;
  planned: PlannedSlideSpec;
  status: VisualSlideStatus;
  reworkCount: number;
  latestRenderId?: string;
  latestRenderSignature?: string;
  reviewedSignature?: string;
  visionStatus?: VisionStatus;
  visualAccepted: boolean;
  humanApproved?: boolean;
  humanApprovedSignature?: string;
  selectedVariantId?: string;
  earlyAdoptedVariantId?: string;
  comparedVariantIds?: string[];
  reviews: SlideDesignReviewRecord[];
  redesignHistory: { reason: string; at: string }[];
  updatedAt: string;
};

export type PresentationVisualReviewRecord = {
  reviewId: string;
  contactSheetId: string;
  draftSignature: string;
  visionStatus: VisionStatus;
  visualAccepted: boolean;
  overallScore: number;
  calibratedOverallScore: number;
  rhythmCritique: string;
  duplicateCompositionCheck: {
    hasUnintendedDuplicates: boolean;
    notes: string;
    repeatedSlideIds: string[];
  };
  consistencyCheck: {
    paletteConsistent: boolean;
    typographyConsistent: boolean;
    storylineCoherent: boolean;
    notes: string;
  };
  hardCheck: DeckVisualHardCheckResult;
  specEvaluation?: DeckSpecEvaluation;
  contentAudit: {
    slideCount: number;
    issueCount: number;
    errorCount?: number;
    introducedCount?: number;
    existingCount?: number;
    mathMismatchCount: number;
  };
  decision: 'pass' | 'rework';
  completed: boolean;
  createdAt: string;
};

export type CitedPreferenceBrief = {
  id: string;
  summary: string;
  scenario?: string;
};

export type VisualStageEvent = {
  stage: VisualWorkflowStage;
  label: string;
  slideIndex?: number;
  slideId?: string;
  at: string;
};

export type VisualWorkflowRecord = {
  draftId: string;
  deckId: string;
  taskId?: string;
  ownerId: string;
  actorId: string;
  designMode: 'fine' | 'studio';
  blockMode?: boolean;
  version: number;
  stage: VisualWorkflowStage;
  activeSlideIndex: number;
  control: {
    state: 'active' | 'paused' | 'human_takeover';
    updatedBy?: Actor;
    updatedAt: string;
    reason?: string;
  };
  plan: DesignPlanContent | null;
  designSpec?: DeckDesignSpec | null;
  referenceProfile?: ReferenceLayoutProfile;
  citedPreferences: CitedPreferenceBrief[];
  slides: VisualSlideState[];
  variantsBySlide: Record<string, SlideVariantRecord[]>;
  latestContactSheet?: {
    contactSheetId: string;
    draftSignature: string;
    slideIds: string[];
    width: number;
    height: number;
    createdAt: string;
  };
  overviewReview: PresentationVisualReviewRecord | null;
  feedback: VisualFeedbackEntry[];
  stageHistory: VisualStageEvent[];
  visionUnavailableDetected: boolean;
  humanReviewRequired: boolean;
  createdAt: string;
  updatedAt: string;
};

type ChallengeSecret = {
  id: string;
  slideId?: string;
  signature: string;
  draftVersion: number;
  code: string;
  shape: VerificationShape;
  failedAttempts: number;
  failedAttemptsByKey?: Record<string, string>;
  consumed: boolean;
  superseded?: boolean;
  expired?: boolean;
  createdAt: string;
};

type WorkflowSecrets = {
  slideRenders: Record<string, ChallengeSecret>;
  contactSheets: Record<string, ChallengeSecret>;
};

export type WorkflowRow = {
  draft_id: string;
  deck_id: string;
  task_id: string | null;
  user_id: string;
  actor_id: string;
  design_mode: 'fine' | 'studio';
  version: number;
  record: VisualWorkflowRecord;
  secrets: WorkflowSecrets;
};

export function deckContentSignatureForWorkflow(deck: Deck, wf: VisualWorkflowRecord): string {
  return deckContentSignature(
    deck,
    wf.slides.map(s => s.boundSlideId).filter((x): x is string => Boolean(x)),
  );
}

export async function initializeVisualWorkflows() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS visual_workflows(
      draft_id text PRIMARY KEY REFERENCES proposals(id) ON DELETE CASCADE,
      deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      task_id text,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_id text NOT NULL,
      design_mode text NOT NULL CHECK(design_mode IN ('fine','studio')),
      version integer NOT NULL DEFAULT 1,
      record jsonb NOT NULL,
      secrets jsonb NOT NULL DEFAULT '{"slideRenders":{},"contactSheets":{}}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS visual_workflows_deck ON visual_workflows(deck_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS visual_workflows_task ON visual_workflows(task_id) WHERE task_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS visual_workflow_requests(
      draft_id text NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
      actor_id text NOT NULL,
      idempotency_key text NOT NULL,
      request_hash text NOT NULL,
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(draft_id, actor_id, idempotency_key)
    );
    ALTER TABLE proposal_streams ADD COLUMN IF NOT EXISTS block_storage jsonb NOT NULL DEFAULT '{"histories":{},"variantDeletedIds":{}}'::jsonb;
  `);
}

function emptySecrets(): WorkflowSecrets {
  return { slideRenders: {}, contactSheets: {} };
}

export function pushStageEvent(
  workflow: VisualWorkflowRecord,
  stage: VisualWorkflowStage,
  label: string,
  slideIndex?: number,
  slideId?: string,
) {
  const now = new Date().toISOString();
  workflow.stage = stage;
  workflow.updatedAt = now;
  const last = workflow.stageHistory[workflow.stageHistory.length - 1];
  if (last && last.stage === stage && last.label === label && last.slideId === slideId) return;
  workflow.stageHistory.push({
    stage,
    label,
    ...(slideIndex !== undefined ? { slideIndex } : {}),
    ...(slideId ? { slideId } : {}),
    at: now,
  });
  if (workflow.stageHistory.length > 120) {
    workflow.stageHistory = workflow.stageHistory.slice(-120);
  }
}

export function assertAgentWorkflowActive(proposal: Proposal, wf: VisualWorkflowRecord, access: Access) {
  if (proposal.status !== 'building') {
    throw new DocumentError(
      409,
      'DRAFT_CLOSED',
      '草稿已停止或结束，Agent 禁止继续写入、切换候选、评价或结束草稿',
      { draftId: proposal.id, status: proposal.status },
    );
  }
  if (wf.control.state === 'paused') {
    throw new DocumentError(
      409,
      'WORKFLOW_PAUSED',
      '当前视觉设计工作流已被用户暂停，请等待用户继续或读取最新反馈后再操作',
    );
  }
  if (wf.control.state === 'human_takeover' && access.agent) {
    throw new DocumentError(
      409,
      'WORKFLOW_HUMAN_TAKEOVER',
      '用户已人工接管当前视觉草稿，Agent 禁止继续写入、切换候选、提交评价或结束草稿',
    );
  }
}

function variantFingerprintOf(variant: SlideVariantRecord): string {
  return variant.contentFingerprint ?? slideVisualContentFingerprint(variant.slideSnapshot);
}

function distinctVariantsOf(variants: SlideVariantRecord[]): SlideVariantRecord[] {
  const seen = new Set<string>();
  const distinct: SlideVariantRecord[] = [];
  for (const v of variants) {
    const fp = variantFingerprintOf(v);
    if (!seen.has(fp)) {
      seen.add(fp);
      distinct.push(v);
    }
  }
  return distinct;
}

function assertStudioKeySlideVariantsReady(
  wf: VisualWorkflowRecord,
  slideState: VisualSlideState,
  slideId: string,
  options: { choosingVariantId?: string; requireSelected: boolean },
) {
  if (wf.designMode !== 'studio' || !slideState.planned.keySlide) return;
  if (
    !options.choosingVariantId &&
    slideState.earlyAdoptedVariantId &&
    slideState.selectedVariantId === slideState.earlyAdoptedVariantId
  ) {
    return;
  }
  const allVariants = wf.variantsBySlide[slideId] ?? [];
  const distinctAll = distinctVariantsOf(allVariants);
  if (distinctAll.length < 2) {
    throw new DocumentError(
      409,
      'KEY_SLIDE_VARIANTS_REQUIRED',
      `专业模式下第 ${slideState.planIndex + 1} 页《${slideState.planned.title}》为关键页，必须至少创建 2 个内容构图可区分的候选方案（相同候选不计）`,
      { slideIndex: slideState.planIndex, slideId, distinctVariantCount: distinctAll.length },
    );
  }
  const comparedSet = new Set(slideState.comparedVariantIds ?? []);
  const comparedVariants = allVariants.filter(v => comparedSet.has(v.variantId));
  const distinctCompared = distinctVariantsOf(comparedVariants);
  if (distinctCompared.length < 2) {
    throw new DocumentError(
      409,
      'VARIANT_COMPARE_REQUIRED',
      `专业模式下关键页《${slideState.planned.title}》必须先执行候选方案并排渲染对比 (slide_variant_compare)，比较至少 2 个不同方案后方可选用或认可`,
      { slideIndex: slideState.planIndex, slideId, comparedDistinctCount: distinctCompared.length },
    );
  }
  if (options.choosingVariantId && !comparedSet.has(options.choosingVariantId)) {
    throw new DocumentError(
      409,
      'VARIANT_COMPARE_REQUIRED',
      '所选候选方案尚未参与并排渲染对比，请先对比后再选用',
      { slideId, variantId: options.choosingVariantId },
    );
  }
  if (options.requireSelected && (!slideState.selectedVariantId || !comparedSet.has(slideState.selectedVariantId))) {
    throw new DocumentError(
      409,
      'KEY_SLIDE_VARIANTS_REQUIRED',
      `专业模式下关键页《${slideState.planned.title}》必须从已并排比较的候选方案中选定方案后，方可审查通过或认可`,
      { slideIndex: slideState.planIndex, slideId },
    );
  }
}

function isSlideReviewSatisfied(slideState: VisualSlideState, draftDeck: Deck): boolean {
  if (!slideState.boundSlideId) return false;
  const slide = draftDeck.slides.find(s => s.id === slideState.boundSlideId);
  if (!slide) return false;
  const currentSig = slideContentSignature(slide, draftDeck);
  if (slideState.humanApproved) {
    return slideState.humanApprovedSignature === currentSig;
  }
  if (slideState.status !== 'passed' && slideState.status !== 'needs_human_review') return false;
  return slideState.reviewedSignature === currentSig;
}

export function computeActiveSlideIndex(workflow: VisualWorkflowRecord, draftDeck: Deck): number {
  if (!workflow.slides.length) return 0;
  for (let i = 0; i < workflow.slides.length; i++) {
    if (!isSlideReviewSatisfied(workflow.slides[i], draftDeck)) return i;
  }
  return workflow.slides.length - 1;
}

async function taskVisualConfig(
  db: DB,
  taskId?: string | null,
): Promise<{
  designMode: DesignMode;
  blockMode?: boolean;
  referenceDeckId?: string;
  referenceProfile?: ReferenceLayoutProfile;
  citedExperienceIds?: string[];
} | null> {
  if (!taskId) return null;
  const row = (
    await db.query<{ record: Record<string, unknown> }>('SELECT record FROM agent_tasks WHERE id=$1', [taskId])
  ).rows[0];
  if (!row) return null;
  const modeRaw = row.record.designMode;
  const designMode: DesignMode = modeRaw === 'fine' || modeRaw === 'studio' ? modeRaw : 'quick';
  return {
    designMode,
    blockMode: typeof row.record.blockMode === 'boolean' ? row.record.blockMode : undefined,
    referenceDeckId: typeof row.record.referenceDeckId === 'string' ? row.record.referenceDeckId : undefined,
    referenceProfile: row.record.referenceProfile as ReferenceLayoutProfile | undefined,
    citedExperienceIds: Array.isArray(row.record.citedExperienceIds)
      ? (row.record.citedExperienceIds.filter((x): x is string => typeof x === 'string'))
      : undefined,
  };
}

async function loadCitedPreferences(db: DB, userId: string, deckId: string, ids?: string[]): Promise<CitedPreferenceBrief[]> {
  if (!ids?.length) return [];
  const uniqueIds = [...new Set(ids)].slice(0, 12);
  const { rows } = await db.query<{ id: string; record: { summary?: string; status?: string; scenario?: string } }>(
    `SELECT id, record FROM learning_experiences
     WHERE user_id=$1 AND id=ANY($2::text[]) AND record->>'status'='active'
       AND (record->>'scope'='user' OR deck_id=$3)`,
    [userId, uniqueIds, deckId],
  );
  return rows
    .filter(r => typeof r.record.summary === 'string' && r.record.summary.trim().length > 0)
    .map(r => ({
      id: r.id,
      summary: r.record.summary!,
      ...(r.record.scenario ? { scenario: r.record.scenario } : {}),
    }));
}

export async function readWorkflowRow(db: DB, draftId: string, lock = false): Promise<WorkflowRow | null> {
  const { rows } = await db.query<WorkflowRow>(
    `SELECT draft_id, deck_id, task_id, user_id, actor_id, design_mode, version, record, secrets
     FROM visual_workflows WHERE draft_id=$1${lock ? ' FOR UPDATE' : ''}`,
    [draftId],
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    secrets: rows[0].secrets ?? emptySecrets(),
  };
}

async function createInitialWorkflowRow(
  db: DB,
  proposal: Proposal,
  designMode: 'fine' | 'studio',
  access: Access,
  requestedBlockMode?: boolean,
): Promise<WorkflowRow> {
  const existing = await readWorkflowRow(db, proposal.id, true);
  if (existing) return existing;

  const taskId = proposal.stream?.taskId ?? access.agent?.taskId ?? undefined;
  const taskCfg = await taskVisualConfig(db, taskId);
  const effectiveBlockMode = Boolean(taskCfg?.blockMode ?? requestedBlockMode);
  const citedPreferences = await loadCitedPreferences(
    db,
    access.user.id,
    proposal.deckId,
    taskCfg?.citedExperienceIds,
  );
  const now = new Date().toISOString();
  if (effectiveBlockMode && proposal.stream && !proposal.stream.blocks) {
    proposal.stream.blocks = createEmptyBlockState(now);
  }
  const record: VisualWorkflowRecord = {
    draftId: proposal.id,
    deckId: proposal.deckId,
    ...(taskId ? { taskId } : {}),
    ownerId: access.user.id,
    actorId: proposal.actor.id,
    designMode,
    ...(effectiveBlockMode ? { blockMode: true } : {}),
    version: 1,
    stage: 'art_direction',
    activeSlideIndex: 0,
    control: { state: 'active', updatedAt: now },
    plan: null,
    ...(taskCfg?.referenceProfile ? { referenceProfile: taskCfg.referenceProfile } : {}),
    citedPreferences,
    slides: [],
    variantsBySlide: {},
    overviewReview: null,
    feedback: [],
    stageHistory: [{ stage: 'art_direction', label: '启动视觉设计工作流，等待整稿设计构思 (design_plan)', at: now }],
    visionUnavailableDetected: false,
    humanReviewRequired: false,
    createdAt: now,
    updatedAt: now,
  };
  const secrets = emptySecrets();
  await db.query(
    `INSERT INTO visual_workflows(draft_id, deck_id, task_id, user_id, actor_id, design_mode, version, record, secrets, created_at, updated_at)
     VALUES($1, $2, $3, $4, $5, $6, 1, $7, $8, $9::timestamptz, $9::timestamptz)`,
    [proposal.id, proposal.deckId, taskId ?? null, access.user.id, proposal.actor.id, designMode, record, secrets, now],
  );
  await appendEvent(db, proposal.deckId, 'visual.workflow.changed', access.actor, {
    draftId: proposal.id,
    designMode,
    stage: record.stage,
    version: 1,
  });
  return {
    draft_id: proposal.id,
    deck_id: proposal.deckId,
    task_id: taskId ?? null,
    user_id: access.user.id,
    actor_id: proposal.actor.id,
    design_mode: designMode,
    version: 1,
    record,
    secrets,
  };
}

export async function ensureWorkflowRowForDraft(db: DB, proposal: Proposal, access: Access): Promise<WorkflowRow | null> {
  const row = await readWorkflowRow(db, proposal.id, true);
  if (row) return row;
  const taskId = proposal.stream?.taskId ?? access.agent?.taskId;
  const cfg = await taskVisualConfig(db, taskId);
  if (cfg && (cfg.designMode === 'fine' || cfg.designMode === 'studio')) {
    return createInitialWorkflowRow(db, proposal, cfg.designMode, access, cfg.blockMode);
  }
  return null;
}

export async function saveWorkflowRow(db: DB, row: WorkflowRow, actor: Actor, eventLabel?: string) {
  row.version += 1;
  row.record.version = row.version;
  row.record.updatedAt = new Date().toISOString();
  await db.query(
    'UPDATE visual_workflows SET design_mode=$2, version=$3, record=$4, secrets=$5, updated_at=$6::timestamptz WHERE draft_id=$1',
    [row.draft_id, row.design_mode, row.version, row.record, row.secrets, row.record.updatedAt],
  );
  await appendEvent(db, row.deck_id, 'visual.workflow.changed', actor, {
    draftId: row.draft_id,
    designMode: row.design_mode,
    stage: row.record.stage,
    activeSlideIndex: row.record.activeSlideIndex,
    version: row.version,
    ...(eventLabel ? { label: eventLabel } : {}),
  });
}

export async function checkIdempotentWorkflowRequest<T>(
  db: DB,
  draftId: string,
  actorId: string,
  idempotencyKey: string,
  requestHash: string,
): Promise<T | null> {
  const existing = (
    await db.query<{ request_hash: string; result: T }>(
      'SELECT request_hash, result FROM visual_workflow_requests WHERE draft_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [draftId, actorId, idempotencyKey],
    )
  ).rows[0];
  if (!existing) return null;
  if (existing.request_hash !== requestHash) {
    throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一工作流请求编号携带了不同参数');
  }
  return existing.result;
}

export async function recordIdempotentWorkflowRequest(
  db: DB,
  draftId: string,
  actorId: string,
  idempotencyKey: string,
  requestHash: string,
  result: unknown,
) {
  await db.query(
    `INSERT INTO visual_workflow_requests(draft_id, actor_id, idempotency_key, request_hash, result)
     VALUES($1, $2, $3, $4, $5)`,
    [draftId, actorId, idempotencyKey, requestHash, result],
  );
}

export function resolveWorkflowDesignSpec(record: VisualWorkflowRecord, deck?: Deck): DeckDesignSpec | null {
  const base =
    record.designSpec ??
    (record.plan ? buildDeckDesignSpec(record.plan, deck, { designMode: record.designMode }) : null);
  if (!base) return null;
  const slides: SlideDesignSpec[] = base.slides.map((s, idx) => {
    const bound = record.slides[idx]?.boundSlideId ?? s.slideId;
    return bound ? { ...s, slideId: bound } : s;
  });
  return { ...base, slides };
}

/**
 * Sanitize variant snapshots when returning workflow summary to frontend/agent so payload stays compact,
 * enforce page-level authorization boundaries (`allowedSlideIds`), compute live design-spec & candidate
 * skeleton differentiation summaries, and redact personal `citedPreferences` for other workspace viewers.
 */
export function summarizeVisualWorkflow(
  record: VisualWorkflowRecord,
  viewerUserId?: string,
  options?: { allowedSlideIds?: readonly string[] | null; draftDeck?: Deck; draftVersion?: number | null },
) {
  const allowedSet = options?.allowedSlideIds ? new Set(options.allowedSlideIds) : null;
  const isSlideAllowed = (slideId?: string) => !allowedSet || (Boolean(slideId) && allowedSet.has(slideId!));
  const allowedSlides = allowedSet
    ? record.slides.filter(s => isSlideAllowed(s.boundSlideId ?? s.planned.slideId))
    : record.slides;
  const allowedPlanIndices = new Set(allowedSlides.map(s => s.planIndex));
  const authorizedSlideIds: string[] | null = options?.draftDeck
    ? options.draftDeck.slides.map(s => s.id).filter(id => isSlideAllowed(id))
    : allowedSet
      ? [...allowedSet]
      : null;

  const fullDesignSpec = resolveWorkflowDesignSpec(record, options?.draftDeck);
  const designSpec: DeckDesignSpec | null = fullDesignSpec
    ? allowedSet
      ? {
          ...fullDesignSpec,
          slides: fullDesignSpec.slides.filter(s => allowedPlanIndices.has(s.planIndex)),
        }
      : fullDesignSpec
    : null;

  const variantsSummary: Record<
    string,
    {
      variantId: string;
      slideId: string;
      label: string;
      rationale: string;
      sourceKind: 'compact' | 'freeform';
      contentFingerprint: string;
      compared: boolean;
      hardCheck: SlideHardCheckResult;
      elementCount: number;
      createdAt: string;
    }[]
  > = {};
  const variantComparisons: Record<string, VariantSkeletonComparison> = {};

  for (const [slideId, list] of Object.entries(record.variantsBySlide)) {
    if (!isSlideAllowed(slideId)) continue;
    const slideState = record.slides.find(s => s.boundSlideId === slideId);
    const comparedSet = new Set(slideState?.comparedVariantIds ?? []);
    variantsSummary[slideId] = list.map(v => ({
      variantId: v.variantId,
      slideId: v.slideId,
      label: v.label,
      rationale: v.rationale,
      sourceKind: v.sourceKind,
      contentFingerprint: variantFingerprintOf(v),
      compared: comparedSet.has(v.variantId),
      hardCheck: v.hardCheck,
      elementCount: v.slideSnapshot.elements.length,
      createdAt: v.createdAt,
    }));
    if (list.length >= 2) {
      variantComparisons[slideId] = compareVariantSkeletons(
        slideId,
        list.map(v => ({ variantId: v.variantId, label: v.label, slide: v.slideSnapshot })),
        {
          domainProfile: fullDesignSpec?.domainProfile,
          isCoverSlide: slideState?.planIndex === 0,
        },
      );
    }
  }

  let specEvaluation: DeckSpecEvaluation | null = null;
  if (fullDesignSpec) {
    if (options?.draftDeck) {
      const boundIds = record.slides.map(s => s.boundSlideId ?? s.planned.slideId);
      const allowedBoundSet = new Set(boundIds.filter((id): id is string => Boolean(id) && isSlideAllowed(id)));
      const scopedForSpec: Deck = {
        ...options.draftDeck,
        slides: options.draftDeck.slides.filter(s => allowedBoundSet.has(s.id)),
      };
      const rawEval = evaluateDeckDesignSpec(
        scopedForSpec,
        fullDesignSpec,
        boundIds.map(id => (id && isSlideAllowed(id) ? id : undefined)),
      );
      specEvaluation = allowedSet
        ? {
            slideChecks: rawEval.slideChecks.filter(c => allowedPlanIndices.has(c.planIndex)),
            findings: rawEval.findings.filter(
              f => f.planIndices.every(pi => allowedPlanIndices.has(pi)) && f.slideIds.every(id => isSlideAllowed(id)),
            ),
            suggestions: rawEval.findings
              .filter(
                f => f.planIndices.every(pi => allowedPlanIndices.has(pi)) && f.slideIds.every(id => isSlideAllowed(id)),
              )
              .map(f => f.suggestion),
          }
        : rawEval;
    } else if (record.overviewReview?.specEvaluation) {
      const ov = record.overviewReview.specEvaluation;
      specEvaluation = allowedSet
        ? {
            slideChecks: ov.slideChecks.filter(c => allowedPlanIndices.has(c.planIndex)),
            findings: ov.findings.filter(
              f => f.planIndices.every(pi => allowedPlanIndices.has(pi)) && f.slideIds.every(id => isSlideAllowed(id)),
            ),
            suggestions: ov.suggestions,
          }
        : ov;
    } else {
      const fallbackChecks: SlideSpecCheckResult[] = allowedSlides.map(s => {
        const sSpec = fullDesignSpec.slides[s.planIndex];
        const latestReview = s.reviews[s.reviews.length - 1];
        if (latestReview?.specCheck) return latestReview.specCheck;
        const reviewMetrics = latestReview?.hardCheck?.metrics;
        const hasMeasuredMetrics = Boolean(reviewMetrics && Number.isFinite(reviewMetrics.whitespaceRatio));
        const ws = hasMeasuredMetrics ? reviewMetrics!.whitespaceRatio : 1;
        const targetWs = sSpec?.targetWhitespace ?? { min: 0.3, max: 0.8 };
        const wsDelta = !hasMeasuredMetrics
          ? 0
          : ws < targetWs.min
            ? Math.round((ws - targetWs.min) * 1000) / 1000
            : ws > targetWs.max
              ? Math.round((ws - targetWs.max) * 1000) / 1000
              : 0;
        return {
          planIndex: s.planIndex,
          slideId: s.boundSlideId ?? sSpec?.slideId ?? `planned_${s.planIndex + 1}`,
          drafted: hasMeasuredMetrics,
          plannedRhythm: sSpec?.rhythm ?? 'focus',
          actualRhythm: 'blank',
          plannedCompositionType: sSpec?.compositionType ?? 'editorial-narrative',
          actualArchetype: 'blank',
          whitespaceRatio: ws,
          targetWhitespace: targetWs,
          whitespaceDelta: wsDelta,
          textChars: reviewMetrics?.textChars ?? 0,
          cardCount: reviewMetrics?.stackedCardCount ?? 0,
          findings: [],
        };
      });
      const fallbackFindings = fallbackChecks.flatMap(c => c.findings);
      specEvaluation = {
        slideChecks: fallbackChecks,
        findings: fallbackFindings,
        suggestions: [...new Set(fallbackFindings.map(f => f.suggestion))],
      };
    }
  }

  const scopedPlan: DesignPlanContent | null =
    record.plan && allowedSet
      ? {
          ...record.plan,
          slides: record.plan.slides.filter((_, idx) => allowedPlanIndices.has(idx)),
        }
      : record.plan;

  const canViewPersonalPreferences = Boolean(viewerUserId && record.ownerId === viewerUserId);
  const { variantsBySlide: _raw, citedPreferences, plan: _origPlan, slides: _origSlides, feedback, stageHistory, ...rest } =
    record;
  return {
    ...rest,
    draftVersion: options?.draftVersion ?? null,
    authorizedSlideIds,
    plan: scopedPlan,
    designSpec,
    specEvaluation,
    variantComparisons,
    slides: allowedSlides,
    feedback: allowedSet ? feedback.filter(f => !f.slideId || isSlideAllowed(f.slideId)) : feedback,
    stageHistory: allowedSet ? stageHistory.filter(e => !e.slideId || isSlideAllowed(e.slideId)) : stageHistory,
    citedPreferences: canViewPersonalPreferences ? citedPreferences : [],
    citedPreferenceCount: citedPreferences.length,
    citedPreferencesRedacted: !canViewPersonalPreferences && citedPreferences.length > 0,
    variantsBySlide: variantsSummary,
  };
}

/**
 * Bypass guard on legacy single-batch `proposal_create`:
 * Only restricts tasks that explicitly selected `fine` or `studio` mode. `quick` mode is unrestricted.
 */
export async function guardProposalCreateBypass(db: DB, _deckId: string, access?: Access) {
  if (access?.agent?.restructureScope) {
    throw new DocumentError(
      409,
      'DRAFT_PROTOCOL_REQUIRED',
      '选区内重构任务必须使用增量草稿（draft_begin → draft_update → draft_finish）提交并经人工审核合入，禁止使用单批 proposal_create 绕过审核',
    );
  }
  if (!access?.agent?.taskId) return;
  const cfg = await taskVisualConfig(db, access.agent.taskId);
  if (cfg && (cfg.designMode === 'fine' || cfg.designMode === 'studio')) {
    throw new DocumentError(
      409,
      'VISUAL_PROTOCOL_REQUIRED',
      '精细/专业视觉设计模式禁止使用单批 proposal_create 绕过逐页审阅；请使用 draft_begin → design_plan → 逐页绘制与看图审查 → slides_contact_sheet → presentation_visual_review → draft_finish',
    );
  }
}

export async function onDraftBegun(
  db: DB,
  proposal: Proposal,
  requestedMode: DesignMode | undefined,
  access: Access,
  requestedBlockMode?: boolean,
) {
  const cfg = await taskVisualConfig(db, proposal.stream?.taskId ?? access.agent?.taskId);
  const effectiveMode =
    cfg && (cfg.designMode === 'fine' || cfg.designMode === 'studio')
      ? cfg.designMode
      : requestedMode === 'fine' || requestedMode === 'studio'
        ? requestedMode
        : 'quick';
  if (effectiveMode === 'fine' || effectiveMode === 'studio') {
    await createInitialWorkflowRow(db, proposal, effectiveMode, access, requestedBlockMode);
  } else if ((cfg?.blockMode || requestedBlockMode) && proposal.stream && !proposal.stream.blocks) {
    proposal.stream.blocks = createEmptyBlockState();
  }
}

/**
 * Transactional gatekeeper on ALL draft write tools (`draft_update`, `slide_create`, `diagram_create`,
 * `chart_create`, `table_create`, `slide_layout`, `slide_repair`, `slide_redesign`, `slide_variant_select`).
 * Enforces block locks on all drafts, and enforces page-by-page + semantic block protocol on `fine`/`studio` workflows.
 */
export async function guardDraftWriteGate(
  db: DB,
  _deckId: string,
  proposal: Proposal,
  ops: Operation[],
  access: Access,
  options: { allowControlOverride?: boolean; viaBlockProtocol?: boolean; toolName?: string } = {},
): Promise<WorkflowRow | null> {
  if (ops.length > 0) {
    assertOpsRespectLockedBlocks(proposal, ops);
  }
  const row = await ensureWorkflowRowForDraft(db, proposal, access);
  if (!row) return null;

  const wf = row.record;
  if (!options.allowControlOverride) {
    assertAgentWorkflowActive(proposal, wf, access);
  }

  if (ops.length === 0) return row;

  if (!wf.plan || wf.slides.length === 0) {
    const authorizedSlides = scopedDeck(proposal.draft, access).slides;
    const touchedBeforePlan = [...new Set(ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])))];
    const isFastFirstSlideBlockWrite =
      Boolean(wf.blockMode && options.viaBlockProtocol) &&
      touchedBeforePlan.length === 1 &&
      authorizedSlides.length > 0 &&
      touchedBeforePlan[0] === authorizedSlides[0].id &&
      !ops.some(op => op.type === 'addSlide' || op.type === 'deleteSlide' || op.type === 'reorderSlides');
    if (!isFastFirstSlideBlockWrite) {
      throw new DocumentError(
        409,
        'DESIGN_PLAN_REQUIRED',
        '精细/专业视觉设计模式下，写入页面前必须先调用 design_plan 保存整稿设计目标、故事线与逐页候选方案',
      );
    }
    return row;
  }

  if (wf.blockMode && !options.viaBlockProtocol && !options.allowControlOverride) {
    if (options.toolName === 'slide_create') {
      throw new DocumentError(
        409,
        'BLOCK_PROTOCOL_REQUIRED',
        '当前草稿已启用语义分块创作模式，禁止使用整页 slide_create 一次性生成整页；请使用 slide_block_plan 与 block_update 按语义内容块逐步提交',
      );
    }
    if (!options.toolName && ops.some(op => 'slideId' in op || op.type === 'setTheme')) {
      throw new DocumentError(
        409,
        'BLOCK_PROTOCOL_REQUIRED',
        '当前草稿已启用语义分块创作模式，禁止使用 draft_update 直接绕过分块写入页面；请使用 slide_block_plan 与 block_update 逐块提交',
      );
    }
    guardComponentToolInBlockMode(proposal, wf, ops, options.toolName);
  }

  if (ops.some(op => op.type === 'deleteSlide' || op.type === 'reorderSlides')) {
    throw new DocumentError(
      409,
      'SINGLE_PAGE_PROTOCOL_VIOLATION',
      '逐页视觉设计模式按 design_plan 页面顺序推进，不支持在逐页绘制中途删页或重排整稿顺序',
    );
  }

  const touchedSlides = [...new Set(ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])))];
  if (touchedSlides.length > 1) {
    throw new DocumentError(
      409,
      'SINGLE_PAGE_PROTOCOL_VIOLATION',
      `逐页视觉设计模式单次写入仅限操作 1 页，本次请求同时修改了 ${touchedSlides.length} 页 (${touchedSlides.join(', ')})`,
    );
  }

  if (touchedSlides.length === 1) {
    const targetSlideId = touchedSlides[0];
    const firstUnchecked = computeActiveSlideIndex(wf, proposal.draft);
    const existingIdx = wf.slides.findIndex(
      s => s.boundSlideId === targetSlideId || s.planned.slideId === targetSlideId,
    );

    if (existingIdx >= 0) {
      if (existingIdx > firstUnchecked) {
        const prev = wf.slides[firstUnchecked];
        throw new DocumentError(
          409,
          'PREVIOUS_SLIDE_REVIEW_REQUIRED',
          `第 ${firstUnchecked + 1} 页《${prev.planned.title}》尚未完成渲染与 slide_design_review 看图审查，禁止提前写入第 ${existingIdx + 1} 页`,
          { requiredSlideIndex: firstUnchecked, attemptedSlideIndex: existingIdx },
        );
      }
      const targetState = wf.slides[existingIdx];
      if (
        !options.allowControlOverride &&
        targetState.status === 'needs_human_review' &&
        targetState.reworkCount >= maxSlideReworks &&
        !targetState.humanApproved &&
        access.agent &&
        !wf.feedback.some(f => f.slideId === targetSlideId && f.requestRework) &&
        !proposal.stream?.blocks?.plans.some(
          p => p.slideId === targetSlideId && !p.variantId && p.blocks.some(b => b.status === 'rework'),
        )
      ) {
        throw new DocumentError(
          409,
          'REWORK_LIMIT_REACHED',
          `第 ${existingIdx + 1} 页已达 ${maxSlideReworks} 次返工上限并转入人工复核，禁止未经用户反馈继续自动返工`,
          { slideId: targetSlideId, reworkCount: targetState.reworkCount },
        );
      }
    } else {
      // Unbound slideId: can ONLY bind to `firstUnchecked`, and ONLY if `firstUnchecked` has no boundSlideId yet!
      const candidateSlot = wf.slides[firstUnchecked];
      if (!candidateSlot) {
        throw new DocumentError(409, 'UNPLANNED_SLIDE_WRITE', '写入页面超出 design_plan 规划的页数');
      }
      if (candidateSlot.boundSlideId && candidateSlot.boundSlideId !== targetSlideId) {
        throw new DocumentError(
          409,
          'PREVIOUS_SLIDE_REVIEW_REQUIRED',
          `第 ${firstUnchecked + 1} 页《${candidateSlot.planned.title}》(${candidateSlot.boundSlideId}) 尚未完成渲染与 slide_design_review 审查，禁止新建或写入下一页 (${targetSlideId})`,
          { requiredSlideIndex: firstUnchecked, requiredSlideId: candidateSlot.boundSlideId },
        );
      }
    }
  }

  return row;
}

/**
 * Called in the same transaction immediately after `proposal.draft` is updated by `applyDraftUpdate`.
 * Binds newly created slide IDs, invalidates stale slide reviews if a previously passed slide was edited,
 * and invalidates stale contact-sheet overview reviews.
 */
export async function syncWorkflowAfterDraftWrite(
  db: DB,
  proposal: Proposal,
  ops: Operation[],
  actor: Actor,
) {
  const row = await readWorkflowRow(db, proposal.id, true);
  if (!row || !ops.length) return;
  const wf = row.record;
  if (!wf.plan || !wf.slides.length) return;

  const touchedSlides = [...new Set(ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])))];
  if (touchedSlides.length === 1) {
    const targetSlideId = touchedSlides[0];
    let idx = wf.slides.findIndex(s => s.boundSlideId === targetSlideId || s.planned.slideId === targetSlideId);
    if (idx < 0) {
      const firstUnchecked = computeActiveSlideIndex(wf, proposal.draft);
      if (wf.slides[firstUnchecked] && !wf.slides[firstUnchecked].boundSlideId) {
        wf.slides[firstUnchecked].boundSlideId = targetSlideId;
        idx = firstUnchecked;
      }
    }
    if (idx >= 0) {
      const state = wf.slides[idx];
      state.boundSlideId = targetSlideId;
      const slideInDraft = proposal.draft.slides.find(s => s.id === targetSlideId);
      const currentSig = slideInDraft ? slideContentSignature(slideInDraft, proposal.draft) : undefined;
      if (state.humanApproved && (!currentSig || state.humanApprovedSignature !== currentSig)) {
        state.humanApproved = false;
        delete state.humanApprovedSignature;
      }
      if (state.reviewedSignature && currentSig && state.reviewedSignature !== currentSig) {
        state.status = 'rework_in_progress';
        state.visualAccepted = false;
        state.humanApproved = false;
        delete state.humanApprovedSignature;
      } else if (state.status === 'planned') {
        state.status = 'drafted';
      } else if (state.status === 'rework_required') {
        state.status = 'rework_in_progress';
      }
      state.updatedAt = new Date().toISOString();
      const focusStage: VisualWorkflowStage =
        state.reworkCount > 0
          ? 'rework'
          : state.planned.stageFocus ??
            (ops.some(op => op.type === 'addElement' && (op.element.type === 'chart' || op.element.type === 'table'))
              ? 'data_chart'
              : ops.some(op => op.type === 'addElement' && ['path', 'line', 'ellipse', 'triangle'].includes(op.element.type))
                ? 'illustration'
                : 'content');
      pushStageEvent(
        wf,
        focusStage,
        `第 ${idx + 1} 页《${state.planned.title}》已写入草稿，待渲染看图审查`,
        idx,
        targetSlideId,
      );
    }
  }

  // Also check if global ops (e.g. setTheme, setFooter, setLogo) altered any slide's full visual signature
  for (const state of wf.slides) {
    if (!state.boundSlideId) continue;
    const slide = proposal.draft.slides.find(s => s.id === state.boundSlideId);
    if (!slide) continue;
    const sig = slideContentSignature(slide, proposal.draft);
    if (state.humanApproved && state.humanApprovedSignature !== sig) {
      state.humanApproved = false;
      delete state.humanApprovedSignature;
      if (state.status === 'passed') {
        state.status = 'rework_in_progress';
        state.visualAccepted = false;
      }
    }
    if ((state.status === 'passed' || state.status === 'needs_human_review') && state.reviewedSignature && state.reviewedSignature !== sig) {
      state.status = 'rework_in_progress';
      state.visualAccepted = false;
      state.humanApproved = false;
      delete state.humanApprovedSignature;
    }
  }

  if (wf.overviewReview) {
    const currentDeckSig = deckContentSignature(proposal.draft, wf.slides.map(s => s.boundSlideId).filter((x): x is string => Boolean(x)));
    if (wf.overviewReview.draftSignature !== currentDeckSig) {
      wf.overviewReview = null;
    }
  }

  wf.activeSlideIndex = computeActiveSlideIndex(wf, proposal.draft);
  await saveWorkflowRow(db, row, actor);
}

/**
 * Transactional gatekeeper on `draft_finish`.
 * Blocks finishing an opted-in `fine`/`studio` draft unless:
 * 1. `design_plan` was saved,
 * 2. Every planned slide exists in `proposal.draft` in planned order and has a valid up-to-date `slide_design_review`,
 * 3. In `studio` mode, any planned `keySlide` has >= 2 real rendered variants and a selected variant,
 * 4. `slides_contact_sheet` and `presentation_visual_review` were completed against the current draft signature.
 * Marks `proposal.reviewRequired = true` if vision was unavailable or any slide escalated to human review.
 */
export async function guardDraftFinishGate(
  db: DB,
  _deckId: string,
  proposal: Proposal,
  access: Access,
): Promise<{ requiresHumanReview: boolean } | null> {
  const row = await ensureWorkflowRowForDraft(db, proposal, access);
  if (!row) return null;

  const wf = row.record;
  assertAgentWorkflowActive(proposal, wf, access);
  if (!wf.plan || wf.slides.length === 0) {
    throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '尚未提交 design_plan 整稿视觉规划，禁止调用 draft_finish');
  }
  if (wf.designMode === 'studio' && !wf.slides.some(s => s.planned.keySlide)) {
    throw new DocumentError(
      422,
      'STUDIO_KEY_SLIDE_REQUIRED',
      '专业工作室模式 (studio) 必须至少规划并完成 1 个关键页 (keySlide=true)',
    );
  }

  for (let i = 0; i < wf.slides.length; i++) {
    const state = wf.slides[i];
    if (!state.boundSlideId) {
      throw new DocumentError(
        409,
        'SLIDE_REVIEW_INCOMPLETE',
        `第 ${i + 1} 页《${state.planned.title}》尚未绘制与审查，不能调用 draft_finish`,
        { slideIndex: i },
      );
    }
    const slide = proposal.draft.slides.find(s => s.id === state.boundSlideId);
    if (!slide) {
      throw new DocumentError(409, 'SLIDE_REVIEW_INCOMPLETE', `第 ${i + 1} 页在草稿中不存在`);
    }
    if (!isSlideReviewSatisfied(state, proposal.draft)) {
      throw new DocumentError(
        409,
        'SLIDE_REVIEW_INCOMPLETE',
        `第 ${i + 1} 页《${state.planned.title}》尚未通过最新版本的看图审查 (slide_design_review)`,
        { slideIndex: i, slideId: state.boundSlideId, status: state.status },
      );
    }
    assertStudioKeySlideVariantsReady(wf, state, state.boundSlideId, { requireSelected: true });
    assertSlideBlocksReadyForReview(proposal, wf, state.boundSlideId, { requireComplete: true });
  }

  // Verify complete authorized slide set & order match design_plan order
  const authorizedSlides = scopedDeck(proposal.draft, access).slides;
  const plannedIds = wf.slides.map(s => s.boundSlideId!);
  if (
    authorizedSlides.length !== plannedIds.length ||
    authorizedSlides.some((s, idx) => s.id !== plannedIds[idx])
  ) {
    throw new DocumentError(
      409,
      'SLIDE_ORDER_MISMATCH',
      '草稿中的授权页面集合或顺序与 design_plan 规划顺序不一致',
    );
  }

  const expectedDeckSig = deckContentSignature(proposal.draft, plannedIds);
  if (!wf.overviewReview || !wf.overviewReview.completed || wf.overviewReview.draftSignature !== expectedDeckSig) {
    throw new DocumentError(
      409,
      'PRESENTATION_VISUAL_REVIEW_REQUIRED',
      '所有单页完成后，必须基于最新草稿生成 slides_contact_sheet 缩略图总览并提交 presentation_visual_review 整稿视觉审查后，才允许调用 draft_finish',
    );
  }

  const allSlidesVisuallyAccepted = wf.slides.every(
    s => (s.status === 'passed' && s.visionStatus === 'verified' && s.visualAccepted) || Boolean(s.humanApproved),
  );
  const requiresHumanReview = Boolean(
    wf.visionUnavailableDetected ||
      wf.humanReviewRequired ||
      wf.overviewReview.visionStatus !== 'verified' ||
      !wf.overviewReview.visualAccepted ||
      !allSlidesVisuallyAccepted,
  );

  if (requiresHumanReview) {
    pushStageEvent(
      wf,
      'human_review',
      '部分页面或视觉证据未通过自动视觉验收，已转入人工复核状态（禁止自动批准）',
    );
    await saveWorkflowRow(db, row, access.actor, '视觉证据待人工复核');
  } else {
    pushStageEvent(wf, 'ready', '已完成整稿视觉总览审查，草稿进入待审阅状态');
    await saveWorkflowRow(db, row, access.actor, '整稿视觉审阅完成');
  }
  return { requiresHumanReview };
}

// ============================
// MCP & Service Schemas
// ============================

export const designPlanMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  idempotencyKey: idSchema,
  designMode: z.enum(['fine', 'studio']).optional(),
  blockMode: z.boolean().optional(),
  referenceDeckId: idSchema.optional(),
  citedExperienceIds: z.array(idSchema).max(12).optional(),
  ...designPlanContentSchema.shape,
};
const designPlanRequestSchema = z.object(designPlanMcpSchema);

export const designWorkflowGetMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
};

export const referenceAnalyzeMcpSchema = {
  deckId: idSchema,
  referenceDeckId: idSchema,
};

export const slideRenderMcpSchema = {
  deckId: idSchema,
  slideId: idSchema,
  draftId: idSchema.optional(),
  proposalId: idSchema.optional(),
  versionId: idSchema.optional(),
  variantId: idSchema.optional(),
  width: z.number().int().min(480).max(1920).default(1280),
};
const slideRenderRequestSchema = z.object(slideRenderMcpSchema);

export const slideRenderRegionMcpSchema = {
  deckId: idSchema,
  slideId: idSchema,
  draftId: idSchema.optional(),
  proposalId: idSchema.optional(),
  versionId: idSchema.optional(),
  x: z.number().min(0).max(1272),
  y: z.number().min(0).max(712),
  width: z.number().min(8).max(1280),
  height: z.number().min(8).max(720),
  outputWidth: z.number().int().min(320).max(1920).default(960),
};
const slideRenderRegionRequestSchema = z.object(slideRenderRegionMcpSchema);

export const slidesContactSheetMcpSchema = {
  deckId: idSchema,
  draftId: idSchema.optional(),
  proposalId: idSchema.optional(),
  versionId: idSchema.optional(),
  slideIds: z.array(idSchema).min(1).max(100).optional(),
  columns: z.number().int().min(1).max(4).optional(),
  thumbWidth: z.number().int().min(240).max(640).default(384),
};
const slidesContactSheetRequestSchema = z.object(slidesContactSheetMcpSchema);

export const slideCompareMcpSchema = {
  deckId: idSchema,
  slideId: idSchema,
  draftId: idSchema.optional(),
  proposalId: idSchema.optional(),
  againstVersionId: idSchema.optional(),
  againstSlideId: idSchema.optional(),
  thumbWidth: z.number().int().min(320).max(720).default(520),
};
const slideCompareRequestSchema = z.object(slideCompareMcpSchema);

const freeformPageSpecSchema = z.object({
  background: hexColorSchema.optional(),
  themeBackground: z.boolean().optional(),
  notes: notesSchema.optional(),
  layout: slideLayoutSchema.optional(),
  elements: z.array(elementInputSchema).min(1).max(maxElementsPerSlide),
  groups: z.array(groupInputSchema).max(150).optional(),
});

const variantItemInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    rationale: z.string().trim().min(1).max(400),
    domain: compositionDomainSchema.optional(),
    compactPage: compactPageSchema.optional(),
    freeformPage: freeformPageSpecSchema.optional(),
  })
  .refine(
    v => Boolean(v.compactPage) !== Boolean(v.freeformPage),
    '每个候选方案必须提供 compactPage 或 freeformPage 之一',
  );

export const slideVariantCreateMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema.optional(),
  planIndex: z.number().int().min(0).max(99).optional(),
  idempotencyKey: idSchema,
  selectVariantIndex: z.number().int().min(0).max(3).optional(),
  variants: z.array(variantItemInputSchema).min(1).max(4),
};
const slideVariantCreateRequestSchema = z.object(slideVariantCreateMcpSchema);

export const slideVariantCompareMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema,
  variantIds: z.array(idSchema).min(2).max(4).optional(),
  thumbWidth: z.number().int().min(320).max(680).default(480),
};
const slideVariantCompareRequestSchema = z.object(slideVariantCompareMcpSchema);

export const slideVariantSelectMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema,
  variantId: idSchema,
  idempotencyKey: idSchema,
  expectedVersion: z.number().int().positive().optional(),
};
const slideVariantSelectRequestSchema = z.object(slideVariantSelectMcpSchema);

export const slideRedesignMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema,
  idempotencyKey: idSchema,
  expectedVersion: z.number().int().positive().optional(),
  reason: z.string().trim().min(4).max(500),
  domain: compositionDomainSchema.optional(),
  compactPage: compactPageSchema.optional(),
  freeformPage: freeformPageSpecSchema.optional(),
};
const slideRedesignRequestSchema = z
  .object(slideRedesignMcpSchema)
  .refine(
    v => Boolean(v.compactPage) !== Boolean(v.freeformPage),
    'slide_redesign 必须提供 compactPage 或 freeformPage 之一',
  );

export const slideDesignReviewMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  slideId: idSchema,
  renderId: idSchema,
  idempotencyKey: idSchema,
  visionAvailable: z.boolean().default(true),
  visualCode: z.string().trim().max(16).optional(),
  visualShape: verificationShapeSchema.optional(),
  scores: slideReviewScoresSchema,
  evidence: z.array(z.string().trim().min(4).max(400)).min(2).max(12),
  critique: z.string().trim().min(8).max(1500),
  decision: z.enum(['pass', 'rework']),
  reworkPlan: z.string().trim().max(600).optional(),
};
const slideDesignReviewRequestSchema = z.object(slideDesignReviewMcpSchema);

export const presentationVisualReviewMcpSchema = {
  deckId: idSchema,
  draftId: idSchema,
  contactSheetId: idSchema,
  idempotencyKey: idSchema,
  visionAvailable: z.boolean().default(true),
  visualCode: z.string().trim().max(16).optional(),
  visualShape: verificationShapeSchema.optional(),
  overallScore: z.number().min(0).max(100),
  rhythmCritique: z.string().trim().min(8).max(1200),
  duplicateCompositionCheck: z.object({
    hasUnintendedDuplicates: z.boolean(),
    notes: z.string().trim().min(4).max(800),
    repeatedSlideIds: z.array(idSchema).max(50).default([]),
  }),
  consistencyCheck: z.object({
    paletteConsistent: z.boolean(),
    typographyConsistent: z.boolean(),
    storylineCoherent: z.boolean(),
    notes: z.string().trim().min(4).max(800),
  }),
  decision: z.enum(['pass', 'rework']),
};
const presentationVisualReviewRequestSchema = z.object(presentationVisualReviewMcpSchema);

// ============================
// Reference Layout Analysis
// ============================

export async function analyzeReferenceLayout(
  deckId: string,
  referenceDeckId: string,
  access: Access,
  db: DB = pool,
  explicitSlideIds?: string[] | null,
): Promise<ReferenceLayoutProfile> {
  await assertDeck(db, deckId, access, 'read');
  if (access.agent && !access.agent.legacy && access.agent.deckId !== referenceDeckId) {
    // Scoped agent can only access a reference deck if its authorized user task explicitly pre-authorized it
    const taskCfg = await taskVisualConfig(db, access.agent.taskId);
    if (!taskCfg || taskCfg.referenceDeckId !== referenceDeckId) {
      throw new DocumentError(403, 'AGENT_SCOPE', 'Agent 凭证未获授权读取该参考文稿，禁止跨文稿或跨账号读取');
    }
    if (taskCfg.referenceProfile) return taskCfg.referenceProfile;
  } else {
    await assertDeck(db, referenceDeckId, access, 'read');
  }
  const row = (await db.query<{ state: Deck }>('SELECT state FROM decks WHERE id=$1', [referenceDeckId])).rows[0];
  if (!row) throw new DocumentError(404, 'DECK_NOT_FOUND', '找不到参考文稿');
  const parsed = parseDeck(row.state);
  let visibleDeck =
    access.agent && (!access.agent.deckId || access.agent.deckId === referenceDeckId)
      ? scopedDeck(parsed, access)
      : parsed;
  if (explicitSlideIds && referenceDeckId === deckId) {
    const allowed = new Set(explicitSlideIds);
    visibleDeck = { ...visibleDeck, slides: visibleDeck.slides.filter(s => allowed.has(s.id)) };
  }
  return extractReferenceLayoutProfile(visibleDeck);
}

// ============================
// Design Plan & Workflow Read
// ============================

export async function saveDesignPlan(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'design_plan 由执行任务的 Agent 提交');
  if (access.agent.objectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部编辑范围不支持整页/整稿 design_plan');
  }
  const input = designPlanRequestSchema.parse(rawInput);
  const { deckId, draftId, idempotencyKey, designMode, blockMode, referenceDeckId, citedExperienceIds, ...planBody } = input;
  const planContent = designPlanContentSchema.parse(planBody);
  const requestHash = sha256({
    tool: 'design_plan',
    deckId,
    draftId,
    designMode,
    ...(blockMode !== undefined ? { blockMode } : {}),
    referenceDeckId,
    citedExperienceIds,
    planContent,
  });

  for (const s of planContent.slides) {
    if (s.slideId) assertSlide(access, s.slideId);
  }
  if (access.agent.slideIds && planContent.slides.length > access.agent.slideIds.length) {
    throw new DocumentError(
      403,
      'AGENT_SCOPE',
      `当前凭证仅授权 ${access.agent.slideIds.length} 页，design_plan 不能规划 ${planContent.slides.length} 页`,
    );
  }

  return transaction(async db => {
    const proposal = await drafts.lockDraft(db, deckId, draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      draftId,
      access.actor.id,
      idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    if (proposal.status !== 'building') {
      throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已关闭，不能写入设计规划');
    }

    const taskCfg = await taskVisualConfig(db, proposal.stream?.taskId ?? access.agent?.taskId);
    let row = await readWorkflowRow(db, draftId, true);
    const upstreamMode: 'fine' | 'studio' | null =
      taskCfg && (taskCfg.designMode === 'fine' || taskCfg.designMode === 'studio')
        ? taskCfg.designMode
        : (row?.design_mode ?? null);
    if (upstreamMode === 'studio' && designMode === 'fine') {
      throw new DocumentError(
        409,
        'CANNOT_DOWNGRADE_DESIGN_MODE',
        '当前任务或草稿已启用专业工作室模式 (studio)，禁止在 design_plan 中下调为精细模式 (fine) 绕过关键页多方案门禁',
      );
    }
    const effectiveMode: 'fine' | 'studio' =
      upstreamMode === 'studio' || designMode === 'studio'
        ? 'studio'
        : (upstreamMode ?? designMode ?? 'fine');

    const upstreamBlockMode = Boolean(taskCfg?.blockMode || row?.record.blockMode);
    if (upstreamBlockMode && blockMode === false) {
      throw new DocumentError(
        409,
        'CANNOT_DOWNGRADE_BLOCK_MODE',
        '当前任务或草稿已启用语义分块创作模式 (blockMode)，禁止在 design_plan 中关闭分块门禁',
      );
    }
    const effectiveBlockMode = upstreamBlockMode || Boolean(blockMode);

    if (!row) {
      row = await createInitialWorkflowRow(db, proposal, effectiveMode, access, effectiveBlockMode);
    }
    const wf = row.record;
    assertAgentWorkflowActive(proposal, wf, access);

    if (effectiveMode === 'studio' && !planContent.slides.some(s => s.keySlide)) {
      throw new DocumentError(
        422,
        'STUDIO_KEY_SLIDE_REQUIRED',
        '专业工作室模式 (studio) 的 design_plan 必须至少指定 1 个关键页 (keySlide=true)',
      );
    }
    wf.designMode = effectiveMode;
    row.design_mode = effectiveMode;
    if (effectiveBlockMode) {
      wf.blockMode = true;
    }

    if (referenceDeckId) {
      wf.referenceProfile = await analyzeReferenceLayout(deckId, referenceDeckId, access, db);
    }
    if (citedExperienceIds?.length) {
      wf.citedPreferences = await loadCitedPreferences(db, access.user.id, deckId, citedExperienceIds);
    }

    // Bind existing slides in draft order cleanly and forbid dropping already-written slides
    const authorizedDraft = scopedDeck(proposal.draft, access);
    const touchedInDraft = new Set(proposal.ops.flatMap(op => ('slideId' in op ? [op.slideId] : [])));
    const writtenExisting = wf.slides.filter(
      s =>
        Boolean(s.boundSlideId) &&
        (s.status !== 'planned' ||
          s.reviews.length > 0 ||
          touchedInDraft.has(s.boundSlideId!) ||
          (wf.variantsBySlide[s.boundSlideId!]?.length ?? 0) > 0),
    );
    if (planContent.slides.length < writtenExisting.length) {
      throw new DocumentError(
        409,
        'CANNOT_DROP_WRITTEN_SLIDE',
        '不能通过修改 design_plan 删除已写入草稿的页面来绕过逐页审阅',
      );
    }
    if (planContent.slides.length < authorizedDraft.slides.length) {
      throw new DocumentError(
        wf.slides.length > 0 ? 409 : 422,
        wf.slides.length > 0 ? 'CANNOT_DROP_WRITTEN_SLIDE' : 'INCOMPLETE_SLIDE_PLAN',
        'design_plan 规划页数不能少于当前授权草稿已存在的页面数，禁止遗漏或删除已写入页面',
      );
    }

    const usedIds = new Set<string>();
    const now = new Date().toISOString();

    const nextSlides: VisualSlideState[] = planContent.slides.map((planned, idx) => {
      const previous = wf.slides[idx];
      let boundSlideId = planned.slideId ?? previous?.boundSlideId;
      if (boundSlideId && !authorizedDraft.slides.some(s => s.id === boundSlideId)) {
        throw new DocumentError(410, 'TARGET_DELETED', `规划引用的页面 ${boundSlideId} 在当前草稿中不存在`);
      }
      if (!boundSlideId && idx < authorizedDraft.slides.length) {
        // Automatically bind first blank slide (or matching positional authorized slide)
        const positional = authorizedDraft.slides[idx];
        if (positional && !usedIds.has(positional.id)) {
          boundSlideId = positional.id;
        }
      }
      if (boundSlideId) {
        if (usedIds.has(boundSlideId)) {
          throw new DocumentError(422, 'DUPLICATE_PLANNED_SLIDE', `design_plan 中重复绑定了同一页面 ${boundSlideId}`);
        }
        usedIds.add(boundSlideId);
      }

      const sameBound = Boolean(previous && boundSlideId && previous.boundSlideId === boundSlideId);
      const specChangedRequiresRereview =
        sameBound &&
        ((!previous!.planned.keySlide && planned.keySlide) ||
          (previous!.planned.notesRequirement.trim() !== planned.notesRequirement.trim() &&
            Boolean(planned.notesRequirement.trim())));

      return {
        planIndex: idx,
        ...(boundSlideId ? { boundSlideId } : {}),
        planned,
        status:
          sameBound && !specChangedRequiresRereview
            ? previous!.status
            : (sameBound && previous!.status !== 'planned') || Boolean(boundSlideId && touchedInDraft.has(boundSlideId))
              ? 'drafted'
              : 'planned',
        reworkCount: sameBound ? previous!.reworkCount : 0,
        ...(sameBound && previous!.latestRenderId ? { latestRenderId: previous!.latestRenderId } : {}),
        ...(sameBound && previous!.latestRenderSignature ? { latestRenderSignature: previous!.latestRenderSignature } : {}),
        ...(sameBound && !specChangedRequiresRereview && previous!.reviewedSignature
          ? { reviewedSignature: previous!.reviewedSignature }
          : {}),
        ...(sameBound && previous!.visionStatus ? { visionStatus: previous!.visionStatus } : {}),
        visualAccepted: sameBound && !specChangedRequiresRereview ? previous!.visualAccepted : false,
        ...(sameBound && !specChangedRequiresRereview && previous!.humanApproved
          ? {
              humanApproved: previous!.humanApproved,
              ...(previous!.humanApprovedSignature ? { humanApprovedSignature: previous!.humanApprovedSignature } : {}),
            }
          : {}),
        ...(sameBound && previous!.selectedVariantId ? { selectedVariantId: previous!.selectedVariantId } : {}),
        ...(sameBound && previous!.earlyAdoptedVariantId ? { earlyAdoptedVariantId: previous!.earlyAdoptedVariantId } : {}),
        ...(sameBound && previous!.comparedVariantIds ? { comparedVariantIds: previous!.comparedVariantIds } : {}),
        reviews: sameBound ? previous!.reviews : [],
        redesignHistory: sameBound ? previous!.redesignHistory : [],
        updatedAt: now,
      };
    });

    if (
      writtenExisting.some(prev => nextSlides[prev.planIndex]?.boundSlideId !== prev.boundSlideId) ||
      [...touchedInDraft].some(id => authorizedDraft.slides.some(s => s.id === id) && !usedIds.has(id))
    ) {
      throw new DocumentError(
        409,
        'CANNOT_DROP_WRITTEN_SLIDE',
        '不能通过修改 design_plan 删除、解绑或替换已写入草稿的页面来绕过逐页审阅',
      );
    }

    const builtSpec = buildDeckDesignSpec(planContent, authorizedDraft, { designMode: effectiveMode });
    const designSpec: DeckDesignSpec = {
      ...builtSpec,
      slides: builtSpec.slides.map((s, idx) =>
        nextSlides[idx]?.boundSlideId ? { ...s, slideId: nextSlides[idx].boundSlideId } : s,
      ),
    };

    wf.plan = planContent;
    wf.designSpec = designSpec;
    wf.slides = nextSlides;
    wf.overviewReview = null;
    wf.activeSlideIndex = computeActiveSlideIndex(wf, proposal.draft);
    pushStageEvent(
      wf,
      'art_direction',
      `已保存整稿视觉设计规划（共 ${planContent.slides.length} 页，目标：${planContent.goal.slice(0, 48)}）`,
      wf.activeSlideIndex,
      wf.slides[wf.activeSlideIndex]?.boundSlideId,
    );

    if (wf.blockMode && proposal.stream && !proposal.stream.blocks) {
      proposal.stream.blocks = createEmptyBlockState(now);
      await db.query('UPDATE proposals SET record=$2::jsonb WHERE id=$1', [proposal.id, proposal]);
    }
    await saveWorkflowRow(db, row, access.actor, '保存整稿设计规划');
    const activeSlideSpec = designSpec.slides[wf.activeSlideIndex] ?? null;
    const response = {
      draftId,
      deckId,
      designMode: wf.designMode,
      blockMode: Boolean(wf.blockMode),
      workflowVersion: row.version,
      activeSlideIndex: wf.activeSlideIndex,
      activeSlideTitle: wf.slides[wf.activeSlideIndex]?.planned.title,
      activeSlideId: wf.slides[wf.activeSlideIndex]?.boundSlideId ?? null,
      slideCount: wf.slides.length,
      designSpec,
      activeSlideSpec,
      citedPreferences: wf.citedPreferences,
      ...(wf.referenceProfile ? { referenceProfile: wf.referenceProfile } : {}),
      nextStep: wf.blockMode
        ? wf.designMode === 'studio' && wf.slides[wf.activeSlideIndex]?.planned.keySlide
          ? '当前关键页已启用语义分块模式：请先用 block_update 提交共用基础标题块（或直接用 slide_block_plan({ variants }) 规划 2 套平行候选分支），再用 block_update({ variantId }) 逐块构建两套版式骨架与主视觉象限实质不同的方案（禁止仅换色同位排版）、调用 slide_variant_compare 与 slide_variant_select，最后调用 slide_render 与 slide_design_review'
          : '当前已启用语义分块模式：请按 activeSlideSpec 的视觉节奏与分工立即调用 block_update（第一笔可同时传入本页 plan 与首个标题块 items）尽快提交真实可见标题块，再分区域逐块完成主视觉/正文/落款，随后调用 slide_render 与 slide_design_review'
        : wf.designMode === 'studio' && wf.slides[wf.activeSlideIndex]?.planned.keySlide
          ? '当前关键页请先调用 slide_variant_create 生成至少 2 个版式骨架实质不同的独立候选方案并对比选择，再调用 slide_render 与 slide_design_review'
          : '请绘制当前第 1 页草稿，随后调用 slide_render 获取真实 PNG 并提交 slide_design_review',
    };
    await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export async function getVisualWorkflow(deckId: string, draftId: string, access: Access) {
  await assertDeck(pool, deckId, access, 'read');
  const [row, draftRow] = await Promise.all([
    readWorkflowRow(pool, draftId, false),
    pool.query<{ draft: Deck | null; draft_version: number | null }>(
      "SELECT record->'draft' AS draft, (record->>'version')::int AS draft_version FROM proposals WHERE id=$1 AND deck_id=$2",
      [draftId, deckId],
    ),
  ]);
  if (!row || row.deck_id !== deckId) {
    throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到该草稿的视觉设计工作流记录');
  }
  if (access.agent && row.actor_id !== access.actor.id) {
    throw new DocumentError(403, 'DRAFT_SCOPE', '只能读取自己的视觉设计工作流');
  }
  const propMeta = draftRow.rows[0];
  const draftDeck = propMeta?.draft ? scopedDeck(parseDeck(propMeta.draft), access) : undefined;
  return summarizeVisualWorkflow(row.record, access.user.id, {
    allowedSlideIds: access.agent?.slideIds ?? null,
    draftDeck,
    draftVersion: propMeta?.draft_version ?? null,
  });
}

export async function listVisualWorkflows(deckId: string, access: Access) {
  await assertDeck(pool, deckId, access, 'read');
  const { rows } = await pool.query<{ record: VisualWorkflowRecord; draft: Deck | null; draft_version: number | null }>(
    `SELECT vw.record, p.record->'draft' AS draft, (p.record->>'version')::int AS draft_version
     FROM visual_workflows vw
     LEFT JOIN proposals p ON p.id = vw.draft_id AND p.deck_id = vw.deck_id
     WHERE vw.deck_id=$1
     ORDER BY vw.updated_at DESC
     LIMIT 20`,
    [deckId],
  );
  return {
    workflows: rows.map(r =>
      summarizeVisualWorkflow(r.record, access.user.id, {
        allowedSlideIds: access.agent?.slideIds ?? null,
        draftDeck: r.draft ? scopedDeck(parseDeck(r.draft), access) : undefined,
        draftVersion: r.draft_version ?? null,
      }),
    ),
  };
}

// ============================
// Real Image Rendering Tools
// ============================

async function resolveDeckForRender(
  deckId: string,
  access: Access,
  opts: { draftId?: string; proposalId?: string; versionId?: string },
): Promise<{ deck: Deck; proposal?: Proposal }> {
  const chosen = [opts.draftId, opts.proposalId, opts.versionId].filter(Boolean);
  if (chosen.length > 1) {
    throw new DocumentError(422, 'INVALID_RENDER_SOURCE', '请仅指定 draftId、proposalId 或 versionId 之一');
  }
  if (opts.draftId) {
    const proposal = await drafts.readDraft(deckId, opts.draftId, access);
    return { deck: proposal.draft, proposal };
  }
  if (opts.proposalId) {
    const proposal = await getProposal(opts.proposalId, access);
    if (proposal.deckId !== deckId) throw new DocumentError(403, 'WRONG_DECK', '提案不属于该文稿');
    return { deck: proposal.draft, proposal };
  }
  if (opts.versionId) {
    const v = await getVersion(deckId, opts.versionId, access);
    return { deck: v.deck };
  }
  return { deck: await getDeck(deckId, access) };
}

function validateWorkflowOverviewSlides(
  proposal: Proposal,
  wf: VisualWorkflowRecord,
  access: Access,
  requestedSlideIds?: string[],
): { plannedIds: string[]; orderedSlides: Slide[] } {
  if (!wf.plan || !wf.slides.length) {
    throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '缺少 design_plan，无法生成或审查整稿总览');
  }
  if (wf.designMode === 'studio' && !wf.slides.some(s => s.planned.keySlide)) {
    throw new DocumentError(
      422,
      'STUDIO_KEY_SLIDE_REQUIRED',
      '专业工作室模式 (studio) 必须至少规划并完成 1 个关键页 (keySlide=true)',
    );
  }
  for (let i = 0; i < wf.slides.length; i++) {
    const state = wf.slides[i];
    if (!isSlideReviewSatisfied(state, proposal.draft)) {
      throw new DocumentError(
        409,
        'SLIDE_REVIEW_INCOMPLETE',
        `第 ${i + 1} 页《${state.planned.title}》尚未完成单页看图审查，请先逐页完成 slide_design_review 再生成整稿总览`,
        { slideIndex: i },
      );
    }
    if (state.boundSlideId) {
      assertStudioKeySlideVariantsReady(wf, state, state.boundSlideId, { requireSelected: true });
      assertSlideBlocksReadyForReview(proposal, wf, state.boundSlideId, { requireComplete: true });
    }
  }
  const plannedIds = wf.slides.map(s => s.boundSlideId!).filter(Boolean);
  if (plannedIds.length !== wf.slides.length || new Set(plannedIds).size !== plannedIds.length) {
    throw new DocumentError(409, 'SLIDE_ORDER_MISMATCH', 'design_plan 页面绑定不完整或存在重复绑定');
  }
  const authorized = scopedDeck(proposal.draft, access);
  const authorizedIds = authorized.slides.map(s => s.id);
  if (
    authorizedIds.length !== plannedIds.length ||
    authorizedIds.some((id, idx) => id !== plannedIds[idx])
  ) {
    throw new DocumentError(
      409,
      'SLIDE_ORDER_MISMATCH',
      '草稿中的授权页面集合或顺序与 design_plan 规划顺序不一致，禁止遗漏授权页面或乱序总览',
    );
  }
  if (requestedSlideIds) {
    if (
      requestedSlideIds.length !== plannedIds.length ||
      new Set(requestedSlideIds).size !== requestedSlideIds.length ||
      requestedSlideIds.some((id, idx) => id !== plannedIds[idx])
    ) {
      throw new DocumentError(
        422,
        'INVALID_CONTACT_SHEET_SLIDES',
        '整稿总览必须按完整真实授权计划顺序包含全部页面，禁止使用单页子集、重复页面或反序冒充整稿总览',
      );
    }
  }
  const orderedSlides = plannedIds.map(id => {
    const found = authorized.slides.find(s => s.id === id);
    if (!found) throw new DocumentError(410, 'TARGET_DELETED', `草稿中找不到规划页面 ${id}`);
    return found;
  });
  return { plannedIds, orderedSlides };
}

export async function renderSlideTool(rawInput: unknown, access: Access) {
  const input = slideRenderRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);

  if (input.variantId) {
    if (!input.draftId) throw new DocumentError(422, 'DRAFT_REQUIRED', '渲染候选方案需提供 draftId');
    const proposal = await drafts.readDraft(input.deckId, input.draftId, access);
    const row = await readWorkflowRow(pool, input.draftId, false);
    if (row && access.agent) {
      assertAgentWorkflowActive(proposal, row.record, access);
    }
    const variant = row?.record.variantsBySlide[input.slideId]?.find(v => v.variantId === input.variantId);
    if (!variant) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到该候选方案');
    const snapshotBase = structuredClone(proposal.draft);
    const tempDeck: Deck = {
      ...snapshotBase,
      slides: snapshotBase.slides.some(s => s.id === input.slideId)
        ? snapshotBase.slides.map(s => (s.id === input.slideId ? variant.slideSnapshot : s))
        : [...snapshotBase.slides, variant.slideSnapshot],
    };
    const rendered = await renderVerifiedSlidePng(tempDeck, variant.slideSnapshot, { width: input.width });
    return {
      png: rendered.png,
      meta: {
        deckId: input.deckId,
        draftId: input.draftId,
        slideId: input.slideId,
        variantId: input.variantId,
        width: rendered.width,
        height: rendered.height,
        verificationRequired: false,
      },
    };
  }

  // When an Agent renders a draft slide, check if this draft uses a visual workflow (`fine` | `studio`).
  // Render from a single immutable snapshot FIRST, then transactionally register the challenge ONLY if
  // the draft version & visual signature still match that exact rendered snapshot.
  if (input.draftId && access.agent) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const currentProp = await drafts.readDraft(input.deckId, input.draftId, access);
      const existingRow = await readWorkflowRow(pool, input.draftId, false);
      const taskCfg = existingRow
        ? null
        : await taskVisualConfig(pool, currentProp.stream?.taskId ?? access.agent.taskId);
      const isVisualWorkflow =
        Boolean(existingRow) || (taskCfg !== null && (taskCfg.designMode === 'fine' || taskCfg.designMode === 'studio'));

      const snapshotDeck = structuredClone(currentProp.draft);
      const snapshotVersion = currentProp.version ?? 1;
      const snapshotSlide = snapshotDeck.slides.find(s => s.id === input.slideId);
      if (!snapshotSlide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');
      const snapshotSig = slideContentSignature(snapshotSlide, snapshotDeck);

      if (!isVisualWorkflow) {
        const rendered = await renderVerifiedSlidePng(snapshotDeck, snapshotSlide, { width: input.width });
        return {
          png: rendered.png,
          meta: {
            deckId: input.deckId,
            draftId: input.draftId,
            draftVersion: snapshotVersion,
            slideId: input.slideId,
            slideSignature: snapshotSig,
            width: rendered.width,
            height: rendered.height,
            verificationRequired: false,
          },
        };
      }

      if (existingRow) {
        assertAgentWorkflowActive(currentProp, existingRow.record, access);
      } else if (currentProp.status !== 'building') {
        throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已停止或关闭，Agent 不能继续渲染注册审查挑战');
      }

      const challenge = generateVisualChallenge();
      const candidateRenderId = uid('render');
      const rendered = await renderVerifiedSlidePng(snapshotDeck, snapshotSlide, {
        width: input.width,
        challenge,
      });

      const regResult = await transaction(async db => {
        const lockedProp = await drafts.lockDraft(db, input.deckId, input.draftId!, access);
        const row = await ensureWorkflowRowForDraft(db, lockedProp, access);
        if (!row) return { matched: false as const, noWorkflow: true as const };
        assertAgentWorkflowActive(lockedProp, row.record, access);
        const lockedSlide = lockedProp.draft.slides.find(s => s.id === input.slideId);
        if (!lockedSlide) throw new DocumentError(410, 'TARGET_DELETED', '草稿中找不到该页面');
        const lockedSig = slideContentSignature(lockedSlide, lockedProp.draft);
        if ((lockedProp.version ?? 1) !== snapshotVersion || lockedSig !== snapshotSig) {
          return { matched: false as const, noWorkflow: false as const };
        }

        // Supersede all older render challenges for this slide so ONLY the latest unconsumed renderId is valid
        for (const prevSec of Object.values(row.secrets.slideRenders)) {
          if (prevSec.slideId === input.slideId) {
            prevSec.superseded = true;
          }
        }
        row.secrets.slideRenders[candidateRenderId] = {
          id: candidateRenderId,
          slideId: input.slideId,
          signature: snapshotSig,
          draftVersion: snapshotVersion,
          code: challenge.code,
          shape: challenge.shape,
          failedAttempts: 0,
          consumed: false,
          superseded: false,
          createdAt: new Date().toISOString(),
        };
        const keys = Object.keys(row.secrets.slideRenders);
        if (keys.length > 60) {
          for (const k of keys.slice(0, keys.length - 60)) delete row.secrets.slideRenders[k];
        }

        const slideState = row.record.slides.find(s => s.boundSlideId === input.slideId);
        if (slideState) {
          slideState.latestRenderId = candidateRenderId;
          slideState.latestRenderSignature = snapshotSig;
          if (slideState.status === 'drafted' || slideState.status === 'rework_in_progress') {
            slideState.status = 'rendered';
          }
          pushStageEvent(
            row.record,
            'page_render',
            `已渲染第 ${slideState.planIndex + 1} 页《${slideState.planned.title}》实际 PNG，等待看图审查`,
            slideState.planIndex,
            input.slideId,
          );
        }
        await saveWorkflowRow(db, row, access.actor);
        return { matched: true as const };
      });

      if (regResult.matched) {
        return {
          png: rendered.png,
          meta: {
            renderId: candidateRenderId,
            deckId: input.deckId,
            draftId: input.draftId,
            draftVersion: snapshotVersion,
            slideId: input.slideId,
            slideSignature: snapshotSig,
            width: rendered.width,
            height: rendered.height,
            verificationRequired: true,
            verificationInstruction:
              '请直接观察所附 PNG 图像右上角深色校验角标中的几何图形（circle/triangle/square/diamond）与 4 位字符，在 slide_design_review 的 visualShape 与 visualCode 中回填；若当前环境无法查看图像像素，必须设 visionAvailable=false。',
          },
        };
      }
    }
    throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '渲染期间草稿发生并发修改，请重新调用 slide_render');
  }

  const { deck, proposal } = await resolveDeckForRender(input.deckId, access, input);
  const snapshotDeck = structuredClone(deck);
  const slide = snapshotDeck.slides.find(s => s.id === input.slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');
  const rendered = await renderVerifiedSlidePng(snapshotDeck, slide, { width: input.width });

  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      ...(input.draftId ? { draftId: input.draftId, draftVersion: proposal?.version } : {}),
      slideId: input.slideId,
      slideSignature: slideContentSignature(slide, snapshotDeck),
      width: rendered.width,
      height: rendered.height,
      verificationRequired: false,
    },
  };
}

export async function renderSlideRegionTool(rawInput: unknown, access: Access) {
  const input = slideRenderRegionRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);
  const { deck } = await resolveDeckForRender(input.deckId, access, input);
  const slide = deck.slides.find(s => s.id === input.slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面不存在');
  const rendered = await renderSlideRegionPng(
    deck,
    slide,
    { x: input.x, y: input.y, width: input.width, height: input.height },
    input.outputWidth,
  );
  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      ...(input.draftId ? { draftId: input.draftId } : {}),
      slideId: input.slideId,
      region: rendered.region,
      width: rendered.width,
      height: rendered.height,
    },
  };
}

export async function renderContactSheetTool(rawInput: unknown, access: Access) {
  const input = slidesContactSheetRequestSchema.parse(rawInput);
  if (input.slideIds) {
    if (new Set(input.slideIds).size !== input.slideIds.length) {
      throw new DocumentError(422, 'INVALID_CONTACT_SHEET_SLIDES', '缩略图总览不能包含重复页面');
    }
    for (const id of input.slideIds) assertSlide(access, id);
  }

  if (input.draftId && access.agent) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const currentProp = await drafts.readDraft(input.deckId, input.draftId, access);
      const existingRow = await readWorkflowRow(pool, input.draftId, false);
      const taskCfg = existingRow
        ? null
        : await taskVisualConfig(pool, currentProp.stream?.taskId ?? access.agent.taskId);
      const isVisualWorkflow =
        Boolean(existingRow) || (taskCfg !== null && (taskCfg.designMode === 'fine' || taskCfg.designMode === 'studio'));

      if (!isVisualWorkflow) {
        const snapshotDeck = structuredClone(currentProp.draft);
        const authorized = scopedDeck(snapshotDeck, access);
        const slides = input.slideIds?.length
          ? input.slideIds.map(id => {
              const found = authorized.slides.find(s => s.id === id);
              if (!found) throw new DocumentError(410, 'TARGET_DELETED', `页面 ${id} 不存在`);
              return found;
            })
          : authorized.slides;
        if (!slides.length) throw new DocumentError(410, 'TARGET_DELETED', '没有找到可渲染总览的页面');
        const rendered = await renderParallelContactSheetPng(snapshotDeck, slides, {
          columns: input.columns,
          thumbWidth: input.thumbWidth,
          title: `${snapshotDeck.title} · 共 ${slides.length} 页缩略图总览`,
        });
        return {
          png: rendered.png,
          meta: {
            deckId: input.deckId,
            draftId: input.draftId,
            draftVersion: currentProp.version,
            slideIds: slides.map(s => s.id),
            slideCount: slides.length,
            columns: rendered.columns,
            rows: rendered.rows,
            width: rendered.width,
            height: rendered.height,
            verificationRequired: false,
          },
        };
      }

      if (!existingRow) {
        throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '缺少 design_plan，无法生成整稿总览');
      }
      assertAgentWorkflowActive(currentProp, existingRow.record, access);

      const snapshotProp: Proposal = { ...currentProp, draft: structuredClone(currentProp.draft) };
      const snapshotVersion = snapshotProp.version ?? 1;
      const { plannedIds, orderedSlides } = validateWorkflowOverviewSlides(
        snapshotProp,
        existingRow.record,
        access,
        input.slideIds,
      );
      const snapshotSig = deckContentSignature(snapshotProp.draft, plannedIds);

      const challenge = generateVisualChallenge();
      const candidateSheetId = uid('sheet');
      const rendered = await renderParallelContactSheetPng(snapshotProp.draft, orderedSlides, {
        columns: input.columns,
        thumbWidth: input.thumbWidth,
        title: `${snapshotProp.draft.title} · 共 ${orderedSlides.length} 页缩略图总览`,
        challengeSvg: sheetWidth => renderVerificationBadgeSvg(challenge.code, challenge.shape, sheetWidth),
      });

      const regResult = await transaction(async db => {
        const lockedProp = await drafts.lockDraft(db, input.deckId, input.draftId!, access);
        const row = await ensureWorkflowRowForDraft(db, lockedProp, access);
        if (!row) return { matched: false as const };
        const wf = row.record;
        assertAgentWorkflowActive(lockedProp, wf, access);
        const lockedValidated = validateWorkflowOverviewSlides(lockedProp, wf, access, input.slideIds);
        const lockedSig = deckContentSignature(lockedProp.draft, lockedValidated.plannedIds);
        if ((lockedProp.version ?? 1) !== snapshotVersion || lockedSig !== snapshotSig) {
          return { matched: false as const };
        }

        // Supersede all previous contact sheet challenges so ONLY the latest unconsumed contactSheetId is valid
        for (const prevSec of Object.values(row.secrets.contactSheets)) {
          prevSec.superseded = true;
        }
        const now = new Date().toISOString();
        row.secrets.contactSheets[candidateSheetId] = {
          id: candidateSheetId,
          signature: snapshotSig,
          draftVersion: snapshotVersion,
          code: challenge.code,
          shape: challenge.shape,
          failedAttempts: 0,
          consumed: false,
          superseded: false,
          createdAt: now,
        };
        const keys = Object.keys(row.secrets.contactSheets);
        if (keys.length > 30) {
          for (const k of keys.slice(0, keys.length - 30)) delete row.secrets.contactSheets[k];
        }

        wf.latestContactSheet = {
          contactSheetId: candidateSheetId,
          draftSignature: snapshotSig,
          slideIds: plannedIds,
          width: rendered.width,
          height: rendered.height,
          createdAt: now,
        };
        pushStageEvent(wf, 'overview', `已生成 ${orderedSlides.length} 页真实缩略图总览，等待整稿节奏与一致性审查`);
        await saveWorkflowRow(db, row, access.actor);
        return { matched: true as const };
      });

      if (regResult.matched) {
        return {
          png: rendered.png,
          meta: {
            contactSheetId: candidateSheetId,
            deckId: input.deckId,
            draftId: input.draftId,
            draftVersion: snapshotVersion,
            draftSignature: snapshotSig,
            slideIds: plannedIds,
            slideCount: orderedSlides.length,
            columns: rendered.columns,
            rows: rendered.rows,
            width: rendered.width,
            height: rendered.height,
            verificationRequired: true,
            verificationInstruction:
              '请观察缩略图总览右上角校验角标的几何图形与 4 位字符，在 presentation_visual_review 中回填 visualShape 与 visualCode；若无法查看图像像素请设 visionAvailable=false。',
          },
        };
      }
    }
    throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '生成整稿总览期间草稿发生并发修改，请重新调用 slides_contact_sheet');
  }

  const { deck, proposal } = await resolveDeckForRender(input.deckId, access, input);
  const snapshotDeck = structuredClone(deck);
  const authorized = scopedDeck(snapshotDeck, access);
  const slides = input.slideIds?.length
    ? input.slideIds.map(id => {
        const found = authorized.slides.find(s => s.id === id);
        if (!found) throw new DocumentError(410, 'TARGET_DELETED', `页面 ${id} 不存在`);
        return found;
      })
    : authorized.slides;
  if (!slides.length) throw new DocumentError(410, 'TARGET_DELETED', '没有找到可渲染总览的页面');

  const rendered = await renderParallelContactSheetPng(snapshotDeck, slides, {
    columns: input.columns,
    thumbWidth: input.thumbWidth,
    title: `${snapshotDeck.title} · 共 ${slides.length} 页缩略图总览`,
  });

  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      ...(input.draftId ? { draftId: input.draftId, draftVersion: proposal?.version } : {}),
      slideIds: slides.map(s => s.id),
      slideCount: slides.length,
      columns: rendered.columns,
      rows: rendered.rows,
      width: rendered.width,
      height: rendered.height,
      verificationRequired: false,
    },
  };
}

export async function compareSlidesTool(rawInput: unknown, access: Access) {
  const input = slideCompareRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);
  if (input.againstSlideId) assertSlide(access, input.againstSlideId);

  const [rightSource, leftDeck] = await Promise.all([
    resolveDeckForRender(input.deckId, access, {
      draftId: input.draftId,
      proposalId: input.proposalId,
    }),
    input.againstVersionId
      ? getVersion(input.deckId, input.againstVersionId, access).then(v => v.deck)
      : getDeck(input.deckId, access),
  ]);
  const rightSlideId = input.againstSlideId ?? input.slideId;
  const rightSlide = rightSource.deck.slides.find(s => s.id === rightSlideId);
  if (!rightSlide) throw new DocumentError(410, 'TARGET_DELETED', '对比目标页面不存在');

  const leftSlide = leftDeck.slides.find(s => s.id === input.slideId) ?? rightSource.deck.slides.find(s => s.id === input.slideId);
  if (!leftSlide) throw new DocumentError(410, 'TARGET_DELETED', '基线页面不存在');

  const leftLabel = input.againstSlideId
    ? `页面 A · ${leftSlide.name}`
    : input.againstVersionId
      ? `历史版本 · ${leftSlide.name}`
      : `正式基线 · ${leftSlide.name}`;
  const rightLabel = input.againstSlideId
    ? `页面 B · ${rightSlide.name}`
    : input.draftId || input.proposalId
      ? `当前草稿 · ${rightSlide.name}`
      : `当前正式稿 · ${rightSlide.name}`;

  const rendered = await renderParallelComparisonPng(
    [
      { deck: leftDeck, slide: leftSlide, label: leftLabel },
      { deck: rightSource.deck, slide: rightSlide, label: rightLabel },
    ],
    input.thumbWidth,
  );
  const objectChanges = compareSlideObjects(leftDeck, rightSource.deck, leftSlide, rightSlide);

  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      slideId: input.slideId,
      ...(input.againstSlideId ? { againstSlideId: input.againstSlideId } : {}),
      ...(input.draftId ? { draftId: input.draftId } : {}),
      width: rendered.width,
      height: rendered.height,
      changedObjectCount: objectChanges.length,
      changes: objectChanges.slice(0, 20).map(c => ({
        objectId: c.id,
        name: c.name,
        status: c.status,
        fields: c.fields,
      })),
    },
  };
}

// ============================
// Variants & Slide Redesign
// ============================

function buildSlideSnapshotFromSpec(
  baseDeck: Deck,
  slideId: string,
  slideName: string,
  spec: {
    domain?: z.infer<typeof compositionDomainSchema>;
    compactPage?: z.infer<typeof compactPageSchema>;
    freeformPage?: z.infer<typeof freeformPageSpecSchema>;
  },
  seed: string,
): Slide {
  if (spec.compactPage) {
    const sandbox = newDeck('sandbox_deck', baseDeck.title, 'sandbox_slide');
    if (baseDeck.theme) sandbox.theme = structuredClone(baseDeck.theme);
    const { slideId: _ignored, ...cleanPage } = spec.compactPage;
    const planned = planSlideCreate(
      sandbox,
      {
        ...(spec.domain ? { domain: spec.domain } : {}),
        pages: [{ ...cleanPage, name: cleanPage.name ?? slideName }],
      },
      { seed },
    );
    const built = planned.deck.slides[0];
    return { ...structuredClone(built), id: slideId, name: cleanPage.name ?? slideName };
  }

  const freeform = spec.freeformPage!;
  const sandbox = newDeck('sandbox_deck', baseDeck.title, slideId);
  if (baseDeck.theme) sandbox.theme = structuredClone(baseDeck.theme);
  sandbox.slides[0].name = slideName;
  const ops: Operation[] = [];
  if (freeform.background) {
    ops.push({
      type: 'setBackground',
      slideId,
      background: freeform.background,
      followTheme: freeform.themeBackground ?? null,
    });
  }
  if (freeform.notes !== undefined) {
    ops.push({ type: 'setNotes', slideId, notes: freeform.notes });
  }
  const nonLines = freeform.elements.filter(e => e.type !== 'line');
  const lines = freeform.elements.filter(e => e.type === 'line');
  for (const element of [...nonLines, ...lines]) {
    ops.push({ type: 'addElement', slideId, element });
  }
  for (const grp of freeform.groups ?? []) {
    ops.push({
      type: 'groupElements',
      slideId,
      groupId: grp.id,
      name: grp.name,
      objectIds: grp.objectIds,
    });
  }
  if (freeform.layout) {
    ops.push({ type: 'setLayout', slideId, layout: freeform.layout });
  }
  if (!ops.length) return sandbox.slides[0];
  const applied = applyBatch(
    sandbox,
    { idempotencyKey: `var_${sha256(seed).slice(0, 20)}`, ops, readSet: dependenciesFor(sandbox, ops) },
    { actorRole: 'agent' },
  );
  return applied.deck.slides[0];
}

export async function createSlideVariantsTool(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '候选方案创建由 Agent 调用');
  if (access.agent.objectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部任务不能替换整页候选方案');
  }
  const input = slideVariantCreateRequestSchema.parse(rawInput);
  if (input.slideId) assertSlide(access, input.slideId);
  if (input.selectVariantIndex !== undefined && input.selectVariantIndex >= input.variants.length) {
    throw new DocumentError(422, 'INVALID_VARIANT_INDEX', 'selectVariantIndex 超出 variants 数量');
  }
  const requestHash = sha256({ tool: 'slide_variant_create', input });

  return transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    const row = await ensureWorkflowRowForDraft(db, proposal, access);
    if (!row || !row.record.plan) {
      throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '创建页面候选方案前请先提交 design_plan');
    }
    const wf = row.record;
    assertAgentWorkflowActive(proposal, wf, access);
    if (wf.blockMode) {
      throw new DocumentError(
        409,
        'BLOCK_PROTOCOL_REQUIRED',
        '当前草稿已启用语义分块创作模式，禁止使用 slide_variant_create 一次性生成两份完整候选；请用 slide_block_plan({ variants }) 规划两套平行候选并用 block_update({ variantId }) 逐块独立构建',
      );
    }

    const firstUnchecked = computeActiveSlideIndex(wf, proposal.draft);
    const targetPlanIndex =
      input.planIndex ??
      (input.slideId
        ? wf.slides.findIndex(s => s.boundSlideId === input.slideId || s.planned.slideId === input.slideId)
        : firstUnchecked);
    const resolvedIdx = targetPlanIndex >= 0 ? targetPlanIndex : firstUnchecked;
    if (resolvedIdx > firstUnchecked) {
      throw new DocumentError(
        409,
        'PREVIOUS_SLIDE_REVIEW_REQUIRED',
        `第 ${firstUnchecked + 1} 页尚未完成看图审查，不能提前创建第 ${resolvedIdx + 1} 页候选方案`,
      );
    }

    const slideState = wf.slides[resolvedIdx];
    if (!slideState) throw new DocumentError(422, 'INVALID_SLIDE_INDEX', '目标页超出 design_plan 范围');

    let targetSlideId = input.slideId ?? slideState.boundSlideId;
    if (!targetSlideId) {
      targetSlideId = uid('slide');
    }
    assertSlide(access, targetSlideId);

    let activeRow = row;
    let activeWf = activeRow.record;
    let activeSlideState = activeWf.slides[resolvedIdx];

    // Ensure the slide shell exists in proposal.draft if it's a newly added slide in whole-deck scope
    if (!proposal.draft.slides.some(s => s.id === targetSlideId)) {
      const addOp: Operation = {
        type: 'addSlide',
        slideId: targetSlideId,
        name: activeSlideState.planned.title.slice(0, 100),
      };
      await drafts.applyDraftUpdate(
        db,
        input.deckId,
        input.draftId,
        {
          expectedVersion: proposal.version!,
          idempotencyKey: `var_shell_${sha256(input.idempotencyKey).slice(0, 20)}`,
          label: `创建第 ${resolvedIdx + 1} 页画布准备多方案对比`,
          phase: 'planning',
          readSet: [{ targetId: proposal.draft.id, field: 'slides', version: proposal.draft.fieldVersions.slides }],
          ops: [addOp],
        },
        access,
        proposal,
      );
      activeRow = (await readWorkflowRow(db, input.draftId, true))!;
      activeWf = activeRow.record;
      activeSlideState = activeWf.slides[resolvedIdx];
    }
    activeSlideState.boundSlideId = targetSlideId;

    if (
      activeWf.designMode === 'studio' &&
      activeSlideState.planned.keySlide &&
      input.selectVariantIndex !== undefined
    ) {
      throw new DocumentError(
        409,
        'VARIANT_COMPARE_REQUIRED',
        '专业模式下关键页必须先调用 slide_variant_compare 并排对比至少 2 个不同候选方案后，再调用 slide_variant_select 选用方案',
      );
    }

    const existingVariants = activeWf.variantsBySlide[targetSlideId] ?? [];
    const seenFingerprints = new Set(existingVariants.map(variantFingerprintOf));
    const formalBaseReadSet = await captureFormalSlideBaselineDeps(db, input.deckId, targetSlideId);
    const now = new Date().toISOString();
    const createdVariants: SlideVariantRecord[] = [];
    for (let i = 0; i < input.variants.length; i++) {
      const item = input.variants[i];
      const variantId = `var_${sha256(`${input.draftId}:${input.idempotencyKey}:${i}`).slice(0, 16)}`;
      const snapshot = buildSlideSnapshotFromSpec(
        proposal.draft,
        targetSlideId,
        activeSlideState.planned.title.slice(0, 100),
        item,
        `${variantId}:seed`,
      );
      const contentFingerprint = slideVisualContentFingerprint(snapshot);
      if (seenFingerprints.has(contentFingerprint)) {
        throw new DocumentError(
          422,
          'DUPLICATE_VARIANT_CONTENT',
          `候选方案《${item.label}》与当前页其他候选方案的内容与构图完全相同（相同候选不计），请提供在构图焦点、版式或图形上可区分的独立方案`,
        );
      }
      seenFingerprints.add(contentFingerprint);

      // Validate asset permissions for any image assets referenced by the variant
      const assetOps: Operation[] = snapshot.elements
        .filter(e => Boolean(e.assetId))
        .map(e => ({ type: 'addElement' as const, slideId: targetSlideId!, element: e }));
      if (assetOps.length) await checkAssets(db, assetOps, access);

      const stacked = detectStackedCards(snapshot);
      if (stacked.count > 0 && stacked.reason?.includes('遮挡')) {
        throw new DocumentError(422, 'STACKED_CARDS_REJECTED', `候选方案《${item.label}》存在堆叠卡片问题：${stacked.reason}`);
      }

      const hardCheck = evaluateSlideHardCheck(proposal.draft, snapshot, activeSlideState.planned, measurePreviewText);
      createdVariants.push({
        variantId,
        slideId: targetSlideId,
        label: item.label,
        rationale: item.rationale,
        sourceKind: item.compactPage ? 'compact' : 'freeform',
        contentFingerprint,
        slideSnapshot: snapshot,
        hardCheck,
        ...(formalBaseReadSet ? { formalBaseReadSet } : {}),
        createdAt: now,
      });
    }

    const updatedVariantsList = [...(activeWf.variantsBySlide[targetSlideId] ?? []), ...createdVariants].slice(-6);
    activeWf.variantsBySlide[targetSlideId] = updatedVariantsList;

    let appliedVariantId: string | null = null;
    if (input.selectVariantIndex !== undefined) {
      assertSlideHasNoLockedBlocksForReplacement(proposal, targetSlideId);
      const chosen = createdVariants[input.selectVariantIndex];
      const prefix = `vsel_${sha256(`${input.idempotencyKey}:sel`).slice(0, 12)}`;
      const replacement = replaceSlideContentOps(proposal.draft, targetSlideId, chosen.slideSnapshot, prefix);
      if (replacement.ops.length > 0) {
        await drafts.applyDraftUpdate(
          db,
          input.deckId,
          input.draftId,
          {
            expectedVersion: proposal.version!,
            idempotencyKey: `vsel_upd_${sha256(input.idempotencyKey).slice(0, 20)}`,
            label: `应用第 ${resolvedIdx + 1} 页候选方案：${chosen.label}`,
            phase: 'editing',
            readSet: replacement.readSet,
            ops: replacement.ops,
          },
          access,
          proposal,
        );
        activeRow = (await readWorkflowRow(db, input.draftId, true))!;
        activeWf = activeRow.record;
        activeSlideState = activeWf.slides[resolvedIdx];
      }
      activeWf.variantsBySlide[targetSlideId] = updatedVariantsList;
      activeSlideState.selectedVariantId = chosen.variantId;
      activeSlideState.status = 'drafted';
      appliedVariantId = chosen.variantId;
    }

    pushStageEvent(
      activeWf,
      'art_direction',
      `已为第 ${resolvedIdx + 1} 页《${activeSlideState.planned.title}》生成 ${createdVariants.length} 个可渲染候选方案`,
      resolvedIdx,
      targetSlideId,
    );
    await saveWorkflowRow(db, activeRow, access.actor);

    const response = {
      deckId: input.deckId,
      draftId: input.draftId,
      draftVersion: proposal.version,
      slideId: targetSlideId,
      planIndex: resolvedIdx,
      selectedVariantId: appliedVariantId ?? activeSlideState.selectedVariantId ?? null,
      variants: createdVariants.map(v => ({
        variantId: v.variantId,
        label: v.label,
        rationale: v.rationale,
        sourceKind: v.sourceKind,
        elementCount: v.slideSnapshot.elements.length,
        hardScoreCap: v.hardCheck.hardScoreCap,
        hardPassed: v.hardCheck.passed,
        findings: v.hardCheck.findings,
      })),
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export async function compareSlideVariantsTool(rawInput: unknown, access: Access) {
  const input = slideVariantCompareRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);
  const [proposal, row] = await Promise.all([
    drafts.readDraft(input.deckId, input.draftId, access),
    readWorkflowRow(pool, input.draftId, false),
  ]);
  if (!row) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉设计工作流');
  if (access.agent) {
    if (row.actor_id !== access.actor.id) {
      throw new DocumentError(403, 'DRAFT_SCOPE', '只能对比自己草稿的候选方案');
    }
    assertAgentWorkflowActive(proposal, row.record, access);
  }

  const all = row.record.variantsBySlide[input.slideId] ?? [];
  const selected = input.variantIds?.length
    ? input.variantIds.map(id => {
        const found = all.find(v => v.variantId === id);
        if (!found) throw new DocumentError(404, 'VARIANT_NOT_FOUND', `找不到候选方案 ${id}`);
        return found;
      })
    : all.slice(-4);

  if (selected.length < 2) {
    throw new DocumentError(422, 'INSUFFICIENT_VARIANTS', '至少需要 2 个候选方案才能进行并排渲染对比');
  }
  if (distinctVariantsOf(selected).length < 2) {
    throw new DocumentError(
      422,
      'DUPLICATE_VARIANT_CONTENT',
      '参与对比的候选方案内容构图完全相同（相同候选不计），至少需要 2 个内容可区分的候选方案才能对比',
    );
  }

  const baseDraft = proposal.draft;
  const hasTargetSlide = baseDraft.slides.some(s => s.id === input.slideId);
  const items = selected.map((v, i) => ({
    deck: {
      ...baseDraft,
      slides: hasTargetSlide
        ? baseDraft.slides.map(s => (s.id === input.slideId ? v.slideSnapshot : s))
        : [...baseDraft.slides, v.slideSnapshot],
    },
    slide: v.slideSnapshot,
    label: `方案 ${String.fromCharCode(65 + i)} · ${v.label} (硬检查 ${v.hardCheck.hardScoreCap})`,
  }));

  const rendered = await renderParallelComparisonPng(items, input.thumbWidth);

  const perm = await deckAccess(pool, input.deckId, access);
  if (access.agent || perm.canEdit) {
    await transaction(async db => {
      const lockedRow = await readWorkflowRow(db, input.draftId, true);
      if (!lockedRow) return;
      const targetState = lockedRow.record.slides.find(s => s.boundSlideId === input.slideId);
      if (!targetState) return;
      const prevCompared = new Set(targetState.comparedVariantIds ?? []);
      let added = false;
      for (const v of selected) {
        if (!prevCompared.has(v.variantId)) {
          prevCompared.add(v.variantId);
          added = true;
        }
      }
      if (added) {
        targetState.comparedVariantIds = [...prevCompared];
        pushStageEvent(
          lockedRow.record,
          access.agent ? 'art_direction' : 'human_review',
          `已并排渲染对比第 ${targetState.planIndex + 1} 页 ${selected.length} 个候选方案`,
          targetState.planIndex,
          input.slideId,
        );
        await saveWorkflowRow(db, lockedRow, access.actor);
      }
    });
  }

  const latestRow = (await readWorkflowRow(pool, input.draftId, false)) ?? row;
  const slideState = latestRow.record.slides.find(s => s.boundSlideId === input.slideId);
  const resolvedSpec = resolveWorkflowDesignSpec(latestRow.record, scopedDeck(baseDraft, access));
  const skeletonComparison = compareVariantSkeletons(
    input.slideId,
    selected.map(v => ({ variantId: v.variantId, label: v.label, slide: v.slideSnapshot })),
    {
      domainProfile: resolvedSpec?.domainProfile,
      isCoverSlide: slideState?.planIndex === 0,
    },
  );

  return {
    png: rendered.png,
    meta: {
      deckId: input.deckId,
      draftId: input.draftId,
      slideId: input.slideId,
      selectedVariantId: slideState?.selectedVariantId ?? null,
      width: rendered.width,
      height: rendered.height,
      skeletonComparison,
      ...(skeletonComparison.status === 'similar_skeleton'
        ? {
            differentiationWarning: skeletonComparison.summary,
            differentiationSuggestions: skeletonComparison.suggestions,
          }
        : {}),
      variants: selected.map(v => ({
        variantId: v.variantId,
        label: v.label,
        rationale: v.rationale,
        hardScoreCap: v.hardCheck.hardScoreCap,
        hardPassed: v.hardCheck.passed,
        whitespaceRatio: v.hardCheck.metrics.whitespaceRatio,
        findings: v.hardCheck.findings,
      })),
    },
  };
}

/**
 * Select and apply a saved variant into the draft proposal (NEVER commits directly to formal deck!).
 * Supports both Agent MCP (`building` draft) and authorized Web Editor (`building`, `pending`, or `stopped` draft).
 */
export async function selectSlideVariant(rawInput: unknown, access: Access) {
  const input = slideVariantSelectRequestSchema.parse(rawInput);
  if (access.agent) assertSlide(access, input.slideId);
  const requestHash = sha256({ tool: 'slide_variant_select', input });

  return transaction(async db => {
    await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [input.deckId]);
    const deckPerm = await assertDeck(db, input.deckId, access, 'edit', true);
    const propRow = (
      await db.query<{ record: Proposal }>(
        'SELECT p.record FROM proposals p JOIN proposal_streams s ON s.proposal_id=p.id WHERE p.id=$1 AND p.deck_id=$2 FOR UPDATE OF p,s',
        [input.draftId, input.deckId],
      )
    ).rows[0];
    if (!propRow) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到对应增量草稿');
    const proposal = propRow.record;
    if (access.agent && proposal.actor.id !== access.actor.id) {
      throw new DocumentError(403, 'DRAFT_SCOPE', '只能选择自己草稿的候选方案');
    }
    if (!access.agent && !deckPerm.canManage && proposal.stream?.ownerId !== access.user.id) {
      throw new DocumentError(403, 'FORBIDDEN', '只能调整自己发起的任务草稿候选，管理者可管理全部草稿');
    }

    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    if (input.expectedVersion !== undefined && proposal.version !== input.expectedVersion) {
      throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿版本已更新，请刷新后重新选择候选方案', {
        expectedVersion: input.expectedVersion,
        actualVersion: proposal.version,
      });
    }

    const row = await readWorkflowRow(db, input.draftId, true);
    if (!row) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉设计工作流');
    if (access.agent) {
      if (access.agent.objectIds?.length) {
        throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部任务不能整页切换候选方案');
      }
      assertAgentWorkflowActive(proposal, row.record, access);
    }

    const variant = row.record.variantsBySlide[input.slideId]?.find(v => v.variantId === input.variantId);
    if (!variant) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到所选候选方案');

    assertVariantHasVisibleContent(variant, proposal.stream?.blocks);
    await assertVariantFormalBaselineFresh(db, input.deckId, variant);
    assertSlideHasNoLockedBlocksForReplacement(proposal, input.slideId);
    if (access.agent) {
      assertVariantBlocksComplete(proposal, input.slideId, input.variantId, variant.slideSnapshot);
    }

    const initialSlideState = row.record.slides.find(s => s.boundSlideId === input.slideId);
    if (initialSlideState) {
      assertStudioKeySlideVariantsReady(row.record, initialSlideState, input.slideId, {
        choosingVariantId: input.variantId,
        requireSelected: false,
      });
    }

    // Never forge an unrestricted agent (`slideIds: null`)! Strictly enforce the original agent credential's authorized scope.
    const originAgentAccess = access.agent ? access : await proposalAgentAccess(db, proposal.actor);
    if (!originAgentAccess?.agent) {
      throw new DocumentError(403, 'AGENT_REQUIRED', '草稿缺少有效的原 Agent 授权记录');
    }
    assertSlide(originAgentAccess, input.slideId);
    if (originAgentAccess.agent.objectIds?.length) {
      throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '原任务仅授权所选对象局部编辑，不能整页切换候选方案');
    }

    const prefix = `vsel_${sha256(`${input.idempotencyKey}:${input.variantId}`).slice(0, 12)}`;
    const storage = await readBlockStorage(db, input.draftId);

    if (proposal.status === 'building') {
      const replacement = replaceSlideContentOps(proposal.draft, input.slideId, variant.slideSnapshot, prefix);
      if (replacement.ops.length > 0) {
        await drafts.applyDraftUpdate(
          db,
          input.deckId,
          input.draftId,
          {
            expectedVersion: proposal.version!,
            idempotencyKey: `vsel_${sha256(input.idempotencyKey).slice(0, 22)}`,
            label: `切换采用候选方案：${variant.label}`,
            phase: 'editing',
            readSet: replacement.readSet,
            ops: replacement.ops,
          },
          originAgentAccess,
          proposal,
          {
            allowControlOverride: !access.agent,
            viaBlockProtocol: true,
            countGroup: Boolean(access.agent) || (proposal.stream?.groups ?? 0) === 0,
            beforeSave: p => {
              syncBlocksOnVariantMaterialized(
                p,
                storage,
                input.slideId,
                variant.variantId,
                variant.slideSnapshot,
                replacement.createdElementIds,
                { retireOthers: !access.agent },
              );
            },
          },
        );
        await saveBlockStorage(db, input.draftId, storage);
      } else if (proposal.stream?.blocks) {
        syncBlocksOnVariantMaterialized(
          proposal,
          storage,
          input.slideId,
          variant.variantId,
          variant.slideSnapshot,
          replacement.createdElementIds,
          { retireOthers: !access.agent },
        );
        await saveBlockStorage(db, input.draftId, storage);
        await drafts.saveDraftProposal(db, proposal, 'proposal.progress', input.slideId);
      }
    } else if (proposal.status === 'pending' || proposal.status === 'stopped') {
      if (access.agent) {
        throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已结束生成，请由用户在网页界面切换候选方案');
      }
      // Human editor switching variant on a pending/stopped draft: validate original agent scope & update proposal draft ONLY!
      const formalDeck: Deck = parseDeck(
        (await db.query('SELECT state FROM decks WHERE id=$1', [input.deckId])).rows[0].state,
      );
      const currentEvaluated = proposal.ops.length
        ? applyBatch(
            formalDeck,
            { idempotencyKey: `${proposal.id}_base`, ops: proposal.ops, readSet: proposal.readSet },
            { actorRole: 'agent' },
          ).deck
        : formalDeck;
      const replacement = replaceSlideContentOps(currentEvaluated, input.slideId, variant.slideSnapshot, prefix);
      const combinedOps = [...proposal.ops, ...replacement.ops];
      const nextReadSet = drafts.canonicalReads(formalDeck, proposal.readSet, replacement.readSet, combinedOps);
      await assertAgentOps(db, input.deckId, originAgentAccess, combinedOps, formalDeck);
      assertAgentReadSet(formalDeck, originAgentAccess, nextReadSet);
      await checkAssets(db, combinedOps, originAgentAccess);
      const reapplied = combinedOps.length
        ? applyBatch(
            formalDeck,
            { idempotencyKey: `${proposal.id}_vsel`, ops: combinedOps, readSet: nextReadSet },
            { actorRole: 'agent' },
          )
        : { deck: formalDeck, details: [] };
      await guardQualityTask(db, proposal.actor.id, formalDeck, reapplied.deck);
      proposal.ops = combinedOps;
      proposal.readSet = nextReadSet;
      proposal.draft = reapplied.deck;
      proposal.details = reapplied.details;
      proposal.warnings = layoutWarnings(reapplied.deck, measurePreviewText);
      proposal.reviewRequired = true;
      proposal.baseRevision = formalDeck.revision;
      proposal.version = (proposal.version ?? 1) + 1;
      proposal.updatedAt = new Date().toISOString();
      if (proposal.stream) {
        proposal.stream.baseRevision = formalDeck.revision;
        proposal.stream.label = `用户已切换候选方案：${variant.label}（待确认应用正式稿）`;
      }
      syncBlocksOnVariantMaterialized(
        proposal,
        storage,
        input.slideId,
        variant.variantId,
        variant.slideSnapshot,
        replacement.createdElementIds,
        { retireOthers: true },
      );
      await saveBlockStorage(db, input.draftId, storage);
      await db.query('UPDATE proposals SET record=$2 WHERE id=$1', [proposal.id, proposal]);
      await appendEvent(db, input.deckId, 'proposal.progress', access.actor, {
        proposalId: proposal.id,
        status: proposal.status,
        version: proposal.version,
        label: proposal.stream?.label,
        proposal,
      });
    } else {
      throw new DocumentError(409, 'PROPOSAL_CLOSED', '该提案已应用、拒绝或冲突，不能再切换草稿候选');
    }

    // Re-read workflow row in case applyDraftUpdate modified it
    const latestRow = (await readWorkflowRow(db, input.draftId, true))!;
    const slideState = latestRow.record.slides.find(s => s.boundSlideId === input.slideId);
    if (slideState) {
      slideState.selectedVariantId = variant.variantId;
      if (!access.agent) {
        slideState.visualAccepted = false;
        latestRow.record.overviewReview = null;
        latestRow.record.humanReviewRequired = true;
        const updatedSlide = proposal.draft.slides.find(s => s.id === input.slideId);
        if (updatedSlide && proposal.status === 'building') {
          const sig = slideContentSignature(updatedSlide, proposal.draft);
          slideState.humanApproved = true;
          slideState.humanApprovedSignature = sig;
          slideState.reviewedSignature = sig;
          slideState.status = 'passed';
        } else {
          slideState.humanApproved = false;
          delete slideState.humanApprovedSignature;
          delete slideState.reviewedSignature;
          slideState.status = 'drafted';
        }
      }
      if (latestRow.record.overviewReview) {
        const currentDeckSig = deckContentSignature(
          proposal.draft,
          latestRow.record.slides.map(s => s.boundSlideId).filter((x): x is string => Boolean(x)),
        );
        if (latestRow.record.overviewReview.draftSignature !== currentDeckSig) {
          latestRow.record.overviewReview = null;
        }
      }
      pushStageEvent(
        latestRow.record,
        access.agent ? 'art_direction' : 'human_review',
        `${access.agent ? 'Agent' : '用户'}选定候选方案《${variant.label}》写入待审草稿`,
        slideState.planIndex,
        input.slideId,
      );
    }
    await saveWorkflowRow(db, latestRow, access.actor);

    const response = {
      deckId: input.deckId,
      draftId: input.draftId,
      slideId: input.slideId,
      selectedVariantId: variant.variantId,
      label: variant.label,
      draftVersion: proposal.version,
      proposalStatus: proposal.status,
      committedToFormalDeck: false,
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export async function redesignSlideTool(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'slide_redesign 由 Agent 调用');
  if (access.agent.objectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '所选对象局部任务不能整页重设计');
  }
  const input = slideRedesignRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);
  const requestHash = sha256({ tool: 'slide_redesign', input });

  return transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    if (input.expectedVersion !== undefined && proposal.version !== input.expectedVersion) {
      throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿已更新，请重新读取最新草稿版本', {
        expectedVersion: input.expectedVersion,
        actualVersion: proposal.version,
      });
    }

    const preRow = await ensureWorkflowRowForDraft(db, proposal, access);
    if (preRow?.record.blockMode) {
      throw new DocumentError(
        409,
        'BLOCK_PROTOCOL_REQUIRED',
        '当前草稿已启用语义分块创作模式，禁止使用整页 slide_redesign 覆盖整页；请针对需返工的语义块调用 block_update({ action: "redesign", blockId, ... }) 局部重设计',
      );
    }
    assertSlideHasNoLockedBlocksForReplacement(proposal, input.slideId);

    await guardDraftWriteGate(
      db,
      input.deckId,
      proposal,
      [{ type: 'setNotes', slideId: input.slideId, notes: '' }],
      access,
      { toolName: 'slide_redesign' },
    );

    const existingSlide = proposal.draft.slides.find(s => s.id === input.slideId);
    if (!existingSlide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面在草稿中不存在');

    const snapshot = buildSlideSnapshotFromSpec(
      proposal.draft,
      input.slideId,
      existingSlide.name,
      input,
      `${input.draftId}:${input.idempotencyKey}:redesign`,
    );
    const stacked = detectStackedCards(snapshot);
    if (stacked.count > 0 && stacked.reason?.includes('遮挡')) {
      throw new DocumentError(422, 'STACKED_CARDS_REJECTED', `重设计方案存在堆叠遮挡卡片：${stacked.reason}`);
    }

    const prefix = `rds_${sha256(input.idempotencyKey).slice(0, 12)}`;
    const replacement = replaceSlideContentOps(proposal.draft, input.slideId, snapshot, prefix);
    await assertAgentOps(db, input.deckId, access, replacement.ops, proposal.draft);
    assertAgentReadSet(proposal.draft, access, replacement.readSet);
    await checkAssets(db, replacement.ops, access);

    const simulated = applyBatch(
      proposal.draft,
      { idempotencyKey: `sim_${prefix}`, ops: replacement.ops, readSet: replacement.readSet },
      { actorRole: 'agent' },
    ).deck;
    await guardQualityTask(db, access.actor.id, proposal.draft, simulated);

    const summary = await drafts.applyDraftUpdate(
      db,
      input.deckId,
      input.draftId,
      {
        expectedVersion: proposal.version!,
        idempotencyKey: `rds_upd_${sha256(input.idempotencyKey).slice(0, 20)}`,
        label: `整页重设计 (${existingSlide.name})：${input.reason.slice(0, 80)}`,
        phase: 'editing',
        readSet: replacement.readSet,
        ops: replacement.ops,
      },
      access,
      proposal,
    );

    const row = await readWorkflowRow(db, input.draftId, true);
    if (row) {
      const slideState = row.record.slides.find(s => s.boundSlideId === input.slideId);
      if (slideState) {
        slideState.redesignHistory.push({ reason: input.reason, at: new Date().toISOString() });
        pushStageEvent(
          row.record,
          'rework',
          `已重设计第 ${slideState.planIndex + 1} 页《${slideState.planned.title}》：${input.reason.slice(0, 60)}`,
          slideState.planIndex,
          input.slideId,
        );
      }
      await saveWorkflowRow(db, row, access.actor);
    }

    const response = {
      ...summary,
      slideId: input.slideId,
      createdElementIds: replacement.createdElementIds,
      committedToFormalDeck: false,
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

// ============================
// Visual Design Reviews
// ============================

function hasNegativeVisualAdmission(text: string): boolean {
  const cleaned = text.replace(
    /(?:不|无|未见|没有|避免了?|消除了?|告别了?|拒绝了?)(?:[^，。；,.!?！？]{0,6}?)(?:缺乏创意|创意不足|缺少创意|毫无创意|千篇一律|同面积色块|均分色块|堆叠卡片|卡片堆砌|单调|呆板)/g,
    ' ',
  );
  return /缺乏创意|创意不足|缺少创意|毫无创意|创意平平|创意偏弱|千篇一律|同面积色块|两个色块|两块色块|均分色块|堆叠卡片|卡片堆砌|单调呆板|版式呆板|视觉平庸|视觉证据未通过|证据未通过/.test(
    cleaned,
  );
}

function collectSlideReviewQualityRejections(
  scores: SlideReviewScores,
  critique: string,
  evidence: string[],
  hardCheck: SlideHardCheckResult,
): { qualityFailures: string[]; reworkSuggestions: string[] } {
  const qualityFailures: string[] = [];
  const suggestions = new Set<string>(hardCheck.reworkSuggestions ?? []);

  if (scores.creativity < 6) {
    qualityFailures.push(`创意分偏低 (${scores.creativity}/10 < 6)`);
    suggestions.add(
      '创意与主视觉张力不足：请用 slide_redesign 打破常规等面积色块或平铺文字框，采用 65:35 非对称焦点舞台、editorial 版式或自由矢量图形锚点。',
    );
  }
  if (scores.graphics < 9) {
    qualityFailures.push(`图形分偏低 (${scores.graphics}/15 < 9)`);
    suggestions.add('图形表达薄弱：请引入原生关系流程图 (diagram_create)、原生数据图表或自定义矢量路径，替代纯矩形底框。');
  }
  if (scores.composition < 9) {
    qualityFailures.push(`构图分偏低 (${scores.composition}/15 < 9)`);
    suggestions.add('构图比例欠佳：请拉开主次元素面积对比与呼吸留白，避免平分画布。');
  }
  if (scores.hierarchy < 9) {
    qualityFailures.push(`层级分偏低 (${scores.hierarchy}/15 < 9)`);
    suggestions.add('阅读层级不突出：请强化核心结论标题字号与明度反差，弱化辅助背景色块。');
  }
  if (scores.expression < 12) {
    qualityFailures.push(`表达分偏低 (${scores.expression}/20 < 12)`);
    suggestions.add('核心论点表达不聚焦：请提炼单一明确结论作为视觉中心。');
  }
  if (hasNegativeVisualAdmission(`${critique}；${evidence.join('；')}`)) {
    qualityFailures.push('审查意见或视觉证据明确指出缺乏创意、同面积色块或卡片堆砌缺陷，禁止放行');
    suggestions.add(
      '针对审查指出的缺乏创意或同面积色块/方卡片倾向：必须使用 slide_redesign 重构版面构图焦点，禁止带病放行。',
    );
  }

  return {
    qualityFailures,
    reworkSuggestions: [...suggestions],
  };
}

function verifyVisualChallengeOrThrow(
  secret: ChallengeSecret | undefined,
  expectedLatestId: string | undefined,
  currentSignature: string,
  idempotencyKey: string,
  requestHash: string,
  visionAvailable: boolean,
  visualCode: string | undefined,
  visualShape: VerificationShape | undefined,
  staleErrorCode: string,
  staleMessage: string,
): VisionStatus {
  if (!secret) {
    throw new DocumentError(422, 'RENDER_REQUIRED', '提交视觉审查前必须先渲染当前最新页面或总览图');
  }
  const prevFailedHash = secret.failedAttemptsByKey?.[idempotencyKey];
  if (prevFailedHash && prevFailedHash !== requestHash) {
    throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一工作流请求编号携带了不同参数');
  }
  if (secret.signature !== currentSignature) {
    throw new DocumentError(409, staleErrorCode, staleMessage);
  }
  if (secret.consumed) {
    throw new DocumentError(
      409,
      'RENDER_CHALLENGE_CONSUMED',
      '该渲染校验码已消费使用，不能重复复用；如需重新提交审查请先重新渲染获取最新 PNG',
    );
  }
  if (secret.superseded || (expectedLatestId && secret.id !== expectedLatestId)) {
    throw new DocumentError(
      409,
      'RENDER_CHALLENGE_SUPERSEDED',
      '仅最新未消费的对应页面或总览校验码可用，旧渲染校验码已被新渲染替代，请使用最新一次渲染返回的编号',
    );
  }
  if (!prevFailedHash && (secret.expired || secret.failedAttempts >= 2)) {
    throw new DocumentError(
      422,
      'RENDER_CHALLENGE_EXPIRED',
      '该渲染校验码已多次校验失败而失效，请重新调用渲染工具刷新获取最新 PNG；若无法读取图像请设 visionAvailable=false',
    );
  }
  if (!visionAvailable) {
    secret.consumed = true;
    return 'unavailable';
  }
  const normalizedCode = (visualCode ?? '').trim().toUpperCase();
  if (!normalizedCode || normalizedCode !== secret.code || !visualShape || visualShape !== secret.shape) {
    if (!prevFailedHash) {
      secret.failedAttempts += 1;
      if (secret.failedAttempts >= 2) {
        secret.expired = true;
      }
      secret.failedAttemptsByKey = {
        ...(secret.failedAttemptsByKey ?? {}),
        [idempotencyKey]: requestHash,
      };
    }
    throw new DocumentError(
      422,
      'VISUAL_VERIFICATION_FAILED',
      '视觉校验码 (visualCode) 或校验几何图形 (visualShape) 不正确，未能证明模型实际查看了渲染图像；若当前运行环境不支持读图，请显式传入 visionAvailable=false 标记视觉不可用，禁止声称已完成视觉验收',
    );
  }
  secret.consumed = true;
  return 'verified';
}

export async function submitSlideDesignReview(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'slide_design_review 由 Agent 提交');
  const input = slideDesignReviewRequestSchema.parse(rawInput);
  assertSlide(access, input.slideId);
  if (input.decision === 'rework' && !input.reworkPlan?.trim()) {
    throw new DocumentError(422, 'REWORK_PLAN_REQUIRED', '判定需要返工 (decision=rework) 时请提供具体 reworkPlan');
  }
  const requestHash = sha256({ tool: 'slide_design_review', input });

  const txOutcome = await transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ok: true as const, value: { ...dup, duplicate: true } };

    const row = await ensureWorkflowRowForDraft(db, proposal, access);
    if (!row || !row.record.plan) {
      throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '请先提交 design_plan 再执行单页视觉审查');
    }
    const wf = row.record;
    assertAgentWorkflowActive(proposal, wf, access);

    const slideIdx = wf.slides.findIndex(s => s.boundSlideId === input.slideId || s.planned.slideId === input.slideId);
    if (slideIdx < 0) {
      throw new DocumentError(404, 'UNPLANNED_SLIDE', '该页面未绑定在当前 design_plan 中');
    }
    const firstUnchecked = computeActiveSlideIndex(wf, proposal.draft);
    if (slideIdx > firstUnchecked) {
      throw new DocumentError(
        409,
        'PREVIOUS_SLIDE_REVIEW_REQUIRED',
        `必须先完成第 ${firstUnchecked + 1} 页的看图审查，才能审查第 ${slideIdx + 1} 页`,
      );
    }

    const slide = proposal.draft.slides.find(s => s.id === input.slideId);
    if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '草稿中不存在该页面');

    const slideState = wf.slides[slideIdx];
    slideState.boundSlideId = input.slideId;

    assertStudioKeySlideVariantsReady(wf, slideState, input.slideId, { requireSelected: true });
    assertSlideBlocksReadyForReview(proposal, wf, input.slideId, { requireComplete: input.decision === 'pass' });

    const currentSig = slideContentSignature(slide, proposal.draft);
    const secret = row.secrets.slideRenders[input.renderId];
    if (secret && secret.slideId !== input.slideId) {
      throw new DocumentError(422, 'RENDER_SLIDE_MISMATCH', 'renderId 不属于当前审查页面');
    }

    let visionStatus: VisionStatus;
    try {
      visionStatus = verifyVisualChallengeOrThrow(
        secret,
        slideState.latestRenderId,
        currentSig,
        input.idempotencyKey,
        requestHash,
        input.visionAvailable,
        input.visualCode,
        input.visualShape,
        'STALE_SLIDE_RENDER',
        '页面在上次 slide_render 后发生了修改，必须重新调用 slide_render 渲染最新 PNG 后才能提交审查',
      );
    } catch (err) {
      // Commit incremented failedAttempts / expiry inside the locked transaction instead of rolling back on throw!
      await db.query('UPDATE visual_workflows SET secrets=$2, updated_at=now() WHERE draft_id=$1', [
        row.draft_id,
        row.secrets,
      ]);
      return { ok: false as const, error: err };
    }

    const hardCheck = evaluateSlideHardCheck(proposal.draft, slide, slideState.planned, measurePreviewText);
    const resolvedSpec = resolveWorkflowDesignSpec(wf, scopedDeck(proposal.draft, access));
    let specCheck: SlideSpecCheckResult | undefined;
    if (resolvedSpec) {
      const prefixSpec: DeckDesignSpec = {
        ...resolvedSpec,
        slides: resolvedSpec.slides.slice(0, slideIdx + 1),
      };
      const prefixEval = evaluateDeckDesignSpec(
        scopedDeck(proposal.draft, access),
        prefixSpec,
        wf.slides.slice(0, slideIdx + 1).map(s => s.boundSlideId),
      );
      specCheck = prefixEval.slideChecks[slideIdx] ?? evaluateSlideDesignSpec(slide, resolvedSpec, resolvedSpec.slides[slideIdx]).check;
    }
    const { qualityFailures, reworkSuggestions } = collectSlideReviewQualityRejections(
      input.scores,
      input.critique,
      input.evidence,
      hardCheck,
    );
    const selfScoreTotal = sumSlideReviewScores(input.scores);
    const effectiveCap =
      qualityFailures.length > 0 ? Math.min(hardCheck.hardScoreCap, slidePassScoreThreshold - 3) : hardCheck.hardScoreCap;
    const calibratedScore = Math.min(selfScoreTotal, effectiveCap);
    const attempt = slideState.reviews.length + 1;

    let outcome: SlideDesignReviewRecord['outcome'];
    let visualAccepted = false;

    if (visionStatus === 'unavailable') {
      wf.visionUnavailableDetected = true;
      wf.humanReviewRequired = true;
      visualAccepted = false;
      if ((!hardCheck.passed || qualityFailures.length > 0) && slideState.reworkCount < maxSlideReworks) {
        outcome = 'rework_required';
        slideState.reworkCount += 1;
      } else {
        outcome = 'needs_human_review';
      }
    } else {
      const meetsQuality =
        input.decision === 'pass' &&
        hardCheck.passed &&
        qualityFailures.length === 0 &&
        calibratedScore >= slidePassScoreThreshold;
      if (meetsQuality) {
        outcome = 'passed';
        visualAccepted = true;
      } else if (slideState.reworkCount < maxSlideReworks) {
        outcome = 'rework_required';
        slideState.reworkCount += 1;
        visualAccepted = false;
      } else {
        outcome = 'needs_human_review';
        wf.humanReviewRequired = true;
        visualAccepted = false;
      }
    }

    const now = new Date().toISOString();
    const reviewRecord: SlideDesignReviewRecord = {
      reviewId: uid('srev'),
      renderId: input.renderId,
      slideId: input.slideId,
      slideSignature: currentSig,
      attempt,
      reworkCountAfter: slideState.reworkCount,
      visionStatus,
      visualAccepted,
      selfScores: input.scores,
      selfScoreTotal,
      hardCheck,
      ...(specCheck ? { specCheck } : {}),
      calibratedScore,
      evidence: input.evidence,
      critique: input.critique,
      decision: input.decision,
      ...(input.reworkPlan ? { reworkPlan: input.reworkPlan } : {}),
      ...(reworkSuggestions.length ? { reworkSuggestions } : {}),
      outcome,
      createdAt: now,
    };

    slideState.reviews.push(reviewRecord);
    slideState.visionStatus = visionStatus;
    slideState.visualAccepted = visualAccepted;
    slideState.status = outcome;
    if (outcome === 'passed' || outcome === 'needs_human_review') {
      slideState.reviewedSignature = currentSig;
    }
    slideState.updatedAt = now;
    wf.activeSlideIndex = computeActiveSlideIndex(wf, proposal.draft);

    const stageLabel =
      outcome === 'passed'
        ? `第 ${slideIdx + 1} 页看图审查通过（校准分 ${calibratedScore}/100，自评 ${selfScoreTotal}，硬检查上限 ${hardCheck.hardScoreCap}）`
        : outcome === 'rework_required'
          ? `第 ${slideIdx + 1} 页需返工（第 ${slideState.reworkCount}/${maxSlideReworks} 次，校准分 ${calibratedScore}/100）`
          : visionStatus === 'unavailable'
            ? `第 ${slideIdx + 1} 页图像不可读，未作视觉验收，已标记需人工视觉复核`
            : `第 ${slideIdx + 1} 页已达 ${maxSlideReworks} 次返工上限，转交人工复核`;

    pushStageEvent(
      wf,
      outcome === 'rework_required' ? 'rework' : outcome === 'needs_human_review' ? 'human_review' : 'visual_review',
      stageLabel,
      slideIdx,
      input.slideId,
    );
    await saveWorkflowRow(db, row, access.actor, stageLabel);

    const allSlidesChecked = wf.slides.every(s => isSlideReviewSatisfied(s, proposal.draft));
    const suggestionText = reworkSuggestions.length ? ` 返工建议：${reworkSuggestions.join(' ')}` : '';
    const response = {
      reviewId: reviewRecord.reviewId,
      deckId: input.deckId,
      draftId: input.draftId,
      slideId: input.slideId,
      planIndex: slideIdx,
      attempt,
      reworkCount: slideState.reworkCount,
      maxReworks: maxSlideReworks,
      visionStatus,
      visualAccepted,
      selfScoreTotal,
      hardScoreCap: effectiveCap,
      calibratedScore,
      hardCheck,
      ...(specCheck ? { specCheck } : {}),
      ...(qualityFailures.length ? { qualityFailures } : {}),
      ...(reworkSuggestions.length ? { reworkSuggestions } : {}),
      outcome,
      allSlidesChecked,
      nextAction:
        outcome === 'rework_required'
          ? `请针对审查批评修改第 ${slideIdx + 1} 页（可用 slide_redesign 或 draft_update），重新 slide_render 并提交 slide_design_review。${suggestionText}`
          : allSlidesChecked
            ? '全部单页已完成审查，请调用 slides_contact_sheet 生成真实缩略图总览并提交 presentation_visual_review'
            : `第 ${slideIdx + 1} 页已闭合，可继续绘制第 ${wf.activeSlideIndex + 1} 页《${wf.slides[wf.activeSlideIndex]?.planned.title}》`,
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ok: true as const, value: { ...response, duplicate: false } };
  });

  if (!txOutcome.ok) throw txOutcome.error;
  return txOutcome.value;
}

export async function submitPresentationVisualReview(rawInput: unknown, access: Access) {
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', 'presentation_visual_review 由 Agent 提交');
  const input = presentationVisualReviewRequestSchema.parse(rawInput);
  const requestHash = sha256({ tool: 'presentation_visual_review', input });

  const txOutcome = await transaction(async db => {
    const proposal = await drafts.lockDraft(db, input.deckId, input.draftId, access);
    const dup = await checkIdempotentWorkflowRequest<Record<string, unknown>>(
      db,
      input.draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ok: true as const, value: { ...dup, duplicate: true } };

    const row = await ensureWorkflowRowForDraft(db, proposal, access);
    if (!row || !row.record.plan) {
      throw new DocumentError(409, 'DESIGN_PLAN_REQUIRED', '缺少 design_plan');
    }
    const wf = row.record;
    assertAgentWorkflowActive(proposal, wf, access);

    const { plannedIds } = validateWorkflowOverviewSlides(proposal, wf, access);
    const currentDeckSig = deckContentSignature(proposal.draft, plannedIds);
    const secret = row.secrets.contactSheets[input.contactSheetId];

    let visionStatus: VisionStatus;
    try {
      visionStatus = verifyVisualChallengeOrThrow(
        secret,
        wf.latestContactSheet?.contactSheetId,
        currentDeckSig,
        input.idempotencyKey,
        requestHash,
        input.visionAvailable,
        input.visualCode,
        input.visualShape,
        'STALE_CONTACT_SHEET',
        '草稿在生成 slides_contact_sheet 后发生了修改，请重新调用 slides_contact_sheet 获取最新缩略图总览',
      );
    } catch (err) {
      await db.query('UPDATE visual_workflows SET secrets=$2, updated_at=now() WHERE draft_id=$1', [
        row.draft_id,
        row.secrets,
      ]);
      return { ok: false as const, error: err };
    }

    const scopedDraft = scopedDeck(proposal.draft, access);
    const hardCheck = evaluateDeckVisualHardCheck(scopedDraft, measurePreviewText);
    const resolvedSpec = resolveWorkflowDesignSpec(wf, scopedDraft);
    const specEvaluation = resolvedSpec
      ? evaluateDeckDesignSpec(
          scopedDraft,
          resolvedSpec,
          wf.slides.map(s => s.boundSlideId),
        )
      : undefined;
    const formalDeck = await getDeck(input.deckId, access);
    const contentReview = reviewPresentation(scopedDraft, {}, formalDeck);
    const allContentFindings = [...contentReview.introduced, ...contentReview.existing];
    const calibratedOverallScore = Math.min(input.overallScore, hardCheck.hardScoreCap);

    if (visionStatus === 'unavailable') {
      wf.visionUnavailableDetected = true;
      wf.humanReviewRequired = true;
    }

    const consistencyPassed =
      !input.duplicateCompositionCheck.hasUnintendedDuplicates &&
      input.consistencyCheck.paletteConsistent &&
      input.consistencyCheck.typographyConsistent &&
      input.consistencyCheck.storylineCoherent;
    const introducedErrorCount = contentReview.introduced.filter(f => f.severity === 'error').length;
    const allSlidesVisuallyAccepted = wf.slides.every(
      s => (s.status === 'passed' && s.visionStatus === 'verified' && s.visualAccepted) || Boolean(s.humanApproved),
    );
    const rhythmAdmitsFailure = hasNegativeVisualAdmission(input.rhythmCritique);

    const visualAccepted =
      visionStatus === 'verified' &&
      allSlidesVisuallyAccepted &&
      input.decision === 'pass' &&
      hardCheck.passed &&
      consistencyPassed &&
      introducedErrorCount === 0 &&
      calibratedOverallScore >= slidePassScoreThreshold &&
      !rhythmAdmitsFailure;

    const completed =
      input.decision === 'pass' &&
      hardCheck.passed &&
      consistencyPassed &&
      introducedErrorCount === 0 &&
      !rhythmAdmitsFailure &&
      (visionStatus === 'unavailable' || calibratedOverallScore >= slidePassScoreThreshold || wf.humanReviewRequired);
    const now = new Date().toISOString();

    const overviewRecord: PresentationVisualReviewRecord = {
      reviewId: uid('prev'),
      contactSheetId: input.contactSheetId,
      draftSignature: currentDeckSig,
      visionStatus,
      visualAccepted,
      overallScore: input.overallScore,
      calibratedOverallScore,
      rhythmCritique: input.rhythmCritique,
      duplicateCompositionCheck: input.duplicateCompositionCheck,
      consistencyCheck: input.consistencyCheck,
      hardCheck,
      ...(specEvaluation ? { specEvaluation } : {}),
      contentAudit: {
        slideCount: contentReview.summary.slideCount,
        issueCount: contentReview.summary.counts.total,
        errorCount: contentReview.summary.counts.errors,
        introducedCount: contentReview.summary.counts.introduced,
        existingCount: contentReview.summary.counts.existing,
        mathMismatchCount: allContentFindings.filter(f => f.kind === 'data-sum-mismatch').length,
      },
      decision: input.decision,
      completed,
      createdAt: now,
    };

    wf.overviewReview = overviewRecord;
    pushStageEvent(
      wf,
      !completed ? 'rework' : visualAccepted ? 'overview' : 'human_review',
      !completed
        ? '整稿总览发现重复构图、一致性或硬检查问题，需回到对应页面返工后再重新总览'
        : visualAccepted
          ? `整稿缩略图总览审查通过（校准分 ${calibratedOverallScore}/100），允许调用 draft_finish`
          : '整稿总览基础检查完成（存在未完成自动视觉验收页面，已标记需人工复核且禁止自动批准），允许调用 draft_finish 进入人工审阅',
    );
    await saveWorkflowRow(db, row, access.actor);

    const response = {
      reviewId: overviewRecord.reviewId,
      deckId: input.deckId,
      draftId: input.draftId,
      visionStatus,
      visualAccepted,
      overallScore: input.overallScore,
      calibratedOverallScore,
      hardCheck,
      ...(specEvaluation ? { specEvaluation } : {}),
      contentAudit: overviewRecord.contentAudit,
      completed,
      canFinishDraft: completed,
      nextAction: completed
        ? '现在可以调用 draft_finish 将整份草稿提交待审（不会直接覆盖正式稿）'
        : '请先针对重复构图或不一致页面返工修复、重新渲染单页审查，再重新生成 slides_contact_sheet 与 presentation_visual_review',
    };
    await recordIdempotentWorkflowRequest(db, input.draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ok: true as const, value: { ...response, duplicate: false } };
  });

  if (!txOutcome.ok) throw txOutcome.error;
  return txOutcome.value;
}

// ============================
// Human Workspace Controls & Previews
// ============================

export const workflowControlInputSchema = z.object({
  idempotencyKey: idSchema,
  action: z.enum(['pause', 'resume', 'takeover', 'approve_slide_review']),
  confirm: z.boolean().optional(),
  slideId: idSchema.optional(),
  reason: z.string().trim().max(400).optional(),
});

export async function controlVisualWorkflow(
  deckId: string,
  draftId: string,
  rawInput: unknown,
  access: Access,
) {
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', '工作流人工控制仅限网页用户执行');
  const input = workflowControlInputSchema.parse(rawInput);
  if (input.action === 'takeover' && !input.confirm) {
    throw new DocumentError(422, 'CONFIRMATION_REQUIRED', '人工接管会停止自动执行，请显式确认 confirm=true');
  }
  const requestHash = sha256({ tool: 'workflow_control', input });

  return transaction(async db => {
    await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    const perm = await assertDeck(db, deckId, access, 'edit', true);
    const row = await readWorkflowRow(db, draftId, true);
    if (!row || row.deck_id !== deckId) {
      throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到该视觉设计工作流');
    }
    const fbPropRow = (
      await db.query<{ status: string | null }>(
        "SELECT record->>'status' AS status FROM proposals WHERE id=$1 AND deck_id=$2 FOR UPDATE",
        [draftId, deckId],
      )
    ).rows[0];
    if (fbPropRow && !['building', 'pending', 'stopped'].includes(fbPropRow.status ?? '')) {
      throw new DocumentError(409, 'PROPOSAL_CLOSED', '该草稿已关闭，不能继续追加工作流返工反馈');
    }
    if (!perm.canManage && row.user_id !== access.user.id) {
      throw new DocumentError(403, 'FORBIDDEN', '只能控制自己发起的工作流，文稿管理者可管理全部工作流');
    }
    const ctrlPropRow = (
      await db.query<{ status: string | null }>(
        "SELECT record->>'status' AS status FROM proposals WHERE id=$1 AND deck_id=$2 FOR UPDATE",
        [draftId, deckId],
      )
    ).rows[0];
    if (ctrlPropRow && !['building', 'pending', 'stopped'].includes(ctrlPropRow.status ?? '')) {
      throw new DocumentError(409, 'PROPOSAL_CLOSED', '该草稿已关闭，不能继续变更视觉工作流控制状态');
    }

    const dup = await checkIdempotentWorkflowRequest<{
      workflow: ReturnType<typeof summarizeVisualWorkflow>;
      taskIdToStop: string | null;
    }>(
      db,
      draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    const wf = row.record;
    const now = new Date().toISOString();

    if (input.action === 'pause') {
      wf.control = { state: 'paused', updatedBy: access.actor, updatedAt: now, reason: input.reason };
      pushStageEvent(wf, wf.stage, `用户已暂停视觉设计工作流${input.reason ? `：${input.reason}` : ''}`);
    } else if (input.action === 'resume') {
      wf.control = { state: 'active', updatedBy: access.actor, updatedAt: now };
      pushStageEvent(wf, wf.stage, '用户已恢复视觉设计工作流执行');
    } else if (input.action === 'takeover') {
      wf.control = { state: 'human_takeover', updatedBy: access.actor, updatedAt: now, reason: input.reason ?? '用户人工接管' };
      pushStageEvent(wf, 'human_review', '用户已确认人工接管，自动写入已锁定，保留草稿供人工审阅或编辑');
    } else if (input.action === 'approve_slide_review') {
      if (!input.slideId) throw new DocumentError(422, 'SLIDE_REQUIRED', '请指定要人工复核通过的 slideId');
      const slideState = wf.slides.find(s => s.boundSlideId === input.slideId);
      if (!slideState) throw new DocumentError(404, 'SLIDE_NOT_FOUND', '工作流中找不到该页面');
      const propRow = (
        await db.query<{ record: Proposal }>('SELECT record FROM proposals WHERE id=$1 AND deck_id=$2 FOR UPDATE', [
          draftId,
          deckId,
        ])
      ).rows[0];
      if (!propRow) throw new DocumentError(404, 'DRAFT_NOT_FOUND', '找不到对应增量草稿');
      const proposal = propRow.record;
      const slide = proposal.draft.slides.find(s => s.id === input.slideId);
      if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '草稿中不存在该页面');
      assertStudioKeySlideVariantsReady(wf, slideState, input.slideId, { requireSelected: true });
      assertSlideBlocksReadyForReview(proposal, wf, input.slideId, { requireComplete: true });
      const sig = slideContentSignature(slide, proposal.draft);
      slideState.humanApproved = true;
      slideState.humanApprovedSignature = sig;
      slideState.reviewedSignature = sig;
      slideState.status = 'passed';
      slideState.updatedAt = now;
      wf.activeSlideIndex = computeActiveSlideIndex(wf, proposal.draft);
      pushStageEvent(
        wf,
        'human_review',
        `用户已人工复核确认第 ${slideState.planIndex + 1} 页《${slideState.planned.title}》`,
        slideState.planIndex,
        input.slideId,
      );
    }

    await saveWorkflowRow(db, row, access.actor);
    const ctrlProp = (
      await db.query<{ draft: Deck | null; draft_version: number | null }>(
        "SELECT record->'draft' AS draft, (record->>'version')::int AS draft_version FROM proposals WHERE id=$1 AND deck_id=$2",
        [draftId, deckId],
      )
    ).rows[0];
    const response = {
      workflow: summarizeVisualWorkflow(wf, access.user.id, {
        draftDeck: ctrlProp?.draft ? scopedDeck(parseDeck(ctrlProp.draft), access) : undefined,
        draftVersion: ctrlProp?.draft_version ?? null,
      }),
      taskIdToStop: input.action === 'takeover' ? row.task_id : null,
    };
    await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export const workflowFeedbackInputSchema = z.object({
  idempotencyKey: idSchema,
  slideId: idSchema.optional(),
  comment: z.string().trim().min(1).max(1200),
  requestRework: z.boolean().default(false),
});

export async function submitVisualWorkflowFeedback(
  deckId: string,
  draftId: string,
  rawInput: unknown,
  access: Access,
) {
  if (access.agent) throw new DocumentError(403, 'FORBIDDEN', '工作流人工反馈由网页用户提交');
  const input = workflowFeedbackInputSchema.parse(rawInput);
  const requestHash = sha256({ tool: 'workflow_feedback', input });

  return transaction(async db => {
    await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE', [deckId]);
    await assertDeck(db, deckId, access, 'edit', true);
    const row = await readWorkflowRow(db, draftId, true);
    if (!row || row.deck_id !== deckId) {
      throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到该视觉设计工作流');
    }
    const fbPropRow = (
      await db.query<{ status: string | null }>(
        "SELECT record->>'status' AS status FROM proposals WHERE id=$1 AND deck_id=$2 FOR UPDATE",
        [draftId, deckId],
      )
    ).rows[0];
    if (fbPropRow && !['building', 'pending', 'stopped'].includes(fbPropRow.status ?? '')) {
      throw new DocumentError(409, 'PROPOSAL_CLOSED', '该草稿已关闭，不能继续追加工作流返工反馈');
    }

    const dup = await checkIdempotentWorkflowRequest<{
      feedback: VisualFeedbackEntry;
      workflow: ReturnType<typeof summarizeVisualWorkflow>;
    }>(
      db,
      draftId,
      access.actor.id,
      input.idempotencyKey,
      requestHash,
    );
    if (dup) return { ...dup, duplicate: true };

    const wf = row.record;
    const now = new Date().toISOString();
    const entry: VisualFeedbackEntry = {
      id: uid('vfb'),
      ...(input.slideId ? { slideId: input.slideId } : {}),
      comment: input.comment,
      requestRework: input.requestRework,
      actor: access.actor,
      createdAt: now,
    };
    wf.feedback.push(entry);

    if (input.requestRework && input.slideId) {
      const slideState = wf.slides.find(s => s.boundSlideId === input.slideId);
      if (slideState) {
        slideState.status = 'rework_required';
        slideState.humanApproved = false;
        delete slideState.humanApprovedSignature;
        // User explicitly requested rework: grant one fresh rework allowance if previously capped at 2
        if (slideState.reworkCount >= maxSlideReworks) {
          slideState.reworkCount = maxSlideReworks - 1;
        }
        wf.overviewReview = null;
        pushStageEvent(
          wf,
          'rework',
          `用户对第 ${slideState.planIndex + 1} 页提交返工反馈：${input.comment.slice(0, 48)}`,
          slideState.planIndex,
          input.slideId,
        );
      }
    } else {
      pushStageEvent(wf, wf.stage, `用户提交视觉反馈：${input.comment.slice(0, 48)}`, undefined, input.slideId);
    }

    await saveWorkflowRow(db, row, access.actor);
    const latestProp = (
      await db.query<{ draft: Deck | null; draft_version: number | null }>(
        "SELECT record->'draft' AS draft, (record->>'version')::int AS draft_version FROM proposals WHERE id=$1 AND deck_id=$2",
        [draftId, deckId],
      )
    ).rows[0];
    const response = {
      feedback: entry,
      workflow: summarizeVisualWorkflow(wf, access.user.id, {
        draftDeck: latestProp?.draft ? scopedDeck(parseDeck(latestProp.draft), access) : undefined,
        draftVersion: latestProp?.draft_version ?? null,
      }),
    };
    await recordIdempotentWorkflowRequest(db, draftId, access.actor.id, input.idempotencyKey, requestHash, response);
    return { ...response, duplicate: false };
  });
}

export async function renderVariantPreviewPng(
  deckId: string,
  draftId: string,
  variantId: string,
  access: Access,
  width = 1280,
): Promise<Buffer> {
  await assertDeck(pool, deckId, access, 'read');
  const proposalTask = getProposal(draftId, access).then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  );
  const [row, proposalRes] = await Promise.all([readWorkflowRow(pool, draftId, false), proposalTask]);
  if (!row || row.deck_id !== deckId) throw new DocumentError(404, 'VISUAL_WORKFLOW_NOT_FOUND', '找不到视觉工作流');
  let found: SlideVariantRecord | undefined;
  for (const list of Object.values(row.record.variantsBySlide)) {
    found = list.find(v => v.variantId === variantId);
    if (found) break;
  }
  if (!found) throw new DocumentError(404, 'VARIANT_NOT_FOUND', '找不到该候选方案');
  if (!proposalRes.ok) throw proposalRes.error;
  const proposal = proposalRes.value;
  const tempDeck: Deck = {
    ...proposal.draft,
    slides: proposal.draft.slides.some(s => s.id === found!.slideId)
      ? proposal.draft.slides.map(s => (s.id === found!.slideId ? found!.slideSnapshot : s))
      : [...proposal.draft.slides, found.slideSnapshot],
  };
  const clampedWidth = Math.max(240, Math.min(1920, Math.round(width)));
  return (await renderVerifiedSlidePng(tempDeck, found.slideSnapshot, { width: clampedWidth })).png;
}

export async function renderVariantsComparePngForWeb(
  deckId: string,
  draftId: string,
  slideId: string,
  access: Access,
): Promise<Buffer> {
  return (await compareSlideVariantsTool({ deckId, draftId, slideId, thumbWidth: 480 }, access)).png;
}

export async function renderWorkflowContactSheetPngForWeb(
  deckId: string,
  draftId: string,
  access: Access,
): Promise<Buffer> {
  await assertDeck(pool, deckId, access, 'read');
  const proposal = await getProposal(draftId, access);
  return (
    await renderParallelContactSheetPng(proposal.draft, proposal.draft.slides, {
      thumbWidth: 360,
      title: `${proposal.draft.title} · 共 ${proposal.draft.slides.length} 页缩略图总览`,
    })
  ).png;
}
