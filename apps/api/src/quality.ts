import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { diagnoseDeck, planQualityRepair, compareQuality, qualityContent, qualityEngineVersion, idSchema, DocumentError, type Deck, type QualityAnalysis, type QualityProfile } from '@suslide/document';
import { assertDeck, assertSlide, assertAgentOps, assertAgentReadSet, scopedDeck, type Access, type DB } from './auth.ts';
import { pool, getDeck, getProposal } from './store.ts';
import { readDraft } from './drafts.ts';
import { measurePreviewText } from './fonts.ts';
import { renderSlidePng } from './preview.ts';

export const qualityProfileSchema=z.enum(['general','business','academic']);
export const qualitySelectionSchema=z.object({reportId:idSchema,issueIds:z.array(z.string().min(1).max(512)).min(1).max(12)});
export type QualitySelection=z.infer<typeof qualitySelectionSchema>;
export type QualityReport={id:string;deckId:string;source:{revision:number;proposalId?:string;proposalVersion?:number};scope:{slideIds:string[];objectIds?:string[]};analysis:QualityAnalysis;contentHash:string;createdAt:string;comparisonOf?:string};
export type QualityReportSummary = Pick<QualityReport, 'id' | 'source' | 'createdAt'>;
export type QualityComparison=ReturnType<typeof compareQuality>&{baselineId:string;afterReportId:string;source:QualityReport['source'];contentPreserved:boolean;includesConcurrentChanges:boolean;baselineReevaluated:boolean};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const options=(profile:QualityProfile,objectIds?:string[])=>({profile,objectIds,measure:measurePreviewText});
export async function initializeQuality(){await pool.query('CREATE TABLE IF NOT EXISTS quality_reports(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,record jsonb NOT NULL,snapshot jsonb,created_at timestamptz NOT NULL DEFAULT now());ALTER TABLE quality_reports ADD COLUMN IF NOT EXISTS snapshot jsonb;CREATE INDEX IF NOT EXISTS quality_reports_deck ON quality_reports(deck_id,created_at DESC);')}
async function source(deckId:string,access:Access,proposalId?:string){
  await assertDeck(pool,deckId,access,'read');
  const proposal=proposalId?(access.agent?await readDraft(deckId,proposalId,access):await getProposal(proposalId,access)):undefined;
  if(proposal&&proposal.deckId!==deckId)throw new DocumentError(403,'QUALITY_SCOPE','草稿不属于此文稿');
  return {deck:proposal?.draft??await getDeck(deckId),proposal};
}
function scoped(deck:Deck,slideIds:string[],objectIds?:string[]):Deck{return {...deck,slides:deck.slides.filter(s=>slideIds.includes(s.id)).map(s=>objectIds?{...s,elements:s.elements.filter(e=>objectIds.includes(e.id)),groups:undefined}:s)}}
export async function diagnosePresentation(deckId:string,access:Access,profile:QualityProfile='general',proposalId?:string):Promise<QualityReport>{
  const {deck,proposal}=await source(deckId,access,proposalId),authorized=scopedDeck(deck,access),objectIds=access.agent?.objectIds??undefined;
  const analysis=diagnoseDeck(authorized,options(profile,objectIds)),report:QualityReport={id:'quality_'+randomUUID().replaceAll('-',''),deckId,source:{revision:deck.revision,...(proposal?{proposalId:proposal.id,proposalVersion:proposal.version}:{})},scope:{slideIds:authorized.slides.map(s=>s.id),...(objectIds?{objectIds}:{})},analysis,contentHash:digest(qualityContent(scoped(authorized,authorized.slides.map(s=>s.id),objectIds))),createdAt:new Date().toISOString()};
  await pool.query('INSERT INTO quality_reports(id,deck_id,record,snapshot) VALUES($1,$2,$3,$4)',[report.id,deckId,report,deck]);return report;
}
export async function readQualityReport(db:DB,deckId:string,id:string,access:Access):Promise<QualityReport>{
  await assertDeck(db,deckId,access,'read');const report:QualityReport|undefined=(await db.query('SELECT record FROM quality_reports WHERE id=$1 AND deck_id=$2',[id,deckId])).rows[0]?.record;
  if(!report)throw new DocumentError(404,'QUALITY_REPORT_NOT_FOUND','诊断记录不存在');
  for(const slideId of report.scope.slideIds)assertSlide(access,slideId);
  return report;
}
export async function listQualityReports(deckId: string, access: Access, view: 'summary' | 'full' = 'full') {
  await assertDeck(pool, deckId, access, 'read');
  const projection = view === 'summary'
    ? "jsonb_build_object('id',id,'source',record->'source','createdAt',record->'createdAt')"
    : 'record';
  const result = await pool.query(`
    SELECT ${projection} AS report FROM (
      SELECT id,record,created_at FROM quality_reports
      WHERE deck_id=$1 AND NOT(record ? 'comparisonOf') AND NOT(record->'source' ? 'proposalId')
      ORDER BY created_at DESC,id DESC LIMIT 10
    ) recent
    WHERE $2::text[] IS NULL OR record#>'{scope,slideIds}' <@ to_jsonb($2::text[])
    ORDER BY created_at DESC,id DESC`, [deckId, access.agent?.slideIds ?? null]);
  return { reports: result.rows.map(row => row.report) };
}
export async function qualityPreview(deckId:string,reportId:string,slideId:string,access:Access){
  const report=await readQualityReport(pool,deckId,reportId,access);if(!report.scope.slideIds.includes(slideId))throw new DocumentError(403,'QUALITY_SCOPE','页面不在该次诊断范围');
  const snapshot:Deck|undefined=(await pool.query('SELECT snapshot FROM quality_reports WHERE id=$1',[reportId])).rows[0]?.snapshot;
  const slide=snapshot?.slides.find(s=>s.id===slideId);if(!snapshot||!slide)throw new DocumentError(404,'QUALITY_PREVIEW_UNAVAILABLE','该诊断没有可用的固定预览，请重新诊断');
  return renderSlidePng(snapshot,slide,960);
}
export async function repairPlan(deckId:string,reportId:string,issueId:string,access:Access,draftId?:string){
  const report=await readQualityReport(pool,deckId,reportId,access);
  if(!report.analysis.issues.some(i=>i.id===issueId))throw new DocumentError(404,'QUALITY_ISSUE_NOT_FOUND','诊断中没有这项问题');
  if(report.source.proposalId&&report.source.proposalId!==draftId)throw new DocumentError(409,'QUALITY_SOURCE_CHANGED','请继续读取诊断对应的草稿');
  const {deck}=await source(deckId,access,draftId),target={...deck,slides:deck.slides.filter(s=>report.scope.slideIds.includes(s.id))};
  const plan=planQualityRepair(target,issueId,options(report.analysis.profile,report.scope.objectIds));
  // A planner can read full page context but must not expand write authorization.
  await assertAgentOps(pool,deckId,access,plan.ops,deck);assertAgentReadSet(deck,access,plan.readSet);
  return {reportId,issueId,...plan};
}
export async function comparePresentation(deckId:string,reportId:string,access:Access,proposalId?:string):Promise<QualityComparison>{
  const report=await readQualityReport(pool,deckId,reportId,access),{deck,proposal}=await source(deckId,access,proposalId);
  const after=diagnoseDeck({...deck,slides:deck.slides.filter(s=>report.scope.slideIds.includes(s.id))},options(report.analysis.profile,report.scope.objectIds));
  const original:Deck|undefined=(await pool.query('SELECT snapshot FROM quality_reports WHERE id=$1',[report.id])).rows[0]?.snapshot;
  const originalHash=original?digest(qualityContent(scoped(original,report.scope.slideIds,report.scope.objectIds))):report.contentHash;
  const baselineReevaluated=Boolean(original&&report.analysis.engine!==after.engine),baseline=baselineReevaluated?diagnoseDeck({...original!,slides:original!.slides.filter(s=>report.scope.slideIds.includes(s.id))},options(report.analysis.profile,report.scope.objectIds)):report.analysis;
  const snapshotReport:QualityReport={id:'quality_'+randomUUID().replaceAll('-',''),deckId,scope:report.scope,source:{revision:deck.revision,...(proposal?{proposalId:proposal.id,proposalVersion:proposal.version}:{})},analysis:after,contentHash:digest(qualityContent(scoped(deck,report.scope.slideIds,report.scope.objectIds))),createdAt:new Date().toISOString(),comparisonOf:report.id};
  await pool.query('INSERT INTO quality_reports(id,deck_id,record,snapshot) VALUES($1,$2,$3,$4)',[snapshotReport.id,deckId,snapshotReport,deck]);
  return {...compareQuality(baseline,after),baselineId:report.id,afterReportId:snapshotReport.id,source:snapshotReport.source,contentPreserved:snapshotReport.contentHash===originalHash,includesConcurrentChanges:Boolean(proposal?.stream&&proposal.stream.baseRevision!==report.source.revision),baselineReevaluated};
}
export async function prepareQualityTask(db:DB,deck:Deck,selection:QualitySelection,access:Access){
  const report=await readQualityReport(db,deck.id,selection.reportId,access);
  if(report.source.proposalId||report.source.revision!==deck.revision||report.analysis.engine!==qualityEngineVersion)throw new DocumentError(409,'QUALITY_STALE','文稿或诊断引擎已变化，或诊断基于草稿，请重新诊断正式稿');
  const ids=[...new Set(selection.issueIds)],issues=ids.map(id=>report.analysis.issues.find(i=>i.id===id));
  if(issues.some(i=>!i?.repairable))throw new DocumentError(422,'QUALITY_MANUAL_REVIEW','请选择报告中支持局部修复的问题');
  const objectIds=[...new Set(issues.flatMap(i=>i!.objectIds))].sort();
  if(objectIds.length>100)throw new DocumentError(422,'QUALITY_SELECTION_LIMIT','一次最多修复100个对象，请分批选择');
  return {scope:{kind:'pages' as const,slideIds:[...report.scope.slideIds].sort(),objectIds},quality:{reportId:report.id,issueIds:ids},prompt:`修复诊断 ${report.id} 中这些选中问题：${JSON.stringify(ids)}。用途：${report.analysis.profile}。\n先使用 quality_report_get 读取依据，再 draft_begin。对每个问题使用 quality_repair_plan（传 reportId、issueId、draftId），将返回的 ops/readSet 原样用于 draft_update，每组立即推送。空计划记录原因并跳过；不要改写事实、文字、图表或表格数据，不增删对象。修复后用 quality_compare 和 slide_preview 复查，最后 draft_finish。仅修复选中的问题，主观建议留给用户。`};
}
/** Quality tasks may change presentation, never the underlying text/data or object identity. */
export async function guardQualityTask(db:DB,actorId:string,before:Deck,after:Deck){
  const row=(await db.query("SELECT record->'quality' AS quality FROM agent_tasks WHERE agent_id=$1 AND record ? 'quality' LIMIT 1",[actorId])).rows[0];
  if(row?.quality&&qualityContent(before)!==qualityContent(after))throw new DocumentError(422,'QUALITY_CONTENT_CHANGED','质量修复任务必须保留文字、数据及对象结构；请在普通内容任务中提出改写要求');
}
