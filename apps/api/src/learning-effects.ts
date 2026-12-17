import { layoutWarnings, type Deck, type Operation } from '@suslide/document';
import type { DB, Access } from './auth.ts';
import type { Proposal } from './store.ts';
import type { LearningContext } from './learning.ts';
import { measurePreviewText } from './fonts.ts';

type EffectAction = { id: string; root: string; kind: 'application' | 'correction'; active: boolean; revision: number; at: string };
type EffectRecord = { proposalId: string; contextId: string; scenario: string; hasPersonal: boolean; experienceRefs: { id: string; version: number }[]; targets: string[]; beforeWarnings: number; afterWarnings: number; generationMs: number; appliedAt: string; actions: EffectAction[] };
export type EffectSummary = { proposalId: string; contextId: string; scenario: string; hasPersonal: boolean; beforeWarnings: number; afterWarnings: number; generationMs: number; appliedAt: string; corrections: number; undone: boolean; verdict?: string };
export function operationTargets(ops: Operation[]): string[] {
  return [...new Set(ops.flatMap(op => {
    if ('objectId' in op) {
      if (op.type === 'setStyle') return Object.keys(op.style).map(key => `${op.objectId}:style:${key}`);
      if (op.type === 'setTableCell') return [`${op.objectId}:cell:${op.cellId}`];
      if (op.type === 'setTableCells') return op.cells.map(c => `${op.objectId}:cell:${c.cellId}`);
      if (op.type === 'setChartSeries') return [`${op.objectId}:series:${op.seriesId}`];
      if (op.type === 'deleteElement') return [`${op.objectId}:*`];
      return [`${op.objectId}:${op.type === 'setRichText' ? 'setText' : op.type}`];
    }
    if (op.type === 'addElement') return [`${op.element.id}:*`];
    if (op.type === 'addSlide') return (op.elements ?? []).map(e => `${e.id}:*`);
    return ['slideId' in op ? `${op.slideId}:${op.type}` : `deck:${op.type}`];
  }))];
}
const related = (a: string, b: string) => a === b || a.endsWith(':*') && b.startsWith(a.slice(0, -1)) || b.endsWith(':*') && a.startsWith(b.slice(0, -1));
export async function recordAppliedEffect(db: DB, proposal: Proposal, before: Deck, after: Deck, operation: { id: string; createdAt: string }) {
  if (!proposal.learningContextId) return;
  const row = (await db.query('SELECT user_id,record FROM learning_contexts WHERE id=$1', [proposal.learningContextId])).rows[0];
  if (!row) return;
  const context: LearningContext = row.record;
  const record: EffectRecord = { proposalId: proposal.id, contextId: context.id, scenario: context.scenario, hasPersonal: context.experiences.some(e => e.scope === 'personal'), experienceRefs: context.experiences.filter(e => e.scope === 'personal').flatMap(e => e.sources ?? [{ id: e.id, version: e.version }]), targets: operationTargets(proposal.ops), beforeWarnings: layoutWarnings(before, measurePreviewText).length, afterWarnings: layoutWarnings(after, measurePreviewText).length, generationMs: Math.max(0, Date.parse(proposal.stream?.finishedAt ?? proposal.createdAt) - Date.parse(proposal.stream?.startedAt ?? context.createdAt)), appliedAt: operation.createdAt, actions: [{ id: operation.id, root: operation.id, kind: 'application', active: true, revision: after.revision, at: operation.createdAt }] };
  await db.query('INSERT INTO learning_effects(proposal_id,context_id,user_id,deck_id,record) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [proposal.id, context.id, row.user_id, before.id, record]);
}
export async function observeEffectEdit(db: DB, deck: Deck, operation: { id: string; ops: Operation[]; undoOf?: string }, access: Access) {
  const rows = (await db.query("SELECT record FROM learning_effects WHERE user_id=$1 AND deck_id=$2 AND created_at>now()-interval '24 hours' ORDER BY created_at DESC LIMIT 50 FOR UPDATE", [access.user.id, deck.id])).rows;
  const remaining = new Set(operationTargets(operation.ops));
  for (const row of rows) {
    const value = row.record as EffectRecord;
    if (value.actions.some(a => a.id === operation.id)) continue;
    let action: EffectAction | undefined;
    const origin = operation.undoOf ? value.actions.find(a => a.id === operation.undoOf) : undefined;
    const at = new Date().toISOString();
    if (origin) action = { id: operation.id, root: origin.root, kind: origin.kind, active: !origin.active, at, revision: deck.revision };
    else if (!operation.undoOf) {
      const application = value.actions.filter(a => a.kind === 'application').at(-1);
      const matches = [...remaining].filter(t => value.targets.some(v => related(t, v)));
      if (application?.active && matches.length) { matches.forEach(t => remaining.delete(t)); action = { id: operation.id, root: operation.id, kind: 'correction', active: true, at, revision: deck.revision }; }
    }
    if (action) { value.actions.push(action); await db.query('UPDATE learning_effects SET record=$2 WHERE proposal_id=$1', [value.proposalId, value]); }
  }
}
export function effectSummary(value: EffectRecord, verdict?: string): EffectSummary {
  const active = new Map<string, EffectAction>(); for (const a of value.actions) active.set(a.root, a);
  return { proposalId: value.proposalId, contextId: value.contextId, scenario: value.scenario, hasPersonal: value.hasPersonal, beforeWarnings: value.beforeWarnings, afterWarnings: value.afterWarnings, generationMs: value.generationMs, appliedAt: value.appliedAt, corrections: [...active.values()].filter(a => a.kind === 'correction' && a.active).length, undone: ![...active.values()].some(a => a.kind === 'application' && a.active), verdict };
}
export async function readEffects(db: DB, userId: string) {
  const rows = (await db.query("SELECT e.record,(SELECT f.record->>'verdict' FROM learning_feedback f WHERE f.user_id=e.user_id AND f.proposal_id=e.proposal_id ORDER BY f.created_at DESC,f.id DESC LIMIT 1) AS verdict FROM learning_effects e WHERE e.user_id=$1 ORDER BY e.created_at DESC LIMIT 30", [userId])).rows;
  return rows.map(r => effectSummary(r.record, r.verdict));
}
