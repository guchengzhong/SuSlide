import {
  buildDeckDesignSpec,
  designSpecDomainLabels,
  slideCompositionTypeLabels,
  slideRhythmLabels,
  type Deck,
  type DeckDesignSpec,
  type DeckSpecEvaluation,
  type DesignPlanContent,
  type DesignSpecFinding,
  type DesignSpecFindingCode,
  type SlideRhythm,
  type VariantSkeletonComparison,
} from '@suslide/document';

export const specFindingShortLabels: Record<DesignSpecFindingCode, string> = {
  ADJACENT_ISOMORPHIC_LAYOUT: '相邻同构',
  CONSECUTIVE_CARD_LAYOUTS: '连续卡片',
  STYLE_PALETTE_DRIFT: '配色偏离',
  STYLE_TYPOGRAPHY_DRIFT: '字体层级偏离',
  RHYTHM_DENSITY_MISMATCH: '密度偏离',
};

export type PanelSlideSpecView = {
  planIndex: number;
  boundSlideId?: string;
  title: string;
  rhythm: SlideRhythm;
  rhythmLabel: string;
  rhythmSource: 'explicit' | 'inferred';
  compositionLabel: string;
  primaryMessage: string;
  visualRole: string;
  targetWhitespaceText: string;
  measuredWhitespaceText: string | null;
  whitespaceOutOfBand: 'dense' | 'sparse' | 'ok' | 'pending';
  deviations: {
    code: DesignSpecFindingCode;
    shortLabel: string;
    message: string;
    suggestion: string;
  }[];
  variantComparison: VariantSkeletonComparison | null;
};

export type VisualDesignSpecPanelView = {
  domainLabel: string;
  isSingleSlide: boolean;
  draftVersion: number | null;
  typographySummary: string;
  rhythmCountsSummary: string;
  pacingNote: string;
  slideItems: PanelSlideSpecView[];
  deckDeviations: {
    code: DesignSpecFindingCode;
    shortLabel: string;
    message: string;
    suggestion: string;
  }[];
};

export type BuildSpecPanelOptions = {
  /** Explicit page-level authorization allowlist for restricted viewers. Never crossed when non-null. */
  allowedSlideIds?: readonly string[] | null;
  /** Authorized proposal draft (when loaded at matching `proposalVersion`) for unapplied multi-page proposals. */
  proposalDraft?: Pick<Deck, 'slides' | 'theme'> | null;
  proposalVersion?: number;
  expectedProposalVersion?: number;
};

type WorkflowSpecInput = {
  designMode: 'fine' | 'studio';
  draftVersion?: number | null;
  authorizedSlideIds?: readonly string[] | null;
  plan: DesignPlanContent | null;
  designSpec?: DeckDesignSpec | null;
  specEvaluation?: DeckSpecEvaluation | null;
  variantComparisons?: Record<string, VariantSkeletonComparison>;
  slides: readonly {
    planIndex: number;
    boundSlideId?: string;
    status: string;
    reviews?: readonly {
      hardCheck?: { metrics?: { whitespaceRatio?: number } };
    }[];
  }[];
};

/**
 * Build a clean, authorization- and draft-version-consistent view model for `VisualDesignPanel`.
 * - Uses the backend-authorized proposal draft slide scope (`wf.authorizedSlideIds` / version-matched `proposalDraft`)
 *   rather than clipping pending multi-page proposals against a 1-page unapplied formal `deck`.
 * - Strictly enforces `options.allowedSlideIds` (and backend `wf.authorizedSlideIds`) so page-scoped viewers never cross scope.
 * - Gracefully supports legacy v0.3–v0.5 workflows where `designSpec`, `specEvaluation`, or `authorizedSlideIds` are absent.
 */
export function buildVisualDesignSpecPanelView(
  wf: WorkflowSpecInput,
  deck?: Pick<Deck, 'slides' | 'theme'>,
  options?: BuildSpecPanelOptions,
): VisualDesignSpecPanelView | null {
  const hasVersionMatchedProposalDraft = Boolean(
    options?.proposalDraft &&
      (options.expectedProposalVersion === undefined ||
        options.proposalVersion === undefined ||
        options.proposalVersion === options.expectedProposalVersion),
  );
  const effectiveDeckForSpec = (hasVersionMatchedProposalDraft ? options!.proposalDraft! : deck) as Deck | undefined;

  const resolvedSpec: DeckDesignSpec | null =
    wf.designSpec ??
    (wf.plan
      ? buildDeckDesignSpec(wf.plan, effectiveDeckForSpec, { designMode: wf.designMode })
      : null);
  if (!resolvedSpec) return null;

  const explicitRestrictedSet =
    options?.allowedSlideIds !== undefined && options?.allowedSlideIds !== null
      ? new Set(options.allowedSlideIds)
      : null;

  // Backend-authorized draft slide scope (`wf.authorizedSlideIds`) already reflects `scopedDeck(proposal.draft, access)`.
  // For legacy workflows without `authorizedSlideIds`, fall back to version-matched `proposalDraft` if provided,
  // or `null` (relying on backend-filtered `wf.slides` without clipping pending multi-page drafts to 1-page formal `deck`).
  const authorizedDraftSet = Array.isArray(wf.authorizedSlideIds)
    ? new Set(wf.authorizedSlideIds)
    : hasVersionMatchedProposalDraft
      ? new Set(options!.proposalDraft!.slides.map(s => s.id))
      : null;

  const isSlideIdPermitted = (slideId: string | undefined): boolean => {
    if (explicitRestrictedSet) {
      return Boolean(slideId && explicitRestrictedSet.has(slideId));
    }
    if (!slideId) {
      // Unbound future planned slide in a whole-deck plan
      return true;
    }
    if (authorizedDraftSet) {
      return authorizedDraftSet.has(slideId);
    }
    return true;
  };

  const wfSlideByPlanIndex = new Map(wf.slides.map(s => [s.planIndex, s]));
  const checkByPlanIndex = new Map((wf.specEvaluation?.slideChecks ?? []).map(c => [c.planIndex, c]));

  const slideItems: PanelSlideSpecView[] = [];
  const allowedPlanIndices = new Set<number>();

  for (const sSpec of resolvedSpec.slides) {
    const wfSlide = wfSlideByPlanIndex.get(sSpec.planIndex);
    // If workflow slides were scoped by the backend and excluded this planIndex, never display it
    if (wf.slides.length > 0 && !wfSlide) continue;
    const boundId = wfSlide?.boundSlideId ?? sSpec.slideId;
    if (!isSlideIdPermitted(boundId)) continue;
    allowedPlanIndices.add(sSpec.planIndex);

    const check = checkByPlanIndex.get(sSpec.planIndex);
    const reviews = wfSlide?.reviews ?? [];
    const latestReview = reviews.length > 0 ? reviews[reviews.length - 1] : undefined;
    const rawReviewWs = latestReview?.hardCheck?.metrics?.whitespaceRatio;
    const latestReviewWs = typeof rawReviewWs === 'number' && Number.isFinite(rawReviewWs) ? rawReviewWs : undefined;
    const checkWs =
      check?.drafted && typeof check.whitespaceRatio === 'number' && Number.isFinite(check.whitespaceRatio)
        ? check.whitespaceRatio
        : undefined;
    const wsRatio = checkWs ?? latestReviewWs;

    const minPct = Math.round(sSpec.targetWhitespace.min * 100);
    const maxPct = Math.round(sSpec.targetWhitespace.max * 100);
    const targetWhitespaceText = `${minPct}%–${maxPct}%`;

    let measuredWhitespaceText: string | null = null;
    let whitespaceOutOfBand: PanelSlideSpecView['whitespaceOutOfBand'] = 'pending';
    if (wsRatio !== undefined) {
      const actualPct = Math.round(wsRatio * 100);
      if (wsRatio < sSpec.targetWhitespace.min - 0.05) {
        whitespaceOutOfBand = 'dense';
        measuredWhitespaceText = `实测留白 ${actualPct}%（偏密，目标 ${targetWhitespaceText}）`;
      } else if (wsRatio > sSpec.targetWhitespace.max + 0.08 && sSpec.rhythm === 'information') {
        whitespaceOutOfBand = 'sparse';
        measuredWhitespaceText = `实测留白 ${actualPct}%（偏空，目标 ${targetWhitespaceText}）`;
      } else {
        whitespaceOutOfBand = 'ok';
        measuredWhitespaceText = `实测留白 ${actualPct}%（目标 ${targetWhitespaceText}）`;
      }
    }

    const deviations = (check?.findings ?? [])
      .filter(
        f =>
          f.planIndices.every(pi => allowedPlanIndices.has(pi) || pi === sSpec.planIndex) &&
          f.slideIds.every(id => isSlideIdPermitted(id)),
      )
      .map(toDeviationView);

    const variantComparison =
      boundId && wf.variantComparisons?.[boundId] ? wf.variantComparisons[boundId] : null;

    slideItems.push({
      planIndex: sSpec.planIndex,
      ...(boundId ? { boundSlideId: boundId } : {}),
      title: sSpec.title,
      rhythm: sSpec.rhythm,
      rhythmLabel: slideRhythmLabels[sSpec.rhythm],
      rhythmSource: sSpec.rhythmSource,
      compositionLabel: slideCompositionTypeLabels[sSpec.compositionType] ?? sSpec.compositionType,
      primaryMessage: sSpec.primaryMessage,
      visualRole: sSpec.visualRole,
      targetWhitespaceText,
      measuredWhitespaceText,
      whitespaceOutOfBand,
      deviations,
      variantComparison,
    });
  }

  const counts: Record<SlideRhythm, number> = { focus: 0, information: 0, whitespace: 0 };
  for (const item of slideItems) counts[item.rhythm]++;

  const fontPair =
    resolvedSpec.typography.headingFont === resolvedSpec.typography.bodyFont
      ? resolvedSpec.typography.headingFont
      : `${resolvedSpec.typography.headingFont} / ${resolvedSpec.typography.bodyFont}`;
  const typographySummary = `${fontPair} · 封面 ${resolvedSpec.typography.coverTitlePt}pt / 页标 ${resolvedSpec.typography.slideTitlePt}pt / 正文 ${resolvedSpec.typography.bodyPt}pt`;

  const rhythmCountsSummary = `焦点 ${counts.focus} · 信息 ${counts.information} · 留白 ${counts.whitespace}`;

  const rawDeckFindings = wf.specEvaluation?.findings ?? [];
  const deckDeviations = rawDeckFindings
    .filter(f => f.planIndices.every(pi => allowedPlanIndices.has(pi)) && f.slideIds.every(id => isSlideIdPermitted(id)))
    .map(toDeviationView);

  return {
    domainLabel: designSpecDomainLabels[resolvedSpec.domainProfile],
    isSingleSlide: slideItems.length <= 1,
    draftVersion: wf.draftVersion ?? (hasVersionMatchedProposalDraft ? (options?.proposalVersion ?? null) : null),
    typographySummary,
    rhythmCountsSummary,
    pacingNote: resolvedSpec.rhythmSummary.pacingNote,
    slideItems,
    deckDeviations,
  };
}

function toDeviationView(f: DesignSpecFinding) {
  return {
    code: f.code,
    shortLabel: specFindingShortLabels[f.code] ?? f.title,
    message: f.message,
    suggestion: f.suggestion,
  };
}
