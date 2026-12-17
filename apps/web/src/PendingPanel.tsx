import { useRef, useState } from 'react';
import { Check, Copy, MousePointer2, Plus, RefreshCw, X } from 'lucide-react';
import { applyBatch, copyChart, copyTable, dependenciesFor, hasTextBody, makeElement, paragraphsFromText, plainText, themedStyle, type Deck, type Element, type ElementInput, type Operation, type Slide } from '@suslide/document';
import type { PendingEdit } from './pendingEdits.ts';
import { IconButton } from './ui.tsx';
import { uid } from './useWorkspace.ts';
import './PendingPanel.css';

type LocateOptions = { notes?: boolean; title?: boolean };
type MergeDraft = { text: string; seenFormal: string };
type CachedAttempt = { requestKey: string; ops: Operation[]; boxId?: string };
type Props = {
  deck: Deck | null; slideId: string | null; currentPending: PendingEdit[]; readOnly: boolean;
  onClose: () => void; onEdit: (ops: Operation[], base?: Deck, idempotencyKey?: string) => Promise<string | null>;
  onDiscard: (key: string) => void; onRetry: () => Promise<void>;
  onLocate: (slideId: string | null, objectIds: string[], options?: LocateOptions) => void; notify: (text: string) => void;
};
type PendingInfo = {
  targetLabel: string; slideId: string | null; locateSlideId: string | null; locateIds: string[]; locateOptions?: LocateOptions;
  canLocate: boolean; formalRaw: string; formalDisplay: string; formalToken: string; localRaw: string; localDisplay: string; copyText: string;
  hasTextPayload: boolean; isTextEditable: boolean; mergeToPlainText: boolean; copyBoxToPlainText: boolean;
  buildMergeOps?: (text: string) => Operation[]; sourceElement?: Element;
};

function idUnavailable(deck: Deck, id: string): boolean {
  return id === deck.id || Object.hasOwn(deck.deletedIds, id) || deck.slides.some(s => s.id === id
    || s.elements.some(e => e.id === id || e.table?.columns.some(c => c.id === id) || e.table?.rows.some(r => r.id === id || r.cells.some(c => c.id === id)) || e.chart?.series.some(sr => sr.id === id))
    || s.groups?.some(g => g.id === id)
    || s.semantics?.blocks?.some(b => b.id === id));
}
function adaptOps(deck: Deck, ops: Operation[], makeId: (prefix: string) => string): Operation[] {
  const elementIdRemap = new Map<string, string>();
  const usedBlockIds = new Set<string>(deck.slides.flatMap(s => (s.semantics?.blocks ?? []).map(b => b.id)));
  const firstPass = ops.map(op => {
    if (op.type === 'setText' && deck.slides.find(s => s.id === op.slideId)?.elements.find(e => e.id === op.objectId)?.paragraphs) {
      return { type: 'setRichText' as const, slideId: op.slideId, objectId: op.objectId, paragraphs: paragraphsFromText(op.text) };
    }
    if (op.type === 'addElement') {
      const item = op.element, table = item.table ? copyTable(item.table, () => makeId('table_part')) : undefined, chart = item.chart ? copyChart(item.chart, () => makeId('series')) : undefined;
      if (idUnavailable(deck, item.id) || table || chart) {
        const nextId = idUnavailable(deck, item.id) ? makeId('object') : item.id;
        if (nextId !== item.id) elementIdRemap.set(item.id, nextId);
        return { ...op, element: { ...structuredClone(item), id: nextId, ...(table ? { table } : {}), ...(chart ? { chart } : {}) } };
      }
    }
    if (op.type === 'groupElements' && (idUnavailable(deck, op.groupId) || op.objectIds.some(id => elementIdRemap.has(id)))) {
      return {
        ...op,
        groupId: idUnavailable(deck, op.groupId) ? makeId('group') : op.groupId,
        objectIds: op.objectIds.map(id => elementIdRemap.get(id) ?? id),
      };
    }
    return op;
  });
  if (!elementIdRemap.size && !firstPass.some(op => op.type === 'setSlideSemantics' && op.semantics.upsertBlocks?.some(b => usedBlockIds.has(b.id) && !deck.slides.find(s => s.id === op.slideId)?.semantics?.blocks?.some(sb => sb.id === b.id)))) {
    return firstPass;
  }
  const mapRef = (id: string) => elementIdRemap.get(id) ?? id;
  return firstPass.map(op => {
    if (op.type === 'addElement' && op.element.connector && elementIdRemap.size) {
      const c = op.element.connector;
      const start = 'objectId' in c.start && elementIdRemap.has(c.start.objectId) ? { ...c.start, objectId: mapRef(c.start.objectId) } : c.start;
      const end = 'objectId' in c.end && elementIdRemap.has(c.end.objectId) ? { ...c.end, objectId: mapRef(c.end.objectId) } : c.end;
      if (start !== c.start || end !== c.end) return { ...op, element: { ...op.element, connector: { ...c, start, end } } };
    }
    if (op.type === 'setSlideSemantics' && op.semantics.upsertBlocks?.length) {
      const sameSlideBlocks = new Set((deck.slides.find(s => s.id === op.slideId)?.semantics?.blocks ?? []).map(b => b.id));
      return {
        ...op,
        semantics: {
          ...op.semantics,
          upsertBlocks: op.semantics.upsertBlocks.map(b => {
            const collidesOtherSlide = usedBlockIds.has(b.id) && !sameSlideBlocks.has(b.id);
            const nextBlkId = collidesOtherSlide || idUnavailable(deck, b.id) && !sameSlideBlocks.has(b.id) ? makeId('sem') : b.id;
            usedBlockIds.add(nextBlkId);
            return {
              ...b,
              id: nextBlkId,
              objectIds: b.objectIds.map(mapRef),
              ...(b.roles ? { roles: b.roles.map(r => ({ ...r, objectId: mapRef(r.objectId) })) } : {}),
              ...(b.relations
                ? {
                    relations: b.relations.map(rel => ({
                      ...rel,
                      from: mapRef(rel.from),
                      to: mapRef(rel.to),
                      ...(rel.connectorId ? { connectorId: mapRef(rel.connectorId) } : {}),
                    })),
                  }
                : {}),
            };
          }),
        },
      };
    }
    return op;
  });
}
function validateOps(deck: Deck | null, rawOps: Operation[], makeId?: (prefix: string) => string): { ok: true; ops: Operation[] } | { ok: false; error: string } {
  if (!deck) return { ok: false, error: '文稿尚未加载' };
  let seq = 0;
  try {
    const ops = adaptOps(deck, rawOps, makeId ?? (prefix => `${prefix}_chk_${++seq}_${deck.revision}`));
    applyBatch(deck, { idempotencyKey: 'pending_check', readSet: dependenciesFor(deck, ops), ops });
    return { ok: true, ops };
  } catch (error) {
    const issues = error && typeof error === 'object' && 'issues' in error ? (error as { issues?: { message?: string }[] }).issues : undefined;
    return { ok: false, error: issues?.[0]?.message ?? (error instanceof Error ? error.message : '当前正式版本无法直接应用此候选') };
  }
}
function formatLocalOp(op: Operation): string {
  if (op.type === 'setText') return op.text;
  if (op.type === 'setRichText') return plainText(op.paragraphs);
  if (op.type === 'setNotes') return op.notes;
  if (op.type === 'renameDeck') return op.title;
  if (op.type === 'renameSlide') return op.name;
  if (op.type === 'setBackground') return `背景色 ${op.background}`;
  if (op.type === 'addElement') return `新增${op.element.name}${op.element.text ? `：${op.element.text}` : ''}`;
  if (op.type === 'deleteElement') return `删除对象 (${op.objectId})`;
  if (op.type === 'deleteSlide') return `删除页面 (${op.slideId})`;
  if (op.type === 'setSlideSemantics') return `更新语义标注 (${op.semantics.upsertBlocks?.map(b => b.title).join('、') || op.slideId})`;
  if (op.type === 'setDeckSemantics') return '更新文稿语义目标与受众';
  return JSON.stringify(op);
}
function findCell(element: Element | undefined, cellId: string) {
  for (let r = 0; element?.table && r < element.table.rows.length; r++) {
    const col = element.table.rows[r].cells.findIndex(item => item.id === cellId);
    if (col >= 0) return { row: r, col, cell: element.table.rows[r].cells[col] };
  }
  return null;
}

function inspectPending(deck: Deck | null, item: PendingEdit): PendingInfo {
  const ops = item.batch.ops, rawIds: string[] = [];
  let targetSlideId: string | null = null;
  for (const op of ops) {
    if ('slideId' in op && !targetSlideId) targetSlideId = op.slideId;
    if ('objectId' in op) rawIds.push(op.objectId);
    else if (op.type === 'addElement') rawIds.push(op.element.id);
    else if ('objectIds' in op) rawIds.push(...op.objectIds);
  }
  const page = targetSlideId && deck ? deck.slides.find(s => s.id === targetSlideId) : undefined;
  if (page) for (const op of ops) if (op.type === 'ungroupElements') rawIds.push(...(page.groups?.find(g => g.id === op.groupId)?.objectIds ?? []));
  const pageNo = page && deck ? deck.slides.indexOf(page) + 1 : null;
  const locateIds = page ? [...new Set(rawIds)].filter(id => page.elements.some(e => e.id === id)) : [];
  const primaryId = rawIds[0], element = page && primaryId ? page.elements.find(e => e.id === primaryId) : undefined;
  const isNotes = ops.some(op => op.type === 'setNotes'), isTitle = ops.length === 1 && ops[0].type === 'renameDeck';
  const canLocate = Boolean(deck && (targetSlideId ? page : true)), locateSlideId = page?.id ?? (!targetSlideId ? deck?.slides[0]?.id ?? null : null);
  const locateOptions: LocateOptions | undefined = isNotes ? { notes: true } : isTitle ? { title: true } : undefined;
  const baseLabel = isTitle ? '文稿名称' : !targetSlideId ? '整稿设置' : !page ? '原目标页面（已删除）' : isNotes ? `第 ${pageNo} 页 · 演讲者备注` : element ? `第 ${pageNo} 页 · ${element.name}` : primaryId ? `第 ${pageNo} 页 · 原对象已删除` : `第 ${pageNo} 页（${page.name}）`;

  const textOps = ops.filter((o): o is Extract<Operation, { type: 'setText' | 'setRichText' }> => o.type === 'setText' || o.type === 'setRichText');
  if (textOps.length === 1 && ops.every(o => o === textOps[0] || (o.type === 'setStyle' && o.objectId === textOps[0].objectId && o.slideId === textOps[0].slideId))) {
    const textOp = textOps[0], localRaw = textOp.type === 'setText' ? textOp.text : plainText(textOp.paragraphs);
    const valid = Boolean(page && element && hasTextBody(element.type)), formalRaw = valid ? element!.text : '';
    const formalDisplay = !deck ? '（文稿未加载）' : !page ? '（目标页面已不存在）' : !element ? '（目标对象已不存在）' : !hasTextBody(element.type) ? '（目标对象已不支持文字）' : (element.text || '（空）');
    const formalToken = `${element ? `${element.fieldVersions.text}:${element.paragraphs ? 'rich' : 'plain'}` : page ? 'no_el' : 'no_page'}:${formalDisplay}`;
    const mergeToPlainText = Boolean(element?.paragraphs || textOp.type === 'setRichText');
    const copyBoxToPlainText = Boolean(mergeToPlainText || ops.some(o => o.type === 'setStyle') || !element || element.type !== 'text');
    return { targetLabel: baseLabel, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw, formalDisplay, formalToken, localRaw, localDisplay: localRaw, copyText: localRaw, hasTextPayload: true, isTextEditable: true, mergeToPlainText, copyBoxToPlainText, sourceElement: element,
      buildMergeOps: text => ops.map(o => o !== textOp ? o : element?.paragraphs ? { type: 'setRichText', slideId: textOp.slideId, objectId: textOp.objectId, paragraphs: paragraphsFromText(text) } : { type: 'setText', slideId: textOp.slideId, objectId: textOp.objectId, text }) };
  }
  if (ops.length === 1 && ((ops[0].type === 'setTableCell' && ops[0].text !== undefined) || (ops[0].type === 'setTableCells' && ops[0].cells.length === 1 && ops[0].cells[0].text !== undefined))) {
    const op0 = ops[0], cellId = op0.type === 'setTableCell' ? op0.cellId : op0.cells[0].cellId, localRaw = (op0.type === 'setTableCell' ? op0.text : op0.cells[0].text) ?? '', found = findCell(element, cellId);
    const formalRaw = found ? found.cell.text : '', formalDisplay = !deck ? '（文稿未加载）' : !page ? '（目标页面已不存在）' : !element?.table ? '（目标表格已不存在）' : !found ? '（目标单元格已不存在）' : (found.cell.text || '（空）');
    const formalToken = `${found ? (found.cell.fieldVersions?.text ?? found.cell.version ?? 1) : 'no_cell'}:${formalDisplay}`;
    const targetLabel = page && element ? `第 ${pageNo} 页 · ${element.name}${found ? `（第 ${found.row + 1} 行第 ${found.col + 1} 列）` : '（原单元格已删除）'}` : baseLabel;
    return { targetLabel, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw, formalDisplay, formalToken, localRaw, localDisplay: localRaw, copyText: localRaw, hasTextPayload: true, isTextEditable: true, mergeToPlainText: false, copyBoxToPlainText: true, sourceElement: element,
      buildMergeOps: text => op0.type === 'setTableCell' ? [{ ...op0, text }] : [{ ...op0, cells: [{ ...op0.cells[0], text }] }] };
  }
  if (ops.length === 1 && ops[0].type === 'setNotes') {
    const op0 = ops[0], formalRaw = page ? (page.notes ?? '') : '', formalDisplay = !deck ? '（文稿未加载）' : !page ? '（目标页面已不存在）' : (formalRaw || '（空备注）');
    const formalToken = `${page ? (page.fieldVersions.notes ?? 1) : 'no_page'}:${formalDisplay}`;
    return { targetLabel: baseLabel, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw, formalDisplay, formalToken, localRaw: op0.notes, localDisplay: op0.notes, copyText: op0.notes, hasTextPayload: true, isTextEditable: true, mergeToPlainText: false, copyBoxToPlainText: false,
      buildMergeOps: text => [{ type: 'setNotes', slideId: op0.slideId, notes: text }] };
  }
  if (ops.length === 1 && (ops[0].type === 'renameDeck' || ops[0].type === 'renameSlide')) {
    const op0 = ops[0], localRaw = op0.type === 'renameDeck' ? op0.title : op0.name, formalRaw = op0.type === 'renameDeck' ? (deck?.title ?? '') : (page?.name ?? '');
    const formalDisplay = !deck ? '（文稿未加载）' : op0.type === 'renameSlide' && !page ? '（目标页面已不存在）' : formalRaw;
    const formalToken = `${op0.type === 'renameDeck' ? (deck?.fieldVersions.title ?? 0) : (page?.fieldVersions.name ?? 'no_page')}:${formalDisplay}`;
    return { targetLabel: op0.type === 'renameDeck' ? '文稿名称' : page ? `第 ${pageNo} 页 · 页面名称` : '页面名称（原页面已删除）', slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw, formalDisplay, formalToken, localRaw, localDisplay: localRaw, copyText: localRaw, hasTextPayload: true, isTextEditable: true, mergeToPlainText: false, copyBoxToPlainText: false,
      buildMergeOps: text => op0.type === 'renameDeck' ? [{ type: 'renameDeck', title: text.trim() }] : [{ type: 'renameSlide', slideId: op0.slideId, name: text.trim() }] };
  }
  if (ops.length === 1 && ops[0].type === 'addElement' && hasTextBody(ops[0].element.type) && (ops[0].element.type === 'text' || Boolean(ops[0].element.text))) {
    const op0 = ops[0], localRaw = op0.element.text, formalDisplay = !deck ? '（文稿未加载）' : !page ? '（目标页面已不存在）' : '（正式稿尚未创建此新增对象）';
    const mergeToPlainText = Boolean(op0.element.paragraphs);
    return { targetLabel: page ? `第 ${pageNo} 页 · 新增${op0.element.name}` : `新增${op0.element.name}（原页面已删除）`, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw: '', formalDisplay, formalToken: `${page ? 'ok' : 'no_page'}:${formalDisplay}`, localRaw, localDisplay: localRaw, copyText: localRaw, hasTextPayload: true, isTextEditable: true, mergeToPlainText, copyBoxToPlainText: true,
      buildMergeOps: text => [{ ...op0, element: { ...op0.element, text, ...(op0.element.paragraphs ? { paragraphs: paragraphsFromText(text) } : {}) } }] };
  }
  const cellUpdates = ops.flatMap(op => op.type === 'setTableCell' && op.text !== undefined ? [{ cellId: op.cellId, text: op.text }] : op.type === 'setTableCells' ? op.cells.filter(c => c.text !== undefined).map(c => ({ cellId: c.cellId, text: c.text! })) : []);
  if (cellUpdates.length) {
    const localRaw = cellUpdates.map(u => u.text).join('\n'), formalRaw = cellUpdates.map(u => findCell(element, u.cellId)?.cell.text ?? '').filter(Boolean).join('\n');
    const localDisplay = cellUpdates.map(u => { const f = findCell(element, u.cellId); return `${f ? `[${f.row + 1},${f.col + 1}] ` : ''}${u.text || '（空）'}`; }).join('\n');
    const formalDisplay = !deck ? '（文稿未加载）' : !page ? '（目标页面已不存在）' : !element?.table ? '（目标表格已不存在）' : cellUpdates.map(u => { const f = findCell(element, u.cellId); return f ? `[${f.row + 1},${f.col + 1}] ${f.cell.text || '（空）'}` : '（单元格已删除）'; }).join('\n');
    return { targetLabel: baseLabel, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw, formalDisplay, formalToken: formalDisplay, localRaw, localDisplay, copyText: localRaw, hasTextPayload: true, isTextEditable: false, mergeToPlainText: false, copyBoxToPlainText: true, sourceElement: element };
  }
  const addedText = ops.flatMap(op => op.type === 'addElement' && op.element.text ? [op.element.text] : []).join('\n'), localDisplay = ops.map(formatLocalOp).join('\n');
  const formalDisplay = !deck ? '（文稿未加载）' : targetSlideId && !page ? '（目标页面已不存在）' : primaryId && !element && !ops.every(o => o.type === 'addElement' || o.type === 'ungroupElements') ? '（目标对象已不存在）'
    : ops[0]?.type === 'setBackground' && page ? `背景色 ${page.background}`
    : ops[0]?.type === 'setGeometry' && element ? `${Math.round(element.geometry.x)}, ${Math.round(element.geometry.y)} · ${Math.round(element.geometry.width)} × ${Math.round(element.geometry.height)}（${Math.round(element.geometry.rotation)}°）`
    : ops[0]?.type === 'setStyle' && element ? `${element.style.fontFamily} ${element.style.fontSizePt}pt · 文字 ${element.style.color} · 填充 ${element.style.fill}`
    : ops[0]?.type === 'setObjectState' && element ? `${element.locked ? '已锁定' : '可编辑'} · ${element.hidden ? '已隐藏' : '显示中'}`
    : element ? `${element.name}${element.text ? `：${element.text}` : ''}${element.locked ? '（已锁定）' : ''}` : page ? `${page.name}（共 ${page.elements.length} 个对象）` : `正式稿版本 ${deck.revision}`;
  return { targetLabel: baseLabel, slideId: targetSlideId, locateSlideId, locateIds, locateOptions, canLocate, formalRaw: element?.text ?? '', formalDisplay, formalToken: formalDisplay, localRaw: addedText || localDisplay, localDisplay, copyText: addedText || localDisplay, hasTextPayload: Boolean(addedText), isTextEditable: false, mergeToPlainText: false, copyBoxToPlainText: Boolean(addedText), sourceElement: element };
}

function buildTextBoxCandidate(deck: Deck | null, activeSlideId: string | null, info: PendingInfo, text: string): { ok: true; slideId: string; element: ElementInput } | { ok: false; error: string } {
  if (!deck || !deck.slides.length) return { ok: false, error: '当前没有可用页面' };
  if (text.length > 10000) return { ok: false, error: '单个文本框最多支持 10000 个字符，请先复制文本或缩短内容' };
  const targetSlide: Slide = (info.slideId ? deck.slides.find(s => s.id === info.slideId) : undefined) ?? (activeSlideId ? deck.slides.find(s => s.id === activeSlideId) : undefined) ?? deck.slides[0];
  const src = targetSlide.id === info.slideId && info.sourceElement && info.sourceElement.type !== 'line' ? info.sourceElement : undefined;
  const width = src ? Math.min(1200, Math.max(160, Math.round(src.geometry.width))) : 640, height = src ? Math.min(640, Math.max(72, Math.round(src.geometry.height))) : 140;
  const geometry = src ? { x: Math.min(1280 - width, Math.max(0, Math.round(src.geometry.x + 24))), y: Math.min(720 - height, Math.max(0, Math.round(src.geometry.y + 24))), width, height, rotation: 0 }
    : { x: 160, y: Math.min(520, 120 + (targetSlide.elements.length % 8) * 44), width, height, rotation: 0 };
  const element = makeElement({ id: 'pending_box_check', type: 'text', name: info.sourceElement ? `${info.sourceElement.name.slice(0, 92)} 候选` : '候选文本', text, geometry, ...(src?.type === 'text' ? { style: structuredClone(src.style) } : {}) });
  if (src?.type !== 'text' && deck.theme) element.style = themedStyle(element, deck.theme);
  const check = validateOps(deck, [{ type: 'addElement', slideId: targetSlide.id, element }]);
  return check.ok ? { ok: true, slideId: targetSlide.id, element } : check;
}

export function PendingPanel({ deck, slideId, currentPending, readOnly, onClose, onEdit, onDiscard, onRetry, onLocate, notify }: Props) {
  const [merges, setMerges] = useState<Record<string, MergeDraft>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef(false), deckIdRef = useRef(deck?.id), attemptKeys = useRef(new Map<string, CachedAttempt>());
  deckIdRef.current = deck?.id;
  const canRetryFailed = !readOnly && currentPending.some(item => item.status === 'failed');

  const openMerge = (key: string, text: string, seenFormal: string) => setMerges(prev => ({ ...prev, [key]: { text, seenFormal } }));
  const editMergeText = (key: string, text: string) => setMerges(prev => prev[key] ? { ...prev, [key]: { ...prev[key], text } } : prev);
  const confirmMergeFormal = (key: string, seenFormal: string) => setMerges(prev => prev[key] ? { ...prev, [key]: { ...prev[key], seenFormal } } : prev);
  const closeMerge = (key: string) => setMerges(prev => { const next = { ...prev }; delete next[key]; return next; });
  function discardCandidate(key: string) {
    closeMerge(key);
    onDiscard(key);
    notify('已移除本地候选，当前正式版本已保留');
  }
  async function copyText(text: string) {
    try { await navigator.clipboard.writeText(text); notify('已复制候选内容'); }
    catch { notify('浏览器未允许写入剪贴板，请选中文字后复制'); }
  }
  async function resolveWithOps(itemKey: string, actionKey: string, buildOps: (genId: (prefix: string) => string) => { ops: Operation[]; boxId?: string }, successMessage: string, afterSuccess?: (boxId?: string) => void) {
    if (readOnly || !deck || busyRef.current) return;
    const base = deck, sig = `${itemKey}:${base.id}:${base.revision}:${actionKey}`;
    const cached = attemptKeys.current.get(sig), cachedPending = cached ? currentPending.find(p => p.batch.idempotencyKey === cached.requestKey) : undefined;
    if (cachedPending?.status === 'sending') return;
    let attempt = cached && (!cachedPending || cachedPending.status === 'failed') ? cached : null;
    if (!attempt) {
      const built = buildOps(uid), checked = validateOps(base, built.ops, uid);
      if (!checked.ok) { notify(checked.error); return; }
      attempt = { requestKey: uid('edit'), ops: checked.ops, boxId: built.boxId };
      attemptKeys.current.set(sig, attempt);
    }
    busyRef.current = true; setBusyKey(itemKey);
    try {
      const committed = await onEdit(attempt.ops, base, attempt.requestKey);
      if (deckIdRef.current !== base.id) return;
      if (committed) { attemptKeys.current.delete(sig); onDiscard(itemKey); closeMerge(itemKey); afterSuccess?.(attempt.boxId); notify(successMessage); }
    } finally { busyRef.current = false; setBusyKey(null); }
  }
  async function retryFailed() {
    if (!canRetryFailed || busyRef.current) return;
    busyRef.current = true; setBusyKey('__retry__');
    try { await onRetry(); } finally { busyRef.current = false; setBusyKey(null); }
  }

  return <div className="pending-popover" role="dialog" aria-label="本地待提交修改" onKeyDown={e => { e.stopPropagation(); if (!e.nativeEvent.isComposing && e.key === 'Escape' && !busyRef.current) { e.preventDefault(); onClose(); } }}>
    <div className="section-title">本地待提交修改<IconButton label="关闭待提交面板" onClick={onClose}><X size={14} /></IconButton></div>
    {!currentPending.length ? <p className="muted">所有修改已确认保存。</p> : <>
      <p className="muted">候选内容保留在当前浏览器，未覆盖正式文稿。点击“移除此候选”将放弃本地修改并保留当前正式版本。</p>
      {readOnly && <p className="pending-readonly-note" role="status">当前为只读或草稿预览状态，无法直接写入正式稿；可复制文本、定位目标，或返回可编辑正式稿后处理。</p>}
      {currentPending.map(item => {
        const key = item.batch.idempotencyKey, info = inspectPending(deck, item), isConflict = item.status === 'conflict', isBusy = busyKey !== null;
        const merge = merges[key], reapplyCheck = isConflict ? validateOps(deck, item.batch.ops) : null;
        const mergeOps = isConflict && merge && info.buildMergeOps ? info.buildMergeOps(merge.text) : null;
        const mergeCheck = mergeOps ? validateOps(deck, mergeOps) : null, mergeStale = Boolean(merge && merge.seenFormal !== info.formalToken);
        const boxText = merge ? merge.text : info.localRaw;
        const copyBoxCheck = isConflict && info.hasTextPayload ? buildTextBoxCandidate(deck, slideId, info, boxText) : null;
        const plainNotice = info.mergeToPlainText && info.copyBoxToPlainText
          ? '提示：此内容包含富文本或局部格式，“手动合并”与“复制为新文本框”均会转为纯文本，不保留局部样式或列表格式。'
          : info.copyBoxToPlainText && info.hasTextPayload
            ? '提示：“复制为新文本框”会将文字转为纯文本创建普通文本框，不保留原对象或表格格式。'
            : info.mergeToPlainText ? '提示：“手动合并”会将格式化文字转为纯文本保存。' : '';
        return <div className={`pending-item ${isConflict ? 'conflict' : ''}`} key={key}>
          <div className="pending-item-head"><strong>{isConflict ? '版本冲突' : item.status === 'sending' ? '正在保存' : '等待重试'}</strong><span className="pending-target" title={info.targetLabel}>{info.targetLabel}</span></div>
          {item.error && <p className="pending-error">{item.error}</p>}
          {isConflict ? <>
            <div className="pending-diff">
              <div className="pending-diff-block"><span className="pending-diff-label">{info.hasTextPayload ? '当前正式文本' : '当前正式内容'}{deck ? `（版本 ${deck.revision}）` : ''}</span><pre>{info.formalDisplay || '（空）'}</pre></div>
              <div className="pending-diff-block local"><span className="pending-diff-label">{info.hasTextPayload ? '本地候选文本' : '本地候选内容'}</span><pre>{info.localDisplay || '（空）'}</pre></div>
            </div>
            {plainNotice && <p className="pending-safety-note" role="note">{plainNotice}</p>}
            {reapplyCheck && !reapplyCheck.ok && !merge && <p className="pending-safety-note" role="status">{reapplyCheck.error}</p>}
            <div className="pending-actions">
              <button type="button" disabled={!info.canLocate} onClick={() => onLocate(info.locateSlideId, info.locateIds, info.locateOptions)}><MousePointer2 size={11} /> 定位目标</button>
              <button type="button" onClick={() => void copyText(merge ? merge.text : info.copyText)}><Copy size={11} /> 复制</button>
              {info.hasTextPayload && copyBoxCheck && <button type="button" disabled={readOnly || isBusy || !copyBoxCheck.ok} title={readOnly ? '当前只读或无编辑权限' : !copyBoxCheck.ok ? copyBoxCheck.error : info.copyBoxToPlainText ? '将文字转为纯文本新建文本框（不保留原局部或对象格式）' : undefined} onClick={() => { if (!copyBoxCheck.ok) return; void resolveWithOps(key, `box:${copyBoxCheck.slideId}:${boxText}`, genId => { const boxId = genId('text'); return { boxId, ops: [{ type: 'addElement', slideId: copyBoxCheck.slideId, element: { ...copyBoxCheck.element, id: boxId } }] }; }, info.copyBoxToPlainText ? '已转为纯文本并复制为新文本框' : '已复制为新文本框并保存', boxId => { if (boxId) onLocate(copyBoxCheck.slideId, [boxId]); }); }}><Plus size={11} /> 复制为新文本框</button>}
              <button type="button" className="pending-apply" disabled={readOnly || isBusy || !reapplyCheck?.ok} title={readOnly ? '当前只读或无编辑权限' : reapplyCheck && !reapplyCheck.ok ? reapplyCheck.error : undefined} onClick={() => void resolveWithOps(key, 'apply', () => ({ ops: item.batch.ops }), '已基于当前版本应用候选修改')}><Check size={11} /> 应用我的值</button>
              {info.isTextEditable && <button type="button" aria-expanded={Boolean(merge)} disabled={isBusy} onClick={() => merge ? closeMerge(key) : openMerge(key, info.localRaw, info.formalToken)}>{merge ? '收起合并' : '手动合并'}</button>}
              <button type="button" className="pending-discard" title="放弃此本地候选，保留当前正式版本" disabled={isBusy} onClick={() => discardCandidate(key)}>移除此候选</button>
            </div>
            {merge && info.isTextEditable && info.buildMergeOps && <form className="pending-merge" onSubmit={e => { e.preventDefault(); if (mergeOps && !mergeStale) void resolveWithOps(key, `merge:${merge.text}`, () => ({ ops: mergeOps }), info.mergeToPlainText ? '已按纯文本保存合并内容' : '已基于当前版本保存合并内容'); }}>
              <div className="pending-merge-tools"><span>手动合并</span><button type="button" disabled={isBusy} onClick={() => editMergeText(key, info.formalRaw)}>填入正式文本</button><button type="button" disabled={isBusy} onClick={() => editMergeText(key, info.localRaw)}>填入本地文本</button><button type="button" disabled={isBusy} onClick={() => editMergeText(key, [info.formalRaw, info.localRaw].filter(Boolean).join('\n'))}>拼接两者</button></div>
              {info.mergeToPlainText && <p className="pending-safety-note" role="note">手动合并使用纯文本编辑，提交后将转为纯文本，原局部样式与列表格式不会保留。</p>}
              <textarea className="field-input pending-merge-input" aria-label="手动合并文本" rows={4} value={merge.text} disabled={isBusy} onChange={e => editMergeText(key, e.target.value)} onKeyDown={e => { if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && !readOnly && !isBusy && !mergeStale && mergeCheck?.ok && mergeOps) { e.preventDefault(); void resolveWithOps(key, `merge:${merge.text}`, () => ({ ops: mergeOps }), info.mergeToPlainText ? '已按纯文本保存合并内容' : '已基于当前版本保存合并内容'); } }} />
              {mergeStale && <div className="pending-stale-note" role="alert"><span>正式版本已更新，请核对上方最新正式文本并显式确认后提交。</span><button type="button" onClick={() => confirmMergeFormal(key, info.formalToken)}>确认新正式版本</button></div>}
              {mergeCheck && !mergeCheck.ok && <p className="pending-safety-note" role="status">{mergeCheck.error}</p>}
              <div className="pending-merge-actions"><button type="button" disabled={isBusy} onClick={() => closeMerge(key)}>取消</button><button type="submit" className="primary-button" disabled={readOnly || isBusy || mergeStale || !mergeCheck?.ok}>提交合并</button></div>
            </form>}
          </> : <>
            <pre>{info.localDisplay || '（空）'}</pre>
            <div className="pending-actions">
              {info.canLocate && <button type="button" onClick={() => onLocate(info.locateSlideId, info.locateIds, info.locateOptions)}><MousePointer2 size={11} /> 定位目标</button>}
              <button type="button" onClick={() => void copyText(info.copyText)}><Copy size={11} /> 复制</button>
              <button type="button" className="pending-discard" title="放弃此本地候选，保留当前正式版本" disabled={isBusy || item.status === 'sending'} onClick={() => discardCandidate(key)}>移除此候选</button>
            </div>
          </>}
        </div>;
      })}
      {canRetryFailed && <button type="button" className="primary-button" disabled={busyKey !== null} onClick={() => void retryFailed()}><RefreshCw size={14} /> 重试未确认请求</button>}
    </>}
  </div>;
}
