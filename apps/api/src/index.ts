import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { uploadImageAsset } from './assets.ts';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { batchSchema, compareDecks, DocumentError, idSchema, layoutWarnings } from '@mappt/document';
import { exportPptx } from '@mappt/pptx';
import * as store from './store.ts';
import { createMcpServer } from './mcp.ts';
import { renderSlidePng } from './preview.ts';

const app = Fastify({ bodyLimit: 8 * 1024 * 1024, logger: { level: 'info', redact: ['req.headers.authorization'] } });
const editorToken = process.env.MAPPT_EDITOR_TOKEN;
const agentToken = process.env.MAPPT_AGENT_TOKEN;
if (!editorToken || !agentToken || !process.env.DATABASE_URL) throw new Error('Run npm run setup first, then use npm run dev:api');
function matches(value: string, expected: string) {
  return value.length === expected.length && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}
function actorFromToken(token: string): store.Actor {
  if (matches(token, editorToken!)) return { id: 'local-editor', name: '本地用户', role: 'editor' };
  if (matches(token, agentToken!)) return { id: 'codex', name: 'Codex', role: 'agent' };
  throw new DocumentError(401, 'UNAUTHORIZED', '访问凭证无效');
}
function actorOf(request: FastifyRequest, role?: store.Actor['role']) {
  const header = request.headers.authorization ?? '';
  const actor = actorFromToken(header.startsWith('Bearer ') ? header.slice(7) : '');
  if (role && actor.role !== role) throw new DocumentError(403, 'FORBIDDEN', '该身份无权执行此操作');
  return actor;
}
const params = (request: FastifyRequest) => request.params as Record<string, string>;
await app.register(cors, { origin: ['http://localhost:5173', 'http://127.0.0.1:5173'], methods: ['GET', 'POST', 'DELETE'] });
await app.register(websocket, { options: { maxPayload: 8192 } });
app.addHook('preHandler', async request => {
  if (request.url.startsWith('/api/') && !request.url.startsWith('/api/events/ws')) actorOf(request, 'editor');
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
app.get('/api/decks', async () => ({ decks: await store.listDecks() }));
app.post('/api/decks', async request => {
  const { title } = z.object({ title: z.string().min(1).max(150) }).parse(request.body);
  return store.createDeck(title, actorOf(request, 'editor'));
});
app.get('/api/decks/:id', async request => store.getDeck(params(request).id));
app.post('/api/decks/:id/operations', async request => store.commit(params(request).id, batchSchema.parse(request.body), actorOf(request, 'editor')));
app.post('/api/decks/:id/undo/:operationId', async request => {
  const { idempotencyKey } = z.object({ idempotencyKey: idSchema }).parse(request.body);
  return store.undo(params(request).id, params(request).operationId, idempotencyKey, actorOf(request, 'editor'));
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
  return store.restoreVersionCopy(params(request).id, params(request).versionId, body.title, body.idempotencyKey, actorOf(request, 'editor'));
});
app.get('/api/decks/:id/proposals', async request => ({ proposals: await store.listProposals(params(request).id) }));
app.get('/api/decks/:id/events', async request => ({ events: await store.listEvents(params(request).id) }));
app.post('/api/proposals/:id/:action', async (request, reply) => {
  const action = z.enum(['apply', 'reject']).parse(params(request).action);
  const { idempotencyKey } = z.object({ idempotencyKey: idSchema }).parse(request.body);
  const result = await store.decideProposal(params(request).id, action, idempotencyKey, actorOf(request, 'editor'));
  if (result.proposal.status === 'conflict') return reply.code(409).send({ code: 'VERSION_CONFLICT', message: result.proposal.error, ...result });
  return result;
});
app.post('/api/assets', async request => uploadImageAsset(request.body));
app.get('/api/assets/:id', async (request, reply) => {
  const asset = await store.getAsset(params(request).id);
  return reply.header('X-Content-Type-Options', 'nosniff').type(asset.mime).send(asset.data);
});
app.get('/api/decks/:id/export.pptx', async (request, reply) => {
  const query = z.object({ versionId: idSchema.optional(), revision: z.coerce.number().int().positive().optional() }).parse(request.query);
  const version = query.versionId ? await store.getVersion(params(request).id, query.versionId) : null;
  const deck = version?.deck ?? await store.getDeck(params(request).id);
  if (query.revision && Number(query.revision) !== deck.revision) throw new DocumentError(409, 'VERSION_CONFLICT', '文稿已更新，请确认新版本后导出');
  const assets = new Map();
  if (deck.logo) assets.set(deck.logo.assetId, await store.getAsset(deck.logo.assetId));
  for (const slide of deck.slides) for (const element of slide.elements) {
    if (element.assetId && !assets.has(element.assetId)) assets.set(element.assetId, await store.getAsset(element.assetId));
  }
  const bytes = await exportPptx(deck, assets);
  return reply.type('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(deck.title)}.pptx`)
    .header('X-Mappt-Revision', String(deck.revision)).header('X-Mappt-Version', version?.id ?? 'current').send(bytes);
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
app.get('/api/decks/:id/check', async request => ({ warnings: layoutWarnings(await store.getDeck(params(request).id)) }));

const sockets = new Set<WebSocket>();
app.get('/api/events/ws', { websocket: true }, socket => {
  let authenticated = false;
  const authTimeout = setTimeout(() => socket.close(1008, 'Authentication required'), 5000);
  socket.on('message', data => {
    try {
      const message = JSON.parse(data.toString());
      const actor = actorFromToken(message.token ?? '');
      if (actor.role !== 'editor') throw new Error('Editor required');
      authenticated = true;
      clearTimeout(authTimeout);
      sockets.add(socket);
      socket.send(JSON.stringify({ kind: 'connected', actor }));
    } catch { socket.close(1008, 'Invalid authentication'); }
  });
  socket.on('close', () => { clearTimeout(authTimeout); if (authenticated) sockets.delete(socket); });
});
const stopEvents = store.startEventDelivery(event => {
  const payload = JSON.stringify(event);
  for (const socket of sockets) {
    if (socket.readyState === 1) {
      if (socket.bufferedAmount > 5 * 1024 * 1024) socket.close(1013, 'Reconnect to synchronize');
      else socket.send(payload);
    }
  }
});
app.post('/mcp', async (request, reply) => {
  actorOf(request, 'agent');
  const server = createMcpServer();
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
await app.listen({ port: Number(process.env.API_PORT ?? 3001), host: '127.0.0.1' });
const shutdown = async () => { stopEvents(); sockets.forEach(socket => socket.close()); await app.close(); await store.pool.end(); };
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
