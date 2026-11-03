import { measurePreviewText } from './fonts.ts';
import Fastify, { type FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { uploadImageAsset } from './assets.ts';
import { nativeClipboard, prepareNativeClipboard, stopNativeClipboard } from './clipboard.ts';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { batchSchema, compareDecks, DocumentError, idSchema, layoutWarnings } from '@mappt/document';
import { exportPptx } from '@mappt/pptx';
import { importPptx } from '../../../packages/pptx/src/import.ts';
import { exportPreservedPptx, preservationIssues } from '../../../packages/pptx/src/roundtrip.ts';
import { pptxPreview } from './pptx-preview.ts';
import * as store from './store.ts';
import { createMcpServer } from './mcp.ts';
import { renderSlidePng } from './preview.ts';
import * as auth from './auth.ts';
import * as comments from './comments.ts';
import * as sharing from './sharing.ts';
import { exportPdf } from './pdf.ts';
import * as tasks from './tasks.ts';

const app = Fastify({ bodyLimit: 8 * 1024 * 1024, logger: { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie'], serializers:{req:(r:any)=>({method:r.method,url:String(r.url??'').replace(/\/api\/public\/shares\/[^/?]+/,'/api/public/shares/[link]')})} } });
const editorToken = process.env.MAPPT_EDITOR_TOKEN;
const agentToken = process.env.MAPPT_AGENT_TOKEN;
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
await app.register(cors, { origin: origins, credentials: true, methods: ['GET', 'POST', 'DELETE'] });
await app.register(websocket, { options: { maxPayload: 8192 } });
app.addHook('onRequest',async(request,reply)=>{if(request.url.startsWith('/api/public/shares/'))reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff')});
app.addHook('preHandler', async request => {
  if (!request.url.startsWith('/api/') || request.url.startsWith('/api/auth/') || request.url.startsWith('/api/events/ws') || request.routeOptions.url?.startsWith('/api/public/shares/') || request.routeOptions.url?.startsWith('/api/connect/')) return;
  if (request.routeOptions.url === '/api/decks/:id/connect/sessions') return;
  const access = await auth.accessFromRequest(request.headers); contexts.set(request, access); actorOf(request, 'editor');
  if (request.headers['x-mappt-user'] && request.headers['x-mappt-user'] !== access.user.id) throw new DocumentError(401, 'SESSION_CHANGED', '登录账号已变化，请重新打开文稿');
  if (access.sessionHash && !['GET','HEAD'].includes(request.method)) sameOrigin(request);
  const route = request.routeOptions.url ?? '';
  if (route.startsWith('/api/decks/:id')) {
    const capability = request.method === 'GET' ? 'read' : route.includes('/comments') ? 'comment' : route.includes('/members') ? 'manage' : 'edit';
    await auth.assertDeck(store.pool, params(request).id, access, capability);
  }
  if (route.startsWith('/api/proposals/')) { const p = await store.getProposal(params(request).id); await auth.assertDeck(store.pool, p.deckId, access, request.method === 'GET' ? 'read' : 'edit'); }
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
app.get('/health', async () => { await store.pool.query('SELECT 1'); return { ok: true, service: 'mappt', version: '0.1.0' }; });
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
app.post('/api/imports/pptx', {bodyLimit:36*1024*1024}, async(request,reply)=>{
  const input=z.object({name:z.string().min(1).max(200).regex(/\.pptx$/i),data:z.string().max(35_000_000).regex(/^[A-Za-z0-9+/]*={0,2}$/),workspaceId:idSchema,idempotencyKey:idSchema}).parse(request.body);
  const access=accessOf(request);await auth.assertWorkspace(store.pool,input.workspaceId,access,'edit');
  const data=Buffer.from(input.data,'base64'),hash=createHash('sha256').update(data).update(JSON.stringify([input.name,input.workspaceId])).digest('hex');
  const previous=await store.findPptxImport(access,input.idempotencyKey,hash);
  if(previous){const original=await store.getPptxSource(previous);return {deck:previous,warnings:original?.source.warnings??[],duplicate:true}}
  const preview=pptxPreview(data,access.user.id==='local-editor');
  const cancelled=()=>request.raw.aborted||reply.raw.destroyed;
  const disconnected=()=>{if(cancelled())void preview.close()};reply.raw.once('close',disconnected);
  try{
    const id=(prefix:string)=>prefix+'_'+randomUUID().replaceAll('-','').slice(0,20);
    const imported=await importPptx(data,{deckId:id('deck'),sourceId:id('source'),title:input.name.replace(/\.pptx$/i,'').slice(0,150)||'导入的演示',name:input.name,render:preview.render,cancelled});
    if(request.raw.aborted||reply.raw.destroyed)throw new DocumentError(409,'IMPORT_CANCELLED','导入连接已关闭，文稿未创建');
    if(preview.placeholders.length)imported.source.warnings.push(...preview.placeholders.map(name=>name+'的预览暂不可用，已显示占位符；原生内容保留'));
    const deck=await store.savePptxImport(imported.deck,imported.assets,data,imported.source,input.workspaceId,input.idempotencyKey,hash,access);
    return {deck,warnings:imported.source.warnings,previewObjects:imported.source.slides.flatMap(s=>s.objects).filter(o=>o.fallback).length,placeholderObjects:preview.placeholders.length};
  }finally{reply.raw.removeListener('close',disconnected);await preview.close()}
});
app.get('/api/decks/:id', async request => store.getDeck(params(request).id));
app.post('/api/decks/:id/clipboard', async request => nativeClipboard(request.body, accessOf(request)));
app.get('/api/decks/:id/comments/summary', async request => comments.commentSummary(params(request).id,accessOf(request)));
app.get('/api/decks/:id/comments', async request => { const query=z.object({slideId:idSchema.optional(),before:z.string().regex(/^[0-9]{1,18}$/).optional(),limit:z.coerce.number().int().min(1).max(50).default(30)}).parse(request.query); return comments.listComments(params(request).id,accessOf(request),query); });
app.get('/api/decks/:id/comments/:threadId', async request => comments.getComment(params(request).id,params(request).threadId,accessOf(request)));
app.post('/api/decks/:id/comments', async request => comments.changeComment(params(request).id,request.body,accessOf(request)));
app.get('/api/agent-runner',async()=>tasks.taskRunnerInfo());
app.get('/api/decks/:id/tasks',async request=>tasks.listTasks(params(request).id,accessOf(request)));
app.post('/api/decks/:id/tasks',async request=>tasks.createTask(params(request).id,request.body,accessOf(request)));
app.get('/api/decks/:id/tasks/:taskId',async request=>tasks.getTask(params(request).id,params(request).taskId,accessOf(request)));
app.post('/api/decks/:id/tasks/:taskId/stop',async request=>tasks.cancelTask(params(request).id,params(request).taskId,accessOf(request)));
app.get('/api/decks/:id/shares',async request=>sharing.listShares(params(request).id,accessOf(request)));
app.post('/api/decks/:id/shares',async request=>sharing.createShare(params(request).id,request.body,accessOf(request)));
app.post('/api/decks/:id/shares/:shareId/revoke',async request=>sharing.revokeShare(params(request).id,params(request).shareId,accessOf(request)));
app.get('/api/public/shares/:token',async request=>(await sharing.publicShare(params(request).token)).info);
app.get('/api/public/shares/:token/pages/:index.png',async(request,reply)=>{const share=await sharing.publicShare(params(request).token),index=z.coerce.number().int().min(0).max(99).parse(params(request).index),slide=share.deck.slides[index];if(!slide)throw new DocumentError(404,'PAGE_NOT_FOUND','分享中没有这一页');return reply.type('image/png').send(await renderSlidePng(share.deck,slide,1280))});
app.get('/api/public/shares/:token/export.pdf',async(request,reply)=>{const share=await sharing.publicShare(params(request).token);if(!share.allowDownload)throw new DocumentError(403,'DOWNLOAD_DISABLED','此分享未开放下载');return reply.type('application/pdf').header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(share.deck.title)}.pdf`).header('X-Mappt-Revision',String(share.deck.revision)).send(await exportPdf(share.deck))});
app.get('/api/decks/:id/access', async request => { if (accessOf(request).user.id === 'local-editor') prepareNativeClipboard(); return auth.deckAccess(store.pool, params(request).id, accessOf(request)); });
app.get('/api/decks/:id/members', async request => auth.deckMembers(params(request).id, accessOf(request)));
app.post('/api/decks/:id/members/:userId', async request => auth.setDeckMember(params(request).id, params(request).userId, z.object({ role: auth.memberRoleSchema.nullable() }).parse(request.body).role, accessOf(request)));
app.get('/api/decks/:id/agents', async request => ({ agents: await auth.listAgents(params(request).id, accessOf(request)) }));
app.post('/api/decks/:id/agents', async request => { const input = z.object({ name: z.string().trim().min(1).max(80), slideIds: z.array(idSchema).min(1).max(100).nullable().default(null) }).parse(request.body); return auth.createAgent(params(request).id, input.name, input.slideIds, accessOf(request)); });
app.post('/api/decks/:id/agents/:agentId/revoke', async request => auth.revokeAgent(params(request).id, params(request).agentId, accessOf(request)));

// Agent Connect protocol endpoints
app.post('/api/decks/:id/connect/sessions', async request => {
  const input = z.object({
    agentName: z.string().trim().min(1).max(80).default('我的 Agent'),
    deviceSecret: z.string().min(16).max(128),
    slideIds: z.array(idSchema).min(1).max(100).nullable().default(null)
  }).parse(request.body);
  const access = await auth.accessFromRequest(request.headers).catch(() => undefined);
  return auth.initConnectSession(params(request).id, input.agentName, input.deviceSecret, input.slideIds, access);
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
app.post('/api/decks/:id/operations', async request => store.commit(params(request).id, batchSchema.parse(request.body), actorOf(request, 'editor'), accessOf(request)));
app.post('/api/decks/:id/undo/:operationId', async request => {
  const { idempotencyKey } = z.object({ idempotencyKey: idSchema }).parse(request.body);
  return store.undo(params(request).id, params(request).operationId, idempotencyKey, actorOf(request, 'editor'), accessOf(request));
});
app.get('/api/decks/:id/history', async request => {
  const { rows } = await store.pool.query('SELECT record FROM operations WHERE deck_id=$1 ORDER BY created_at DESC LIMIT 60', [params(request).id]);
  return { operations: rows.map(({ record }) => ({ id: record.id, actor: record.actor, revision: record.revision, details: record.details, createdAt: record.createdAt })) };
});
app.get('/api/decks/:id/versions', async request => {
  const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), beforeRevision: z.coerce.number().int().positive().optional() }).parse(request.query);
  return store.listVersions(params(request).id, query.limit, query.beforeRevision);
});
app.get('/api/decks/:id/versions/:versionId', async request => store.getVersion(params(request).id, params(request).versionId));
app.get('/api/decks/:id/versions/:versionId/compare', async request => {
  const { id, versionId } = params(request), query = z.object({ againstVersionId: idSchema.optional() }).parse(request.query);
  const [version, other] = await Promise.all([store.getVersion(id, versionId), query.againstVersionId ? store.getVersion(id, query.againstVersionId).then(v => v.deck) : store.getDeck(id)]);
  return { fromVersionId: version.id, fromRevision: version.revision, toVersionId: query.againstVersionId ?? null, toRevision: other.revision, comparison: compareDecks(version.deck, other) };
});
app.post('/api/decks/:id/versions/:versionId/fork', async request => {
  const body = z.object({ title: z.string().trim().min(1).max(150), idempotencyKey: idSchema }).parse(request.body);
  return store.restoreVersionCopy(params(request).id, params(request).versionId, body.title, body.idempotencyKey, actorOf(request, 'editor'), accessOf(request));
});
app.get('/api/decks/:id/proposals', async request => ({ proposals: await store.listProposals(params(request).id) }));
app.get('/api/decks/:id/events', async request => ({ events: await store.listEvents(params(request).id) }));
app.get('/api/proposals/:id',async request=>store.getProposal(params(request).id,accessOf(request)));
app.post('/api/proposals/:id/:action', async (request, reply) => {
  const action = z.enum(['apply', 'reject']).parse(params(request).action);
  const { idempotencyKey } = z.object({ idempotencyKey: idSchema }).parse(request.body);
  const result = await store.decideProposal(params(request).id, action, idempotencyKey, actorOf(request, 'editor'), accessOf(request));
  if (result.proposal.status === 'conflict') return reply.code(409).send({ code: 'VERSION_CONFLICT', message: result.proposal.error, ...result });
  return result;
});
app.post('/api/assets', async request => { const scope = z.object({ deckId: idSchema.optional(), workspaceId: idSchema.optional() }).parse(request.body); return uploadImageAsset(request.body, accessOf(request), scope.deckId, scope.workspaceId); });
app.get('/api/assets/:id', async (request, reply) => {
  const asset = await store.getAsset(params(request).id, accessOf(request));
  return reply.header('X-Content-Type-Options', 'nosniff').type(asset.mime).send(asset.data);
});
app.get('/api/decks/:id/export.pptx', async (request, reply) => {
  const query = z.object({ versionId: idSchema.optional(), revision: z.coerce.number().int().positive().optional(),mode:z.enum(['preserve','standard']).default('preserve') }).parse(request.query);
  const version = query.versionId ? await store.getVersion(params(request).id, query.versionId) : null;
  const deck = version?.deck ?? await store.getDeck(params(request).id);
  if (query.revision && Number(query.revision) !== deck.revision) throw new DocumentError(409, 'VERSION_CONFLICT', '文稿已更新，请确认新版本后导出');
  const assets = new Map();
  if (deck.logo) assets.set(deck.logo.assetId, await store.getAsset(deck.logo.assetId));
  for (const slide of deck.slides) for (const element of slide.elements) {
    if (element.assetId && !assets.has(element.assetId)) assets.set(element.assetId, await store.getAsset(element.assetId));
  }
  const exportComments=version?[]:await comments.commentsForExport(deck,accessOf(request));
  const original=deck.pptxSource&&query.mode==='preserve'?await store.getPptxSource(deck):null;
  if(original&&exportComments.length)throw new DocumentError(422,'PPTX_PRESERVATION_UNSUPPORTED','新增的 Mappt 评论需要使用标准导出；保真导出保留源文件中的原始评论',[{message:'新增评论尚未支持合并回源文件'}]);
  const bytes = original?await exportPreservedPptx(deck,assets,original.data,original.source):await exportPptx(deck,assets,exportComments);
  return reply.type('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(deck.title)}.pptx`)
    .header('X-Mappt-Revision', String(deck.revision)).header('X-Mappt-Version', version?.id ?? 'current').send(bytes);
});
app.get('/api/decks/:id/export-check',async request=>{
  const deck=await store.getDeck(params(request).id),original=await store.getPptxSource(deck);
  return {revision:deck.revision,preserving:Boolean(original),issues:original?preservationIssues(deck,original.source):[],importWarnings:original?.source.warnings??[]};
});
app.get('/api/decks/:id/export.pdf',async(request,reply)=>{
  const query=z.object({versionId:idSchema.optional(),revision:z.coerce.number().int().positive().optional()}).parse(request.query),version=query.versionId?await store.getVersion(params(request).id,query.versionId):null,deck=version?.deck??await store.getDeck(params(request).id);
  if(query.revision&&query.revision!==deck.revision)throw new DocumentError(409,'VERSION_CONFLICT','文稿已更新，请确认新版本后导出');
  return reply.type('application/pdf').header('Cache-Control','no-store').header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(deck.title)}.pdf`).header('X-Mappt-Revision',String(deck.revision)).header('X-Mappt-Version',version?.id??'current').send(await exportPdf(deck));
});
app.get('/api/decks/:id/slides/:slideId/preview', async (request, reply) => {
  const query = z.object({ proposalId: idSchema.optional(), versionId: idSchema.optional() }).refine(q => !q.proposalId || !q.versionId, '请指定草稿或历史版本之一').parse(request.query);
  const proposal = query.proposalId ? await store.getProposal(query.proposalId) : null;
  if (proposal && proposal.deckId !== params(request).id) throw new DocumentError(403, 'WRONG_DECK', '提案不属于此文稿');
  const version = query.versionId ? await store.getVersion(params(request).id, query.versionId) : null;
  const deck = proposal?.draft ?? version?.deck ?? await store.getDeck(params(request).id);
  const slide = deck.slides.find(s => s.id === params(request).slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '页面不存在');
  return reply.type('image/png').send(await renderSlidePng(deck, slide));
});
app.get('/api/decks/:id/check', async request => ({ warnings: layoutWarnings(await store.getDeck(params(request).id),measurePreviewText) }));

const sockets = new Map<WebSocket, { access: auth.Access; knownDecks: Set<string>; deckId?: string }>();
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
  socket.on('message', async data => {
    try {
      const message = JSON.parse(data.toString());
      const current = sockets.get(socket);
      if (current) {
        if (!await auth.accessActive(current.access)) throw new Error('Session expired');
        if (message.kind !== 'presence') return;
        const { deckId } = z.object({ deckId: idSchema.nullable() }).parse(message);
        if (deckId) await auth.assertDeck(store.pool, deckId, current.access, 'read'); const old = current.deckId; current.deckId = deckId ?? undefined;
        if (old) await broadcastPresence(old); if (deckId) await broadcastPresence(deckId); return;
      }
      if (request.headers.origin && !origins.includes(request.headers.origin)) throw new Error('Origin denied');
      const access = typeof message.token === 'string' ? await auth.tokenAccess(message.token) : await auth.accessFromRequest(request.headers);
      if (access.actor.role !== 'editor') throw new Error('User required');
      const decks = await store.listDecks(access); if (socket.readyState !== 1) return;
      authenticated = true;
      clearTimeout(authTimeout);
      sockets.set(socket, { access, knownDecks: new Set(decks.map(d => d.id)) });
      socket.send(JSON.stringify({ kind: 'connected', actor: access.actor }));
    } catch { socket.close(1008, 'Invalid authentication'); }
  });
  socket.on('close', () => { clearTimeout(authTimeout); const old = sockets.get(socket)?.deckId; if (authenticated) sockets.delete(socket); if (old) void broadcastPresence(old).catch(() => {}); });
});
const stopEvents = store.startEventDelivery(async event => {
  const payload = JSON.stringify(event);
  for (const [socket, value] of sockets) {
    if (socket.readyState === 1) {
      if (!await auth.accessActive(value.access)) { socket.close(1008, 'Session expired'); continue; }
      try { await auth.assertDeck(store.pool, event.deckId, value.access, 'read'); value.knownDecks.add(event.deckId); }
      catch (e) {
        if (!(e instanceof DocumentError) || ![403,404].includes(e.status)) throw e;
        if (event.kind === 'access.changed' && value.knownDecks.delete(event.deckId)) { socket.send(JSON.stringify({ kind: 'access.revoked', deckId: event.deckId, data: {} })); if (value.deckId === event.deckId) value.deckId = undefined; }
        continue;
      }
      if (socket.bufferedAmount > 5 * 1024 * 1024) socket.close(1013, 'Reconnect to synchronize');
      else socket.send(payload);
    }
  }
  if (event.kind === 'access.changed') await broadcastPresence(event.deckId);
});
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
await store.initializeStore();
await auth.initializeAuth();
await comments.initializeComments();
await sharing.initializeSharing();
await tasks.initializeTasks();
await app.listen({ port: Number(process.env.API_PORT ?? 3001), host: '127.0.0.1' });
tasks.startTasks();
let shutdownPromise:Promise<void>|undefined;
const shutdown = () => shutdownPromise??= (async () => { stopEvents(); for (const socket of sockets.keys()) socket.close();try{await tasks.stopTasks()}finally{await app.close();stopNativeClipboard();await store.pool.end()} })();
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
