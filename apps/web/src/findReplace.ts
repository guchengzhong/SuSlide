import {
  applyBatch,
  dependenciesFor,
  DocumentError,
  hasRichFormatting,
  hasTextBody,
  maxOperationsPerBatch,
  normalizeParagraphs,
  plainText,
  resolveRunStyle,
  textParagraphs,
  type ChartOptions,
  type Deck,
  type Element,
  type Operation,
  type RunStyle,
  type Slide,
  type TableCellStyle,
  type TextParagraph,
} from '@suslide/document';

export type FindReplaceMode = 'find' | 'replace' | 'font';
export type SearchScopeMode = 'deck' | 'current' | 'selected';

export type SearchTargets = {
  body: boolean;
  table: boolean;
  notes: boolean;
};

export const DEFAULT_SEARCH_TARGETS: SearchTargets = {
  body: true,
  table: true,
  notes: true,
};

export const BUILTIN_FONT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'Noto Sans CJK SC', label: 'Noto 简体中文 (Noto Sans CJK SC)' },
  { value: 'Arial', label: 'Arial' },
];

export type FrozenScopeAnchor = {
  deckId: string;
  initialCurrentSlideId: string;
  initialSelectedSlideIds: string[];
};

export type FindOptions = {
  query: string;
  scope?: SearchScopeMode;
  currentSlideId: string;
  selectedSlideIds?: readonly string[];
  anchor?: FrozenScopeAnchor;
  targets?: Partial<SearchTargets>;
  matchCase?: boolean;
};

export type FindMatchKind = 'body' | 'table' | 'notes';

export type FindMatch = {
  id: string;
  kind: FindMatchKind;
  slideId: string;
  slideIndex: number;
  slideName: string;
  objectId?: string;
  objectName?: string;
  cellId?: string;
  rowIndex?: number;
  columnIndex?: number;
  cellLabel?: string;
  occurrenceInTarget: number;
  start: number;
  end: number;
  matchedText: string;
  previewBefore: string;
  previewMatch: string;
  previewAfter: string;
  locked: boolean;
};

export type FindDeckResult = {
  matches: FindMatch[];
  scopedSlideIds: string[];
  totalMatches: number;
  replaceableMatches: number;
  lockedMatches: number;
  slideMatchCount: number;
  byKind: {
    body: number;
    table: number;
    notes: number;
  };
};

export type PlannedReplaceResult = {
  ops: Operation[];
  replacedCount: number;
  affectedTargetsCount: number;
  affectedSlidesCount: number;
  skippedLockedCount: number;
  error?: string;
};

export type FontUsageLocation = {
  slideId: string;
  slideIndex: number;
  slideName: string;
  objectId: string;
  objectName: string;
  objectType: Element['type'];
  occurrences: number;
  locked: boolean;
};

export type FontUsageSummary = {
  fontFamily: string;
  totalOccurrences: number;
  editableOccurrences: number;
  lockedOccurrences: number;
  editableObjects: number;
  lockedObjects: number;
  slideCount: number;
  locations: FontUsageLocation[];
};

export type FontReplaceOptions = {
  fromFont: string;
  toFont: string;
  scope?: SearchScopeMode;
  currentSlideId?: string;
  selectedSlideIds?: readonly string[];
  anchor?: FrozenScopeAnchor;
};

export type PlannedFontReplaceResult = {
  ops: Operation[];
  fromFont: string;
  toFont: string;
  replacedOccurrencesCount: number;
  replacedObjectsCount: number;
  affectedSlidesCount: number;
  skippedLockedCount: number;
  error?: string;
};

type ParagraphProps = Omit<TextParagraph, 'runs'>;

type RichPiece =
  | { kind: 'text'; text: string; style?: RunStyle }
  | { kind: 'newline'; paragraphPropsAfter: ParagraphProps }
  | { kind: 'field'; text: string; field: 'slideNumber'; style?: RunStyle };

type EditableSpan = {
  pieceStartIndex: number;
  pieceEndIndex: number;
  globalOffset: number;
  text: string;
  pieces: Array<Extract<RichPiece, { kind: 'text' | 'newline' }>>;
};

export function createFrozenScopeAnchor(
  deck: Pick<Deck, 'id' | 'slides'>,
  currentSlideId: string,
  selectedSlideIds: readonly string[] = [],
): FrozenScopeAnchor {
  const validIds = new Set(deck.slides.map(slide => slide.id));
  const resolvedCurrent = validIds.has(currentSlideId)
    ? currentSlideId
    : (deck.slides[0]?.id ?? currentSlideId);
  const selectedSet = new Set(selectedSlideIds.filter(id => validIds.has(id)));
  const orderedSelected = deck.slides.filter(slide => selectedSet.has(slide.id)).map(slide => slide.id);
  return {
    deckId: deck.id,
    initialCurrentSlideId: resolvedCurrent,
    initialSelectedSlideIds:
      orderedSelected.length > 0 ? orderedSelected : resolvedCurrent ? [resolvedCurrent] : [],
  };
}

export function resolveScopedSlides(
  deck: Pick<Deck, 'id' | 'slides'>,
  scope: SearchScopeMode,
  currentSlideId: string,
  selectedSlideIds: readonly string[] = [],
  anchor?: FrozenScopeAnchor,
): Slide[] {
  if (scope === 'deck') {
    return [...deck.slides];
  }
  const effectiveAnchor =
    anchor && anchor.deckId === deck.id
      ? anchor
      : createFrozenScopeAnchor(deck, currentSlideId, selectedSlideIds);

  if (scope === 'current') {
    const pinned = deck.slides.find(slide => slide.id === effectiveAnchor.initialCurrentSlideId);
    if (pinned) return [pinned];
    const fallback = deck.slides.find(slide => slide.id === currentSlideId);
    return fallback ? [fallback] : [];
  }

  const chosen = new Set(effectiveAnchor.initialSelectedSlideIds);
  const slides = deck.slides.filter(slide => chosen.has(slide.id));
  if (slides.length > 0) return slides;
  const fallback = deck.slides.find(slide => slide.id === currentSlideId);
  return fallback ? [fallback] : [];
}

function escapeRegExp(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function findStringRanges(
  haystack: string,
  query: string,
  matchCase = false,
): Array<{ start: number; end: number; matchedText: string }> {
  if (!query || !haystack) return [];
  const flags = `${matchCase ? 'g' : 'gi'}${hasLoneSurrogate(query) || hasLoneSurrogate(haystack) ? '' : 'u'}`;
  const regex = new RegExp(escapeRegExp(query), flags);
  const results: Array<{ start: number; end: number; matchedText: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(haystack)) !== null) {
    const matchedText = match[0];
    if (!matchedText.length) {
      regex.lastIndex++;
      continue;
    }
    results.push({
      start: match.index,
      end: match.index + matchedText.length,
      matchedText,
    });
  }
  return results;
}

function makePreviewSnippet(
  fullText: string,
  start: number,
  end: number,
  contextChars = 16,
): { previewBefore: string; previewMatch: string; previewAfter: string } {
  const clean = (value: string) => value.replace(/\r?\n/g, ' ↵ ');
  let beforeStart = Math.max(0, start - contextChars);
  // Avoid splitting a UTF-16 surrogate pair at the left clip boundary.
  if (
    beforeStart > 0 &&
    fullText.charCodeAt(beforeStart - 1) >= 0xd800 &&
    fullText.charCodeAt(beforeStart - 1) <= 0xdbff &&
    fullText.charCodeAt(beforeStart) >= 0xdc00 &&
    fullText.charCodeAt(beforeStart) <= 0xdfff
  ) {
    beforeStart--;
  }
  let afterEnd = Math.min(fullText.length, end + contextChars);
  if (
    afterEnd < fullText.length &&
    fullText.charCodeAt(afterEnd - 1) >= 0xd800 &&
    fullText.charCodeAt(afterEnd - 1) <= 0xdbff &&
    fullText.charCodeAt(afterEnd) >= 0xdc00 &&
    fullText.charCodeAt(afterEnd) <= 0xdfff
  ) {
    afterEnd++;
  }
  const prefix = beforeStart > 0 ? '…' : '';
  const suffix = afterEnd < fullText.length ? '…' : '';
  return {
    previewBefore: prefix + clean(fullText.slice(beforeStart, start)),
    previewMatch: clean(fullText.slice(start, end)),
    previewAfter: clean(fullText.slice(end, afterEnd)) + suffix,
  };
}

function paragraphPropsOf(paragraph: TextParagraph): ParagraphProps {
  const { runs: _runs, ...rest } = paragraph;
  return structuredClone(rest);
}

function paragraphsToPieces(paragraphs: TextParagraph[]): {
  firstParagraphProps: ParagraphProps;
  pieces: RichPiece[];
} {
  const firstParagraphProps = paragraphs[0] ? paragraphPropsOf(paragraphs[0]) : {};
  const pieces: RichPiece[] = [];
  paragraphs.forEach((paragraph, pIndex) => {
    const props = paragraphPropsOf(paragraph);
    if (pIndex > 0) {
      pieces.push({ kind: 'newline', paragraphPropsAfter: props });
    }
    for (const run of paragraph.runs) {
      if (run.field) {
        pieces.push({
          kind: 'field',
          text: run.text,
          field: run.field,
          ...(run.style ? { style: structuredClone(run.style) } : {}),
        });
      } else {
        pieces.push({
          kind: 'text',
          text: run.text,
          ...(run.style ? { style: structuredClone(run.style) } : {}),
        });
      }
    }
  });
  return { firstParagraphProps, pieces };
}

function extractEditableSpans(pieces: RichPiece[]): EditableSpan[] {
  const spans: EditableSpan[] = [];
  let globalOffset = 0;
  let idx = 0;
  while (idx < pieces.length) {
    const current = pieces[idx];
    if (current.kind === 'field') {
      globalOffset += current.text.length;
      idx++;
      continue;
    }
    const spanStartIdx = idx;
    const spanGlobalOffset = globalOffset;
    const spanPieces: Array<Extract<RichPiece, { kind: 'text' | 'newline' }>> = [];
    let spanText = '';
    while (idx < pieces.length && pieces[idx].kind !== 'field') {
      const item = pieces[idx] as Extract<RichPiece, { kind: 'text' | 'newline' }>;
      spanPieces.push(item);
      const chunk = item.kind === 'newline' ? '\n' : item.text;
      spanText += chunk;
      globalOffset += chunk.length;
      idx++;
    }
    spans.push({
      pieceStartIndex: spanStartIdx,
      pieceEndIndex: idx,
      globalOffset: spanGlobalOffset,
      text: spanText,
      pieces: spanPieces,
    });
  }
  return spans;
}

function sliceSpanPieces(
  spanPieces: ReadonlyArray<Extract<RichPiece, { kind: 'text' | 'newline' }>>,
  fromOffset: number,
  toOffset: number,
): RichPiece[] {
  if (fromOffset >= toOffset) return [];
  const result: RichPiece[] = [];
  let offset = 0;
  for (const piece of spanPieces) {
    const len = piece.kind === 'newline' ? 1 : piece.text.length;
    const pStart = offset;
    const pEnd = offset + len;
    offset = pEnd;
    const lo = Math.max(fromOffset, pStart);
    const hi = Math.min(toOffset, pEnd);
    if (lo >= hi) continue;
    if (piece.kind === 'newline') {
      result.push({
        kind: 'newline',
        paragraphPropsAfter: structuredClone(piece.paragraphPropsAfter),
      });
    } else {
      const sub = piece.text.slice(lo - pStart, hi - pStart);
      if (sub.length > 0) {
        result.push({
          kind: 'text',
          text: sub,
          ...(piece.style ? { style: structuredClone(piece.style) } : {}),
        });
      }
    }
  }
  return result;
}

function resolveInheritedRunStyle(
  spanPieces: ReadonlyArray<Extract<RichPiece, { kind: 'text' | 'newline' }>>,
  localStart: number,
  localEnd: number,
): RunStyle | undefined {
  let offset = 0;
  let fallbackBefore: RunStyle | undefined;
  let fallbackAfter: RunStyle | undefined;
  for (const piece of spanPieces) {
    const len = piece.kind === 'newline' ? 1 : piece.text.length;
    const pStart = offset;
    const pEnd = offset + len;
    offset = pEnd;
    if (piece.kind !== 'text') continue;
    if (pEnd <= localStart && piece.text.length > 0) {
      fallbackBefore = piece.style;
    }
    if (Math.max(localStart, pStart) < Math.min(localEnd, pEnd) && piece.text.length > 0) {
      return piece.style ? structuredClone(piece.style) : undefined;
    }
    if (pStart >= localEnd && fallbackAfter === undefined && piece.text.length > 0) {
      fallbackAfter = piece.style;
    }
  }
  const chosen = fallbackBefore ?? fallbackAfter;
  return chosen ? structuredClone(chosen) : undefined;
}

function resolveParagraphPropsAt(
  firstParagraphProps: ParagraphProps,
  allPieces: readonly RichPiece[],
  spanPieceStartIndex: number,
  spanPieces: ReadonlyArray<Extract<RichPiece, { kind: 'text' | 'newline' }>>,
  localStart: number,
): ParagraphProps {
  let active: ParagraphProps = firstParagraphProps;
  for (let i = 0; i < spanPieceStartIndex; i++) {
    const piece = allPieces[i];
    if (piece.kind === 'newline') {
      active = piece.paragraphPropsAfter;
    }
  }
  let offset = 0;
  for (const piece of spanPieces) {
    const len = piece.kind === 'newline' ? 1 : piece.text.length;
    if (offset + len > localStart) break;
    if (piece.kind === 'newline') {
      active = piece.paragraphPropsAfter;
    }
    offset += len;
  }
  return structuredClone(active);
}

function piecesToParagraphs(firstParagraphProps: ParagraphProps, pieces: readonly RichPiece[]): TextParagraph[] {
  const paragraphs: TextParagraph[] = [];
  let currentProps: ParagraphProps = structuredClone(firstParagraphProps);
  let currentRuns: TextParagraph['runs'] = [];

  const flush = () => {
    paragraphs.push({
      ...currentProps,
      runs: currentRuns.length > 0 ? currentRuns : [{ text: '' }],
    });
    currentRuns = [];
  };

  for (const piece of pieces) {
    if (piece.kind === 'newline') {
      flush();
      currentProps = structuredClone(piece.paragraphPropsAfter);
    } else if (piece.kind === 'field') {
      currentRuns.push({
        text: piece.text,
        field: piece.field,
        ...(piece.style ? { style: structuredClone(piece.style) } : {}),
      });
    } else if (piece.text.length > 0) {
      currentRuns.push({
        text: piece.text,
        ...(piece.style ? { style: structuredClone(piece.style) } : {}),
      });
    }
  }
  flush();
  return paragraphs.length > 0 ? paragraphs : [{ runs: [{ text: '' }] }];
}

export function replaceElementTextRanges(
  element: Element,
  slideId: string,
  rangesToReplace: ReadonlyArray<{ start: number; end: number }>,
  replacement: string,
): Operation | null {
  if (!rangesToReplace.length || !hasTextBody(element.type)) return null;
  const paragraphs = textParagraphs(element);
  const { firstParagraphProps, pieces } = paragraphsToPieces(paragraphs);
  const spans = extractEditableSpans(pieces);

  const sorted = [...rangesToReplace].sort((a, b) => a.start - b.start);
  const rangesBySpan = new Map<number, Array<{ localStart: number; localEnd: number }>>();
  for (const range of sorted) {
    const spanIdx = spans.findIndex(
      span =>
        range.start >= span.globalOffset &&
        range.end <= span.globalOffset + span.text.length,
    );
    if (spanIdx < 0) continue;
    const span = spans[spanIdx];
    const bucket = rangesBySpan.get(spanIdx) ?? [];
    bucket.push({
      localStart: range.start - span.globalOffset,
      localEnd: range.end - span.globalOffset,
    });
    rangesBySpan.set(spanIdx, bucket);
  }
  if (!rangesBySpan.size) return null;

  const rebuiltPieces: RichPiece[] = [];
  let pieceCursor = 0;
  spans.forEach((span, spanIdx) => {
    while (pieceCursor < span.pieceStartIndex) {
      rebuiltPieces.push(pieces[pieceCursor]);
      pieceCursor++;
    }
    const localRanges = rangesBySpan.get(spanIdx);
    if (!localRanges?.length) {
      rebuiltPieces.push(...span.pieces);
    } else {
      let localCursor = 0;
      const lines = replacement.split(/\r\n?|\n/);
      for (const { localStart, localEnd } of localRanges) {
        if (localStart < localCursor) continue;
        rebuiltPieces.push(...sliceSpanPieces(span.pieces, localCursor, localStart));
        const inheritedStyle = resolveInheritedRunStyle(span.pieces, localStart, localEnd);
        const activeParaProps = resolveParagraphPropsAt(
          firstParagraphProps,
          pieces,
          span.pieceStartIndex,
          span.pieces,
          localStart,
        );
        lines.forEach((line, lineIdx) => {
          if (lineIdx > 0) {
            rebuiltPieces.push({
              kind: 'newline',
              paragraphPropsAfter: structuredClone(activeParaProps),
            });
          }
          if (line.length > 0) {
            rebuiltPieces.push({
              kind: 'text',
              text: line,
              ...(inheritedStyle ? { style: structuredClone(inheritedStyle) } : {}),
            });
          }
        });
        localCursor = localEnd;
      }
      rebuiltPieces.push(...sliceSpanPieces(span.pieces, localCursor, span.text.length));
    }
    pieceCursor = span.pieceEndIndex;
  });
  while (pieceCursor < pieces.length) {
    rebuiltPieces.push(pieces[pieceCursor]);
    pieceCursor++;
  }

  const normalized = normalizeParagraphs(
    piecesToParagraphs(firstParagraphProps, rebuiltPieces),
    element,
  );
  const nextPlain = plainText(normalized);

  if (!element.paragraphs && !hasRichFormatting(normalized)) {
    if (nextPlain === element.text) return null;
    return {
      type: 'setText',
      slideId,
      objectId: element.id,
      text: nextPlain,
    };
  }
  if (
    element.paragraphs &&
    JSON.stringify(normalized) === JSON.stringify(normalizeParagraphs(element.paragraphs, element))
  ) {
    return null;
  }
  return {
    type: 'setRichText',
    slideId,
    objectId: element.id,
    paragraphs: normalized,
  };
}

export function replacePlainStringRanges(
  source: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  replacement: string,
): string {
  if (!ranges.length) return source;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const { start, end } of sorted) {
    if (start < cursor) continue;
    out += source.slice(cursor, start) + replacement;
    cursor = end;
  }
  out += source.slice(cursor);
  return out;
}

function columnLabel(columnIndex: number): string {
  let n = columnIndex;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

function sanitizeNotesReplacement(replacement: string): string {
  return replacement.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function findDeckMatches(deck: Deck, options: FindOptions): FindDeckResult {
  const targets: SearchTargets = {
    ...DEFAULT_SEARCH_TARGETS,
    ...options.targets,
  };
  const scope = options.scope ?? 'deck';
  const scopedSlides = resolveScopedSlides(
    deck,
    scope,
    options.currentSlideId,
    options.selectedSlideIds ?? [],
    options.anchor,
  );
  const scopedSlideIds = scopedSlides.map(slide => slide.id);
  const query = options.query;
  const matchCase = Boolean(options.matchCase);

  if (!query) {
    return {
      matches: [],
      scopedSlideIds,
      totalMatches: 0,
      replaceableMatches: 0,
      lockedMatches: 0,
      slideMatchCount: 0,
      byKind: { body: 0, table: 0, notes: 0 },
    };
  }

  const slideIndexById = new Map(deck.slides.map((slide, idx) => [slide.id, idx]));
  const matches: FindMatch[] = [];
  const slidesWithMatches = new Set<string>();
  const byKind = { body: 0, table: 0, notes: 0 };

  for (const slide of scopedSlides) {
    const slideIndex = slideIndexById.get(slide.id) ?? 0;

    for (const element of slide.elements) {
      if (targets.body && hasTextBody(element.type)) {
        const paragraphs = textParagraphs(element);
        const fullDisplay = plainText(paragraphs);
        const { pieces } = paragraphsToPieces(paragraphs);
        const spans = extractEditableSpans(pieces);
        let occurrence = 0;
        for (const span of spans) {
          const found = findStringRanges(span.text, query, matchCase);
          for (const item of found) {
            const globalStart = span.globalOffset + item.start;
            const globalEnd = span.globalOffset + item.end;
            const snippet = makePreviewSnippet(fullDisplay, globalStart, globalEnd);
            matches.push({
              id: `${slide.id}:body:${element.id}:${occurrence}:${globalStart}`,
              kind: 'body',
              slideId: slide.id,
              slideIndex,
              slideName: slide.name,
              objectId: element.id,
              objectName: element.name,
              occurrenceInTarget: occurrence,
              start: globalStart,
              end: globalEnd,
              matchedText: item.matchedText,
              ...snippet,
              locked: Boolean(element.locked),
            });
            occurrence++;
            byKind.body++;
            slidesWithMatches.add(slide.id);
          }
        }
      }

      if (targets.table && element.type === 'table' && element.table) {
        element.table.rows.forEach((row, rowIndex) => {
          row.cells.forEach((cell, columnIndex) => {
            if (!cell.text) return;
            const found = findStringRanges(cell.text, query, matchCase);
            found.forEach((item, occurrence) => {
              const snippet = makePreviewSnippet(cell.text, item.start, item.end);
              const cellLabel = `${columnLabel(columnIndex)}${rowIndex + 1}`;
              matches.push({
                id: `${slide.id}:table:${element.id}:${cell.id}:${occurrence}:${item.start}`,
                kind: 'table',
                slideId: slide.id,
                slideIndex,
                slideName: slide.name,
                objectId: element.id,
                objectName: element.name,
                cellId: cell.id,
                rowIndex,
                columnIndex,
                cellLabel,
                occurrenceInTarget: occurrence,
                start: item.start,
                end: item.end,
                matchedText: item.matchedText,
                ...snippet,
                locked: Boolean(element.locked),
              });
              byKind.table++;
              slidesWithMatches.add(slide.id);
            });
          });
        });
      }
    }

    if (targets.notes && slide.notes) {
      const found = findStringRanges(slide.notes, query, matchCase);
      found.forEach((item, occurrence) => {
        const snippet = makePreviewSnippet(slide.notes!, item.start, item.end);
        matches.push({
          id: `${slide.id}:notes:${occurrence}:${item.start}`,
          kind: 'notes',
          slideId: slide.id,
          slideIndex,
          slideName: slide.name,
          occurrenceInTarget: occurrence,
          start: item.start,
          end: item.end,
          matchedText: item.matchedText,
          ...snippet,
          locked: false,
        });
        byKind.notes++;
        slidesWithMatches.add(slide.id);
      });
    }
  }

  const lockedMatches = matches.filter(m => m.locked).length;
  return {
    matches,
    scopedSlideIds,
    totalMatches: matches.length,
    replaceableMatches: matches.length - lockedMatches,
    lockedMatches,
    slideMatchCount: slidesWithMatches.size,
    byKind,
  };
}

function preflightOperations(deck: Deck, ops: Operation[]): string | undefined {
  if (!ops.length) return undefined;
  if (ops.length > maxOperationsPerBatch) {
    return `单次修改包含 ${ops.length} 项操作，超过单批 ${maxOperationsPerBatch} 项上限，请缩小页面范围分批执行。`;
  }
  try {
    applyBatch(deck, {
      idempotencyKey: 'find_replace_preflight',
      readSet: dependenciesFor(deck, ops),
      ops,
    });
    return undefined;
  } catch (err) {
    if (err instanceof DocumentError) return err.message;
    return err instanceof Error ? err.message : '替换内容超出文稿限制';
  }
}

export function planSingleReplace(
  deck: Deck,
  match: FindMatch,
  replacement: string,
): PlannedReplaceResult {
  const slide = deck.slides.find(s => s.id === match.slideId);
  if (!slide) {
    return {
      ops: [],
      replacedCount: 0,
      affectedTargetsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
      error: '目标页面已不存在，请重新查找。',
    };
  }

  const ops: Operation[] = [];
  if (match.kind === 'body') {
    const element = slide.elements.find(e => e.id === match.objectId);
    if (!element || !hasTextBody(element.type)) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 0,
        error: '目标对象已变更，请重新查找。',
      };
    }
    if (element.locked) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 1,
      };
    }
    const full = plainText(textParagraphs(element));
    if (full.slice(match.start, match.end) !== match.matchedText) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 0,
        error: '目标文字已更新，请重新定位后再替换。',
      };
    }
    const op = replaceElementTextRanges(
      element,
      slide.id,
      [{ start: match.start, end: match.end }],
      replacement,
    );
    if (op) ops.push(op);
  } else if (match.kind === 'table') {
    const element = slide.elements.find(e => e.id === match.objectId);
    if (!element || element.type !== 'table' || !element.table || !match.cellId) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 0,
        error: '目标表格单元格已变更，请重新查找。',
      };
    }
    if (element.locked) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 1,
      };
    }
    const cell = element.table.rows.flatMap(r => r.cells).find(c => c.id === match.cellId);
    if (!cell || cell.text.slice(match.start, match.end) !== match.matchedText) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 0,
        error: '单元格文字已更新，请重新定位后再替换。',
      };
    }
    const nextText = replacePlainStringRanges(
      cell.text,
      [{ start: match.start, end: match.end }],
      replacement,
    );
    if (nextText !== cell.text) {
      ops.push({
        type: 'setTableCell',
        slideId: slide.id,
        objectId: element.id,
        cellId: cell.id,
        text: nextText,
      });
    }
  } else if (match.kind === 'notes') {
    const currentNotes = slide.notes ?? '';
    if (currentNotes.slice(match.start, match.end) !== match.matchedText) {
      return {
        ops: [],
        replacedCount: 0,
        affectedTargetsCount: 0,
        affectedSlidesCount: 0,
        skippedLockedCount: 0,
        error: '备注内容已更新，请重新定位后再替换。',
      };
    }
    const safeRep = sanitizeNotesReplacement(replacement);
    const nextNotes = replacePlainStringRanges(
      currentNotes,
      [{ start: match.start, end: match.end }],
      safeRep,
    );
    if (nextNotes !== currentNotes) {
      ops.push({
        type: 'setNotes',
        slideId: slide.id,
        notes: nextNotes,
      });
    }
  }

  const error = preflightOperations(deck, ops);
  if (error) {
    return {
      ops: [],
      replacedCount: 0,
      affectedTargetsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
      error,
    };
  }
  return {
    ops,
    replacedCount: ops.length > 0 ? 1 : 0,
    affectedTargetsCount: ops.length,
    affectedSlidesCount: ops.length > 0 ? 1 : 0,
    skippedLockedCount: 0,
  };
}

export function planReplaceAll(
  deck: Deck,
  options: FindOptions & { replacement: string },
): PlannedReplaceResult {
  const search = findDeckMatches(deck, options);
  if (!search.matches.length) {
    return {
      ops: [],
      replacedCount: 0,
      affectedTargetsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
    };
  }

  const bodyRanges = new Map<string, Array<{ start: number; end: number }>>();
  const tableCellRanges = new Map<string, Map<string, Array<{ start: number; end: number }>>>();
  const notesRanges = new Map<string, Array<{ start: number; end: number }>>();

  let skippedLockedMatches = 0;
  let replacedCount = 0;

  for (const match of search.matches) {
    if (match.locked) {
      skippedLockedMatches++;
      continue;
    }
    if (match.kind === 'body' && match.objectId) {
      const key = `${match.slideId}::${match.objectId}`;
      const list = bodyRanges.get(key) ?? [];
      list.push({ start: match.start, end: match.end });
      bodyRanges.set(key, list);
      replacedCount++;
    } else if (match.kind === 'table' && match.objectId && match.cellId) {
      const tableKey = `${match.slideId}::${match.objectId}`;
      const cellMap = tableCellRanges.get(tableKey) ?? new Map<string, Array<{ start: number; end: number }>>();
      const list = cellMap.get(match.cellId) ?? [];
      list.push({ start: match.start, end: match.end });
      cellMap.set(match.cellId, list);
      tableCellRanges.set(tableKey, cellMap);
      replacedCount++;
    } else if (match.kind === 'notes') {
      const list = notesRanges.get(match.slideId) ?? [];
      list.push({ start: match.start, end: match.end });
      notesRanges.set(match.slideId, list);
      replacedCount++;
    }
  }

  const ops: Operation[] = [];
  const touchedSlides = new Set<string>();
  const scopedIds = new Set(search.scopedSlideIds);

  for (const slide of deck.slides) {
    if (!scopedIds.has(slide.id)) continue;

    for (const element of slide.elements) {
      if (element.locked) continue;

      if (hasTextBody(element.type)) {
        const ranges = bodyRanges.get(`${slide.id}::${element.id}`);
        if (ranges?.length) {
          const op = replaceElementTextRanges(element, slide.id, ranges, options.replacement);
          if (op) {
            ops.push(op);
            touchedSlides.add(slide.id);
          }
        }
      }

      if (element.type === 'table' && element.table) {
        const cellMap = tableCellRanges.get(`${slide.id}::${element.id}`);
        if (cellMap?.size) {
          const cellUpdates: Array<{ cellId: string; text: string }> = [];
          for (const row of element.table.rows) {
            for (const cell of row.cells) {
              const ranges = cellMap.get(cell.id);
              if (!ranges?.length) continue;
              const nextText = replacePlainStringRanges(cell.text, ranges, options.replacement);
              if (nextText !== cell.text) {
                cellUpdates.push({ cellId: cell.id, text: nextText });
              }
            }
          }
          if (cellUpdates.length === 1) {
            ops.push({
              type: 'setTableCell',
              slideId: slide.id,
              objectId: element.id,
              cellId: cellUpdates[0].cellId,
              text: cellUpdates[0].text,
            });
            touchedSlides.add(slide.id);
          } else if (cellUpdates.length > 1) {
            ops.push({
              type: 'setTableCells',
              slideId: slide.id,
              objectId: element.id,
              cells: cellUpdates,
            });
            touchedSlides.add(slide.id);
          }
        }
      }
    }

    const nRanges = notesRanges.get(slide.id);
    if (nRanges?.length && slide.notes !== undefined) {
      const safeRep = sanitizeNotesReplacement(options.replacement);
      const nextNotes = replacePlainStringRanges(slide.notes, nRanges, safeRep);
      if (nextNotes !== slide.notes) {
        ops.push({
          type: 'setNotes',
          slideId: slide.id,
          notes: nextNotes,
        });
        touchedSlides.add(slide.id);
      }
    }
  }

  const error = preflightOperations(deck, ops);
  if (error) {
    return {
      ops: [],
      replacedCount: 0,
      affectedTargetsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: skippedLockedMatches,
      error,
    };
  }

  return {
    ops,
    replacedCount: ops.length > 0 ? replacedCount : 0,
    affectedTargetsCount: ops.length,
    affectedSlidesCount: touchedSlides.size,
    skippedLockedCount: skippedLockedMatches,
  };
}

export function nextMatchIndexAfterSingleReplace(
  previousIndex: number,
  nextMatchesCount: number,
  replacement: string,
  query: string,
  matchCase = false,
): number {
  if (nextMatchesCount <= 0) return 0;
  const insertedMatches = query ? findStringRanges(replacement, query, matchCase).length : 0;
  if (insertedMatches > 0) {
    return (previousIndex + insertedMatches) % nextMatchesCount;
  }
  return previousIndex < nextMatchesCount ? previousIndex : 0;
}

function isFontBearingTextElement(slide: Slide, element: Element): boolean {
  if (!hasTextBody(element.type)) return false;
  if (element.type === 'text') return true;
  if (element.text.length > 0 || Boolean(element.paragraphs)) return true;
  if (slide.layout && Object.values(slide.layout.slots).includes(element.id)) return true;
  return false;
}

function collectElementFonts(slide: Slide, element: Element): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (rawFont: string | undefined) => {
    const clean = rawFont?.trim();
    if (!clean) return;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  };

  if (isFontBearingTextElement(slide, element)) {
    if (element.paragraphs) {
      let nonEmptyRuns = 0;
      for (const paragraph of element.paragraphs) {
        for (const run of paragraph.runs) {
          if (run.text.length > 0 || Boolean(run.field) || Boolean(run.style?.fontFamily)) {
            bump(resolveRunStyle(element, run.style).fontFamily);
            nonEmptyRuns++;
          }
        }
      }
      if (nonEmptyRuns === 0) bump(element.style.fontFamily);
    } else {
      bump(element.style.fontFamily);
    }
    return counts;
  }

  if (element.type === 'table' && element.table) {
    let inheritedCells = 0;
    for (const row of element.table.rows) {
      for (const cell of row.cells) {
        if (cell.style?.fontFamily) {
          bump(cell.style.fontFamily);
        } else {
          inheritedCells++;
        }
      }
    }
    if (inheritedCells > 0 || element.table.rows.length === 0) {
      bump(element.style.fontFamily);
    }
    return counts;
  }

  if (element.type === 'chart' && element.chart) {
    bump(element.style.fontFamily);
    if (element.chart.options.categoryTitleStyle?.fontFamily) {
      bump(element.chart.options.categoryTitleStyle.fontFamily);
    }
    if (element.chart.options.valueTitleStyle?.fontFamily) {
      bump(element.chart.options.valueTitleStyle.fontFamily);
    }
  }

  return counts;
}

export function collectFontUsages(
  deck: Deck,
  options?: {
    scope?: SearchScopeMode;
    currentSlideId?: string;
    selectedSlideIds?: readonly string[];
    anchor?: FrozenScopeAnchor;
  },
): FontUsageSummary[] {
  const scope = options?.scope ?? 'deck';
  const currentSlideId = options?.currentSlideId ?? deck.slides[0]?.id ?? '';
  const scopedSlides = resolveScopedSlides(
    deck,
    scope,
    currentSlideId,
    options?.selectedSlideIds ?? [],
    options?.anchor,
  );
  const slideIndexById = new Map(deck.slides.map((slide, idx) => [slide.id, idx]));

  const map = new Map<
    string,
    {
      fontFamily: string;
      totalOccurrences: number;
      editableOccurrences: number;
      lockedOccurrences: number;
      editableObjects: number;
      lockedObjects: number;
      slideIds: Set<string>;
      locations: FontUsageLocation[];
    }
  >();

  for (const slide of scopedSlides) {
    const slideIndex = slideIndexById.get(slide.id) ?? 0;
    for (const element of slide.elements) {
      const fontMap = collectElementFonts(slide, element);
      if (!fontMap.size) continue;
      const locked = Boolean(element.locked);
      for (const [fontFamily, occurrences] of fontMap) {
        let entry = map.get(fontFamily);
        if (!entry) {
          entry = {
            fontFamily,
            totalOccurrences: 0,
            editableOccurrences: 0,
            lockedOccurrences: 0,
            editableObjects: 0,
            lockedObjects: 0,
            slideIds: new Set<string>(),
            locations: [],
          };
          map.set(fontFamily, entry);
        }
        entry.totalOccurrences += occurrences;
        if (locked) {
          entry.lockedOccurrences += occurrences;
          entry.lockedObjects += 1;
        } else {
          entry.editableOccurrences += occurrences;
          entry.editableObjects += 1;
        }
        entry.slideIds.add(slide.id);
        entry.locations.push({
          slideId: slide.id,
          slideIndex,
          slideName: slide.name,
          objectId: element.id,
          objectName: element.name,
          objectType: element.type,
          occurrences,
          locked,
        });
      }
    }
  }

  return [...map.values()]
    .map(item => ({
      fontFamily: item.fontFamily,
      totalOccurrences: item.totalOccurrences,
      editableOccurrences: item.editableOccurrences,
      lockedOccurrences: item.lockedOccurrences,
      editableObjects: item.editableObjects,
      lockedObjects: item.lockedObjects,
      slideCount: item.slideIds.size,
      locations: item.locations,
    }))
    .sort(
      (a, b) =>
        b.editableOccurrences - a.editableOccurrences ||
        b.totalOccurrences - a.totalOccurrences ||
        a.fontFamily.localeCompare(b.fontFamily, 'zh-CN'),
    );
}

function fontNameMatches(actual: string | undefined, fromFont: string, toFont: string): boolean {
  if (!actual) return false;
  const trimmed = actual.trim();
  if (!trimmed || trimmed === toFont) return false;
  return trimmed === fromFont || trimmed.toLowerCase() === fromFont.toLowerCase();
}

export function planFontReplacement(
  deck: Deck,
  options: FontReplaceOptions,
): PlannedFontReplaceResult {
  const fromFont = options.fromFont.trim();
  const toFont = options.toFont.trim();

  if (!fromFont) {
    return {
      ops: [],
      fromFont,
      toFont,
      replacedOccurrencesCount: 0,
      replacedObjectsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
      error: '请选择要替换的原字体。',
    };
  }
  if (!toFont || toFont.length > 100) {
    return {
      ops: [],
      fromFont,
      toFont,
      replacedOccurrencesCount: 0,
      replacedObjectsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
      error: '目标字体名称需为 1～100 个字符。',
    };
  }
  if (fromFont === toFont) {
    return {
      ops: [],
      fromFont,
      toFont,
      replacedOccurrencesCount: 0,
      replacedObjectsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount: 0,
    };
  }

  const scope = options.scope ?? 'deck';
  const currentSlideId = options.currentSlideId ?? deck.slides[0]?.id ?? '';
  const scopedSlides = resolveScopedSlides(
    deck,
    scope,
    currentSlideId,
    options.selectedSlideIds ?? [],
    options.anchor,
  );

  const ops: Operation[] = [];
  const touchedSlides = new Set<string>();
  let replacedOccurrencesCount = 0;
  let replacedObjectsCount = 0;
  let skippedLockedCount = 0;

  for (const slide of scopedSlides) {
    for (const element of slide.elements) {
      const elementFontMap = collectElementFonts(slide, element);
      if (!elementFontMap.size) continue;

      const hasMatchingFont = [...elementFontMap.keys()].some(font =>
        fontNameMatches(font, fromFont, toFont),
      );
      if (!hasMatchingFont) continue;

      if (element.locked) {
        skippedLockedCount++;
        continue;
      }

      let objectChanged = false;
      let objectOccurrences = 0;

      if (isFontBearingTextElement(slide, element)) {
        const baseMatches = fontNameMatches(element.style.fontFamily, fromFont, toFont);
        const nextBaseFont = baseMatches ? toFont : element.style.fontFamily;
        if (baseMatches) {
          ops.push({
            type: 'setStyle',
            slideId: slide.id,
            objectId: element.id,
            style: { fontFamily: toFont },
          });
          objectChanged = true;
          if (!element.paragraphs) objectOccurrences++;
        }

        if (element.paragraphs) {
          let runHits = 0;
          const rawNextParagraphs: TextParagraph[] = element.paragraphs.map(paragraph => ({
            ...structuredClone(paragraph),
            runs: paragraph.runs.map(run => {
              const effectiveFont = resolveRunStyle(element, run.style).fontFamily;
              const matchesRun = fontNameMatches(effectiveFont, fromFont, toFont);
              if (matchesRun) runHits++;
              const desiredFont = matchesRun ? toFont : effectiveFont;
              return {
                text: run.text,
                ...(run.field ? { field: run.field } : {}),
                style: {
                  ...(run.style ? structuredClone(run.style) : {}),
                  fontFamily: desiredFont,
                },
              };
            }),
          }));
          const normalizedBefore = normalizeParagraphs(element.paragraphs, element);
          const normalizedAfter = normalizeParagraphs(rawNextParagraphs, {
            style: { ...element.style, fontFamily: nextBaseFont },
          });
          if (JSON.stringify(normalizedAfter) !== JSON.stringify(normalizedBefore)) {
            ops.push({
              type: 'setRichText',
              slideId: slide.id,
              objectId: element.id,
              paragraphs: normalizedAfter,
            });
            objectChanged = true;
          }
          objectOccurrences += Math.max(runHits, baseMatches ? 1 : 0);
        }
      } else if (element.type === 'table' && element.table) {
        const baseMatches = fontNameMatches(element.style.fontFamily, fromFont, toFont);
        if (baseMatches) {
          ops.push({
            type: 'setStyle',
            slideId: slide.id,
            objectId: element.id,
            style: { fontFamily: toFont },
          });
          objectChanged = true;
          objectOccurrences++;
        }
        const cellUpdates: Array<{ cellId: string; style: TableCellStyle }> = [];
        for (const row of element.table.rows) {
          for (const cell of row.cells) {
            if (cell.style?.fontFamily && fontNameMatches(cell.style.fontFamily, fromFont, toFont)) {
              cellUpdates.push({
                cellId: cell.id,
                style: {
                  ...structuredClone(cell.style),
                  fontFamily: toFont,
                },
              });
              objectOccurrences++;
            }
          }
        }
        if (cellUpdates.length === 1) {
          ops.push({
            type: 'setTableCell',
            slideId: slide.id,
            objectId: element.id,
            cellId: cellUpdates[0].cellId,
            style: cellUpdates[0].style,
          });
          objectChanged = true;
        } else if (cellUpdates.length > 1) {
          ops.push({
            type: 'setTableCells',
            slideId: slide.id,
            objectId: element.id,
            cells: cellUpdates,
          });
          objectChanged = true;
        }
      } else if (element.type === 'chart' && element.chart) {
        if (fontNameMatches(element.style.fontFamily, fromFont, toFont)) {
          ops.push({
            type: 'setStyle',
            slideId: slide.id,
            objectId: element.id,
            style: { fontFamily: toFont },
          });
          objectChanged = true;
          objectOccurrences++;
        }
        const optionsPatch: Partial<ChartOptions> = {};
        if (
          element.chart.options.categoryTitleStyle?.fontFamily &&
          fontNameMatches(element.chart.options.categoryTitleStyle.fontFamily, fromFont, toFont)
        ) {
          optionsPatch.categoryTitleStyle = {
            ...structuredClone(element.chart.options.categoryTitleStyle),
            fontFamily: toFont,
          };
          objectOccurrences++;
        }
        if (
          element.chart.options.valueTitleStyle?.fontFamily &&
          fontNameMatches(element.chart.options.valueTitleStyle.fontFamily, fromFont, toFont)
        ) {
          optionsPatch.valueTitleStyle = {
            ...structuredClone(element.chart.options.valueTitleStyle),
            fontFamily: toFont,
          };
          objectOccurrences++;
        }
        if (Object.keys(optionsPatch).length > 0) {
          ops.push({
            type: 'setChartOptions',
            slideId: slide.id,
            objectId: element.id,
            options: optionsPatch,
          });
          objectChanged = true;
        }
      }

      if (objectChanged) {
        replacedObjectsCount++;
        replacedOccurrencesCount += Math.max(1, objectOccurrences);
        touchedSlides.add(slide.id);
      }
    }
  }

  const error = preflightOperations(deck, ops);
  if (error) {
    return {
      ops: [],
      fromFont,
      toFont,
      replacedOccurrencesCount: 0,
      replacedObjectsCount: 0,
      affectedSlidesCount: 0,
      skippedLockedCount,
      error,
    };
  }

  return {
    ops,
    fromFont,
    toFont,
    replacedOccurrencesCount,
    replacedObjectsCount,
    affectedSlidesCount: touchedSlides.size,
    skippedLockedCount,
  };
}
