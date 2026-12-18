import { createHash } from 'node:crypto';

export const ALLOWED_DIRECT_BLOCK_TOOLS = Object.freeze([
  'presentation_inspect',
  'task_image_import',
  'draft_begin',
  'draft_update',
  'slide_preview',
  'draft_finish',
]);

const ALLOWED_TOOL_SET = new Set(ALLOWED_DIRECT_BLOCK_TOOLS);

const DISALLOWED_BLOCK_OP_TYPES = new Set([
  'addSlide',
  'deleteSlide',
  'reorderSlides',
  'setTheme',
  'setLogo',
  'setFooter',
  'renameDeck',
  'setDeckSemantics',
]);

const BOUNDS_EPS = 1e-6;

let cachedDocModule = null;

async function loadDocumentModule() {
  if (cachedDocModule) return cachedDocModule;
  try {
    cachedDocModule = await import('@suslide/document');
    return cachedDocModule;
  } catch (err) {
    if (err?.code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') {
      const api = await import('tsx/esm/api');
      if (typeof api.tsImport === 'function') {
        cachedDocModule = await api.tsImport('@suslide/document', import.meta.url);
        return cachedDocModule;
      }
    }
    throw err;
  }
}

function sanitizeMessage(raw) {
  return String(raw ?? '内容块执行失败')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [已隐藏]')
    .trim();
}

function stripInlineText(value, maxLen) {
  return String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export class DirectBlockError extends Error {
  constructor(
    message,
    { code = 'DIRECT_BLOCK_ERROR', step = null, draftId = null, version = null, slideId = null, cause } = {},
  ) {
    const base = sanitizeMessage(message);
    const withDraft =
      draftId && !base.includes(String(draftId))
        ? `${base}（草稿 draftId=${draftId}${version !== null && version !== undefined ? `, version=${version}` : ''}）`
        : base;
    super(withDraft, cause !== undefined ? { cause } : undefined);
    this.name = 'DirectBlockError';
    this.code = code;
    this.step = step;
    this.draftId = draftId ?? null;
    this.version = version ?? null;
    this.slideId = slideId ?? null;
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter(k => value[k] !== undefined)
      .sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function deriveBlockIds({ deckId, turnCode, input }) {
  const seed =
    input.key !== undefined
      ? stableJson({ v: 1, deckId, turnCode, key: input.key })
      : stableJson({
          v: 1,
          deckId,
          turnCode,
          input: {
            slideId: input.slideId,
            draftId: input.draftId,
            expectedVersion: input.expectedVersion,
            contextId: input.contextId,
            designMode: input.designMode,
            blockMode: input.blockMode,
            label: input.label,
            title: input.title,
            name: input.name,
            objectId: input.objectId,
            image: input.image,
            box: input.box,
            ops: input.ops,
            readSet: input.readSet,
          },
        });
  const digest = sha256Hex(seed);
  return {
    beginKey: `db_beg_${digest.slice(0, 32)}`,
    updateKey: `db_upd_${digest.slice(0, 32)}`,
    finishKey: `db_fin_${digest.slice(0, 32)}`,
    imageObjectId: input.objectId ?? `img_${digest.slice(0, 24)}`,
  };
}

function validateBoxInput(box, pageWidth, pageHeight) {
  if (!isPlainObject(box)) {
    throw new DirectBlockError('input.box 必须是包含 x, y, width, height 的对象', {
      code: 'INVALID_BOX',
      step: 'validate',
    });
  }
  const { x, y, width, height } = box;
  if (![x, y, width, height].every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw new DirectBlockError('input.box 的 x, y, width, height 必须是有限数值', {
      code: 'INVALID_BOX',
      step: 'validate',
    });
  }
  if (width < 4 || height < 4) {
    throw new DirectBlockError('input.box 的宽高至少为 4px', {
      code: 'INVALID_BOX',
      step: 'validate',
    });
  }
  if (
    x < -BOUNDS_EPS ||
    y < -BOUNDS_EPS ||
    (pageWidth !== null && x + width > pageWidth + BOUNDS_EPS) ||
    (pageHeight !== null && y + height > pageHeight + BOUNDS_EPS)
  ) {
    throw new DirectBlockError('input.box 超出页面边界', {
      code: 'OUT_OF_BOUNDS',
      step: 'validate',
    });
  }
}

export function fitDirectImageGeometry({ naturalWidth, naturalHeight, pageWidth, pageHeight, box }) {
  if (box !== undefined) {
    validateBoxInput(box, pageWidth, pageHeight);
    const bx = clamp(box.x, 0, pageWidth - 4);
    const by = clamp(box.y, 0, pageHeight - 4);
    const maxW = clamp(box.width, 4, pageWidth - bx);
    const maxH = clamp(box.height, 4, pageHeight - by);
    const scale = Math.min(maxW / naturalWidth, maxH / naturalHeight);
    const width = clamp(round2(naturalWidth * scale), Math.min(4, maxW), maxW);
    const height = clamp(round2(naturalHeight * scale), Math.min(4, maxH), maxH);
    const x = clamp(round2(bx + (maxW - width) / 2), 0, pageWidth - width);
    const y = clamp(round2(by + (maxH - height) / 2), 0, pageHeight - height);
    return { x, y, width, height, rotation: 0 };
  }

  const scale = Math.min(1, pageWidth / naturalWidth, pageHeight / naturalHeight);
  const width = clamp(round2(naturalWidth * scale), 4, pageWidth);
  const height = clamp(round2(naturalHeight * scale), 4, pageHeight);
  const x = clamp(round2((pageWidth - width) / 2), 0, pageWidth - width);
  const y = clamp(round2((pageHeight - height) / 2), 0, pageHeight - height);
  return { x, y, width, height, rotation: 0 };
}

function assertPointInPage(pt, pageWidth, pageHeight, slideId, desc) {
  if (
    typeof pt?.x !== 'number' ||
    typeof pt?.y !== 'number' ||
    !Number.isFinite(pt.x) ||
    !Number.isFinite(pt.y) ||
    pt.x < -BOUNDS_EPS ||
    pt.y < -BOUNDS_EPS ||
    pt.x > pageWidth + BOUNDS_EPS ||
    pt.y > pageHeight + BOUNDS_EPS
  ) {
    throw new DirectBlockError(`${desc}超出页面边界 (${pageWidth}×${pageHeight})`, {
      code: 'OUT_OF_BOUNDS',
      step: 'validate',
      slideId,
    });
  }
}

function assertGeometryInPage(geometry, geometryBounds, pageWidth, pageHeight, slideId, desc) {
  const b = geometryBounds(geometry);
  if (
    b.x < -BOUNDS_EPS ||
    b.y < -BOUNDS_EPS ||
    b.x + b.width > pageWidth + BOUNDS_EPS ||
    b.y + b.height > pageHeight + BOUNDS_EPS
  ) {
    throw new DirectBlockError(`${desc}超出页面边界 (${pageWidth}×${pageHeight})`, {
      code: 'OUT_OF_BOUNDS',
      step: 'validate',
      slideId,
    });
  }
}

function validateAndCollectCustomOps({
  ops,
  readSet,
  slide,
  inspectRes,
  pageWidth,
  pageHeight,
  geometryBounds,
  continuingDraft = false,
}) {
  const slideId = slide.id;
  const otherSlideIds = new Set(
    (Array.isArray(inspectRes?.slides) ? inspectRes.slides : [])
      .map(s => s?.id)
      .filter(id => typeof id === 'string' && id !== slideId),
  );
  const otherObjectIds = new Set(
    (Array.isArray(inspectRes?.objects) ? inspectRes.objects : [])
      .filter(o => o && typeof o.slideId === 'string' && o.slideId !== slideId && typeof o.objectId === 'string')
      .map(o => o.objectId),
  );

  for (const dep of readSet) {
    if (otherSlideIds.has(dep.targetId) || otherObjectIds.has(dep.targetId)) {
      throw new DirectBlockError('input.readSet 不得引用其他页面的对象或字段', {
        code: 'CROSS_SLIDE_READSET',
        step: 'validate',
        slideId,
      });
    }
  }

  const knownGeometries = new Map();
  for (const obj of Array.isArray(inspectRes?.objects) ? inspectRes.objects : []) {
    if (obj?.slideId === slideId && typeof obj.objectId === 'string' && isPlainObject(obj.geometry)) {
      knownGeometries.set(obj.objectId, obj.geometry);
    }
  }

  const existingObjectCount = Number.isInteger(slide?.objectCount)
    ? slide.objectCount
    : Array.isArray(slide?.elements)
      ? slide.elements.length
      : knownGeometries.size;

  const deletedIds = new Set();
  let addedCount = 0;
  const addedIds = new Set();
  const touchedIds = [];
  const rememberTouched = id => {
    if (typeof id === 'string' && !touchedIds.includes(id)) touchedIds.push(id);
  };

  for (const op of ops) {
    if (DISALLOWED_BLOCK_OP_TYPES.has(op.type)) {
      throw new DirectBlockError(`内容块不允许整稿或页面结构操作：${op.type}`, {
        code: 'DISALLOWED_OP_TYPE',
        step: 'validate',
        slideId,
      });
    }
    if (!('slideId' in op) || op.slideId !== slideId) {
      throw new DirectBlockError('禁止跨页操作：所有 ops 必须作用于同一授权页面', {
        code: 'CROSS_SLIDE_OPS',
        step: 'validate',
        slideId,
      });
    }

    if (op.type === 'addElement') {
      const el = op.element;
      if (addedIds.has(el.id) || (!continuingDraft && knownGeometries.has(el.id) && !deletedIds.has(el.id))) {
        throw new DirectBlockError(`重复的对象 ID：${el.id}`, {
          code: 'DUPLICATE_OBJECT_ID',
          step: 'validate',
          slideId,
        });
      }
      if (el.type === 'line' && el.connector) {
        for (const ep of [el.connector.start, el.connector.end]) {
          if (!('objectId' in ep)) {
            assertPointInPage(ep, pageWidth, pageHeight, slideId, `连接线 ${el.id} 端点`);
          } else if (otherObjectIds.has(ep.objectId)) {
            throw new DirectBlockError('连接线不得引用其他页面的对象', {
              code: 'CROSS_SLIDE_OPS',
              step: 'validate',
              slideId,
            });
          }
        }
      } else {
        assertGeometryInPage(el.geometry, geometryBounds, pageWidth, pageHeight, slideId, `新增对象 ${el.id} `);
      }
      addedCount += 1;
      addedIds.add(el.id);
      knownGeometries.set(el.id, el.geometry);
      rememberTouched(el.id);
    } else if (op.type === 'setGeometry') {
      const patch = op.geometry;
      const base = knownGeometries.get(op.objectId);
      if (base) {
        const merged = { ...base, ...patch };
        assertGeometryInPage(merged, geometryBounds, pageWidth, pageHeight, slideId, `对象 ${op.objectId} `);
        knownGeometries.set(op.objectId, merged);
      } else {
        if (
          (patch.x !== undefined && (patch.x < -BOUNDS_EPS || patch.x > pageWidth + BOUNDS_EPS)) ||
          (patch.y !== undefined && (patch.y < -BOUNDS_EPS || patch.y > pageHeight + BOUNDS_EPS)) ||
          (patch.width !== undefined && patch.width > pageWidth + BOUNDS_EPS) ||
          (patch.height !== undefined && patch.height > pageHeight + BOUNDS_EPS) ||
          (patch.x !== undefined && patch.width !== undefined && patch.x + patch.width > pageWidth + BOUNDS_EPS) ||
          (patch.y !== undefined && patch.height !== undefined && patch.y + patch.height > pageHeight + BOUNDS_EPS)
        ) {
          throw new DirectBlockError(`对象 ${op.objectId} 几何修改超出页面边界`, {
            code: 'OUT_OF_BOUNDS',
            step: 'validate',
            slideId,
          });
        }
      }
      rememberTouched(op.objectId);
    } else if (op.type === 'setConnector') {
      for (const ep of [op.connector.start, op.connector.end]) {
        if (!('objectId' in ep)) {
          assertPointInPage(ep, pageWidth, pageHeight, slideId, `连接线 ${op.objectId} 端点`);
        } else if (otherObjectIds.has(ep.objectId)) {
          throw new DirectBlockError('连接线不得引用其他页面的对象', {
            code: 'CROSS_SLIDE_OPS',
            step: 'validate',
            slideId,
          });
        }
      }
      rememberTouched(op.objectId);
    } else if (op.type === 'deleteElement') {
      if (!addedIds.has(op.objectId)) {
        deletedIds.add(op.objectId);
      } else {
        addedIds.delete(op.objectId);
        addedCount = Math.max(0, addedCount - 1);
      }
      knownGeometries.delete(op.objectId);
      rememberTouched(op.objectId);
    } else if (op.type === 'reorderElements') {
      if (existingObjectCount > 0 && op.objectIds.length === 0) {
        throw new DirectBlockError('禁止通过空排序清空页面对象', {
          code: 'CLEAR_SLIDE_FORBIDDEN',
          step: 'validate',
          slideId,
        });
      }
      for (const id of op.objectIds) rememberTouched(id);
    } else {
      if ('objectId' in op && typeof op.objectId === 'string') rememberTouched(op.objectId);
      if ('objectIds' in op && Array.isArray(op.objectIds)) {
        for (const id of op.objectIds) rememberTouched(id);
      }
    }
  }

  if (existingObjectCount > 0 && deletedIds.size >= existingObjectCount && (addedCount === 0 || existingObjectCount >= 2)) {
    throw new DirectBlockError('禁止自动清空已有页面的全部对象', {
      code: 'CLEAR_SLIDE_FORBIDDEN',
      step: 'validate',
      slideId,
    });
  }

  return touchedIds;
}

export async function applyDirectBlock({ deckId, turnCode, input, call } = {}) {
  if (typeof call !== 'function') {
    throw new DirectBlockError('必须提供工具调用函数 call(name, args)', {
      code: 'INVALID_CALL',
      step: 'validate',
    });
  }

  const doc = await loadDocumentModule();
  const {
    idSchema,
    makeElement,
    fullCrop,
    elementInputSchema,
    operationSchema,
    dependencySchema,
    designModeSchema,
    geometryBounds,
  } = doc;

  if (!idSchema.safeParse(deckId).success) {
    throw new DirectBlockError('deckId 格式无效', { code: 'INVALID_DECK_ID', step: 'validate' });
  }
  if (typeof turnCode !== 'string' || !turnCode.trim() || turnCode.length > 128 || /[\x00-\x1f\x7f]/.test(turnCode)) {
    throw new DirectBlockError('turnCode 必须是非空单行标识', { code: 'INVALID_TURN_CODE', step: 'validate' });
  }
  if (!isPlainObject(input)) {
    throw new DirectBlockError('input 必须是 JSON 对象', { code: 'INVALID_INPUT', step: 'validate' });
  }

  if (input.key !== undefined) {
    if (typeof input.key !== 'string' || !input.key.trim() || input.key.length > 120 || /[\x00-\x1f\x7f]/.test(input.key)) {
      throw new DirectBlockError('input.key 必须是 1~120 字符的非空字符串', {
        code: 'INVALID_KEY',
        step: 'validate',
      });
    }
  }

  if (input.finish !== undefined && typeof input.finish !== 'boolean') {
    throw new DirectBlockError('input.finish 必须是布尔值', { code: 'INVALID_FINISH', step: 'validate' });
  }
  if (input.preview !== undefined && typeof input.preview !== 'boolean') {
    throw new DirectBlockError('input.preview 必须是布尔值', { code: 'INVALID_PREVIEW', step: 'validate' });
  }

  const hasImage = input.image !== undefined;
  const hasOps = input.ops !== undefined;
  if (hasImage && hasOps) {
    throw new DirectBlockError('每次只能提交单个内容块：image 与 ops 不能同时指定', {
      code: 'CONFLICTING_BLOCK_INPUT',
      step: 'validate',
    });
  }
  if (!hasImage && !hasOps) {
    throw new DirectBlockError('请指定 image（轮次图片序号）或 ops（同页操作数组）', {
      code: 'MISSING_BLOCK_CONTENT',
      step: 'validate',
    });
  }

  let requestedSlideId = null;
  if (input.slideId !== undefined) {
    if (!idSchema.safeParse(input.slideId).success) {
      throw new DirectBlockError('input.slideId 格式无效', { code: 'INVALID_SLIDE_ID', step: 'validate' });
    }
    requestedSlideId = input.slideId;
  }

  let continuingDraftId = null;
  let continuingExpectedVersion = null;
  if (input.draftId !== undefined || input.expectedVersion !== undefined) {
    if (input.draftId === undefined || !idSchema.safeParse(input.draftId).success) {
      throw new DirectBlockError('续写已有草稿时必须提供有效的 draftId', {
        code: 'INVALID_DRAFT_ID',
        step: 'validate',
      });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new DirectBlockError('续写已有草稿时必须提供正整数 expectedVersion', {
        code: 'MISSING_EXPECTED_VERSION',
        step: 'validate',
        draftId: input.draftId,
      });
    }
    continuingDraftId = input.draftId;
    continuingExpectedVersion = input.expectedVersion;
  }

  if (input.contextId !== undefined && !idSchema.safeParse(input.contextId).success) {
    throw new DirectBlockError('input.contextId 格式无效', { code: 'INVALID_CONTEXT_ID', step: 'validate' });
  }
  if (input.designMode !== undefined && !designModeSchema.safeParse(input.designMode).success) {
    throw new DirectBlockError('input.designMode 无效', { code: 'INVALID_DESIGN_MODE', step: 'validate' });
  }
  if (input.blockMode !== undefined && typeof input.blockMode !== 'boolean') {
    throw new DirectBlockError('input.blockMode 必须是布尔值', { code: 'INVALID_BLOCK_MODE', step: 'validate' });
  }

  let parsedCustomOps = null;
  let parsedInputReadSet = null;

  if (input.readSet !== undefined) {
    if (!Array.isArray(input.readSet) || input.readSet.length === 0 || input.readSet.length > 5000) {
      throw new DirectBlockError('input.readSet 必须是 1~5000 项的依赖数组', {
        code: 'INVALID_READSET',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
      });
    }
    parsedInputReadSet = input.readSet.map(dep => {
      const parsed = dependencySchema.safeParse(dep);
      if (!parsed.success) {
        throw new DirectBlockError(`input.readSet 依赖项格式无效：${parsed.error.issues[0]?.message ?? '校验失败'}`, {
          code: 'INVALID_READSET',
          step: 'validate',
          draftId: continuingDraftId,
          version: continuingExpectedVersion,
        });
      }
      return parsed.data;
    });
  }

  if (hasImage) {
    if (!Number.isInteger(input.image) || input.image < 1 || input.image > 4) {
      throw new DirectBlockError('input.image 必须是 1~4 的轮次图片序号', {
        code: 'INVALID_IMAGE_NUMBER',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
      });
    }
    if (input.objectId !== undefined && !idSchema.safeParse(input.objectId).success) {
      throw new DirectBlockError('input.objectId 格式无效', {
        code: 'INVALID_OBJECT_ID',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
      });
    }
    if (input.box !== undefined) {
      validateBoxInput(input.box, null, null);
    }
  } else {
    if (!Array.isArray(input.ops) || input.ops.length === 0 || input.ops.length > 60) {
      throw new DirectBlockError('input.ops 必须是 1~60 项的同页原生操作数组', {
        code: 'INVALID_OPS',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
      });
    }
    if (!parsedInputReadSet) {
      throw new DirectBlockError('自定义 input.ops 必须同时提供非空 input.readSet', {
        code: 'MISSING_READSET',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
      });
    }
    parsedCustomOps = input.ops.map(rawOp => {
      if (isPlainObject(rawOp) && DISALLOWED_BLOCK_OP_TYPES.has(rawOp.type)) {
        throw new DirectBlockError(`内容块不允许整稿或页面结构操作：${rawOp.type}`, {
          code: 'DISALLOWED_OP_TYPE',
          step: 'validate',
          draftId: continuingDraftId,
          version: continuingExpectedVersion,
        });
      }
      const parsed = operationSchema.safeParse(rawOp);
      if (!parsed.success) {
        throw new DirectBlockError(`input.ops 操作格式无效：${parsed.error.issues[0]?.message ?? '校验失败'}`, {
          code: 'INVALID_OPS',
          step: 'validate',
          draftId: continuingDraftId,
          version: continuingExpectedVersion,
        });
      }
      return parsed.data;
    });

    const opSlides = new Set();
    for (const op of parsedCustomOps) {
      if (DISALLOWED_BLOCK_OP_TYPES.has(op.type)) {
        throw new DirectBlockError(`内容块不允许整稿或页面结构操作：${op.type}`, {
          code: 'DISALLOWED_OP_TYPE',
          step: 'validate',
          draftId: continuingDraftId,
          version: continuingExpectedVersion,
        });
      }
      if ('slideId' in op && typeof op.slideId === 'string') {
        opSlides.add(op.slideId);
      }
    }
    if (opSlides.size > 1 || (requestedSlideId && opSlides.size === 1 && !opSlides.has(requestedSlideId))) {
      throw new DirectBlockError('禁止跨页操作：所有 ops 必须属于同一目标页面', {
        code: 'CROSS_SLIDE_OPS',
        step: 'validate',
        draftId: continuingDraftId,
        version: continuingExpectedVersion,
        slideId: requestedSlideId,
      });
    }
  }

  const label =
    stripInlineText(input.label, 160) || (hasImage ? `添加图片 #${input.image}` : '更新页面内容块');
  const draftTitle = stripInlineText(input.title ?? input.label ?? label, 200) || label;
  const shouldFinish = input.finish === true;
  const shouldPreview = input.preview !== false;
  const derived = deriveBlockIds({ deckId, turnCode: turnCode.trim(), input });

  let activeDraftId = continuingDraftId;
  let activeVersion = continuingExpectedVersion;
  let activeStatus = continuingDraftId ? 'building' : null;
  let resolvedSlideId = requestedSlideId;

  async function invoke(toolName, rawArgs = {}) {
    if (!ALLOWED_TOOL_SET.has(toolName)) {
      throw new DirectBlockError(`不允许调用受限白名单之外的工具：${toolName}`, {
        code: 'FORBIDDEN_TOOL',
        step: toolName,
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    const cleanArgs = { deckId };
    for (const [k, v] of Object.entries(rawArgs)) {
      if (k !== 'deckId' && v !== undefined) cleanArgs[k] = v;
    }

    let result;
    try {
      result = await call(toolName, cleanArgs);
    } catch (err) {
      if (err instanceof DirectBlockError) throw err;
      throw new DirectBlockError(`${toolName} 调用失败：${err?.message || String(err)}`, {
        code: typeof err?.code === 'string' ? err.code : 'TOOL_CALL_FAILED',
        step: toolName,
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
        cause: err,
      });
    }

    if (!isPlainObject(result)) {
      throw new DirectBlockError(`${toolName} 返回结果格式无效`, {
        code: 'INVALID_TOOL_RESPONSE',
        step: toolName,
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    if (result.isError === true) {
      throw new DirectBlockError(`${toolName} 返回错误：${result.message || result.code || '执行失败'}`, {
        code: typeof result.code === 'string' ? result.code : 'TOOL_CALL_FAILED',
        step: toolName,
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    return result;
  }

  const inspectRes = await invoke('presentation_inspect', {
    ...(requestedSlideId ? { slideId: requestedSlideId } : {}),
    ...(continuingDraftId ? { draftId: continuingDraftId } : {}),
  });

  const slides = Array.isArray(inspectRes.slides) ? inspectRes.slides : [];
  let targetSlide = null;
  if (requestedSlideId) {
    targetSlide = slides.find(s => s?.id === requestedSlideId) ?? null;
    if (!targetSlide) {
      throw new DirectBlockError(`目标页面不存在或未授权：${requestedSlideId}`, {
        code: 'SLIDE_NOT_FOUND',
        step: 'presentation_inspect',
        draftId: activeDraftId,
        version: activeVersion,
        slideId: requestedSlideId,
      });
    }
  } else if (slides.length === 1) {
    targetSlide = slides[0];
  } else if (slides.length === 0) {
    throw new DirectBlockError('当前授权范围内没有可编辑的页面', {
      code: 'NO_AUTHORIZED_SLIDE',
      step: 'presentation_inspect',
      draftId: activeDraftId,
      version: activeVersion,
    });
  } else {
    throw new DirectBlockError('当前授权包含多个页面，请显式指定 input.slideId', {
      code: 'SLIDE_REQUIRED',
      step: 'presentation_inspect',
      draftId: activeDraftId,
      version: activeVersion,
    });
  }

  if (!idSchema.safeParse(targetSlide?.id).success) {
    throw new DirectBlockError('presentation_inspect 未返回有效的页面 ID', {
      code: 'INVALID_INSPECT_RESPONSE',
      step: 'presentation_inspect',
      draftId: activeDraftId,
      version: activeVersion,
    });
  }
  resolvedSlideId = targetSlide.id;

  const pageWidth =
    typeof inspectRes?.pageSize?.width === 'number' && inspectRes.pageSize.width >= 4
      ? inspectRes.pageSize.width
      : 1280;
  const pageHeight =
    typeof inspectRes?.pageSize?.height === 'number' && inspectRes.pageSize.height >= 4
      ? inspectRes.pageSize.height
      : 720;

  const elementsVersion = targetSlide?.fieldVersions?.elements ?? targetSlide?.version;
  if (!Number.isInteger(elementsVersion) || elementsVersion < 1) {
    throw new DirectBlockError('presentation_inspect 未返回有效的页面 elements 字段版本', {
      code: 'INVALID_INSPECT_RESPONSE',
      step: 'presentation_inspect',
      draftId: activeDraftId,
      version: activeVersion,
      slideId: resolvedSlideId,
    });
  }

  let ops;
  let readSet;
  let objectIds;

  if (hasImage) {
    if (input.box !== undefined) {
      try {
        validateBoxInput(input.box, pageWidth, pageHeight);
      } catch (err) {
        throw new DirectBlockError(err.message, {
          code: err.code || 'OUT_OF_BOUNDS',
          step: 'validate',
          draftId: activeDraftId,
          version: activeVersion,
          slideId: resolvedSlideId,
        });
      }
    }

    const imported = await invoke('task_image_import', { number: input.image });
    const assetId = imported.assetId ?? imported.id;
    if (!idSchema.safeParse(assetId).success) {
      throw new DirectBlockError('task_image_import 未返回有效的图片资源 ID', {
        code: 'INVALID_IMAGE_ASSET',
        step: 'task_image_import',
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    const naturalWidth = Number(imported.width);
    const naturalHeight = Number(imported.height);
    if (!Number.isFinite(naturalWidth) || naturalWidth <= 0 || !Number.isFinite(naturalHeight) || naturalHeight <= 0) {
      throw new DirectBlockError('task_image_import 未返回有效的图片尺寸', {
        code: 'INVALID_IMAGE_SIZE',
        step: 'task_image_import',
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }

    const geometry = fitDirectImageGeometry({
      naturalWidth,
      naturalHeight,
      pageWidth,
      pageHeight,
      box: input.box,
    });
    const elementName = stripInlineText(input.name ?? input.label ?? `图片 ${input.image}`, 100) || '图片';
    const element = makeElement({
      id: derived.imageObjectId,
      type: 'image',
      name: elementName,
      assetId,
      image: { crop: { ...fullCrop }, fit: 'contain' },
      geometry,
    });
    elementInputSchema.parse(element);

    ops = [{ type: 'addElement', slideId: resolvedSlideId, element }];
    if (parsedInputReadSet) {
      const otherSlideIds = new Set(slides.map(s => s?.id).filter(id => typeof id === 'string' && id !== resolvedSlideId));
      if (parsedInputReadSet.some(d => otherSlideIds.has(d.targetId))) {
        throw new DirectBlockError('input.readSet 不得引用其他页面', {
          code: 'CROSS_SLIDE_READSET',
          step: 'validate',
          draftId: activeDraftId,
          version: activeVersion,
          slideId: resolvedSlideId,
        });
      }
      const hasElementsDep = parsedInputReadSet.some(
        d => d.targetId === resolvedSlideId && (d.field === 'elements' || d.field === 'all'),
      );
      readSet = hasElementsDep
        ? parsedInputReadSet
        : [...parsedInputReadSet, { targetId: resolvedSlideId, field: 'elements', version: elementsVersion }];
    } else {
      readSet = [{ targetId: resolvedSlideId, field: 'elements', version: elementsVersion }];
    }
    objectIds = [element.id];
  } else {
    try {
      objectIds = validateAndCollectCustomOps({
        ops: parsedCustomOps,
        readSet: parsedInputReadSet,
        slide: targetSlide,
        inspectRes,
        pageWidth,
        pageHeight,
        geometryBounds,
        continuingDraft: Boolean(continuingDraftId),
      });
    } catch (err) {
      throw new DirectBlockError(err.message, {
        code: err.code || 'INVALID_OPS',
        step: 'validate',
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    ops = parsedCustomOps;
    readSet = parsedInputReadSet;
  }

  let expectedVersionForUpdate = continuingExpectedVersion;

  if (!continuingDraftId) {
    const beginRes = await invoke('draft_begin', {
      title: draftTitle,
      idempotencyKey: derived.beginKey,
      contextId: input.contextId,
      designMode: input.designMode,
      blockMode: input.blockMode,
    });
    const newDraftId = beginRes.draftId ?? beginRes.proposalId;
    const begunVersion = Number(beginRes.version);
    if (!idSchema.safeParse(newDraftId).success || !Number.isInteger(begunVersion) || begunVersion < 1) {
      throw new DirectBlockError('draft_begin 未返回有效的 draftId 或 version', {
        code: 'INVALID_TOOL_RESPONSE',
        step: 'draft_begin',
        slideId: resolvedSlideId,
      });
    }
    activeDraftId = newDraftId;
    activeVersion = begunVersion;
    activeStatus = typeof beginRes.status === 'string' ? beginRes.status : 'building';

    const resumedExistingDraft =
      Number(beginRes.operationCount) > 0 ||
      Number(beginRes.progress?.groups) > 0 ||
      activeStatus !== 'building';
    expectedVersionForUpdate = resumedExistingDraft ? 1 : begunVersion;
  }

  const updateRes = await invoke('draft_update', {
    draftId: activeDraftId,
    expectedVersion: expectedVersionForUpdate,
    idempotencyKey: derived.updateKey,
    label,
    phase: 'editing',
    readSet,
    ops,
  });

  const updatedVersion = Number(updateRes.version);
  if (!Number.isInteger(updatedVersion) || updatedVersion < 1) {
    throw new DirectBlockError('draft_update 未返回有效的草稿 version', {
      code: 'INVALID_TOOL_RESPONSE',
      step: 'draft_update',
      draftId: activeDraftId,
      version: activeVersion,
      slideId: resolvedSlideId,
    });
  }
  activeVersion = updatedVersion;
  if (typeof updateRes.status === 'string') {
    activeStatus = updateRes.status;
  }

  let preview;
  if (shouldPreview) {
    const previewRes = await invoke('slide_preview', {
      draftId: activeDraftId,
      slideId: resolvedSlideId,
    });
    if (typeof previewRes.path !== 'string' || !previewRes.path.trim()) {
      throw new DirectBlockError('slide_preview 未返回有效的预览路径 path', {
        code: 'INVALID_PREVIEW_RESPONSE',
        step: 'slide_preview',
        draftId: activeDraftId,
        version: activeVersion,
        slideId: resolvedSlideId,
      });
    }
    preview = previewRes;
  }

  if (shouldFinish) {
    if (activeStatus !== 'pending') {
      const finishRes = await invoke('draft_finish', {
        draftId: activeDraftId,
        expectedVersion: activeVersion,
        idempotencyKey: derived.finishKey,
      });
      const finishedVersion = Number(finishRes.version);
      if (!Number.isInteger(finishedVersion) || finishedVersion < 1) {
        throw new DirectBlockError('draft_finish 未返回有效的草稿 version', {
          code: 'INVALID_TOOL_RESPONSE',
          step: 'draft_finish',
          draftId: activeDraftId,
          version: activeVersion,
          slideId: resolvedSlideId,
        });
      }
      activeVersion = finishedVersion;
      activeStatus = typeof finishRes.status === 'string' ? finishRes.status : 'pending';
    }
  }

  return {
    draftId: activeDraftId,
    version: activeVersion,
    status: activeStatus ?? (shouldFinish ? 'pending' : 'building'),
    slideId: resolvedSlideId,
    label,
    finished: shouldFinish,
    objectIds,
    ...(preview ? { preview } : {}),
  };
}
