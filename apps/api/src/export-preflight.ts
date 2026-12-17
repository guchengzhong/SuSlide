import { z } from 'zod';
import type { Deck } from '@suslide/document';
import {
  assertExportPreviews,
  missingPreviewIssues,
  sourcePlaceholderAssetIds,
  type MissingPreviewIssue,
} from '../../../packages/pptx/src/officePreview.ts';
import { getPptxSourceRecord } from './store.ts';

export const confirmMissingPreviewSchema = z.enum(['true', '1', 'false', '0']).optional()
  .transform(value => value === 'true' || value === '1');

type PptxPreviewSource = {
  baseline: Deck;
  warnings?: readonly string[] | null;
};

async function placeholderAssets(
  deck: Deck,
  loadSource: (id: string) => Promise<PptxPreviewSource>,
): Promise<ReadonlySet<string> | undefined> {
  if (!deck.pptxSource) return undefined;
  try {
    const source = await loadSource(deck.pptxSource.id);
    return sourcePlaceholderAssetIds(source.baseline, source.warnings);
  } catch {
    return undefined;
  }
}

export async function deckMissingPreviews(
  deck: Deck,
  includeHidden = true,
  loadSource: (id: string) => Promise<PptxPreviewSource> = getPptxSourceRecord,
): Promise<MissingPreviewIssue[]> {
  if (!deck.slides.some(s => s.elements.some(e => (includeHidden || !e.hidden) && Boolean(e.assetId && e.officeFallback)))) {
    return [];
  }
  const placeholderAssetIds = await placeholderAssets(deck, loadSource);
  return missingPreviewIssues(deck, { includeHidden, placeholderAssetIds });
}

export async function checkExportPreflight(deck: Deck, format: 'pdf' | 'pptx', confirmed = false): Promise<void> {
  if (confirmed) return;
  const issues = await deckMissingPreviews(deck, format !== 'pdf');
  assertExportPreviews(issues, format);
}
