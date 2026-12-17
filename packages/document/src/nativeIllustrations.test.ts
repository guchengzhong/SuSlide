import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBatch,
  attachedLine,
  compileNativeIllustration,
  dependenciesFor,
  DocumentError,
  evaluateBlockLocalHints,
  layoutWarnings,
  maxNativeIllustrationElements,
  nativeIconIds,
  nativeIllustrationCatalog,
  nativeIllustrationSpecSchema,
  nativeResearchDiagramIds,
  newDeck,
  resolveEndpoint,
  resolveGeometry,
  searchNativeIllustrations,
  themes,
  validateDeck,
  type Operation,
} from './index.ts';
import { exportPptx } from '../../pptx/src/index.ts';

const ALLOWED_NATIVE_TYPES = new Set(['rect', 'roundRect', 'ellipse', 'line', 'text']);

test('nativeIllustrationCatalog exposes >=16 native icons, required research diagrams, and Chinese search', () => {
  assert.ok(nativeIconIds.length >= 16, `expected >=16 icons, got ${nativeIconIds.length}`);
  assert.ok(nativeResearchDiagramIds.length >= 4);
  for (const requiredId of [
    'diagram-cache-hierarchy',
    'diagram-pipeline-5stage',
    'diagram-transformer-attention',
    'diagram-experiment-control',
  ] as const) {
    assert.ok(nativeResearchDiagramIds.includes(requiredId), `missing required diagram ${requiredId}`);
  }

  assert.equal(nativeIllustrationCatalog.length, nativeIconIds.length + nativeResearchDiagramIds.length);
  assert.ok(searchNativeIllustrations('芯片').some(item => item.id === 'icon-chip'));
  assert.ok(searchNativeIllustrations('缓存').some(item => item.id === 'diagram-cache-hierarchy'));
  assert.ok(searchNativeIllustrations('流水线').some(item => item.id === 'diagram-pipeline-5stage'));
  assert.ok(searchNativeIllustrations('注意力').some(item => item.id === 'diagram-transformer-attention'));
  assert.ok(searchNativeIllustrations('实验 对照').some(item => item.id === 'diagram-experiment-control'));
  assert.equal(
    searchNativeIllustrations('', { kind: 'diagram' }).length,
    nativeResearchDiagramIds.length,
  );
});

test('all icons and research diagrams compile to bounded pure native objects, support group/ungroup & 1-step undo', () => {
  for (const meta of nativeIllustrationCatalog) {
    for (const [mode, size, bg, theme] of [
      ['default', meta.defaultSize, '#FFFFFF', themes[0]],
      ['minSize', meta.minSize, '#0F172A', undefined],
    ] as const) {
      const box = {
        x: 64,
        y: 72,
        width: size.width,
        height: size.height,
      };
      const compiled = compileNativeIllustration(
        { id: meta.id, ...box },
        { idPrefix: `t_${mode}`, theme, slideBackground: bg },
      );

      assert.ok(compiled.elements.length >= 3, `${meta.id} (${mode}) too few elements`);
      assert.ok(
        compiled.elements.length <= maxNativeIllustrationElements,
        `${meta.id} (${mode}) exceeded ${maxNativeIllustrationElements}: ${compiled.elements.length}`,
      );
      assert.equal(compiled.groups.length, 1, `${meta.id} should emit 1 top-level group`);
      assert.deepEqual(
        compiled.groups[0].objectIds,
        compiled.elements.map(e => e.id),
      );

      for (const el of compiled.elements) {
        assert.ok(
          ALLOWED_NATIVE_TYPES.has(el.type),
          `${meta.id} emitted disallowed element type ${el.type}`,
        );
        assert.equal(el.path, undefined, `${meta.id} must not emit freeform vector path`);
      }

      // Apply onto a real Deck in one atomic batch (matching Web pasteObject & MCP block replacement)
      let deck = newDeck(`deck_${meta.id}_${mode}`, meta.name, 's1');
      if (bg !== '#FFFFFF') {
        const bgOps: Operation[] = [{ type: 'setBackground', slideId: 's1', background: bg, followTheme: null }];
        deck = applyBatch(deck, {
          idempotencyKey: `bg_${meta.id}_${mode}`,
          readSet: dependenciesFor(deck, bgOps),
          ops: bgOps,
        }).deck;
      }

      const insertOps: Operation[] = [
        ...compiled.elements.map(
          (element): Operation => ({ type: 'addElement', slideId: 's1', element }),
        ),
        ...compiled.groups.map(
          (group): Operation => ({
            type: 'groupElements',
            slideId: 's1',
            groupId: group.id,
            name: group.name,
            objectIds: group.objectIds,
          }),
        ),
      ];
      assert.ok(insertOps.length <= 60, `${meta.id} batch ops must stay well below 60-op limit`);

      const applied = applyBatch(deck, {
        idempotencyKey: `ins_${meta.id}_${mode}`,
        readSet: dependenciesFor(deck, insertOps),
        ops: insertOps,
      });
      validateDeck(applied.deck);

      const slide = applied.deck.slides[0];
      assert.equal(slide.elements.length, compiled.elements.length);
      assert.equal(slide.groups?.length, 1);

      // Every resolved geometry stays strictly within the requested placement box (with 1px stroke tolerance)
      for (const el of slide.elements) {
        const g = resolveGeometry(slide, el);
        if (el.type !== 'line') {
          assert.ok(g.x >= box.x - 1.5, `${meta.id} (${mode}) ${el.name} x=${g.x} < ${box.x}`);
          assert.ok(g.y >= box.y - 1.5, `${meta.id} (${mode}) ${el.name} y=${g.y} < ${box.y}`);
          assert.ok(
            g.x + g.width <= box.x + box.width + 1.5,
            `${meta.id} (${mode}) ${el.name} right=${g.x + g.width} > ${box.x + box.width}`,
          );
          assert.ok(
            g.y + g.height <= box.y + box.height + 1.5,
            `${meta.id} (${mode}) ${el.name} bottom=${g.y + g.height} > ${box.y + box.height}`,
          );
        }
      }

      // Default size must produce zero document layout warnings and zero block overflow/OOB hints
      if (mode === 'default') {
        assert.deepEqual(
          layoutWarnings(applied.deck),
          [],
          `${meta.id} should have zero layoutWarnings`,
        );
        const hints = evaluateBlockLocalHints(
          slide,
          slide.elements.map(e => e.id),
        ).filter(h => h.code === 'OUT_OF_BOUNDS' || h.code === 'TEXT_OVERFLOW');
        assert.deepEqual(hints, [], `${meta.id} unexpected local overflow/OOB hints`);
      }

      // Ungrouping turns the resource into independent native objects
      const ungroupOp: Operation[] = [
        { type: 'ungroupElements', slideId: 's1', groupId: compiled.groups[0].id },
      ];
      const ungrouped = applyBatch(applied.deck, {
        idempotencyKey: `ung_${meta.id}_${mode}`,
        readSet: dependenciesFor(applied.deck, ungroupOp),
        ops: ungroupOp,
      }).deck;
      assert.equal(ungrouped.slides[0].groups?.length ?? 0, 0);
      assert.equal(ungrouped.slides[0].elements.length, compiled.elements.length);

      // Single-step Undo of the atomic insert restores the slide completely
      const undone = applyBatch(applied.deck, {
        idempotencyKey: `undo_${meta.id}_${mode}`,
        readSet: applied.undoReadSet,
        ops: applied.inverse,
      }).deck;
      assert.equal(undone.slides[0].elements.length, 0);
      assert.equal(undone.slides[0].groups?.length ?? 0, 0);
    }
  }
});

test('research diagrams use real anchored connector arrows that follow node moves and never fabricate stats', () => {
  for (const id of nativeResearchDiagramIds) {
    const compiled = compileNativeIllustration({
      id,
      x: 120,
      y: 140,
      width: 880,
      height: 360,
    });

    // No fabricated percentages, speedup multipliers, or benchmark numbers in default labels
    for (const el of compiled.elements) {
      if (el.text) {
        assert.ok(
          !/\d+(\.\d+)?\s*(%|倍|ms|ns|GB|TB|TOPS|p\s*<)/i.test(el.text),
          `${id} must not fabricate numerical statistics: "${el.text}"`,
        );
      }
    }

    const anchoredArrows = compiled.elements.filter(
      el =>
        el.type === 'line' &&
        attachedLine(el) &&
        el.connector?.endArrow === true &&
        'objectId' in el.connector.start &&
        'objectId' in el.connector.end,
    );
    assert.ok(anchoredArrows.length >= 3, `${id} expected >=3 anchored connector arrows, got ${anchoredArrows.length}`);

    let deck = newDeck(`conn_${id}`, id, 's1');
    const ops: Operation[] = compiled.elements.map(element => ({
      type: 'addElement',
      slideId: 's1',
      element,
    }));
    deck = applyBatch(deck, {
      idempotencyKey: `c_add_${id}`,
      readSet: dependenciesFor(deck, ops),
      ops,
    }).deck;

    const firstArrow = deck.slides[0].elements.find(e => e.id === anchoredArrows[0].id)!;
    const targetId = (firstArrow.connector!.end as { objectId: string }).objectId;
    const targetNode = deck.slides[0].elements.find(e => e.id === targetId)!;
    const beforeEnd = resolveEndpoint(deck.slides[0], firstArrow.connector!.end);

    const moveOps: Operation[] = [
      {
        type: 'setGeometry',
        slideId: 's1',
        objectId: targetId,
        geometry: { x: targetNode.geometry.x + 28, y: targetNode.geometry.y + 18 },
      },
    ];
    const movedDeck = applyBatch(deck, {
      idempotencyKey: `c_mv_${id}`,
      readSet: dependenciesFor(deck, moveOps),
      ops: moveOps,
    }).deck;
    const afterArrow = movedDeck.slides[0].elements.find(e => e.id === firstArrow.id)!;
    const afterEnd = resolveEndpoint(movedDeck.slides[0], afterArrow.connector!.end);

    assert.equal(Math.round(afterEnd.x - beforeEnd.x), 28);
    assert.equal(Math.round(afterEnd.y - beforeEnd.y), 18);
  }
});

test('custom colors, labels override, strict whitelist, and small/OOB bounds validation', () => {
  const custom = compileNativeIllustration({
    id: 'diagram-pipeline-5stage',
    x: 100,
    y: 180,
    width: 920,
    height: 300,
    color: '#0F766E',
    accent: '#D97706',
    labels: {
      if: '取指阶段 IF',
      wb: '写回寄存器 WB',
    },
  });
  const texts = custom.elements.map(e => e.text).filter(Boolean);
  assert.ok(texts.some(t => t.includes('取指阶段 IF')));
  assert.ok(texts.some(t => t.includes('写回寄存器 WB')));
  assert.ok(custom.elements.some(e => e.style.fill === '#0F766E' || e.style.stroke === '#0F766E'));
  assert.ok(custom.elements.some(e => e.style.fill === '#D97706' || e.style.stroke === '#D97706'));

  // Rejects region too small for complex diagram (prevents small-box clipping/misdrawing)
  assert.throws(
    () =>
      compileNativeIllustration({
        id: 'diagram-transformer-attention',
        x: 100,
        y: 100,
        width: 240,
        height: 160,
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'ILLUSTRATION_BOUNDS_TOO_SMALL',
  );

  // Rejects region overflowing 1280x720 slide canvas
  assert.throws(
    () =>
      compileNativeIllustration({
        id: 'icon-chip',
        x: 1220,
        y: 100,
        width: 96,
        height: 96,
      }),
    (err: unknown) => err instanceof DocumentError && err.code === 'ILLUSTRATION_OUT_OF_BOUNDS',
  );

  // Strict whitelist rejects unknown IDs and freeform fields (no svg/path injection)
  assert.equal(
    nativeIllustrationSpecSchema.safeParse({
      id: 'custom-svg-hack',
      x: 100,
      y: 100,
      width: 96,
      height: 96,
    }).success,
    false,
  );
  assert.equal(
    nativeIllustrationSpecSchema.safeParse({
      id: 'icon-chip',
      x: 100,
      y: 100,
      width: 96,
      height: 96,
      svg: '<svg></svg>',
    }).success,
    false,
  );
});

test('exportPptx exports slides containing grouped native icons and anchored research diagrams cleanly', async () => {
  let deck = newDeck('pptx_native_res', '原生设计资源导出测试', 's1');
  const firstDiagram = compileNativeIllustration(
    {
      id: 'diagram-transformer-attention',
      x: 80,
      y: 160,
      width: 820,
      height: 400,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
    { idPrefix: 'exp_tf' },
  );
  const chipIcon = compileNativeIllustration(
    {
      id: 'icon-chip',
      x: 980,
      y: 180,
      width: 120,
      height: 120,
      color: '#1D4ED8',
      accent: '#0D9488',
    },
    { idPrefix: 'exp_chip' },
  );
  const expIcon = compileNativeIllustration(
    {
      id: 'icon-experiment',
      x: 980,
      y: 340,
      width: 120,
      height: 120,
      color: '#0F766E',
      accent: '#D97706',
    },
    { idPrefix: 'exp_lab' },
  );

  const ops: Operation[] = [
    ...[...firstDiagram.elements, ...chipIcon.elements, ...expIcon.elements].map(
      (element): Operation => ({ type: 'addElement', slideId: 's1', element }),
    ),
    ...[...firstDiagram.groups, ...chipIcon.groups, ...expIcon.groups].map(
      (group): Operation => ({
        type: 'groupElements',
        slideId: 's1',
        groupId: group.id,
        name: group.name,
        objectIds: group.objectIds,
      }),
    ),
  ];
  deck = applyBatch(deck, {
    idempotencyKey: 'pptx_native_ops',
    readSet: dependenciesFor(deck, ops),
    ops,
  }).deck;

  const bytes = await exportPptx(deck, new Map());
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.length > 4000, `expected valid PPTX archive, got ${bytes.length} bytes`);
  // ZIP magic header 'PK'
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
});
