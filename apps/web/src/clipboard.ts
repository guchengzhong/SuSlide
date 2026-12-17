import { z } from 'zod';
import {
  cloneSlideSemanticsWithIdMap,
  elementInputSchema,
  extractSelectionSemanticsForClipboard,
  extractSvgFromClipboardPayload,
  groupInputSchema,
  importSvgToElements,
  maxElementsPerSlide,
  remapSemanticBlocksWithIdMap,
  storedSemanticBlockSchema,
  type Deck,
  type ElementInput,
  type GroupInput,
  type Operation,
  type Slide,
  type SlideSemantics,
  type StoredSemanticBlock,
} from '@suslide/document';

export type ObjectClipboard = {
  elements: ElementInput[];
  groups: GroupInput[];
  semantics?: StoredSemanticBlock[];
};

export const objectMime = 'application/x-mappt-elements+json';

const FORBIDDEN_OWN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertPlainDataTree(value: unknown, depth = 0): void {
  if (depth > 32) {
    throw new Error('剪贴板数据结构层级过深');
  }
  if (value === null || value === undefined) return;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new Error('剪贴板数值无效');
    return;
  }
  if (kind !== 'object') {
    throw new Error('剪贴板包含不支持的数据类型');
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error('剪贴板数组对象不合法');
    }
    for (let i = 0; i < value.length; i++) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (desc && (desc.get || desc.set)) throw new Error('剪贴板不允许包含动态访问器');
      assertPlainDataTree(value[i], depth + 1);
    }
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error('剪贴板对象原型不合法');
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const [key, desc] of Object.entries(descriptors)) {
    if (FORBIDDEN_OWN_KEYS.has(key) || desc.get || desc.set) {
      throw new Error('剪贴板包含非法字段或代理访问器');
    }
    assertPlainDataTree(desc.value, depth + 1);
  }
}

const schema = z
  .strictObject({
    version: z.literal(1),
    elements: z.array(elementInputSchema).min(1).max(maxElementsPerSlide),
    groups: z.array(groupInputSchema).max(150),
    semantics: z.array(storedSemanticBlockSchema).max(150).optional(),
  })
  .superRefine((v, ctx) => {
    const byId = new Map(v.elements.map(e => [e.id, e]));
    if (byId.size !== v.elements.length) {
      ctx.addIssue({ code: 'custom', message: '剪贴板对象 ID 重复' });
      return;
    }

    const groupIds = new Set<string>();
    const groupedMembers = new Set<string>();
    for (const g of v.groups) {
      if (groupIds.has(g.id) || byId.has(g.id)) {
        ctx.addIssue({ code: 'custom', message: '剪贴板组合 ID 冲突' });
        return;
      }
      groupIds.add(g.id);
      if (new Set(g.objectIds).size !== g.objectIds.length) {
        ctx.addIssue({ code: 'custom', message: '剪贴板组合内对象 ID 重复' });
        return;
      }
      for (const memberId of g.objectIds) {
        if (!byId.has(memberId) || groupedMembers.has(memberId)) {
          ctx.addIssue({ code: 'custom', message: '剪贴板组合引用无效或重叠' });
          return;
        }
        groupedMembers.add(memberId);
      }
    }

    for (const el of v.elements) {
      if (!el.connector) continue;
      for (const ep of [el.connector.start, el.connector.end]) {
        if ('objectId' in ep) {
          const target = byId.get(ep.objectId);
          if (!target || ep.objectId === el.id || target.type === 'line') {
            ctx.addIssue({ code: 'custom', message: '剪贴板连接线引用了未选中或无效对象' });
            return;
          }
        }
      }
    }

    if (v.semantics) {
      const seenBlockIds = new Set<string>();
      for (const block of v.semantics) {
        if (seenBlockIds.has(block.id)) {
          ctx.addIssue({ code: 'custom', message: '剪贴板语义块 ID 重复' });
          return;
        }
        seenBlockIds.add(block.id);

        if (block.objectIds.some(id => !byId.has(id))) {
          ctx.addIssue({ code: 'custom', message: '剪贴板语义块引用了未选中的外部对象' });
          return;
        }
        const blockObjSet = new Set(block.objectIds);

        for (const role of block.roles ?? []) {
          if (!blockObjSet.has(role.objectId)) {
            ctx.addIssue({ code: 'custom', message: '剪贴板语义角色引用了语义块外的对象' });
            return;
          }
        }

        for (const rel of block.relations ?? []) {
          if (!blockObjSet.has(rel.from) || !blockObjSet.has(rel.to) || rel.from === rel.to) {
            ctx.addIssue({ code: 'custom', message: '剪贴板语义关系引用了未映射或语义块外的对象' });
            return;
          }
          if (rel.connectorId !== undefined) {
            const connEl = byId.get(rel.connectorId);
            if (!connEl || connEl.type !== 'line') {
              ctx.addIssue({ code: 'custom', message: '剪贴板语义关系的连接线未随选区完整复制' });
              return;
            }
          }
        }
      }
    }
  });

export function validateObjectClipboard(source: unknown): ObjectClipboard {
  try {
    assertPlainDataTree(source);
    // structuredClone rejects ES Proxies (DataCloneError) and detaches any mutable references
    const detached = structuredClone(source) as Record<string, unknown>;
    assertPlainDataTree(detached);
    const candidate =
      detached && typeof detached === 'object' && !('version' in detached)
        ? { version: 1, ...detached }
        : detached;
    const parsed = schema.parse(candidate);
    return {
      elements: parsed.elements,
      groups: parsed.groups,
      ...(parsed.semantics?.length ? { semantics: parsed.semantics } : {}),
    };
  } catch {
    throw new Error('剪贴板内容无效，请重新复制对象');
  }
}

export function buildClipboardSemanticsForSelection(
  slide: Pick<Slide, 'elements' | 'semantics'> | undefined,
  copiedElementIds: readonly string[],
): StoredSemanticBlock[] {
  if (!slide || !copiedElementIds.length) return [];
  const copiedSet = new Set(copiedElementIds);
  const copiedLineIds = new Set(
    slide.elements.filter(e => copiedSet.has(e.id) && e.type === 'line').map(e => e.id),
  );
  const extracted = extractSelectionSemanticsForClipboard(slide, copiedElementIds);
  const seenBlockIds = new Set<string>();
  const out: StoredSemanticBlock[] = [];

  for (const block of extracted) {
    if (seenBlockIds.has(block.id)) continue;
    if (!block.objectIds.length || !block.objectIds.every(id => copiedSet.has(id))) continue;
    seenBlockIds.add(block.id);

    const blockObjSet = new Set(block.objectIds);
    const roles = block.roles?.filter(r => blockObjSet.has(r.objectId) && copiedSet.has(r.objectId));
    const relations = block.relations?.filter(
      rel =>
        blockObjSet.has(rel.from) &&
        blockObjSet.has(rel.to) &&
        rel.from !== rel.to &&
        copiedSet.has(rel.from) &&
        copiedSet.has(rel.to) &&
        (!rel.connectorId || copiedLineIds.has(rel.connectorId)),
    );

    const cleanBlock: StoredSemanticBlock = {
      id: block.id,
      title: block.title,
      intent: block.intent,
      kind: block.kind,
      objectIds: [...block.objectIds],
      source: block.source,
      status: block.status,
      ...(roles?.length ? { roles: roles.map(r => ({ objectId: r.objectId, role: r.role })) } : {}),
      ...(relations?.length
        ? {
            relations: relations.map(rel => ({
              from: rel.from,
              to: rel.to,
              meaning: rel.meaning,
              ...(rel.connectorId ? { connectorId: rel.connectorId } : {}),
            })),
          }
        : {}),
      ...(block.updatedAt ? { updatedAt: block.updatedAt } : {}),
    };
    out.push(cleanBlock);
  }
  return out;
}

function collectUsedDeckAndSemanticIds(
  deck: Pick<Deck, 'id' | 'slides' | 'deletedIds'>,
  extraReservedIds?: Iterable<string>,
): Set<string> {
  const used = new Set<string>([deck.id, ...Object.keys(deck.deletedIds)]);
  for (const s of deck.slides) {
    used.add(s.id);
    for (const e of s.elements) used.add(e.id);
    for (const g of s.groups ?? []) used.add(g.id);
    for (const b of s.semantics?.blocks ?? []) used.add(b.id);
  }
  if (extraReservedIds) {
    for (const id of extraReservedIds) used.add(id);
  }
  return used;
}

function nextUniqueSemanticBlockId(usedIds: Set<string>, makeBlockId: () => string): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = makeBlockId().trim();
    if (/^[a-zA-Z0-9_-]{1,100}$/.test(candidate) && !usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
  let seq = usedIds.size + 1;
  while (usedIds.has(`sem_copy_${seq}`)) seq++;
  const fallback = `sem_copy_${seq}`;
  usedIds.add(fallback);
  return fallback;
}

export function buildPasteSemanticsOperation(input: {
  source: ObjectClipboard;
  idMap: ReadonlyMap<string, string>;
  targetDeck: Pick<Deck, 'id' | 'slides' | 'deletedIds'>;
  targetSlideId: string;
  makeBlockId: () => string;
}): Operation | null {
  const validated = validateObjectClipboard(input.source);
  if (!validated.semantics?.length) return null;

  const copiedLineIds = new Set(
    validated.elements.filter(e => e.type === 'line' && input.idMap.has(e.id)).map(e => e.id),
  );
  const fullyMappedBlocks = validated.semantics.filter(block => {
    if (!block.objectIds.length || !block.objectIds.every(id => input.idMap.has(id))) return false;
    const blockObjSet = new Set(block.objectIds);
    if ((block.roles ?? []).some(r => !blockObjSet.has(r.objectId) || !input.idMap.has(r.objectId))) {
      return false;
    }
    if (
      (block.relations ?? []).some(
        rel =>
          !blockObjSet.has(rel.from) ||
          !blockObjSet.has(rel.to) ||
          rel.from === rel.to ||
          !input.idMap.has(rel.from) ||
          !input.idMap.has(rel.to) ||
          Boolean(rel.connectorId && !copiedLineIds.has(rel.connectorId)),
      )
    ) {
      return false;
    }
    return true;
  });

  if (!fullyMappedBlocks.length) return null;

  const usedIds = collectUsedDeckAndSemanticIds(input.targetDeck, input.idMap.values());
  const remappedBlocks = remapSemanticBlocksWithIdMap(fullyMappedBlocks, input.idMap, {
    makeBlockId: () => nextUniqueSemanticBlockId(usedIds, input.makeBlockId),
    allowPartial: false,
  });

  if (!remappedBlocks.length) return null;

  return {
    type: 'setSlideSemantics',
    slideId: input.targetSlideId,
    semantics: { upsertBlocks: remappedBlocks },
  };
}

export function buildDuplicatedSlideSemantics(input: {
  sourceSlide: Pick<Slide, 'elements' | 'semantics'> | undefined;
  idMap: ReadonlyMap<string, string>;
  targetDeck: Pick<Deck, 'id' | 'slides' | 'deletedIds'>;
  makeBlockId: () => string;
}): SlideSemantics | undefined {
  const sem = input.sourceSlide?.semantics;
  if (!sem) return undefined;

  const copiedLineIds = new Set(
    (input.sourceSlide?.elements ?? [])
      .filter(e => e.type === 'line' && input.idMap.has(e.id))
      .map(e => e.id),
  );
  const cleanBlocks: StoredSemanticBlock[] = [];
  for (const block of sem.blocks ?? []) {
    if (!block.objectIds.length || !block.objectIds.every(id => input.idMap.has(id))) continue;
    const blockObjSet = new Set(block.objectIds);
    const roles = block.roles?.filter(r => blockObjSet.has(r.objectId) && input.idMap.has(r.objectId));
    const relations = block.relations?.filter(
      rel =>
        blockObjSet.has(rel.from) &&
        blockObjSet.has(rel.to) &&
        rel.from !== rel.to &&
        input.idMap.has(rel.from) &&
        input.idMap.has(rel.to) &&
        (!rel.connectorId || copiedLineIds.has(rel.connectorId)),
    );
    cleanBlocks.push({
      ...structuredClone(block),
      ...(roles?.length ? { roles } : { roles: undefined }),
      ...(relations?.length ? { relations } : { relations: undefined }),
    });
  }

  const usedIds = collectUsedDeckAndSemanticIds(input.targetDeck, input.idMap.values());
  return cloneSlideSemanticsWithIdMap(
    {
      ...(sem.intent ? { intent: sem.intent } : {}),
      ...(cleanBlocks.length ? { blocks: cleanBlocks } : {}),
    },
    input.idMap,
    () => nextUniqueSemanticBlockId(usedIds, input.makeBlockId),
  );
}

export function clipboardFormats(source: ObjectClipboard) {
  const clean = validateObjectClipboard(source);
  const json = JSON.stringify({
    version: 1,
    elements: clean.elements,
    groups: clean.groups,
    ...(clean.semantics?.length ? { semantics: clean.semantics } : {}),
  });
  const escaped = json
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  const text = clean.elements.map(e => e.text || e.name).join('\n');
  return {
    [objectMime]: json,
    'text/html': `<span data-mappt-clipboard="${escaped}">${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`,
    'text/plain': text,
  };
}

export type PasteData = { objects: string; html: string; text: string; files: File[]; svg?: string };

export function snapshotClipboard(data: DataTransfer): PasteData {
  return {
    objects: data.getData(objectMime),
    html: data.getData('text/html'),
    text: data.getData('text/plain'),
    svg: data.getData('image/svg+xml'),
    files: Array.from(data.files),
  };
}

function extractHtmlClipboardJson(html: string): string {
  if (!html) return '';
  if (typeof DOMParser !== 'undefined') {
    return (
      new DOMParser()
        .parseFromString(html, 'text/html')
        .querySelector('[data-mappt-clipboard]')
        ?.getAttribute('data-mappt-clipboard') ?? ''
    );
  }
  const match = html.match(/data-mappt-clipboard="([^"]*)"/);
  if (!match) return '';
  return match[1]
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

export function readObjects(data: PasteData): ObjectClipboard | null {
  let json = data.objects;
  if (!json && data.html) json = extractHtmlClipboardJson(data.html);
  if (!json) {
    const svgSource = extractSvgFromClipboardPayload(data);
    if (!svgSource) return null;
    // Offset targetBox by -24px so pasteObject's +24px paste offset lands centered on the slide.
    const imported = importSvgToElements(svgSource, {
      targetBox: { x: 216, y: 96, width: 800, height: 480 },
      groupName: '粘贴的 SVG 图形',
    });
    return { elements: imported.elements, groups: imported.groups };
  }
  if (json.length > 2_000_000) throw new Error('复制内容过大，请减少所选对象');
  try {
    return validateObjectClipboard(JSON.parse(json));
  } catch {
    throw new Error('剪贴板内容无效，请重新复制对象');
  }
}

export async function readSystemClipboard(): Promise<PasteData> {
  const result: PasteData = { objects: '', html: '', text: '', svg: '', files: [] };
  for (const item of await navigator.clipboard.read()) {
    for (const type of item.types) {
      if (type === objectMime || type === `web ${objectMime}`) {
        result.objects = await (await item.getType(type)).text();
      }
      if (['image/png', 'image/jpeg'].includes(type)) {
        result.files.push(new File([await item.getType(type)], '剪贴板图片.png', { type }));
      }
      if (type === 'image/svg+xml') result.svg = await (await item.getType(type)).text();
      if (type === 'text/html') result.html = await (await item.getType(type)).text();
      if (type === 'text/plain') result.text = await (await item.getType(type)).text();
    }
  }
  return result;
}

export const nativeTextTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]'));

export async function imageUpload(file: File) {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('请选择 5 MB 以内的 PNG 或 JPEG 图片');
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  return { name: (file.name || '剪贴板图片').slice(0, 200), mime: file.type, data };
}

// Compare the browser image with the host preview before using host-native objects.
export async function previewSignature(file: File) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 5;
    canvas.height = 5;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.imageSmoothingEnabled = false;
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        context.drawImage(
          image,
          Math.floor((image.width * x) / 6),
          Math.floor((image.height * y) / 6),
          1,
          1,
          x - 1,
          y - 1,
          1,
          1,
        );
      }
    }
    return {
      width: image.width,
      height: image.height,
      pixels: Array.from(context.getImageData(0, 0, 5, 5).data),
    };
  } finally {
    image.close();
  }
}
