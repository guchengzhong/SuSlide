import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  applyBatch,
  DocumentError,
  idSchema,
  maxOperationsPerBatch,
  type Slide,
} from '@suslide/document';
import {
  buildPresentationPlan,
  chartCreateInputSchema,
  diagramCreateInputSchema,
  planChartCreate,
  planDiagramCreate,
  planSlideCreate,
  planSlideLayout,
  planSlideRepair,
  planTableCreate,
  planVectorCreate,
  presentationPlanInputSchema,
  presentationReviewInputSchema,
  reviewPresentation,
  slideCreateInputSchema,
  slideLayoutInputSchema,
  slideRepairInputSchema,
  tableCreateInputSchema,
  vectorCreateBaseSchema,
  vectorCreateInputSchema,
  type PlannedChunk,
} from '../../../packages/document/src/composition.ts';
import { assertAgentOps, assertAgentReadSet, assertDeck, assertSlide, scopedDeck, type Access } from './auth.ts';
import * as drafts from './drafts.ts';
import { guardQualityTask } from './quality.ts';
import { readBlockStorage, saveBlockStorage, syncBlocksBeforeComponentSave } from './design-blocks-core.ts';
import { guardDraftWriteGate } from './visual-workflow.ts';
import { checkAssets, getDeck, pool, transaction } from './store.ts';

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter(k => record[k] !== undefined)
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableJson(record[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const writeMetaSchema = {
  deckId: idSchema,
  draftId: idSchema,
  idempotencyKey: idSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
};

export const mcpPresentationPlanSchema = {
  deckId: idSchema,
  ...presentationPlanInputSchema.shape,
  draftId: idSchema.optional(),
};

export const mcpSlideCreateSchema = {
  ...writeMetaSchema,
  ...slideCreateInputSchema.shape,
};

export const mcpDiagramCreateSchema = {
  ...writeMetaSchema,
  ...diagramCreateInputSchema.shape,
};

export const mcpVectorCreateSchema = {
  ...writeMetaSchema,
  ...vectorCreateBaseSchema.shape,
};

export const mcpChartCreateSchema = {
  ...writeMetaSchema,
  ...chartCreateInputSchema.shape,
};

export const mcpTableCreateSchema = {
  ...writeMetaSchema,
  ...tableCreateInputSchema.shape,
};

export const mcpSlideLayoutSchema = {
  ...writeMetaSchema,
  ...slideLayoutInputSchema.shape,
};

export const mcpSlideRepairSchema = {
  ...writeMetaSchema,
  ...slideRepairInputSchema.shape,
};

export const mcpPresentationReviewSchema = {
  deckId: idSchema,
  ...presentationReviewInputSchema.shape,
  draftId: idSchema.optional(),
};

const presentationPlanRequestSchema = z.object(mcpPresentationPlanSchema);
const slideCreateRequestSchema = z.object(mcpSlideCreateSchema);
const diagramCreateRequestSchema = z.object(mcpDiagramCreateSchema);
const vectorCreateRequestSchema = z.object(mcpVectorCreateSchema);
const chartCreateRequestSchema = z.object(mcpChartCreateSchema);
const tableCreateRequestSchema = z.object(mcpTableCreateSchema);
const slideLayoutRequestSchema = z.object(mcpSlideLayoutSchema);
const slideRepairRequestSchema = z.object(mcpSlideRepairSchema);
const presentationReviewRequestSchema = z.object(mcpPresentationReviewSchema);

const cachedMeta = new Map<string, Record<string, unknown>>();
function rememberMeta(cacheKey: string, meta: Record<string, unknown>) {
  if (cachedMeta.size >= 256) {
    const oldest = cachedMeta.keys().next().value;
    if (oldest) cachedMeta.delete(oldest);
  }
  cachedMeta.set(cacheKey, meta);
}

async function readScopedSourceDeck(deckId: string, access: Access, draftId?: string) {
  if (draftId) {
    const proposal = await drafts.readDraft(deckId, draftId, access);
    return { deck: scopedDeck(proposal.draft, access), proposal };
  }
  return { deck: await getDeck(deckId, access), proposal: undefined };
}

async function executeDraftWrite<TMeta extends Record<string, unknown>>(
  params: {
    tool: string;
    deckId: string;
    draftId: string;
    idempotencyKey?: string;
    expectedVersion?: number;
    payload: unknown;
    phase?: 'planning' | 'editing' | 'checking';
    access: Access;
  },
  planFn: (authorizedDeck: Awaited<ReturnType<typeof getDeck>>, seed: string) => {
    chunks: PlannedChunk[];
    totalOps: number;
    meta: TMeta;
  },
) {
  const { tool, deckId, draftId, idempotencyKey, expectedVersion, payload, access } = params;
  const phase = params.phase ?? 'editing';
  if (!access.agent) throw new DocumentError(403, 'AGENT_REQUIRED', '草稿增量由原 Agent 提交');

  const effectiveKey = idempotencyKey ?? `auto_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  const keyHash = sha256(`${tool}:${effectiveKey}`).slice(0, 24);
  const payloadTag = sha256(stableJson({ tool, payload, expectedVersion: expectedVersion ?? null })).slice(0, 16);
  const cacheKey = `${draftId}:${keyHash}:${payloadTag}`;

  let wroteCache = false;
  try {
    return await transaction(async db => {
      const proposal = await drafts.lockDraft(db, deckId, draftId, access);

      if (idempotencyKey) {
        const prefix = `cmp_${keyHash}_`;
        const existing = (
          await db.query<{ idempotency_key: string; result: Record<string, unknown> }>(
            'SELECT idempotency_key, result FROM proposal_stream_requests WHERE proposal_id=$1 AND idempotency_key LIKE $2 ORDER BY idempotency_key',
            [draftId, `${prefix}%`],
          )
        ).rows.filter(row => row.idempotency_key.startsWith(prefix));
        if (existing.length > 0) {
          const parsedRows = existing.map(row => {
            const [tag, idxRaw, totalRaw] = row.idempotency_key.slice(prefix.length).split('_');
            return {
              tag,
              idx: Number(idxRaw),
              total: totalRaw !== undefined ? Number(totalRaw) : undefined,
            };
          });
          if (parsedRows.some(row => row.tag !== payloadTag)) {
            throw new DocumentError(409, 'IDEMPOTENCY_MISMATCH', '同一步请求编号携带了不同内容');
          }
          const expectedTotal = parsedRows[0].total;
          const completed =
            expectedTotal !== undefined &&
            Number.isInteger(expectedTotal) &&
            expectedTotal > 0 &&
            parsedRows.length === expectedTotal &&
            parsedRows.every(
              row => row.total === expectedTotal && Number.isInteger(row.idx) && row.idx >= 0 && row.idx < expectedTotal,
            ) &&
            new Set(parsedRows.map(row => row.idx)).size === expectedTotal;
          if (!completed) {
            throw new DocumentError(409, 'IDEMPOTENCY_INCOMPLETE', '同一步多批次草稿请求未完整提交');
          }
          const meta = cachedMeta.get(cacheKey) ?? { stepsUsed: expectedTotal };
          return {
            ...drafts.draftSummary(proposal, access),
            ...meta,
            duplicate: true,
          };
        }
      }

      if (proposal.status !== 'building') {
        throw new DocumentError(409, 'DRAFT_CLOSED', '草稿已停止、完成或冲突，请查看最新状态', {
          draftId: proposal.id,
          status: proposal.status,
          version: proposal.version,
        });
      }
      if (expectedVersion !== undefined && proposal.version !== expectedVersion) {
        throw new DocumentError(409, 'DRAFT_VERSION_CONFLICT', '草稿已更新，请重新读取草稿及目标字段版本', {
          expectedVersion,
          actualVersion: proposal.version,
        });
      }

      const authorizedDeck = scopedDeck(proposal.draft, access);
      const seed = `${draftId}:${effectiveKey}:${tool}`;
      const planned = planFn(authorizedDeck, seed);

      if (planned.chunks.length === 0 || planned.totalOps === 0) {
        return {
          ...drafts.draftSummary(proposal, access),
          ...planned.meta,
          addedOperations: 0,
          stepsUsed: 0,
          duplicate: false,
        };
      }

      const allPlannedOps = planned.chunks.flatMap(c => c.ops);

      // Pre-check page-by-page visual & block protocol across ALL planned chunks before executing chunk 0
      await guardDraftWriteGate(
        db,
        deckId,
        proposal,
        allPlannedOps,
        access,
        { toolName: tool },
      );

      if (proposal.ops.length + planned.totalOps > maxOperationsPerBatch) {
        throw new DocumentError(422, 'DRAFT_OPERATION_LIMIT', `单份草稿最多 ${maxOperationsPerBatch} 个操作`);
      }
      const existingSteps = (
        await db.query<{ n: number }>('SELECT count(*)::integer AS n FROM proposal_stream_requests WHERE proposal_id=$1', [draftId])
      ).rows[0].n;
      const stepLimit = await drafts.resolveDraftStepLimit(db, proposal, access, { toolName: tool });
      if (existingSteps + planned.chunks.length > stepLimit) {
        throw new DocumentError(422, 'DRAFT_STEP_LIMIT', `单份草稿最多 ${stepLimit} 次增量请求`);
      }

      // Pre-validate every chunk against full draft state, scope, assets, and quality guard so failures never write partially.
      let simulated = proposal.draft;
      for (const [idx, chunk] of planned.chunks.entries()) {
        await assertAgentOps(db, deckId, access, chunk.ops, simulated);
        assertAgentReadSet(simulated, access, chunk.readSet);
        await checkAssets(db, chunk.ops, access);
        simulated = applyBatch(
          simulated,
          { idempotencyKey: `sim_${keyHash}_${idx}`, ops: chunk.ops, readSet: chunk.readSet },
          { actorRole: 'agent' },
        ).deck;
      }
      await guardQualityTask(db, access.actor.id, proposal.draft, simulated);

      const beforeSlidesBySlideId = new Map<string, Slide>();
      if (proposal.stream?.blocks) {
        for (const sid of new Set(allPlannedOps.flatMap(op => ('slideId' in op ? [op.slideId] : [])))) {
          const prevSlide = proposal.draft.slides.find(s => s.id === sid);
          if (prevSlide) beforeSlidesBySlideId.set(sid, structuredClone(prevSlide));
        }
      }
      const storage = proposal.stream?.blocks ? await readBlockStorage(db, draftId) : null;
      let storageMutated = false;

      const totalChunks = planned.chunks.length;
      let currentVersion = expectedVersion ?? proposal.version!;
      let summary = drafts.draftSummary(proposal, access);
      for (const [idx, chunk] of planned.chunks.entries()) {
        const stepKey = `cmp_${keyHash}_${payloadTag}_${idx}_${totalChunks}`;
        summary = await drafts.applyDraftUpdate(
          db,
          deckId,
          draftId,
          {
            expectedVersion: currentVersion,
            idempotencyKey: stepKey,
            label: chunk.label.slice(0, 160),
            phase,
            readSet: chunk.readSet,
            ops: chunk.ops,
          },
          access,
          proposal,
          {
            toolName: tool,
            ...(idx === totalChunks - 1 && storage
              ? {
                  beforeSave: p => {
                    storageMutated = syncBlocksBeforeComponentSave(p, storage, beforeSlidesBySlideId, tool);
                  },
                }
              : {}),
          },
        );
        currentVersion = summary.version!;
      }
      if (storage && storageMutated) {
        await saveBlockStorage(db, draftId, storage);
      }

      const metaPayload = {
        ...planned.meta,
        addedOperations: planned.totalOps,
        stepsUsed: totalChunks,
      };
      if (idempotencyKey) {
        rememberMeta(cacheKey, metaPayload);
        wroteCache = true;
      }

      return {
        ...summary,
        ...metaPayload,
        duplicate: false,
      };
    });
  } catch (err) {
    if (wroteCache) cachedMeta.delete(cacheKey);
    throw err;
  }
}

export async function planPresentationForAgent(
  rawInput: z.input<typeof presentationPlanRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, ...planArgs } = presentationPlanRequestSchema.parse(rawInput);
  const { deck } = await readScopedSourceDeck(deckId, access, draftId);
  return {
    deckId,
    ...(draftId ? { draftId } : {}),
    ...buildPresentationPlan(planArgs, {
      deck,
      allowedSlideIds: access.agent?.slideIds,
    }),
  };
}

export async function createSlidesInDraft(
  rawInput: z.input<typeof slideCreateRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = slideCreateRequestSchema.parse(rawInput);
  for (const page of payload.pages) {
    if (page.slideId) assertSlide(access, page.slideId);
  }
  return executeDraftWrite(
    { tool: 'slide_create', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planSlideCreate(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideIds: result.slideIds,
          reusedSlideIds: result.reusedSlideIds,
          createdSlideIds: result.createdSlideIds,
          slideCount: result.deck.slides.length,
          theme: result.theme,
        },
      };
    },
  );
}

export async function createDiagramInDraft(
  rawInput: z.input<typeof diagramCreateRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = diagramCreateRequestSchema.parse(rawInput);
  assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'diagram_create', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planDiagramCreate(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideId: result.slideId,
          nodeIds: result.nodeIds,
          connectorIds: result.connectorIds,
        },
      };
    },
  );
}

export async function createVectorInDraft(
  rawInput: z.input<typeof vectorCreateRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = vectorCreateRequestSchema.parse(rawInput);
  assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'vector_create', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planVectorCreate(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideId: result.slideId,
          objectIds: result.objectIds,
          groupIds: result.groupIds,
          keyedObjectIds: result.keyedObjectIds,
          ...(result.warnings.length ? { warnings: result.warnings } : {}),
        },
      };
    },
  );
}

export async function createChartInDraft(
  rawInput: z.input<typeof chartCreateRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = chartCreateRequestSchema.parse(rawInput);
  assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'chart_create', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planChartCreate(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideId: result.slideId,
          objectId: result.objectId,
        },
      };
    },
  );
}

export async function createTableInDraft(
  rawInput: z.input<typeof tableCreateRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = tableCreateRequestSchema.parse(rawInput);
  assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'table_create', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planTableCreate(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideId: result.slideId,
          objectId: result.objectId,
        },
      };
    },
  );
}

export async function applySlideLayoutInDraft(
  rawInput: z.input<typeof slideLayoutRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = slideLayoutRequestSchema.parse(rawInput);
  assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'slide_layout', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'editing', access },
    (authorizedDeck, seed) => {
      const result = planSlideLayout(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          slideId: result.slideId,
          layout: result.layout,
        },
      };
    },
  );
}

export async function repairSlidesInDraft(
  rawInput: z.input<typeof slideRepairRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, idempotencyKey, expectedVersion, ...payload } = slideRepairRequestSchema.parse(rawInput);
  if (payload.slideId) assertSlide(access, payload.slideId);
  return executeDraftWrite(
    { tool: 'slide_repair', deckId, draftId, idempotencyKey, expectedVersion, payload, phase: 'checking', access },
    (authorizedDeck, seed) => {
      const result = planSlideRepair(authorizedDeck, payload, {
        seed,
        allowedSlideIds: access.agent?.slideIds,
        allowedObjectIds: access.agent?.objectIds,
      });
      return {
        chunks: result.chunks,
        totalOps: result.totalOps,
        meta: {
          fixedCount: result.fixedCount,
          fixedIssues: result.fixedIssues,
          remainingCount: result.remainingCount,
          remainingIssues: result.remainingIssues,
          manualIssues: result.manualIssues,
          contentPreserved: result.contentPreserved,
        },
      };
    },
  );
}

export async function reviewPresentationForAgent(
  rawInput: z.input<typeof presentationReviewRequestSchema>,
  access: Access,
) {
  const { deckId, draftId, ...reviewArgs } = presentationReviewRequestSchema.parse(rawInput);
  await assertDeck(pool, deckId, access, 'read');
  if (draftId) {
    const [formal, proposal] = await Promise.all([
      getDeck(deckId, access),
      drafts.readDraft(deckId, draftId, access),
    ]);
    const current = scopedDeck(proposal.draft, access);
    return {
      deckId,
      draftId,
      draftStatus: proposal.status,
      draftVersion: proposal.version,
      ...reviewPresentation(current, reviewArgs, formal),
    };
  }
  const formal = await getDeck(deckId, access);
  return {
    deckId,
    draftId: null,
    ...reviewPresentation(formal, reviewArgs),
  };
}
