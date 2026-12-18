import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_DIRECT_BLOCK_TOOLS,
  DirectBlockError,
  applyDirectBlock,
  fitDirectImageGeometry,
} from './direct-block.mjs';

let cachedDoc = null;
async function getDoc() {
  if (cachedDoc) return cachedDoc;
  try {
    cachedDoc = await import('@suslide/document');
    return cachedDoc;
  } catch (err) {
    if (err?.code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') {
      const api = await import('tsx/esm/api');
      cachedDoc = await api.tsImport('@suslide/document', import.meta.url);
      return cachedDoc;
    }
    throw err;
  }
}

async function createMockMcpHarness({
  deckId = 'deck_demo',
  slidesSpec = [{ id: 'slide_1', name: '封面' }],
  authorizedSlideIds = null,
  images = {
    1: { id: 'asset_hero_1', width: 600, height: 400, mime: 'image/png' },
    2: { id: 'asset_wide_2', width: 2400, height: 1200, mime: 'image/jpeg' },
    3: { id: 'asset_sq_3', width: 800, height: 800, mime: 'image/png' },
  },
  initialElementsBySlide = {},
  failOn = null,
} = {}) {
  const { newDeck, applyBatch, checkDependencies, makeElement } = await getDoc();

  let formalDeck = newDeck(deckId, '测试文稿', slidesSpec[0].id);
  formalDeck.slides[0].name = slidesSpec[0].name ?? '第 1 页';

  for (let i = 1; i < slidesSpec.length; i++) {
    const s = slidesSpec[i];
    const res = applyBatch(
      formalDeck,
      {
        idempotencyKey: `init_slide_${i}`,
        readSet: [{ targetId: deckId, field: 'slides', version: formalDeck.fieldVersions.slides }],
        ops: [{ type: 'addSlide', slideId: s.id, name: s.name ?? `第 ${i + 1} 页` }],
      },
      { actorRole: 'editor' },
    );
    formalDeck = res.deck;
  }

  for (const [slideId, elems] of Object.entries(initialElementsBySlide)) {
    for (const [idx, elSpec] of elems.entries()) {
      const slide = formalDeck.slides.find(s => s.id === slideId);
      const element = elSpec.style ? elSpec : makeElement(elSpec);
      const res = applyBatch(
        formalDeck,
        {
          idempotencyKey: `init_el_${slideId}_${idx}`,
          readSet: [{ targetId: slideId, field: 'elements', version: slide.fieldVersions.elements }],
          ops: [{ type: 'addElement', slideId, element }],
        },
        { actorRole: 'editor' },
      );
      formalDeck = res.deck;
    }
  }

  const calls = [];
  const draftsById = new Map();
  const draftsByBeginKey = new Map();
  let draftSeq = 0;
  let previewSeq = 0;

  function visibleSlides(deck, slideId) {
    return deck.slides.filter(s => {
      if (authorizedSlideIds && !authorizedSlideIds.includes(s.id)) return false;
      if (slideId && s.id !== slideId) return false;
      return true;
    });
  }

  async function call(name, args) {
    assert.ok(
      ALLOWED_DIRECT_BLOCK_TOOLS.includes(name),
      `调用了未授权工具：${name}`,
    );
    assert.equal(args?.deckId, deckId, `${name} 必须携带 deckId`);
    calls.push({ name, args: structuredClone(args) });

    if (typeof failOn === 'function') {
      const maybeErr = failOn(name, args, calls.length);
      if (maybeErr) throw maybeErr;
    }

    if (name === 'presentation_inspect') {
      const source = args.draftId ? draftsById.get(args.draftId)?.draft : formalDeck;
      if (args.draftId && !source) {
        const err = new Error('找不到增量草稿');
        err.code = 'DRAFT_NOT_FOUND';
        throw err;
      }
      const selected = visibleSlides(source, args.slideId);
      const objects = selected.flatMap(slide =>
        slide.elements.map(e => ({
          slideId: slide.id,
          objectId: e.id,
          name: e.name,
          type: e.type,
          geometry: structuredClone(e.geometry),
          fieldVersions: structuredClone(e.fieldVersions),
          version: e.version,
        })),
      );
      return {
        deckId,
        title: source.title,
        revision: source.revision,
        pageSize: structuredClone(source.pageSize),
        slides: selected.map(s => ({
          id: s.id,
          name: s.name,
          background: s.background,
          version: s.version,
          fieldVersions: structuredClone(s.fieldVersions),
          objectCount: s.elements.length,
        })),
        objects,
      };
    }

    if (name === 'task_image_import') {
      const img = images[args.number];
      if (!img) {
        const err = new Error('当前轮次没有这张图片');
        err.code = 'IMAGE_NOT_FOUND';
        throw err;
      }
      return { ...img, assetId: img.id };
    }

    if (name === 'draft_begin') {
      const payloadHash = JSON.stringify({
        title: args.title,
        contextId: args.contextId,
        designMode: args.designMode,
        blockMode: args.blockMode,
      });
      const existing = draftsByBeginKey.get(args.idempotencyKey);
      if (existing) {
        if (existing.beginHash !== payloadHash) {
          const err = new Error('草稿请求编号已用于不同内容');
          err.code = 'IDEMPOTENCY_MISMATCH';
          throw err;
        }
        return {
          draftId: existing.id,
          proposalId: existing.id,
          deckId,
          status: existing.status,
          version: existing.version,
          operationCount: existing.ops.length,
          progress: { groups: existing.groups },
        };
      }
      draftSeq += 1;
      const id = `proposal_${draftSeq}`;
      const record = {
        id,
        beginHash: payloadHash,
        status: 'building',
        version: 1,
        groups: 0,
        ops: [],
        draft: structuredClone(formalDeck),
        requests: new Map(),
      };
      draftsById.set(id, record);
      draftsByBeginKey.set(args.idempotencyKey, record);
      return {
        draftId: id,
        proposalId: id,
        deckId,
        status: record.status,
        version: record.version,
        operationCount: 0,
        progress: { groups: 0 },
      };
    }

    if (name === 'draft_update') {
      const record = draftsById.get(args.draftId);
      if (!record) {
        const err = new Error('找不到增量草稿');
        err.code = 'DRAFT_NOT_FOUND';
        throw err;
      }
      const reqHash = JSON.stringify({
        expectedVersion: args.expectedVersion,
        label: args.label,
        phase: args.phase,
        readSet: args.readSet,
        ops: args.ops,
      });
      if (record.requests.has(args.idempotencyKey)) {
        if (record.requests.get(args.idempotencyKey) !== reqHash) {
          const err = new Error('同一步请求编号携带了不同内容');
          err.code = 'IDEMPOTENCY_MISMATCH';
          throw err;
        }
        return {
          draftId: record.id,
          proposalId: record.id,
          deckId,
          status: record.status,
          version: record.version,
          operationCount: record.ops.length,
          progress: { groups: record.groups },
        };
      }
      if (record.status !== 'building') {
        const err = new Error('草稿已停止或已完成');
        err.code = 'DRAFT_CLOSED';
        throw err;
      }
      if (record.version !== args.expectedVersion) {
        const err = new Error('草稿版本冲突');
        err.code = 'DRAFT_VERSION_CONFLICT';
        throw err;
      }
      checkDependencies(record.draft, args.readSet, args.ops);
      const applied = applyBatch(
        record.draft,
        { idempotencyKey: args.idempotencyKey, readSet: args.readSet, ops: args.ops },
        { actorRole: 'agent' },
      );
      record.draft = applied.deck;
      record.ops.push(...args.ops);
      record.groups += 1;
      record.version += 1;
      record.requests.set(args.idempotencyKey, reqHash);
      return {
        draftId: record.id,
        proposalId: record.id,
        deckId,
        status: record.status,
        version: record.version,
        operationCount: record.ops.length,
        progress: { groups: record.groups },
      };
    }

    if (name === 'slide_preview') {
      const record = args.draftId ? draftsById.get(args.draftId) : null;
      if (args.draftId && !record) {
        const err = new Error('找不到增量草稿');
        err.code = 'DRAFT_NOT_FOUND';
        throw err;
      }
      const deck = record ? record.draft : formalDeck;
      const slide = visibleSlides(deck, args.slideId)[0];
      if (!slide) {
        const err = new Error('页面不存在');
        err.code = 'TARGET_DELETED';
        throw err;
      }
      previewSeq += 1;
      return {
        path: `/tmp/suslide-direct-turn-demo/tool-${previewSeq}.png`,
        slideId: slide.id,
        width: 960,
        height: 540,
      };
    }

    if (name === 'draft_finish') {
      const record = draftsById.get(args.draftId);
      if (!record) {
        const err = new Error('找不到增量草稿');
        err.code = 'DRAFT_NOT_FOUND';
        throw err;
      }
      const reqHash = JSON.stringify({ expectedVersion: args.expectedVersion });
      if (record.requests.has(args.idempotencyKey)) {
        if (record.requests.get(args.idempotencyKey) !== reqHash) {
          const err = new Error('同一步请求编号携带了不同内容');
          err.code = 'IDEMPOTENCY_MISMATCH';
          throw err;
        }
        return {
          draftId: record.id,
          proposalId: record.id,
          deckId,
          status: record.status,
          version: record.version,
          operationCount: record.ops.length,
        };
      }
      if (record.status !== 'building') {
        const err = new Error('草稿已结束');
        err.code = 'DRAFT_CLOSED';
        throw err;
      }
      if (record.version !== args.expectedVersion) {
        const err = new Error('草稿版本冲突');
        err.code = 'DRAFT_VERSION_CONFLICT';
        throw err;
      }
      record.status = 'pending';
      record.version += 1;
      record.requests.set(args.idempotencyKey, reqHash);
      return {
        draftId: record.id,
        proposalId: record.id,
        deckId,
        status: record.status,
        version: record.version,
        operationCount: record.ops.length,
      };
    }

    throw new Error(`未知模拟工具：${name}`);
  }

  return {
    call,
    calls,
    draftsById,
    getFormalDeck: () => formalDeck,
  };
}

test('单页授权省略 slideId 时自动选中唯一页，原尺寸居中落稿并生成待审提案（不改正式稿）', async () => {
  const harness = await createMockMcpHarness({
    initialElementsBySlide: {
      slide_1: [
        {
          id: 'existing_title',
          type: 'text',
          name: '标题',
          text: '既有封面标题',
          geometry: { x: 80, y: 60, width: 600, height: 80, rotation: 0 },
        },
      ],
    },
  });

  const res = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-0a1b2c3d',
    input: { image: 1, label: '主图', finish: true },
    call: harness.call,
  });

  assert.equal(res.draftId, 'proposal_1');
  assert.equal(res.version, 3);
  assert.equal(res.status, 'pending');
  assert.equal(res.slideId, 'slide_1');
  assert.equal(res.finished, true);
  assert.equal(res.preview?.path, '/tmp/suslide-direct-turn-demo/tool-1.png');

  assert.deepEqual(
    harness.calls.map(c => c.name),
    [
      'presentation_inspect',
      'task_image_import',
      'draft_begin',
      'draft_update',
      'slide_preview',
      'draft_finish',
    ],
  );

  // Formal deck remains completely untouched (no auto-approve / no direct write)
  assert.equal(harness.getFormalDeck().slides[0].elements.length, 1);

  // Draft preserves existing element and appends centered 600x400 image on 1280x720 page
  const draftSlide = harness.draftsById.get('proposal_1').draft.slides[0];
  assert.equal(draftSlide.elements.length, 2);
  assert.equal(draftSlide.elements[0].id, 'existing_title');
  const addedImg = draftSlide.elements[1];
  assert.equal(addedImg.type, 'image');
  assert.equal(addedImg.assetId, 'asset_hero_1');
  assert.deepEqual(addedImg.geometry, { x: 340, y: 160, width: 600, height: 400, rotation: 0 });
  assert.deepEqual(addedImg.image, {
    crop: { x: 0, y: 0, width: 1, height: 1 },
    fit: 'contain',
  });
});

test('大图默认等比缩小不超页，input.box 按 contain 居中适配且拒绝越界 box', async () => {
  const scaled = fitDirectImageGeometry({
    naturalWidth: 2400,
    naturalHeight: 1200,
    pageWidth: 1280,
    pageHeight: 720,
  });
  assert.deepEqual(scaled, { x: 0, y: 40, width: 1280, height: 640, rotation: 0 });

  const harness = await createMockMcpHarness();
  const res = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-11223344',
    input: {
      slideId: 'slide_1',
      image: 3,
      box: { x: 100, y: 120, width: 600, height: 400 },
    },
    call: harness.call,
  });

  // Default finish=false: draft stays building at version 2 without calling draft_finish
  assert.equal(res.status, 'building');
  assert.equal(res.version, 2);
  assert.equal(res.finished, false);
  assert.ok(!harness.calls.some(c => c.name === 'draft_finish'));

  const addedImg = harness.draftsById.get(res.draftId).draft.slides[0].elements[0];
  // 800x800 inside 600x400 box -> 400x400 centered at x=100+(600-400)/2=200, y=120
  assert.deepEqual(addedImg.geometry, { x: 200, y: 120, width: 400, height: 400, rotation: 0 });

  // Out-of-bounds box fails before draft_begin
  const beforeDraftCount = harness.draftsById.size;
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-11223344',
        input: {
          slideId: 'slide_1',
          image: 1,
          box: { x: 920, y: 100, width: 420, height: 300 },
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'OUT_OF_BOUNDS',
  );
  assert.equal(harness.draftsById.size, beforeDraftCount);
});

test('分块续写（draftId + expectedVersion）与自定义同页 ops + readSet 衔接并校验版本冲突', async () => {
  const { makeElement } = await getDoc();
  const harness = await createMockMcpHarness({
    slidesSpec: [
      { id: 'slide_1', name: '封面' },
      { id: 'slide_2', name: '内容页' },
    ],
  });

  // Block 1: image block with finish omitted (defaults to false)
  const first = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-55667788',
    input: {
      slideId: 'slide_2',
      label: '配图块',
      image: 1,
      box: { x: 680, y: 160, width: 520, height: 380 },
    },
    call: harness.call,
  });
  assert.equal(first.status, 'building');
  assert.equal(first.version, 2);

  // Inspect draft slide_2 elements version for Block 2's readSet
  const draftSlide2 = harness.draftsById.get(first.draftId).draft.slides.find(s => s.id === 'slide_2');
  const captionElement = makeElement({
    id: 'caption_txt_1',
    type: 'text',
    name: '图注',
    text: '实验架构配图说明',
    geometry: { x: 80, y: 200, width: 520, height: 96, rotation: 0 },
  });

  const second = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-55667788',
    input: {
      draftId: first.draftId,
      expectedVersion: first.version,
      slideId: 'slide_2',
      label: '文字说明块',
      readSet: [
        {
          targetId: 'slide_2',
          field: 'elements',
          version: draftSlide2.fieldVersions.elements,
        },
      ],
      ops: [{ type: 'addElement', slideId: 'slide_2', element: captionElement }],
      finish: true,
    },
    call: harness.call,
  });

  assert.equal(second.draftId, first.draftId);
  assert.equal(second.version, 4);
  assert.equal(second.status, 'pending');
  assert.equal(second.finished, true);
  assert.equal(
    harness.draftsById.get(first.draftId).draft.slides.find(s => s.id === 'slide_2').elements.length,
    2,
  );

  // Stale expectedVersion is rejected with draftId & version attached
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-55667788',
        input: {
          draftId: first.draftId,
          expectedVersion: 2,
          slideId: 'slide_2',
          image: 2,
        },
        call: harness.call,
      }),
    err =>
      err instanceof DirectBlockError &&
      err.draftId === first.draftId &&
      err.version === 2,
  );
});

test('安全边界：拦截多页缺 slideId、缺 readSet、跨页、结构性操作、清空已有页与越界坐标', async () => {
  const { makeElement } = await getDoc();
  const harness = await createMockMcpHarness({
    slidesSpec: [
      { id: 'slide_1', name: '第 1 页' },
      { id: 'slide_2', name: '第 2 页' },
    ],
    initialElementsBySlide: {
      slide_1: [
        {
          id: 'obj_a',
          type: 'text',
          name: 'A',
          text: '对象 A',
          geometry: { x: 80, y: 80, width: 300, height: 60, rotation: 0 },
        },
        {
          id: 'obj_b',
          type: 'text',
          name: 'B',
          text: '对象 B',
          geometry: { x: 80, y: 180, width: 300, height: 60, rotation: 0 },
        },
      ],
    },
  });

  // 1. Multi-slide deck without slideId
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: { image: 1 },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'SLIDE_REQUIRED',
  );

  // 2. Custom ops missing readSet
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: {
          slideId: 'slide_1',
          ops: [{ type: 'setText', slideId: 'slide_1', objectId: 'obj_a', text: '新文本' }],
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'MISSING_READSET',
  );

  // 3. Cross-slide ops
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: {
          slideId: 'slide_1',
          readSet: [{ targetId: 'obj_a', field: 'text', version: 1 }],
          ops: [{ type: 'setText', slideId: 'slide_2', objectId: 'obj_a', text: '越页' }],
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'CROSS_SLIDE_OPS',
  );

  // 4. Disallowed deck/slide structural op
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: {
          slideId: 'slide_1',
          readSet: [{ targetId: 'deck_demo', field: 'slides', version: 2 }],
          ops: [{ type: 'deleteSlide', slideId: 'slide_1' }],
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'DISALLOWED_OP_TYPE',
  );

  // 5. Auto-clearing / deleting all existing objects on a non-empty slide
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: {
          slideId: 'slide_1',
          readSet: [
            { targetId: 'obj_a', field: 'all', version: 1 },
            { targetId: 'obj_b', field: 'all', version: 1 },
          ],
          ops: [
            { type: 'deleteElement', slideId: 'slide_1', objectId: 'obj_a' },
            { type: 'deleteElement', slideId: 'slide_1', objectId: 'obj_b' },
          ],
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'CLEAR_SLIDE_FORBIDDEN',
  );

  // 6. Out-of-bounds addElement in custom ops
  const oobEl = makeElement({
    id: 'oob_rect',
    type: 'rect',
    geometry: { x: 1100, y: 100, width: 260, height: 120, rotation: 0 },
  });
  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-99aabbcc',
        input: {
          slideId: 'slide_1',
          readSet: [{ targetId: 'slide_1', field: 'elements', version: 3 }],
          ops: [{ type: 'addElement', slideId: 'slide_1', element: oobEl }],
        },
        call: harness.call,
      }),
    err => err instanceof DirectBlockError && err.code === 'OUT_OF_BOUNDS',
  );

  // Zero drafts were created by any rejected request
  assert.equal(harness.draftsById.size, 0);
});

test('中途工具报错立即停止、脱敏并附带 draftId 与 version，绝不自动调用 draft_finish', async () => {
  let shouldFailPreview = true;
  const harness = await createMockMcpHarness({
    failOn(name) {
      if (name === 'slide_preview' && shouldFailPreview) {
        return new Error('预览渲染异常 Bearer super_secret_turn_token_12345');
      }
      return null;
    },
  });

  await assert.rejects(
    () =>
      applyDirectBlock({
        deckId: 'deck_demo',
        turnCode: 'r-deadbeef',
        input: { image: 1, label: '主视觉', finish: true },
        call: harness.call,
      }),
    err => {
      assert.ok(err instanceof DirectBlockError);
      assert.equal(err.step, 'slide_preview');
      assert.equal(err.draftId, 'proposal_1');
      assert.equal(err.version, 2);
      assert.equal(err.slideId, 'slide_1');
      assert.ok(!err.message.includes('super_secret_turn_token_12345'));
      assert.ok(err.message.includes('proposal_1'));
      return true;
    },
  );

  // Must NOT have called draft_finish after slide_preview failed
  assert.ok(!harness.calls.some(c => c.name === 'draft_finish'));
  assert.equal(harness.draftsById.get('proposal_1').status, 'building');

  // Same request retried after transient error recovers idempotently without duplicating draft or element
  shouldFailPreview = false;
  const recovered = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-deadbeef',
    input: { finish: true, label: '主视觉', image: 1 }, // different key order, same canonical input
    call: harness.call,
  });

  assert.equal(recovered.draftId, 'proposal_1');
  assert.equal(recovered.version, 3);
  assert.equal(recovered.status, 'pending');
  assert.equal(harness.draftsById.size, 1);
  assert.equal(harness.draftsById.get('proposal_1').draft.slides[0].elements.length, 1);
});

test('相同 input.key 重试幂等不重复建稿或插元素，不同 turnCode 生成独立幂等键与对象 ID', async () => {
  const harness = await createMockMcpHarness();

  const runA1 = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-aaaa1111',
    input: { key: 'hero-slot', image: 1, finish: true },
    call: harness.call,
  });
  const runA2 = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-aaaa1111',
    input: { key: 'hero-slot', image: 1, finish: true },
    call: harness.call,
  });

  assert.equal(runA1.draftId, runA2.draftId);
  assert.deepEqual(runA1.objectIds, runA2.objectIds);
  assert.equal(harness.draftsById.size, 1);
  assert.equal(harness.draftsById.get(runA1.draftId).draft.slides[0].elements.length, 1);

  const runB = await applyDirectBlock({
    deckId: 'deck_demo',
    turnCode: 'r-bbbb2222',
    input: { key: 'hero-slot', image: 1, finish: false },
    call: harness.call,
  });
  assert.notEqual(runB.draftId, runA1.draftId);
  assert.notDeepEqual(runB.objectIds, runA1.objectIds);
});
