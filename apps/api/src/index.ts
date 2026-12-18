import apiPackage from '../package.json' with { type: 'json' };
import { documentJson } from './document-json.ts';
import { measurePreviewText } from './fonts.ts';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { httpImage, uploadImageAsset } from './assets.ts';
import * as assetLibrary from './asset-library.ts';
import { nativeClipboard, prepareNativeClipboard, stopNativeClipboard } from './clipboard.ts';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { batchSchema, compareDecks, DocumentError, idSchema, layoutWarnings } from '@suslide/document';
import { exportPptx } from '@suslide/pptx';
import { importPresentation, readImportRequest } from './pptx-import.ts';
import { maxPptxFileBytes, pptxMime } from '../../../packages/pptx/src/fileFormat.ts';
import { refreshSourceTiming } from '../../../packages/pptx/src/import.ts';
import { exportPreservedPptx, preservationIssues } from '../../../packages/pptx/src/roundtrip.ts';
import * as store from './store.ts';
import { createMcpServer } from './mcp.ts';
import { renderSlidePng } from './preview.ts';
import * as auth from './auth.ts';
import * as comments from './comments.ts';
import * as sharing from './sharing.ts';
import { exportPdf } from './pdf.ts';
import { checkExportPreflight, confirmMissingPreviewSchema, deckMissingPreviews } from './export-preflight.ts';
import { proposalSummary } from './proposal-summary.ts';
import { fixedPptxOutput, resolveRenderSource, type RenderSource } from './render-cache.ts';
import * as tasks from './tasks.ts';
import * as learning from './learning.ts';
import * as drafts from './drafts.ts';
import * as quality from './quality.ts';
import * as visual from './visual-workflow.ts';
import * as designBlocks from './design-blocks.ts';
import * as semantics from './semantics.ts';
import { readTurnImage } from './turn-images.ts';
import * as agentHub from './agent-hub.ts';

const app = Fastify({ bodyLimit: 8 * 1024 * 1024, logger: { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie'], serializers:{req:(r:any)=>({method:r.method,url:String(r.url??'').replace(/\/api\/public\/shares\/[^/?]+/,'/api/public/shares/[link]')})} } });
const editorToken = process.env.SUSLIDE_EDITOR_TOKEN ?? process.env.MAPPT_EDITOR_TOKEN;
const agentToken = process.env.SUSLIDE_AGENT_TOKEN ?? process.env.MAPPT_AGENT_TOKEN;
if (!editorToken || !agentToken || !process.env.DATABASE_URL) throw new Error('Run npm run setup first, then use npm run dev:api');
const contexts = new WeakMap<FastifyRequest, auth.Access>();
const accessOf = (request: FastifyRequest) => { const access = contexts.get(request); if (!access) throw new DocumentError(401, 'UNAUTHORIZED', '请先登录'); return access; };
function actorOf(request: FastifyRequest, role?: store.Actor['role']) {
  const actor = accessOf(request).actor;
  if (role && actor.role !== role) throw new DocumentError(403, 'FORBIDDEN', '该身份无权执行此操作');
  return actor;
}
const params = (request: FastifyRequest) => request.params as Record<string, string>;
const origins = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://127.0.0.1:3001'];
function sameOrigin(request: FastifyRequest) { if (!request.headers.origin || !origins.includes(request.headers.origin)) throw new DocumentError(403, 'ORIGIN_DENIED', '请求来源不受信任'); }
await app.register(cors, { origin: origins, credentials: true, methods: ['GET', 'POST', 'PATCH', 'DELETE'] });
await app.register(websocket, {
  options: {
    maxPayload: 8192,
    perMessageDeflate: {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      threshold: 4096,
      concurrencyLimit: 2,
      zlibDeflateOptions: { level: 1 },
    },
  },
});
app.addHook('onRequest',async(request,reply)=>{if(request.url.startsWith('/api/public/shares/'))reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff')});
app.addHook('preHandler', async request => {
  if (!request.url.startsWith('/api/') || request.url.startsWith('/api/auth/') || request.url.startsWith('/api/events/ws') || request.routeOptions.url?.startsWith('/api/public/shares/') || request.routeOptions.url?.startsWith('/api/connect/')) return;
  if (request.routeOptions.url === '/api/decks/:id/connect/sessions' || request.routeOptions.url === '/api/agent-link') return;
  const access = await auth.accessFromRequest(request.headers); contexts.set(request, access); actorOf(request, 'editor');
  if (request.headers['x-mappt-user'] && request.headers['x-mappt-user'] !== access.user.id) throw new DocumentError(401, 'SESSION_CHANGED', '登录账号已变化，请重新打开文稿');
  if (access.sessionHash && !['GET','HEAD'].includes(request.method)) sameOrigin(request);
  const route = request.routeOptions.url ?? '';
  if (route.startsWith('/api/decks/:id')) {
    const capability = request.method === 'GET' || route === '/api/decks/:id/quality/diagnose' || route === '/api/decks/:id/visual-reference' ? 'read' : route.includes('/comments') ? 'comment' : route.includes('/members') ? 'manage' : 'edit';
    await auth.assertDeck(store.pool, params(request).id, access, capability);
  }
  if (route.startsWith('/api/proposals/') && request.method !== 'GET') {
    const deckId = await store.getProposalDeckId(params(request).id);
    await auth.assertDeck(store.pool, deckId, access, 'edit');
  }
});
app.setErrorHandler((error, request, reply) => {
  if (error instanceof DocumentError) return reply.code(error.status).send({ code: error.code, message: error.message, details: error.details });
  if (error instanceof z.ZodError) return reply.code(422).send({ code: 'INVALID_INPUT', message: '输入格式不正确', details: error.issues });
  const status = (error as { statusCode?: number }).statusCode;
  const message = error instanceof Error ? error.message : 'Unknown error';
  if (status && status < 500) return reply.code(status).send({ code: 'REQUEST_ERROR', message });
  request.log.error({ message }, 'Request failed');
  return reply.code(500).send({ code: 'SERVER_ERROR', message: '服务暂时不可用，请稍后重试' });
});
app.get('/health', async () => { await store.pool.query('SELECT 1'); return { ok: true, service: 'suslide', version: apiPackage.version }; });
const attempts = new Map<string, { count: number; until: number }>();
function accountAttempt(request: FastifyRequest) { const key = request.ip, old = attempts.get(key), now = Date.now(); const value = old && old.until > now ? old : { count: 0, until: now + 600000 }; if (++value.count > 60) throw new DocumentError(429, 'AUTH_RATE_LIMIT', '尝试次数较多，请稍后再试'); attempts.set(key, value); if (attempts.size > 1000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k); }
const sessionCookie = (token: string, secure: boolean, remove = false) => `${auth.cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${remove ? 0 : 1209600}${secure ? '; Secure' : ''}`;
app.get('/api/auth/session', async request => { const access = await auth.sessionAccess(request.headers.cookie); return access ? auth.profile(access) : { user: null, workspaces: [] }; });
app.post('/api/auth/register', async (request, reply) => {
  sameOrigin(request); accountAttempt(request); const user = await auth.registerAccount(auth.accountSchema.parse(request.body)), previous = await auth.sessionAccess(request.headers.cookie); if (previous) await auth.logout(previous); const token = await auth.createSession(user);
  return reply.header('Set-Cookie', sessionCookie(token, request.protocol === 'https')).send(await auth.profile({ user, actor: { id: user.id, name: user.name, role: 'editor' } }));
});
app.post('/api/auth/login', async (request, reply) => {
  sameOrigin(request); accountAttempt(request); const input = z.object({ username: z.string().trim().toLowerCase().min(1).max(60), password: z.string().min(1).max(256) }).parse(request.body), user = await auth.login(input.username, input.password), previous = await auth.sessionAccess(request.headers.cookie); if (previous) await auth.logout(previous); const token = await auth.createSession(user);
  return reply.header('Set-Cookie', sessionCookie(token, request.protocol === 'https')).send(await auth.profile({ user, actor: { id: user.id, name: user.name, role: 'editor' } }));
});
app.post('/api/auth/local-session', async (request, reply) => {
  const access = await auth.accessFromRequest(request.headers); if (!access.admin) throw new DocumentError(403, 'FORBIDDEN', '需要本机维护凭证');
  const previous = await auth.sessionAccess(request.headers.cookie); if (previous) await auth.logout(previous); const token = await auth.createSession(access.user); return reply.header('Set-Cookie', sessionCookie(token, request.protocol === 'https')).send(await auth.profile(access));
});
app.post('/api/auth/logout', async (request, reply) => { sameOrigin(request); const access = await auth.accessFromRequest(request.headers); await auth.logout(access); return reply.header('Set-Cookie', sessionCookie('', request.protocol === 'https', true)).send({ ok: true }); });
app.get('/api/workspaces', async request => auth.profile(accessOf(request)));
app.post('/api/workspaces', async request => auth.createWorkspace(accessOf(request), z.object({ name: z.string().trim().min(1).max(100) }).parse(request.body).name));
app.get('/api/workspaces/:workspaceId/members', async request => ({ members: await auth.workspaceMembers(params(request).workspaceId, accessOf(request)) }));
app.post('/api/workspaces/:workspaceId/members/:userId', async request => auth.setWorkspaceMember(params(request).workspaceId, params(request).userId, z.object({ role: auth.memberRoleSchema.nullable() }).parse(request.body).role, accessOf(request)));
app.get('/api/workspaces/:workspaceId/invites', async request => ({ invites: await auth.listInvites(params(request).workspaceId, accessOf(request)) }));
app.post('/api/workspaces/:workspaceId/invites', async request => auth.createInvite(params(request).workspaceId, z.object({ role: auth.memberRoleSchema }).parse(request.body).role, accessOf(request)));
app.post('/api/workspaces/:workspaceId/invites/:inviteId/revoke', async request => auth.revokeInvite(params(request).workspaceId, params(request).inviteId, accessOf(request)));
app.post('/api/invites/accept', async request => auth.acceptInvite(z.object({ token: z.string().min(30).max(100) }).parse(request.body).token, accessOf(request)));
app.get('/api/decks', async request => ({ decks: await store.listDecks(accessOf(request)) }));
app.post('/api/decks', async request => {
  const { title, workspaceId } = z.object({ title: z.string().min(1).max(150), workspaceId: idSchema.optional() }).parse(request.body);
  return store.createDeck(title, actorOf(request, 'editor'), accessOf(request), workspaceId);
});
app.addContentTypeParser(pptxMime, { parseAs: 'buffer', bodyLimit: maxPptxFileBytes }, (_request, body, done) => done(null, body));
app.post('/api/imports/pptx', { bodyLimit: 36 * 1024 * 1024 }, async (request, reply) => {
  const input = readImportRequest(request.body, request.headers);
  const controller = new AbortController();
  const disconnected = () => controller.abort(new DocumentError(409, 'IMPORT_CANCELLED', '导入连接已关闭，文稿未创建'));
  reply.raw.once('close', disconnected);
  try {
    if (request.raw.aborted || reply.raw.destroyed || reply.raw.socket?.destroyed) disconnected();
    return await importPresentation(input, accessOf(request), controller.signal);
  } finally { reply.raw.removeListener('close', disconnected); }
});
app.get('/api/decks/:id', documentJson, async request => store.getDeck(params(request).id));
app.get('/api/decks/:id/semantics', async request => semantics.getDeckSemanticsHttp(params(request).id, accessOf(request), request.query));
app.post('/api/decks/:id/semantics', async request => semantics.updateDeckSemanticsHttp(params(request).id, request.body, accessOf(request)));
app.post('/api/decks/:id/clipboard', async request => nativeClipboard(request.body, accessOf(request)));
app.get('/api/decks/:id/comments/summary', async request => comments.commentSummary(params(request).id,accessOf(request)));
app.get('/api/decks/:id/comments', async request => { const query=z.object({slideId:idSchema.optional(),before:z.string().regex(/^[0-9]{1,18}$/).optional(),limit:z.coerce.number().int().min(1).max(50).default(30)}).parse(request.query); return comments.listComments(params(request).id,accessOf(request),query); });
app.get('/api/decks/:id/comments/:threadId', async request => comments.getComment(params(request).id,params(request).threadId,accessOf(request)));
app.post('/api/decks/:id/comments', async request => comments.changeComment(params(request).id,request.body,accessOf(request)));
app.get('/api/agent-runner',async()=>tasks.taskRunnerInfo());
app.post('/api/decks/:id/quality/diagnose',async request=>{const v=z.object({profile:quality.qualityProfileSchema.default('general'),proposalId:idSchema.optional()}).parse(request.body);return quality.diagnosePresentation(params(request).id,accessOf(request),v.profile,v.proposalId)});
app.get('/api/decks/:id/quality/reports', async request => {
  const { view } = z.object({ view: z.enum(['full', 'summary']).default('full') }).parse(request.query);
  return quality.listQualityReports(params(request).id, accessOf(request), view);
});
app.get('/api/decks/:id/quality/:reportId',async request=>quality.readQualityReport(store.pool,params(request).id,params(request).reportId,accessOf(request)));
app.get('/api/decks/:id/quality/:reportId/preview/:slideId',async(request,reply)=>reply.type('image/png').header('Cache-Control','private, no-store').send(await quality.qualityPreview(params(request).id,params(request).reportId,params(request).slideId,accessOf(request))));
app.get('/api/decks/:id/quality/:reportId/compare',async request=>{const v=z.object({proposalId:idSchema.optional()}).parse(request.query);return quality.comparePresentation(params(request).id,params(request).reportId,accessOf(request),v.proposalId)});
app.post('/api/decks/:id/quality/repair',async request=>{
  const v=quality.qualitySelectionSchema.extend({idempotencyKey:idSchema,execution:z.enum(['internal','external']).optional(),threadId:idSchema.optional(),workerId:idSchema.nullable().optional()}).parse(request.body),deck=await store.getDeck(params(request).id,accessOf(request));
  const previous=(await store.pool.query('SELECT record FROM agent_tasks WHERE deck_id=$1 AND created_by=$2 AND idempotency_key=$3',[deck.id,accessOf(request).user.id,v.idempotencyKey])).rows[0]?.record;
  if(previous){if(previous.quality?.reportId!==v.reportId||JSON.stringify(previous.quality?.issueIds)!==JSON.stringify([...new Set(v.issueIds)]))throw new DocumentError(409,'IDEMPOTENCY_MISMATCH','修复编号已用于其他问题');return tasks.getTask(deck.id,previous.id,accessOf(request))}
  const planned=await quality.prepareQualityTask(store.pool,deck,v,accessOf(request));
  return tasks.createTask(deck.id,{...planned,idempotencyKey:v.idempotencyKey,...(v.execution?{execution:v.execution}:{}),...(v.threadId?{threadId:v.threadId}:{}),...(v.workerId!==undefined?{workerId:v.workerId}:{})},accessOf(request));
});
app.get('/api/decks/:id/learning', async request => {
  const { view } = z.object({ view: z.enum(['summary', 'full']).default('full') }).parse(request.query);
  const deckId = params(request).id, access = accessOf(request);
  return view === 'summary' ? learning.learningSummary(deckId, access) : learning.learningOverview(deckId, access);
});
app.post('/api/decks/:id/learning/preview', async request => {
  const value = z.object({ prompt: z.string().trim().min(1).max(4000), slideId: idSchema.optional() }).parse(request.body);
  return store.transaction(db => learning.createLearningContext(db, params(request).id, value.prompt, accessOf(request), value.slideId));
});
app.post('/api/decks/:id/learning/feedback', async request => learning.recordFeedback(params(request).id, request.body, accessOf(request)));
app.post('/api/learning/experiences/:id', async request => learning.changeExperience(params(request).id, request.body, accessOf(request)));
app.get('/api/learning/contexts/:id', async request => learning.getLearningContext(params(request).id, accessOf(request)));
app.post('/api/learning/public/:id', async request => learning.publicControl(params(request).id, request.body, accessOf(request)));
app.get('/api/decks/:id/tasks/:taskId/images/:position', async (request,reply) => {
  const { id,taskId,position }=params(request);
  const image=await readTurnImage(id,taskId,z.coerce.number().int().min(0).max(3).parse(position),accessOf(request));
  return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').type(image.mime).send(image.bytes);
});
app.get('/api/decks/:id/agent-hub', async request => agentHub.getAgentHub(params(request).id, accessOf(request)));
app.post('/api/decks/:id/threads', async request => agentHub.createThread(params(request).id, request.body, accessOf(request)));
app.patch('/api/decks/:id/threads/:threadId', async request => agentHub.updateThread(params(request).id, params(request).threadId, request.body, accessOf(request)));
app.delete('/api/decks/:id/threads/:threadId', async request => agentHub.deleteThread(params(request).id, params(request).threadId, accessOf(request)));
app.post('/api/agent-link', async request => agentHub.handleAgentLink(request.headers.authorization, request.body));
app.get('/api/decks/:id/tasks',async request=>tasks.listTasks(params(request).id,accessOf(request)));
app.post('/api/decks/:id/tasks',async request=>tasks.createTask(params(request).id,request.body,accessOf(request)));
app.get('/api/decks/:id/tasks/:taskId',async request=>tasks.getTask(params(request).id,params(request).taskId,accessOf(request)));
app.post('/api/decks/:id/tasks/:taskId/stop',async request=>tasks.cancelTask(params(request).id,params(request).taskId,accessOf(request)));
app.post('/api/decks/:id/tasks/:taskId/continue',async request=>tasks.continueTask(params(request).id,params(request).taskId,request.body,accessOf(request)));
app.post('/api/decks/:id/task-groups',async request=>tasks.createTaskGroup(params(request).id,request.body,accessOf(request)));
app.post('/api/decks/:id/task-groups/:groupId/review',async request=>tasks.reviewTaskGroup(params(request).id,params(request).groupId,request.body,accessOf(request)));
app.get('/api/decks/:id/visual-workflows', async request => visual.listVisualWorkflows(params(request).id, accessOf(request)));
app.get('/api/decks/:id/visual-workflows/:draftId', async request => visual.getVisualWorkflow(params(request).id, params(request).draftId, accessOf(request)));
app.post('/api/decks/:id/visual-reference', async request => {
  const { referenceDeckId } = z.object({ referenceDeckId: idSchema }).parse(request.body);
  return visual.analyzeReferenceLayout(params(request).id, referenceDeckId, accessOf(request));
});
app.post('/api/decks/:id/visual-workflows/:draftId/control', async request => {
  const deckId = params(request).id, access = accessOf(request);
  const res = await visual.controlVisualWorkflow(deckId, params(request).draftId, request.body, access);
  if (res.taskIdToStop) {
    await tasks.cancelTask(deckId, res.taskIdToStop, access).catch(() => {});
  }
  return { workflow: res.workflow, duplicate: res.duplicate };
});
app.post('/api/decks/:id/visual-workflows/:draftId/feedback', async request =>
  visual.submitVisualWorkflowFeedback(params(request).id, params(request).draftId, request.body, accessOf(request)));
app.post('/api/decks/:id/visual-workflows/:draftId/blocks', async request =>
  designBlocks.controlDesignBlocks(params(request).id, params(request).draftId, request.body, accessOf(request)));
app.post('/api/decks/:id/visual-workflows/:draftId/variants/select', async request => {
  const body = z.object({
    slideId: idSchema,
    variantId: idSchema,
    idempotencyKey: idSchema,
    expectedVersion: z.number().int().positive().optional(),
  }).parse(request.body);
  return visual.selectSlideVariant({ deckId: params(request).id, draftId: params(request).draftId, ...body }, accessOf(request));
});
app.get('/api/decks/:id/visual-workflows/:draftId/variants/:variantId/preview.png', async (request, reply) => {
  const { width } = z.object({
    width: z.coerce.number().finite().positive().transform(w => Math.min(1920, Math.max(240, Math.round(w)))).default(1280),
  }).parse(request.query);
  return reply.type('image/png').header('Cache-Control', 'private, no-store').send(
    await visual.renderVariantPreviewPng(params(request).id, params(request).draftId, params(request).variantId, accessOf(request), width),
  );
});
app.get('/api/decks/:id/visual-workflows/:draftId/slides/:slideId/variants-compare.png', async (request, reply) =>
  reply.type('image/png').header('Cache-Control', 'private, no-store').send(
    await visual.renderVariantsComparePngForWeb(params(request).id, params(request).draftId, params(request).slideId, accessOf(request)),
  ));
app.get('/api/decks/:id/visual-workflows/:draftId/contact-sheet.png', async (request, reply) =>
  reply.type('image/png').header('Cache-Control', 'private, no-store').send(
    await visual.renderWorkflowContactSheetPngForWeb(params(request).id, params(request).draftId, accessOf(request)),
  ));
app.get('/api/decks/:id/shares',async request=>sharing.listShares(params(request).id,accessOf(request)));
app.post('/api/decks/:id/shares',async request=>sharing.createShare(params(request).id,request.body,accessOf(request)));
app.post('/api/decks/:id/shares/:shareId/revoke',async request=>sharing.revokeShare(params(request).id,params(request).shareId,accessOf(request)));
app.get('/api/public/shares/:token',async request=>(await sharing.publicShare(params(request).token)).info);
app.get('/api/public/shares/:token/pages/:index.png',async(request,reply)=>{const share=await sharing.publicShare(params(request).token),index=z.coerce.number().int().min(0).max(99).parse(params(request).index),slide=share.pages[index];if(!slide)throw new DocumentError(404,'PAGE_NOT_FOUND','分享中没有这一页');return reply.type('image/png').send(await renderSlidePng(share.source,slide,1280,share.versionId))});
async function sendPdf(reply: FastifyReply, deck: RenderSource, versionId?: string, allowMissingPreviews = false) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  reply.raw.once('close', cancel);
  try {
    if (reply.raw.destroyed || reply.raw.socket?.destroyed) cancel();
    const bytes = await exportPdf(deck, versionId, controller.signal, allowMissingPreviews);
    return reply.type('application/pdf').header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(deck.title)}.pdf`)
      .header('X-Mappt-Revision', String(deck.revision)).send(bytes);
  } catch (error) {
    if (controller.signal.aborted) return reply.hijack();
    throw error;
  } finally { reply.raw.removeListener('close', cancel); }
}
app.get('/api/public/shares/:token/export.pdf',async(request,reply)=>{const {confirmMissingPreview}=z.object({confirmMissingPreview:confirmMissingPreviewSchema}).parse(request.query),share=await sharing.publicShare(params(request).token);if(!share.allowDownload)throw new DocumentError(403,'DOWNLOAD_DISABLED','此分享未开放下载');return sendPdf(reply,share.source,share.versionId,confirmMissingPreview)});
app.get('/api/decks/:id/access', async request => { if (accessOf(request).user.id === 'local-editor') prepareNativeClipboard(); return auth.deckAccess(store.pool, params(request).id, accessOf(request)); });
app.get('/api/decks/:id/members', async request => auth.deckMembers(params(request).id, accessOf(request)));
app.post('/api/decks/:id/members/:userId', async request => auth.setDeckMember(params(request).id, params(request).userId, z.object({ role: auth.memberRoleSchema.nullable() }).parse(request.body).role, accessOf(request)));
app.get('/api/decks/:id/agents', async request => ({ agents: await auth.listAgents(params(request).id, accessOf(request)) }));
app.post('/api/decks/:id/agents', async request => { const input = z.object({ name: z.string().trim().min(1).max(80), slideIds: z.array(idSchema).min(1).max(100).nullable().default(null) }).parse(request.body); return auth.createAgent(params(request).id, input.name, input.slideIds, accessOf(request)); });
app.patch('/api/decks/:id/agents/:agentId', async request => {
  const input = z.object({ name: z.string().trim().min(1).max(80) }).parse(request.body);
  return auth.renameAgent(params(request).id, params(request).agentId, input.name, accessOf(request));
});
app.post('/api/decks/:id/agents/:agentId/revoke', async request => auth.revokeAgent(params(request).id, params(request).agentId, accessOf(request)));

// Agent Connect protocol endpoints
app.post('/api/decks/:id/connect/tickets', async request => {
  sameOrigin(request);
  z.record(z.string(), z.unknown()).optional().parse(request.body ?? {});
  return auth.createConnectTicket(params(request).id, accessOf(request));
});
app.get('/api/decks/:id/connect/tickets/:ticketId', async (request, reply) => {
  reply.header('Cache-Control', 'private, no-store');
  return auth.getConnectTicket(params(request).id, params(request).ticketId, accessOf(request));
});
app.delete('/api/decks/:id/connect/tickets/:ticketId', async request =>
  auth.cancelConnectTicket(params(request).id, params(request).ticketId, accessOf(request)),
);
app.post('/api/decks/:id/connect/sessions', async request => {
  const input = z.object({
    agentName: z.string().trim().min(1).max(80).default('我的 Agent'),
    deviceSecret: z.string().min(16).max(128),
    slideIds: z.array(idSchema).min(1).max(100).nullable().default(null),
    purpose: z.enum(['mcp', 'worker']).optional(),
    cli: z.enum(['codex', 'opencode', 'agy']).optional(),
    ticket: z.string().trim().min(16).max(128).optional(),
  }).parse(request.body);
  const access = await auth.accessFromRequest(request.headers).catch(() => undefined);
  return auth.initConnectSession(params(request).id, input.agentName, input.deviceSecret, input.slideIds, access, {
    purpose: input.purpose,
    cli: input.cli,
    ticket: input.ticket,
  });
});
app.get('/api/connect/inspect/:code', async request => {
  const access = await auth.accessFromRequest(request.headers);
  return auth.inspectConnectSession(params(request).code, access);
});
app.post('/api/connect/approve', async request => {
  const access = await auth.accessFromRequest(request.headers);
  if (access.sessionHash) sameOrigin(request);
  const input = z.object({
    bindingCode: z.string().trim().min(4).max(16),
    slideIds: z.array(idSchema).min(1).max(100).nullable().optional()
  }).parse(request.body);
  return auth.approveConnectSession(input.bindingCode, input.slideIds, access);
});
app.post('/api/connect/sessions/:sessionId/claim', async request => {
  const input = z.object({ deviceSecret: z.string().min(16).max(128) }).parse(request.body);
  return auth.claimConnectSession(params(request).sessionId, input.deviceSecret);
});
function operationResponse(request: FastifyRequest, result: Awaited<ReturnType<typeof store.commit>>) {
  return request.headers['x-mappt-response'] === 'summary'
    ? { deck: result.deck, operation: { id: result.operation.id, revision: result.operation.revision }, duplicate: result.duplicate }
    : result;
}
app.post('/api/decks/:id/operations', documentJson, async request => {
  const result = await store.commit(params(request).id, batchSchema.parse(request.body), actorOf(request, 'editor'), accessOf(request));
  return operationResponse(request, result);
});
app.post('/api/decks/:id/undo/:operationId', documentJson, async request => {
  const { idempotencyKey } = z.object({ idempotencyKey: idSchema }).parse(request.body);
  const result = await store.undo(params(request).id, params(request).operationId, idempotencyKey, actorOf(request, 'editor'), accessOf(request));
  return operationResponse(request, result);
});
app.get('/api/decks/:id/history', async request => {
  const { rows } = await store.pool.query('SELECT record FROM operations WHERE deck_id=$1 ORDER BY created_at DESC LIMIT 60', [params(request).id]);
  return { operations: rows.map(({ record }) => ({ id: record.id, actor: record.actor, revision: record.revision, details: record.details, createdAt: record.createdAt })) };
});
app.get('/api/decks/:id/versions', async request => {
  const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), beforeRevision: z.coerce.number().int().positive().optional() }).parse(request.query);
  return store.listVersions(params(request).id, query.limit, query.beforeRevision);
});
app.get('/api/decks/:id/versions/:versionId', documentJson, async request => store.getVersion(params(request).id, params(request).versionId));
app.get('/api/decks/:id/versions/:versionId/compare', async request => {
  const { id, versionId } = params(request), query = z.object({ againstVersionId: idSchema.optional() }).parse(request.query);
  const [version, other] = await Promise.all([store.getVersion(id, versionId), query.againstVersionId ? store.getVersion(id, query.againstVersionId).then(v => v.deck) : store.getDeck(id)]);
  return { fromVersionId: version.id, fromRevision: version.revision, toVersionId: query.againstVersionId ?? null, toRevision: other.revision, comparison: compareDecks(version.deck, other) };
});
app.post('/api/decks/:id/versions/:versionId/fork', documentJson, async request => {
  const body = z.object({ title: z.string().trim().min(1).max(150), idempotencyKey: idSchema }).parse(request.body);
  return store.restoreVersionCopy(params(request).id, params(request).versionId, body.title, body.idempotencyKey, actorOf(request, 'editor'), accessOf(request));
});
app.get('/api/decks/:id/proposals', async request => {
  const { view } = z.object({ view: z.enum(['full', 'summary']).default('full') }).parse(request.query);
  return { proposals: await store.listProposals(params(request).id, view) };
});
app.get('/api/decks/:id/proposals/feed', async request => {
  const query = z.object({
    view: z.enum(['full', 'summary']).default('summary'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(400).optional(),
    includeActive: z.enum(['true', 'false']).default('true'),
  }).parse(request.query);
  return store.listProposalFeed(params(request).id, {
    view: query.view,
    limit: query.limit,
    cursor: query.cursor,
    includeActive: query.includeActive === 'true',
  });
});
app.get('/api/decks/:id/auto-approve', async request => store.getAutoApprove(params(request).id, accessOf(request)));
app.post('/api/decks/:id/auto-approve', async request => {
  const body = z.object({
    enabled: z.boolean(),
    expectedVersion: z.number().int().nonnegative().optional(),
    onlyIfUnconfigured: z.boolean().optional(),
  }).parse(request.body);
  const deckId = params(request).id, access = accessOf(request);
  const state = await store.setAutoApprove(deckId, body, access);
  for (const [socket, value] of sockets) {
    if (socket.readyState === 1 && value.access.user.id === access.user.id && (!value.activeDeckOnly || value.deckId === deckId)) {
      socket.send(JSON.stringify({ kind: 'auto_approve.changed', deckId, data: { state } }));
    }
  }
  return state;
});
app.get('/api/decks/:id/events', async request => {
  const { view } = z.object({ view: z.enum(['full', 'activity']).optional() }).parse(request.query);
  return { events: await store.listEvents(params(request).id, view) };
});
app.get('/api/proposals/:id',async request=>store.getProposal(params(request).id,accessOf(request)));
app.post('/api/proposals/:id/:action', async (request, reply) => {
  const action = z.enum(['apply', 'reject', 'stop']).parse(params(request).action);
  if (action === 'stop') {
    const p = await store.getProposal(params(request).id, accessOf(request));
    const stopped = await drafts.stopDraft(p.deckId, p.id, accessOf(request));
    if (stopped.stream?.taskId) await tasks.cancelTask(p.deckId, stopped.stream.taskId, accessOf(request));
    return { proposal: stopped };
  }
  const { idempotencyKey, expectedVersion, reviewedRevision, autoApproved } = z.object({
    idempotencyKey: idSchema,
    expectedVersion: z.number().int().positive().optional(),
    reviewedRevision: z.number().int().positive().optional(),
    autoApproved: z.boolean().optional(),
  }).parse(request.body);
  const { operation, reviewRequired, message, ...result } = await store.decideProposal(
    params(request).id,
    action,
    idempotencyKey,
    actorOf(request, 'editor'),
    accessOf(request),
    expectedVersion,
    { expectedVersion, reviewedRevision, autoApproved },
  );
  if (reviewRequired) {
    return reply.code(409).send({ code: 'REVIEW_REQUIRED', message: message ?? '正式文稿已更新，请查看最新合并预览后再确认应用', ...result });
  }
  if (result.proposal.status === 'conflict') return reply.code(409).send({ code: 'VERSION_CONFLICT', message: result.proposal.error, ...result });
  return request.headers['x-mappt-response'] === 'summary'
    ? { deck: result.deck, proposal: proposalSummary(result.proposal), operation }
    : result;
});
app.post('/api/assets', async request => { const scope = z.object({ deckId: idSchema.optional(), workspaceId: idSchema.optional() }).parse(request.body); return uploadImageAsset(request.body, accessOf(request), scope.deckId, scope.workspaceId); });
app.get('/api/decks/:id/assets', async request => assetLibrary.listDeckAssetLibrary(params(request).id, accessOf(request)));
app.post('/api/decks/:id/assets/provenance', async request => assetLibrary.recordDeckAssetProvenance(params(request).id, request.body, accessOf(request)));
app.post('/api/decks/:id/assets/ai-generate', async request => assetLibrary.generateAiIllustrationForDeck(params(request).id, request.body, accessOf(request)));
app.route({ method: ['GET', 'HEAD'], url: '/api/assets/:id', exposeHeadRoute: false, handler: async (request, reply) => {
  const asset = await httpImage(params(request).id, accessOf(request), request.headers['if-none-match'], request.method === 'HEAD');
  const vary = [reply.getHeader('Vary'), 'Cookie', 'Authorization'].filter(Boolean).join(', ');
  reply.header('Cache-Control', 'private, no-cache').header('ETag', asset.etag)
    .header('Vary', vary).header('X-Content-Type-Options', 'nosniff').type(asset.mime);
  if (asset.unchanged) return reply.code(304).send();
  return reply.header('Content-Length', asset.bytes).send(asset.data);
} });
app.get('/api/decks/:id/export.pptx', async (request, reply) => {
  const query = z.object({ versionId: idSchema.optional(), revision: z.coerce.number().int().positive().optional(),mode:z.enum(['preserve','standard']).default('preserve'),confirmMissingPreview:confirmMissingPreviewSchema }).parse(request.query);
  const id = params(request).id;
  const snapshot = query.versionId ? await store.versionRenderSource(id, query.versionId) : await store.getDeck(id);
  if (query.revision && query.revision !== snapshot.revision) throw new DocumentError(409, 'VERSION_CONFLICT', '文稿已更新，请确认新版本后导出');
  const render = async () => {
    const deck = await resolveRenderSource(snapshot);
    const exportComments = query.versionId ? [] : await comments.commentsForExport(deck, accessOf(request));
    if (deck.pptxSource && query.mode === 'preserve') {
      if (exportComments.length) throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','新增的 SuSlide 评论需要使用标准导出；保真导出保留源文件中的原始评论',[{message:'新增评论尚未支持合并回源文件'}]);
      const [source, data] = await Promise.all([store.getPptxSourceRecord(deck.pptxSource.id), store.getPptxSourceBytes(deck.pptxSource.id)]);
      return exportPreservedPptx(deck, store.loadPptxAssets, data, source);
    }
    await checkExportPreflight(deck, 'pptx', query.confirmMissingPreview);
    return exportPptx(deck, store.loadPptxAssets, exportComments);
  };
  const bytes = query.versionId
    ? await fixedPptxOutput([id, query.versionId, 'pptx', query.mode, ...(query.confirmMissingPreview ? ['confirmed'] : [])].join(':'), render)
    : await render();
  return reply.type('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(snapshot.title)}.pptx`)
    .header('X-Mappt-Revision', String(snapshot.revision)).header('X-Mappt-Version', query.versionId ?? 'current').send(bytes);
});
app.get('/api/decks/:id/export-check',async request=>{
  const {versionId}=z.object({versionId:idSchema.optional()}).parse(request.query);
  const deck=versionId?(await store.getVersion(params(request).id,versionId)).deck:await store.getDeck(params(request).id);
  let original = deck.pptxSource && await store.getPptxSourceRecord(deck.pptxSource.id);
  if (original && deck.pptxSource && original.timingVersion !== 2 && (original.slides.some(s => s.hasTiming) || deck.theme || deck.footer || deck.logo)) {
    original = await refreshSourceTiming(original, await store.getPptxSourceBytes(deck.pptxSource.id));
  }
  const issues = original ? preservationIssues(deck, original) : [];
  if (original && !versionId && (await comments.commentsForExport(deck, accessOf(request))).length) {
    issues.push({ message: '新增评论尚未支持合并回源文件，请使用标准导出以保留新增评论。' });
  }
  return {
    revision: deck.revision, preserving: Boolean(original), issues,
    missingPreviews: await deckMissingPreviews(deck, true, original ? async () => original! : undefined),
    importWarnings: original?.warnings ?? [],
  };
});
app.get('/api/decks/:id/export.pdf', async (request, reply) => {
  const { versionId, revision, confirmMissingPreview } = z.object({versionId:idSchema.optional(),revision:z.coerce.number().int().positive().optional(),confirmMissingPreview:confirmMissingPreviewSchema}).parse(request.query);
  const deckId = params(request).id;
  const source = versionId ? await store.versionRenderSource(deckId, versionId) : await store.getDeck(deckId);
  if (revision && revision !== source.revision) throw new DocumentError(409, 'VERSION_CONFLICT', '文稿已更新，请确认新版本后导出');
  reply.header('Cache-Control', 'no-store').header('X-Mappt-Version', versionId ?? 'current');
  return sendPdf(reply, source, versionId, confirmMissingPreview);
});
app.get('/api/decks/:id/slides/:slideId/preview', async (request, reply) => {
  const query = z.object({
    proposalId: idSchema.optional(),
    versionId: idSchema.optional(),
    width: z.coerce.number().finite().positive().transform(w => Math.min(1920, Math.max(240, Math.round(w)))).default(960),
  }).refine(q => !q.proposalId || !q.versionId, '请指定草稿或历史版本之一').parse(request.query);
  const { id, slideId } = params(request);
  if (query.versionId) {
    const source = await store.versionRenderSource(id, query.versionId);
    return reply.type('image/png').send(await renderSlidePng(source, { id: slideId }, query.width, query.versionId));
  }
  const proposal = query.proposalId ? await store.getProposal(query.proposalId) : null;
  if (proposal && proposal.deckId !== id) throw new DocumentError(403, 'WRONG_DECK', '提案不属于此文稿');
  const deck = proposal?.draft ?? await store.getDeck(id);
  const slide = deck.slides.find(s => s.id === slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '页面不存在');
  return reply.type('image/png').send(await renderSlidePng(deck, slide, query.width));
});
app.get('/api/decks/:id/check', async request => ({ warnings: layoutWarnings(await store.getDeck(params(request).id),measurePreviewText) }));

const sockets = new Map<WebSocket, { access: auth.Access; knownDecks: Set<string>; activeDeckOnly: boolean; summaryProposals: boolean; deckId?: string }>();
async function onlineMembers(deckId: string) {
  const members = new Map<string, { id: string; name: string; role: auth.MemberRole }>();
  for (const [socket, value] of sockets) if (value.deckId === deckId && socket.readyState === 1 && await auth.accessActive(value.access)) { try { const p = await auth.assertDeck(store.pool, deckId, value.access, 'read'); members.set(value.access.user.id, { id: value.access.user.id, name: value.access.user.name, role: p.role }); } catch (e) { if (!(e instanceof DocumentError)) throw e; } }
  return [...members.values()];
}
async function broadcastPresence(deckId: string) {
  const members = await onlineMembers(deckId);
  for (const [socket, value] of sockets) if (value.deckId === deckId && socket.readyState === 1 && members.some(m => m.id === value.access.user.id)) { if (await auth.accessActive(value.access)) socket.send(JSON.stringify({ kind: 'presence.changed', deckId, data: { members } })); else socket.close(1008, 'Session expired'); }
}
app.get('/api/decks/:id/presence', async request => ({ members: await onlineMembers(params(request).id) }));
app.get('/api/events/ws', { websocket: true }, (socket, request) => {
  let authenticated = false;
  const authTimeout = setTimeout(() => socket.close(1008, 'Authentication required'), 5000);
  async function receive(text: string) {
      const message = JSON.parse(text);
      const current = sockets.get(socket);
      if (current) {
        if (!await auth.accessActive(current.access)) throw new Error('Session expired');
        if (message.kind !== 'presence') return;
        const { deckId, revision } = z.object({ deckId: idSchema.nullable(), revision: z.number().int().positive().optional() }).parse(message);
        const old = current.deckId;
        let permissions: auth.DeckAccess | undefined;
        if (deckId) {
          try { permissions = await auth.assertDeck(store.pool, deckId, current.access, 'read'); }
          catch (error) {
            if (!current.activeDeckOnly || !(error instanceof DocumentError) || ![403,404].includes(error.status)) throw error;
            current.deckId = undefined;
            current.knownDecks.delete(deckId);
            socket.send(JSON.stringify({ kind:'access.revoked', deckId, data:{} }));
            if (old) await broadcastPresence(old);
            return;
          }
        }
        current.deckId = deckId ?? undefined;
        if (deckId) current.knownDecks.add(deckId);
        if (current.activeDeckOnly && deckId) {
          // Subscribe before reading the revision. A commit is either included here
          // or delivered live; the client accepts only nondecreasing revisions.
          const { rows } = await store.pool.query("SELECT CASE WHEN state->>'revision'=$2 THEN NULL ELSE state END AS deck FROM decks WHERE id=$1", [deckId, String(revision ?? '')]);
          if (rows.length && current.deckId === deckId && socket.readyState === 1) {
            socket.send(JSON.stringify({ kind:'subscription.ready', deckId, data:{ deck:rows[0].deck ?? undefined, access:permissions } }));
          }
        }
        if (old && old !== deckId) await broadcastPresence(old); if (deckId) await broadcastPresence(deckId); return;
      }
      if (request.headers.origin && !origins.includes(request.headers.origin)) throw new Error('Origin denied');
      const access = typeof message.token === 'string' ? await auth.tokenAccess(message.token) : await auth.accessFromRequest(request.headers);
      if (access.actor.role !== 'editor') throw new Error('User required');
      const decks = await store.listDecks(access); if (socket.readyState !== 1) return;
      authenticated = true;
      clearTimeout(authTimeout);
      const activeDeckOnly = message.eventScope === 'active-deck';
      const summaryProposals = message.proposalView === 'summary';
      sockets.set(socket, { access, knownDecks: new Set(decks.map(d => d.id)), activeDeckOnly, summaryProposals });
      socket.send(JSON.stringify({ kind: 'connected', actor: access.actor, ...(activeDeckOnly ? { eventScope:'active-deck' } : {}), ...(summaryProposals ? { proposalView:'summary' } : {}) }));
  }
  // A slow permission check for a previous selection must finish before the next selection.
  let pending = Promise.resolve();
  socket.on('message', data => {
    pending = pending.then(() => socket.readyState === 1 ? receive(data.toString()) : undefined)
      .catch(() => { socket.close(1008, 'Invalid authentication'); });
  });
  socket.on('close', () => { clearTimeout(authTimeout); const old = sockets.get(socket)?.deckId; if (authenticated) sockets.delete(socket); if (old) void broadcastPresence(old).catch(() => {}); });
});
await store.initializeStore(auth.initializeAuth, learning.initializeLearning, quality.initializeQuality,
  comments.initializeComments, sharing.initializeSharing, tasks.initializeTasks, agentHub.initializeAgentHub, visual.initializeVisualWorkflows, assetLibrary.initializeAssetLibrary, semantics.initializeSemantics);
const stopEvents = store.startEventDelivery(async event => {
  let fullPayload: string | undefined;
  let summaryPayload: string | undefined;
  let hydratedProposal: store.Proposal | null | undefined;
  const isProposalEvent = event.kind.startsWith('proposal.');
  async function payloadFor(summaryProposals: boolean): Promise<string> {
    if (!isProposalEvent) return fullPayload ??= JSON.stringify(event);
    const rawProposal = event.data.proposal as (store.Proposal | store.ProposalSummary | undefined);
    if (summaryProposals) {
      if (!summaryPayload) {
        const summary = rawProposal && ('draft' in rawProposal ? store.summarizeProposal(rawProposal) : rawProposal);
        summaryPayload = JSON.stringify({
          ...event,
          data: { ...event.data, ...(summary ? { proposal: summary } : {}) },
        });
      }
      return summaryPayload;
    }
    if (!fullPayload) {
      let full: store.Proposal | store.ProposalSummary | undefined = rawProposal;
      if (rawProposal && !('draft' in rawProposal)) {
        if (hydratedProposal === undefined) {
          hydratedProposal = await store.getProposal(rawProposal.id).catch(() => null);
        }
        if (hydratedProposal) full = hydratedProposal;
      }
      const { rebase: _rebase, ...legacyData } = event.data;
      fullPayload = JSON.stringify({
        ...event,
        data: { ...legacyData, ...(full ? { proposal: full } : {}) },
      });
    }
    return fullPayload;
  }
  const global = event.kind === 'deck.created' || event.kind === 'access.changed';
  for (const [socket, value] of sockets) {
    const selected = () => global || !value.activeDeckOnly || value.deckId === event.deckId;
    if (socket.readyState === 1 && selected()) {
      if (!await auth.accessActive(value.access)) { socket.close(1008, 'Session expired'); continue; }
      try { await auth.assertDeck(store.pool, event.deckId, value.access, 'read'); value.knownDecks.add(event.deckId); }
      catch (e) {
        if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e;
        if (event.kind === 'access.changed' && value.knownDecks.delete(event.deckId)) { socket.send(JSON.stringify({ kind: 'access.revoked', deckId: event.deckId, data: {} })); if (value.deckId === event.deckId) value.deckId = undefined; }
        continue;
      }
      const message = await payloadFor(value.summaryProposals);
      if (!selected() || socket.readyState !== 1) continue;
      if (socket.bufferedAmount > 5 * 1024 * 1024) socket.close(1013, 'Reconnect to synchronize');
      else socket.send(message);
    }
  }
  if (event.kind === 'access.changed') await broadcastPresence(event.deckId);
}, () => sockets.size > 0);
app.post('/mcp', async (request, reply) => {
  const access = await auth.accessFromRequest(request.headers); if (access.actor.role !== 'agent') throw new DocumentError(403, 'FORBIDDEN', '需要 Agent 凭证');
  if (access.agent?.deckId) await auth.assertDeck(store.pool, access.agent.deckId, access, 'read');
  const server = createMcpServer(access);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  reply.hijack();
  reply.raw.on('close', () => { void transport.close(); void server.close(); });
  try { await transport.handleRequest(request.raw, reply.raw, request.body); }
  catch {
    if (!reply.raw.headersSent) reply.raw.writeHead(500, { 'Content-Type': 'application/json' });
    if (!reply.raw.writableEnded) reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'MCP request failed' }, id: null }));
  }
});
app.route({ method: ['GET', 'DELETE'], url: '/mcp', handler: async (_request, reply) => reply.code(405).header('Allow', 'POST').send({ message: 'Use Streamable HTTP POST' }) });
await app.listen({ port: Number(process.env.API_PORT ?? 3001), host: '127.0.0.1' });
tasks.startTasks();
agentHub.startAgentHub();
let shutdownPromise:Promise<void>|undefined;
const shutdown = () => shutdownPromise??= (async () => { await stopEvents(); for (const socket of sockets.keys()) socket.close();try{await agentHub.stopAgentHub();await tasks.stopTasks()}finally{await app.close();stopNativeClipboard();await store.pool.end()} })();
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
